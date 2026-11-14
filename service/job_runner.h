// job_runner.h —— 异步串行作业队列
#pragma once

#include "project_store.h"

#include <atomic>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

namespace geoforge::service {

class JobRunner {
public:
    JobRunner(ProjectStore& store, std::string projectsRoot, std::size_t maxConcurrent = 1);
    ~JobRunner();

    // 启动后台线程
    void start();
    void stop();

    // 创建项目后调用，入队并立即启动工作线程（未 start 时也可 enqueue）
    void enqueue(const std::string& projectId);

    // 取消（排队中直接出队；运行中置 cancel flag）
    void cancel(const std::string& projectId);

    // 正在运行中的项目 id（可能空）
    std::vector<std::string> runningIds();

    // 排队中 + 运行中的任务数（配额用）
    std::size_t pendingCount();

private:
    void workerMain();
    void executeOne(const std::string& id);

    ProjectStore& store_;
    std::string projectsRoot_;
    std::size_t maxConcurrent_;

    std::mutex mu_;
    std::vector<std::string> queue_;          // 待执行（排队顺序）
    std::unordered_map<std::string, bool> cancels_; // id -> 是否请求取消
    std::unordered_map<std::string, std::shared_ptr<std::atomic<bool>>> runningCancels_;

    std::thread thread_;
    std::atomic<bool> running_{false};
    std::condition_variable cv_;
};

} // namespace geoforge::service
