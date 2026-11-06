#include "geoforge/job/job_context.h"
#include <ctime>
#include <filesystem>
#include <sstream>
#include <iomanip>
#include <nlohmann/json.hpp>

namespace geoforge::job {

JobContext::JobContext(NormalizedJob job, RuntimeConfig cfg, std::string jobId)
    : job_(std::move(job)), config_(std::move(cfg)), jobId_(std::move(jobId)) {}

std::string JobContext::workspaceDir() const {
    std::filesystem::path root = config_.workspaceRoot.empty()
        ? std::filesystem::current_path()
        : std::filesystem::path(config_.workspaceRoot);
    return (root / jobId_).string();
}

std::string JobContext::tempDir() const {
    return (std::filesystem::path(workspaceDir()) / "temp").string();
}

void JobContext::progress(double p, const std::string& msg, const std::string& phase) {
    emit("info", p, msg, phase);
}

void JobContext::warn(const std::string& msg, const std::string& phase) {
    emit("warn", -1.0, msg, phase);
}

void JobContext::error(const std::string& msg, const std::string& phase) {
    emit("error", -1.0, msg, phase);
}

void JobContext::emit(const std::string& level, double progress, const std::string& msg, const std::string& phase) {
    std::lock_guard<std::mutex> lk(mu_);
    Event e;
    e.seq = nextSeq_++;
    e.ts = nowUtcIso();
    e.level = level;
    e.phase = phase;
    e.message = msg;
    e.progress = progress;
    events_.push_back(std::move(e));
}

std::string JobContext::nowUtcIso() {
    std::time_t t = std::time(nullptr);
    std::tm tm_utc;
#ifdef _WIN32
    gmtime_s(&tm_utc, &t);
#else
    gmtime_r(&t, &tm_utc);
#endif
    char buf[32];
    std::strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%SZ", &tm_utc);
    return std::string(buf);
}

} // namespace geoforge::job
