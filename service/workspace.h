// workspace.h —— 工作区隔离与配额
// 每个工作区拥有独立的项目根目录与作业队列；令牌决定请求归属哪个工作区。
#pragma once

#include "job_runner.h"
#include "project_store.h"

#include "httplib.h"

#include <chrono>
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <string_view>
#include <vector>

namespace geoforge::service {

// 配额，0 表示不限制。
struct WorkspaceQuota {
    std::size_t maxProjects = 20;
    std::size_t maxQueuedJobs = 4;
    std::uint64_t maxDiskMb = 2048;
};

struct WorkspaceConfig {
    std::string id = "default";
    std::string token;   // 空 = 匿名（仅本机开发模式）
    std::string root;    // 该工作区的项目根目录
    WorkspaceQuota quota;
};

struct WorkspaceUsage {
    std::size_t projects = 0;
    std::size_t queuedJobs = 0;
    std::uint64_t diskBytes = 0;
};

// 单个工作区运行时：独立项目根 + 独立队列 + 配额。
class WorkspaceRuntime {
public:
    explicit WorkspaceRuntime(WorkspaceConfig cfg);

    const WorkspaceConfig& config() const { return cfg_; }
    ProjectStore& store() { return store_; }
    JobRunner& runner() { return runner_; }

    // 扫描已有项目并启动 worker；重复调用无副作用。
    void start();
    void stop();

    // 统计项目数、排队任务数与磁盘占用（磁盘占用缓存 5 秒）。
    WorkspaceUsage usage();

    // 空字符串表示通过；否则返回稳定错误码并写入 message。
    std::string checkQuota(std::string& message);

    // 串行化「检查配额 + 创建项目 + 入队」。
    std::mutex& admissionMutex() { return admissionMu_; }

private:
    WorkspaceConfig cfg_;
    ProjectStore store_;
    JobRunner runner_;

    std::mutex admissionMu_;

    std::mutex usageMu_;
    std::uint64_t cachedDiskBytes_ = 0;
    bool diskCached_ = false;
    std::chrono::steady_clock::time_point cachedDiskAt_{};
};

class WorkspaceRegistry {
public:
    WorkspaceRegistry() = default;
    WorkspaceRegistry(const WorkspaceRegistry&) = delete;
    WorkspaceRegistry& operator=(const WorkspaceRegistry&) = delete;
    WorkspaceRegistry(WorkspaceRegistry&&) = default;
    WorkspaceRegistry& operator=(WorkspaceRegistry&&) = default;

    // baseRoot：默认工作区根目录（兼容旧版 --workspace）。
    // legacyToken：--token / GEOFGE_SERVICE_TOKEN。
    // 多工作区通过 GEOFGE_WORKSPACES（JSON 数组）配置。
    static WorkspaceRegistry create(std::string baseRoot, std::string legacyToken);

    void startAll();
    void stopAll();

    bool authEnabled() const { return authEnabled_; }
    std::size_t size() const { return runtimes_.size(); }
    const std::vector<std::unique_ptr<WorkspaceRuntime>>& runtimes() const { return runtimes_; }

    // 令牌 → 工作区；鉴权关闭时返回默认工作区，令牌无效时返回 nullptr。
    WorkspaceRuntime* resolveToken(std::string_view token);
    WorkspaceRuntime* runtimeFor(const httplib::Request& req);

private:
    std::vector<std::unique_ptr<WorkspaceRuntime>> runtimes_;
    bool authEnabled_ = false;
};

// 从请求中提取令牌：Authorization: Bearer / X-GeoForge-Token / ?token=。
std::string requestToken(const httplib::Request& req);

} // namespace geoforge::service
