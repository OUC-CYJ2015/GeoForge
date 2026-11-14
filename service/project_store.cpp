// project_store.cpp
#define _USE_MATH_DEFINES
#include "project_store.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <ctime>
#include <cstdlib>
#include <fstream>
#include <filesystem>
#include <iomanip>
#include <random>
#include <sstream>

namespace fs = std::filesystem;
using nlohmann::json;

namespace geoforge::service {

namespace {
std::string nowIsoUtc() {
    auto t = std::time(nullptr);
    std::tm tm;
#if defined(_WIN32)
    gmtime_s(&tm, &t);
#else
    gmtime_r(&t, &tm);
#endif
    char buf[32];
    std::strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%SZ", &tm);
    return buf;
}

// 读取 events.jsonl，返回下一个可用序号：优先用最后一条的 seq + 1，
// 历史文件没有 seq（旧版本）时退化为行数。
std::uint64_t nextSeqFromFile(const fs::path& path) {
    std::ifstream f(path, std::ios::binary);
    if (!f) return 0;
    std::uint64_t lines = 0;
    std::uint64_t maxSeq = 0;
    bool hasSeq = false;
    std::string line;
    while (std::getline(f, line)) {
        if (line.empty() || line == "\r") continue;
        ++lines;
        try {
            auto j = json::parse(line);
            if (j.contains("seq") && j["seq"].is_number_unsigned()) {
                maxSeq = std::max(maxSeq, j["seq"].get<std::uint64_t>());
                hasSeq = true;
            }
        } catch (...) { /* 忽略损坏行 */ }
    }
    return hasSeq ? maxSeq + 1 : lines;
}
} // namespace

// ---------- status ----------
const char* statusToString(ProjectStatus s) {
    switch (s) {
        case ProjectStatus::Queued: return "queued";
        case ProjectStatus::Downloading: return "downloading";
        case ProjectStatus::Ready: return "ready";
        case ProjectStatus::Failed: return "failed";
        case ProjectStatus::Cancelled: return "cancelled";
    }
    return "queued";
}
ProjectStatus stringToStatus(const std::string& s) {
    if (s == "queued") return ProjectStatus::Queued;
    if (s == "downloading") return ProjectStatus::Downloading;
    if (s == "ready") return ProjectStatus::Ready;
    if (s == "failed") return ProjectStatus::Failed;
    if (s == "cancelled") return ProjectStatus::Cancelled;
    return ProjectStatus::Queued;
}

// ---------- ProjectMeta JSON ----------
json ProjectMeta::toJson() const {
    json j;
    j["id"] = id;
    j["name"] = name;
    j["region"] = region;
    j["params"] = params;
    j["bbox"] = bbox;
    j["areaSqKm"] = areaSqKm;
    j["perimeterKm"] = perimeterKm;
    j["status"] = statusToString(status);
    j["phase"] = phase;
    j["progress"] = progress;
    j["message"] = message;
    j["tiles"] = tiles;
    j["thumbnailUrl"] = thumbnailUrl;
    if (!errorCode.empty()) {
        j["error"] = {{"code", errorCode}, {"message", errorMessage}};
    }
    j["createdAt"] = createdAtIso;
    j["updatedAt"] = updatedAtIso;
    return j;
}

ProjectMeta ProjectMeta::fromJson(const json& j) {
    ProjectMeta m;
    m.id = j.value("id", std::string{});
    m.name = j.value("name", std::string{});
    if (j.contains("region")) m.region = j["region"];
    if (j.contains("params")) m.params = j["params"];
    if (j.contains("bbox")) m.bbox = j["bbox"];
    m.areaSqKm = j.value("areaSqKm", 0.0);
    m.perimeterKm = j.value("perimeterKm", 0.0);
    m.status = stringToStatus(j.value("status", "queued"));
    m.phase = j.value("phase", std::string{});
    m.progress = j.value("progress", 0.0);
    m.message = j.value("message", std::string{});
    if (j.contains("tiles")) m.tiles = j["tiles"];
    m.thumbnailUrl = j.value("thumbnailUrl", std::string{});
    if (j.contains("error") && j["error"].is_object()) {
        m.errorCode = j["error"].value("code", std::string{});
        m.errorMessage = j["error"].value("message", std::string{});
    }
    m.createdAtIso = j.value("createdAt", std::string{});
    m.updatedAtIso = j.value("updatedAt", std::string{});
    return m;
}

// ---------- ProjectStore ----------
ProjectStore::ProjectStore(std::string projectsRoot)
    : root_(std::move(projectsRoot)) {
    std::error_code ec;
    fs::create_directories(root_, ec);
}

void ProjectStore::reloadFromDisk() {
    std::lock_guard<std::mutex> lk(mu_);
    projects_.clear();
    std::error_code ec;
    for (const auto& entry : fs::directory_iterator(root_, ec)) {
        if (!entry.is_directory(ec)) continue;
        auto pj = entry.path() / "project.json";
        if (!fs::exists(pj, ec)) continue;
        try {
            std::ifstream f(pj);
            std::string content((std::istreambuf_iterator<char>(f)),
                                std::istreambuf_iterator<char>());
            json j = json::parse(content);
            ProjectMeta m = ProjectMeta::fromJson(j);
            // 非终态自动置 Failed
            if (m.status != ProjectStatus::Ready &&
                m.status != ProjectStatus::Failed &&
                m.status != ProjectStatus::Cancelled) {
                m.status = ProjectStatus::Failed;
                m.errorCode = "SERVICE_RESTARTED";
                m.errorMessage = "服务重启，任务中断";
                saveProjectLocked(m);
            }
            {
                std::lock_guard<std::mutex> elk(eventMu_);
                eventSeq_[m.id] = nextSeqFromFile(entry.path() / "events.jsonl");
            }
            projects_.push_back(std::move(m));
        } catch (...) { /* ignore corrupt file */ }
    }
    std::sort(projects_.begin(), projects_.end(), [](const ProjectMeta& a, const ProjectMeta& b) {
        return a.createdAtIso > b.createdAtIso;
    });
}

std::vector<ProjectMeta> ProjectStore::listAll() {
    std::lock_guard<std::mutex> lk(mu_);
    auto copy = projects_;
    std::sort(copy.begin(), copy.end(), [](const ProjectMeta& a, const ProjectMeta& b) {
        return a.createdAtIso > b.createdAtIso;
    });
    return copy;
}

ProjectMeta ProjectStore::get(const std::string& id) {
    std::lock_guard<std::mutex> lk(mu_);
    for (const auto& p : projects_) if (p.id == id) return p;
    ProjectMeta empty;
    empty.status = ProjectStatus::Failed;
    return empty;
}

ProjectMeta* ProjectStore::findMutLocked(const std::string& id) {
    for (auto& p : projects_) if (p.id == id) return &p;
    return nullptr;
}

std::string ProjectStore::generateId() {
    auto t = std::time(nullptr);
    std::tm tm;
#if defined(_WIN32)
    localtime_s(&tm, &t);
#else
    localtime_r(&t, &tm);
#endif
    char buf[64];
    std::strftime(buf, sizeof(buf), "p-%Y%m%d-%H%M%S-", &tm);
    static thread_local std::mt19937 rng{std::random_device{}()};
    std::uniform_int_distribution<int> d(0, 35);
    std::string suffix(4, 'a');
    for (auto& c : suffix) {
        int x = d(rng);
        c = (x < 26) ? static_cast<char>('a' + x) : static_cast<char>('0' + (x - 26));
    }
    return std::string(buf) + suffix;
}

ProjectMeta ProjectStore::create(std::string name, json region, json params) {
    std::lock_guard<std::mutex> lk(mu_);

    // region 标准化：去掉闭合重复首点，构造数值数组
    std::vector<std::array<double,2>> ring;
    if (region.is_array()) {
        for (const auto& pt : region) {
            if (!pt.is_array() || pt.size() < 2) continue;
            ring.push_back({pt[0].get<double>(), pt[1].get<double>()});
        }
    }
    // 移除闭合重复
    while (ring.size() > 1 && ring.front()[0] == ring.back()[0] && ring.front()[1] == ring.back()[1])
        ring.pop_back();

    ProjectMeta m;
    m.id = generateId();
    m.name = std::move(name);
    m.region = json::array();
    for (const auto& p : ring) m.region.push_back({p[0], p[1]});
    m.params = params.is_object() ? params : json::object();
    m.bbox = ringBBox(ring);
    m.areaSqKm = ringAreaSqKm(ring);
    m.perimeterKm = ringPerimeterKm(ring);
    m.status = ProjectStatus::Queued;
    m.phase = "queued";
    m.progress = 0.0;
    m.message = "排队中";
    m.tiles = {{"terrain", 0}, {"imagery", 0}, {"packed", 0}};
    m.createdAtIso = nowIsoUtc();
    m.updatedAtIso = nowIsoUtc();

    // 创建目录
    fs::create_directories(fs::path(root_) / m.id / "artifacts");

    saveProjectLocked(m);
    appendEvent(m.id, "info", "queued", "项目已创建，等待执行", 0.0);

    projects_.push_back(std::move(m));
    return projects_.back();
}

void ProjectStore::saveProjectLocked(const ProjectMeta& m) {
    auto dir = fs::path(root_) / m.id;
    std::error_code ec;
    fs::create_directories(dir, ec);
    json j = m.toJson();
    std::string body = j.dump(2);
    auto tmp = dir / "project.json.tmp";
    auto dst = dir / "project.json";
    {
        std::ofstream out(tmp, std::ios::binary);
        out.write(body.data(), static_cast<std::streamsize>(body.size()));
    }
    fs::rename(tmp, dst, ec);
}

void ProjectStore::updateStatus(const std::string& id, ProjectStatus s,
                                std::string phase, double progress, std::string message) {
    std::lock_guard<std::mutex> lk(mu_);
    ProjectMeta* p = findMutLocked(id);
    if (!p) return;
    p->status = s;
    p->phase = std::move(phase);
    p->progress = progress;
    p->message = std::move(message);
    p->updatedAtIso = nowIsoUtc();
    saveProjectLocked(*p);
}

void ProjectStore::setError(const std::string& id, std::string code, std::string msg) {
    std::lock_guard<std::mutex> lk(mu_);
    ProjectMeta* p = findMutLocked(id);
    if (!p) return;
    p->status = ProjectStatus::Failed;
    p->errorCode = std::move(code);
    p->errorMessage = std::move(msg);
    p->updatedAtIso = nowIsoUtc();
    saveProjectLocked(*p);
}

void ProjectStore::setThumbnailUrl(const std::string& id, std::string url) {
    std::lock_guard<std::mutex> lk(mu_);
    ProjectMeta* p = findMutLocked(id);
    if (!p) return;
    p->thumbnailUrl = std::move(url);
    p->updatedAtIso = nowIsoUtc();
    saveProjectLocked(*p);
}

void ProjectStore::setSuccess(const std::string& id, json tiles) {
    std::lock_guard<std::mutex> lk(mu_);
    ProjectMeta* p = findMutLocked(id);
    if (!p) return;
    p->status = ProjectStatus::Ready;
    p->phase = "ready";
    p->progress = 1.0;
    p->message = "下载完成";
    p->tiles = std::move(tiles);
    p->updatedAtIso = nowIsoUtc();
    saveProjectLocked(*p);
}

void ProjectStore::appendEvent(const std::string& id, const std::string& level,
                               const std::string& phase, const std::string& message,
                               double progress) {
    std::lock_guard<std::mutex> lk(eventMu_);
    const std::uint64_t seq = eventSeq_[id]++;
    std::error_code ec;
    auto dir = fs::path(root_) / id;
    fs::create_directories(dir, ec);
    std::ofstream out(dir / "events.jsonl", std::ios::app | std::ios::binary);
    json j = {
        {"seq", seq},
        {"ts", nowIsoUtc()},
        {"level", level},
        {"message", message},
    };
    if (!phase.empty()) j["phase"] = phase;
    // -1 表示该事件不推进进度，按 event.schema.json 省略该字段。
    if (progress >= 0.0) j["progress"] = progress;
    out << j.dump() << '\n';
}

bool ProjectStore::remove(const std::string& id) {
    std::lock_guard<std::mutex> lk(mu_);
    auto it = std::find_if(projects_.begin(), projects_.end(),
                           [&](const ProjectMeta& p) { return p.id == id; });
    if (it == projects_.end()) return false;
    if (it->status == ProjectStatus::Downloading || it->status == ProjectStatus::Queued)
        return false; // 运行中不删除
    auto dir = fs::path(root_) / id;
    std::error_code ec;
    fs::remove_all(dir, ec);
    projects_.erase(it);
    return true;
}

// ---------- 几何工具 ----------
// 切平面投影 + Shoelace 公式（对中小区域足够精确，误差 < 3%）
// 输入 ring 不含闭合首点；输出 km²
double ringAreaSqKm(const std::vector<std::array<double,2>>& ring) {
    if (ring.size() < 3) return 0.0;
    constexpr double R = 6371008.8;
    constexpr double DEG2RAD = M_PI / 180.0;

    // 区域中心（等距圆柱投影原点）
    double minLon = 1e9, maxLon = -1e9, minLat = 1e9, maxLat = -1e9;
    for (const auto& p : ring) {
        minLon = std::min(minLon, p[0]); maxLon = std::max(maxLon, p[0]);
        minLat = std::min(minLat, p[1]); maxLat = std::max(maxLat, p[1]);
    }
    double lon0 = (minLon + maxLon) / 2.0 * DEG2RAD;
    double lat0 = (minLat + maxLat) / 2.0 * DEG2RAD;
    double cosLat0 = std::cos(lat0);

    // 投影到切平面（米）
    std::vector<std::array<double,2>> xy;
    xy.reserve(ring.size());
    for (const auto& p : ring) {
        double lon = p[0] * DEG2RAD;
        double lat = p[1] * DEG2RAD;
        xy.push_back({
            (lon - lon0) * cosLat0 * R,
            (lat - lat0) * R,
        });
    }

    // Shoelace
    double s = 0.0;
    std::size_t n = xy.size();
    for (std::size_t i = 0; i < n; ++i) {
        std::size_t j = (i + 1) % n;
        s += xy[i][0] * xy[j][1] - xy[j][0] * xy[i][1];
    }
    double areaM2 = std::abs(s) * 0.5;
    return areaM2 / 1e6;
}

double ringPerimeterKm(const std::vector<std::array<double,2>>& ring) {
    if (ring.size() < 2) return 0.0;
    constexpr double R = 6371008.8;
    double s = 0.0;
    std::size_t n = ring.size();
    for (std::size_t i = 0; i < n; ++i) {
        std::size_t j = (i + 1) % n;
        double p1 = ring[i][1] * M_PI / 180;
        double p2 = ring[j][1] * M_PI / 180;
        double dL = (ring[j][0] - ring[i][0]) * M_PI / 180;
        double a = std::sin((p2 - p1) / 2) * std::sin((p2 - p1) / 2)
                 + std::cos(p1) * std::cos(p2) * std::sin(dL / 2) * std::sin(dL / 2);
        s += 2 * R * std::asin(std::min(1.0, std::sqrt(a)));
    }
    return s / 1000.0;
}

json ringBBox(const std::vector<std::array<double,2>>& ring) {
    double minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
    for (const auto& p : ring) {
        minX = std::min(minX, p[0]);
        maxX = std::max(maxX, p[0]);
        minY = std::min(minY, p[1]);
        maxY = std::max(maxY, p[1]);
    }
    return json::array({minX, minY, maxX, maxY});
}

} // namespace geoforge::service
