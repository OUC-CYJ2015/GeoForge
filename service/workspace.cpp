// workspace.cpp —— 工作区配置解析、令牌映射与配额统计
#include "workspace.h"

#include <nlohmann/json.hpp>

#include <cstdlib>
#include <filesystem>
#include <iostream>
#include <stdexcept>

namespace fs = std::filesystem;
using nlohmann::json;

namespace geoforge::service {

namespace {

bool isValidWorkspaceId(const std::string& s) {
    if (s.empty() || s.size() > 32) return false;
    if (s.front() == '-' || s.back() == '-') return false;
    for (char c : s) {
        if (!(c >= 'a' && c <= 'z') && !(c >= '0' && c <= '9') && c != '_' && c != '-') return false;
    }
    return true;
}

bool constantTimeEquals(std::string_view a, std::string_view b) {
    if (a.size() != b.size()) return false;
    unsigned char diff = 0;
    for (std::size_t i = 0; i < a.size(); ++i) {
        diff |= static_cast<unsigned char>(a[i] ^ b[i]);
    }
    return diff == 0;
}

std::uint64_t directorySizeBytes(const fs::path& root) {
    std::error_code ec;
    if (!fs::exists(root, ec)) return 0;
    std::uint64_t total = 0;
    fs::recursive_directory_iterator it(root, fs::directory_options::skip_permission_denied, ec);
    const fs::recursive_directory_iterator end;
    while (it != end) {
        std::error_code ecFile;
        if (it->is_regular_file(ecFile)) {
            const auto size = it->file_size(ecFile);
            if (!ecFile) total += size;
        }
        it.increment(ec);
        if (ec) break;
    }
    return total;
}

std::string quotaText(const WorkspaceQuota& q) {
    auto part = [](const char* name, std::uint64_t v, const char* unit) {
        return std::string(name) + "=" + (v == 0 ? std::string("不限") : std::to_string(v) + unit);
    };
    return part("项目", q.maxProjects, "") + " " +
           part("队列", q.maxQueuedJobs, "") + " " +
           part("磁盘", q.maxDiskMb, "MB");
}

fs::path workspaceRootFor(const fs::path& baseRoot, const std::string& id) {
    return baseRoot / id;
}

} // namespace

std::string requestToken(const httplib::Request& req) {
    const std::string auth = req.get_header_value("Authorization");
    constexpr const char* kBearer = "Bearer ";
    if (auth.rfind(kBearer, 0) == 0 && auth.size() > 7) return auth.substr(7);
    std::string given = req.get_header_value("X-GeoForge-Token");
    if (!given.empty()) return given;
    return req.get_param_value("token"); // EventSource / <img> 等无法设头的场景
}

// ---------- WorkspaceRuntime ----------
WorkspaceRuntime::WorkspaceRuntime(WorkspaceConfig cfg)
    : cfg_(std::move(cfg)), store_(cfg_.root), runner_(store_, cfg_.root) {}

void WorkspaceRuntime::start() {
    store_.reloadFromDisk();
    const auto count = store_.listAll().size();
    std::cout << "[geo] 工作区 " << cfg_.id << "  根=" << cfg_.root
              << "  已加载 " << count << " 个项目"
              << "  配额(" << quotaText(cfg_.quota) << ")"
              << (cfg_.token.empty() ? "  鉴权=匿名" : "  鉴权=令牌") << '\n';
    runner_.start();
}

void WorkspaceRuntime::stop() { runner_.stop(); }

WorkspaceUsage WorkspaceRuntime::usage() {
    WorkspaceUsage u;
    u.projects = store_.listAll().size();
    u.queuedJobs = runner_.pendingCount();

    std::lock_guard<std::mutex> lk(usageMu_);
    const auto now = std::chrono::steady_clock::now();
    if (!diskCached_ || now - cachedDiskAt_ > std::chrono::seconds(5)) {
        cachedDiskBytes_ = directorySizeBytes(cfg_.root);
        cachedDiskAt_ = now;
        diskCached_ = true;
    }
    u.diskBytes = cachedDiskBytes_;
    return u;
}

std::string WorkspaceRuntime::checkQuota(std::string& message) {
    const WorkspaceUsage u = usage();
    const WorkspaceQuota& q = cfg_.quota;

    if (q.maxProjects > 0 && u.projects >= q.maxProjects) {
        message = "工作区 " + cfg_.id + " 项目数已达上限（" + std::to_string(q.maxProjects) + "）";
        return "QUOTA_PROJECTS_EXCEEDED";
    }
    if (q.maxQueuedJobs > 0 && u.queuedJobs >= q.maxQueuedJobs) {
        message = "工作区 " + cfg_.id + " 排队任务已达上限（" + std::to_string(q.maxQueuedJobs) +
                  "，含运行中）";
        return "QUOTA_QUEUE_EXCEEDED";
    }
    if (q.maxDiskMb > 0 && u.diskBytes >= q.maxDiskMb * 1024ull * 1024ull) {
        message = "工作区 " + cfg_.id + " 磁盘占用已达上限（" + std::to_string(q.maxDiskMb) + " MB）";
        return "QUOTA_DISK_EXCEEDED";
    }
    return {};
}

// ---------- WorkspaceRegistry ----------
WorkspaceRegistry WorkspaceRegistry::create(std::string baseRoot, std::string legacyToken) {
    WorkspaceRegistry reg;
    std::vector<WorkspaceConfig> configs;

    const char* raw = std::getenv("GEOFGE_WORKSPACES");
    if (raw && *raw) {
        try {
            const json arr = json::parse(raw);
            if (!arr.is_array()) throw std::runtime_error("GEOFGE_WORKSPACES 必须是 JSON 数组");
            for (const auto& entry : arr) {
                if (!entry.is_object()) continue;
                WorkspaceConfig cfg;
                cfg.id = entry.value("id", std::string{});
                if (!isValidWorkspaceId(cfg.id)) {
                    std::cerr << "[geo] 忽略工作区配置：id 非法或缺失（仅允许 a-z0-9_-，长度 1-32）\n";
                    continue;
                }
                bool duplicated = false;
                for (const auto& c : configs) duplicated = duplicated || c.id == cfg.id;
                if (duplicated) {
                    std::cerr << "[geo] 忽略重复的工作区 id: " << cfg.id << '\n';
                    continue;
                }
                cfg.token = entry.value("token", std::string{});
                if (cfg.token.empty()) {
                    std::cerr << "[geo] 忽略工作区 " << cfg.id << "：远程工作区必须配置 token\n";
                    continue;
                }
                cfg.root = entry.value("root", workspaceRootFor(baseRoot, cfg.id).string());
                cfg.quota.maxProjects = entry.value("maxProjects", cfg.quota.maxProjects);
                cfg.quota.maxQueuedJobs = entry.value("maxQueuedJobs", cfg.quota.maxQueuedJobs);
                cfg.quota.maxDiskMb = entry.value("maxDiskMb", cfg.quota.maxDiskMb);
                configs.push_back(std::move(cfg));
            }
        } catch (const std::exception& e) {
            std::cerr << "[geo] GEOFGE_WORKSPACES 解析失败: " << e.what() << '\n';
        }
    }

    if (configs.empty()) {
        // 单工作区：兼容旧版 --workspace / GEOFGE_SERVICE_TOKEN。
        WorkspaceConfig cfg;
        cfg.id = "default";
        cfg.token = legacyToken;
        cfg.root = baseRoot;
        configs.push_back(std::move(cfg));
    }

    for (auto& cfg : configs) {
        reg.authEnabled_ = reg.authEnabled_ || !cfg.token.empty();
        reg.runtimes_.push_back(std::make_unique<WorkspaceRuntime>(std::move(cfg)));
    }
    return reg;
}

void WorkspaceRegistry::startAll() {
    for (auto& rt : runtimes_) rt->start();
}

void WorkspaceRegistry::stopAll() {
    for (auto& rt : runtimes_) rt->stop();
}

WorkspaceRuntime* WorkspaceRegistry::resolveToken(std::string_view token) {
    for (auto& rt : runtimes_) {
        const std::string& expected = rt->config().token;
        if (!expected.empty() && constantTimeEquals(token, expected)) return rt.get();
    }
    return nullptr;
}

WorkspaceRuntime* WorkspaceRegistry::runtimeFor(const httplib::Request& req) {
    if (!authEnabled_) {
        return runtimes_.empty() ? nullptr : runtimes_.front().get();
    }
    return resolveToken(requestToken(req));
}

} // namespace geoforge::service
