// 轻量级线程池：固定工作线程 + 任务队列，支持提交 callable 并返回 std::future。
#pragma once

#include <atomic>
#include <condition_variable>
#include <cstddef>
#include <functional>
#include <future>
#include <memory>
#include <mutex>
#include <queue>
#include <thread>
#include <type_traits>
#include <vector>

namespace geoforge::core {

class ThreadPool {
public:
    // Constructs a pool with `numThreads` workers. 0 means hardware_concurrency.
    explicit ThreadPool(std::size_t numThreads = 0);
    ~ThreadPool();

    ThreadPool(const ThreadPool&) = delete;
    ThreadPool& operator=(const ThreadPool&) = delete;

    // Submit a callable and get a future for its result.
    // Signature: pool.submit([&]{ return compute(); });
    template <typename F, typename... Args>
    auto submit(F&& f, Args&&... args) -> std::future<std::invoke_result_t<F, Args...>>
    {
        using ReturnT = std::invoke_result_t<F, Args...>;
        auto task = std::make_shared<std::packaged_task<ReturnT()>>(
            std::bind(std::forward<F>(f), std::forward<Args>(args)...));
        auto fut = task->get_future();
        {
            std::lock_guard<std::mutex> lock(mutex_);
            if (stop_) {
                // If the pool is already stopped, run inline to avoid silently dropping work.
                (*task)();
                return fut;
            }
            jobs_.emplace([task]() { (*task)(); });
        }
        cv_.notify_one();
        return fut;
    }

    // Block until every queued job has completed.
    void waitAll();

    std::size_t threadCount() const { return workers_.size(); }

private:
    void workerLoop();

    std::vector<std::thread> workers_;
    std::queue<std::function<void()>> jobs_;
    std::mutex mutex_;
    std::condition_variable cv_;
    std::atomic<bool> stop_{false};
    std::atomic<std::size_t> pending_{0};
    std::condition_variable doneCv_;
    std::mutex doneMutex_;
};

}  // namespace geoforge::core
