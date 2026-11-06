#pragma once
#include "geoforge/job/job_types.h"
#include "geoforge/job/runtime_config.h"
#include <atomic>
#include <cstdint>
#include <functional>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

namespace geoforge::job {

struct Event {
    std::uint64_t seq = 0;
    std::string ts;
    std::string level;      // info/warn/error
    std::string phase;
    std::string message;
    double progress = -1.0; // -1 = 不推进
};

class JobContext {
public:
    JobContext(NormalizedJob job, RuntimeConfig cfg, std::string jobId);
    const NormalizedJob& job() const { return job_; }
    const RuntimeConfig& config() const { return config_; }
    const std::string& jobId() const { return jobId_; }
    std::string workspaceDir() const;
    std::string tempDir() const;

    void progress(double p, const std::string& msg, const std::string& phase = "");
    void warn(const std::string& msg, const std::string& phase = "");
    void error(const std::string& msg, const std::string& phase = "");
    bool cancelled() const { return cancelled_.load(); }
    void requestCancel() { cancelled_.store(true); }
    std::atomic<bool>* cancelFlag() { return &cancelled_; }
    const std::atomic<bool>* cancelFlag() const { return &cancelled_; }

    using EventCallback = std::function<void(const Event&)>;
    void setEventCallback(EventCallback cb) { callback_ = std::move(cb); }

    const std::vector<Event>& events() const { return events_; }
private:
    void emit(const std::string& level, double progress, const std::string& msg, const std::string& phase);
    static std::string nowUtcIso();
    NormalizedJob job_;
    RuntimeConfig config_;
    std::string jobId_;
    std::atomic<bool> cancelled_{false};
    std::mutex mu_;
    std::vector<Event> events_;
    std::uint64_t nextSeq_ = 0;
    EventCallback callback_;
};

// 事件 JSON 文本（用于 events.jsonl / --progress-json）。
std::string eventToJsonText(const Event& e);

} // namespace geoforge::job
