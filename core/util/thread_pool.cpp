// ThreadPool implementation.
#include "geoforge/core/thread_pool.h"

namespace geoforge::core {

ThreadPool::ThreadPool(std::size_t numThreads)
{
    if (numThreads == 0) {
        numThreads = std::thread::hardware_concurrency();
        if (numThreads == 0)
            numThreads = 4;
    }
    workers_.reserve(numThreads);
    for (std::size_t i = 0; i < numThreads; ++i)
        workers_.emplace_back([this] { workerLoop(); });
}

ThreadPool::~ThreadPool()
{
    {
        std::lock_guard<std::mutex> lock(mutex_);
        stop_ = true;
    }
    cv_.notify_all();
    for (auto& w : workers_)
        if (w.joinable())
            w.join();
}

void ThreadPool::workerLoop()
{
    while (true) {
        std::function<void()> job;
        {
            std::unique_lock<std::mutex> lock(mutex_);
            cv_.wait(lock, [this] { return stop_ || !jobs_.empty(); });
            if (stop_ && jobs_.empty())
                return;
            job = std::move(jobs_.front());
            jobs_.pop();
            ++pending_;
        }
        try {
            job();
        } catch (...) {
            // Swallow — packaged_task captures exceptions into the future.
        }
        --pending_;
        if (pending_ == 0) {
            std::lock_guard<std::mutex> dlock(doneMutex_);
            doneCv_.notify_all();
        }
    }
}

void ThreadPool::waitAll()
{
    std::unique_lock<std::mutex> lock(doneMutex_);
    doneCv_.wait(lock, [this] {
        std::lock_guard<std::mutex> glock(mutex_);
        return pending_ == 0 && jobs_.empty();
    });
}

}  // namespace geoforge::core
