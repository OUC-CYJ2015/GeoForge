// job_runner.cpp —— 串行异步作业队列，调用 core/pipeline 执行 ExportMesh + 可选 ExportImage
#include "job_runner.h"

#include "geoforge/error_codes.h"
#include "geoforge/job/job_context.h"
#include "geoforge/job/job_parser.h"
#include "geoforge/job/job_types.h"
#include "geoforge/job/runtime_config.h"
#include "geoforge/pipeline/pipeline.h"

#include <nlohmann/json.hpp>

#include <filesystem>
#include <fstream>
#include <iostream>
#include <mutex>
#include <thread>
#include <condition_variable>

namespace fs = std::filesystem;
using nlohmann::json;

namespace geoforge::service {

namespace {
std::vector<std::vector<double>> toDoubleVectors(const json& arr) {
    std::vector<std::vector<double>> out;
    if (!arr.is_array()) return out;
    for (const auto& pt : arr) {
        if (!pt.is_array() || pt.size() < 2) continue;
        out.push_back({pt[0].get<double>(), pt[1].get<double>()});
    }
    return out;
}

// 估算瓦片数（global-geodetic terrain；Web Mercator imagery）
std::uint32_t estimateTerrainTiles(const json& bbox, std::uint32_t z) {
    if (bbox.size() < 4) return 0;
    double x1 = bbox[0].get<double>(), y1 = bbox[1].get<double>();
    double x2 = bbox[2].get<double>(), y2 = bbox[3].get<double>();
    if (x2 <= x1 || y2 <= y1 || z > 30) return 0;
    auto zPowX = 1ull << (z + 1);
    auto zPowY = 1ull << z;
    auto lx = std::max(0.0, std::floor((x1 + 180) / 360.0 * zPowX));
    auto ux = std::min(static_cast<double>(zPowX), std::ceil((x2 + 180) / 360.0 * zPowX));
    auto ly = std::max(0.0, std::floor((90.0 - y2) / 180.0 * zPowY));
    auto uy = std::min(static_cast<double>(zPowY), std::ceil((90.0 - y1) / 180.0 * zPowY));
    return static_cast<std::uint32_t>((ux - lx) * (uy - ly));
}
std::uint32_t estimateImageryTiles(const json& bbox, std::uint32_t z) {
    if (bbox.size() < 4) return 0;
    double x1 = bbox[0].get<double>(), y1 = bbox[1].get<double>();
    double x2 = bbox[2].get<double>(), y2 = bbox[3].get<double>();
    if (x2 <= x1 || y2 <= y1 || z > 30) return 0;
    auto zPow = 1ull << z;
    auto lx = std::max(0.0, std::floor((x1 + 180) / 360.0 * zPow));
    auto ux = std::min(static_cast<double>(zPow), std::ceil((x2 + 180) / 360.0 * zPow));
    // 简化近似：用纬度直接算 y（忽略墨卡托畸变，估算够用）
    auto ly = std::max(0.0, std::floor((90.0 - y2) / 180.0 * zPow));
    auto uy = std::min(static_cast<double>(zPow), std::ceil((90.0 - y1) / 180.0 * zPow));
    return static_cast<std::uint32_t>((ux - lx) * (uy - ly));
}
} // namespace

JobRunner::JobRunner(ProjectStore& store, std::string projectsRoot, std::size_t maxConcurrent)
    : store_(store), projectsRoot_(std::move(projectsRoot)), maxConcurrent_(maxConcurrent) {}

JobRunner::~JobRunner() { stop(); }

void JobRunner::start() {
    if (running_.exchange(true)) return;
    thread_ = std::thread([this] { workerMain(); });
}

void JobRunner::stop() {
    if (!running_.exchange(false)) return;
    cv_.notify_all();
    if (thread_.joinable()) thread_.join();
}

void JobRunner::enqueue(const std::string& projectId) {
    {
        std::lock_guard<std::mutex> lk(mu_);
        // 去重
        for (const auto& id : queue_) if (id == projectId) return;
        // 如果已在 runningCancels_ 里，说明已经在跑了，也不重复入队
        if (runningCancels_.count(projectId)) return;
        queue_.push_back(projectId);
    }
    cv_.notify_one();
}

void JobRunner::cancel(const std::string& projectId) {
    std::shared_ptr<std::atomic<bool>> cancelFlag;
    {
        std::lock_guard<std::mutex> lk(mu_);
        // 如果在队列里，直接出队并标 cancelled
        auto it = std::find(queue_.begin(), queue_.end(), projectId);
        if (it != queue_.end()) {
            queue_.erase(it);
            store_.updateStatus(projectId, ProjectStatus::Cancelled, "cancelled", 0.0, "用户取消");
            store_.appendEvent(projectId, "info", "cancelled", "用户取消", -1.0);
            return;
        }
        auto jt = runningCancels_.find(projectId);
        if (jt != runningCancels_.end()) cancelFlag = jt->second;
    }
    if (cancelFlag) cancelFlag->store(true);
}

std::vector<std::string> JobRunner::runningIds() {
    std::lock_guard<std::mutex> lk(mu_);
    std::vector<std::string> out;
    for (const auto& [k, _] : runningCancels_) out.push_back(k);
    return out;
}

std::size_t JobRunner::pendingCount() {
    std::lock_guard<std::mutex> lk(mu_);
    return queue_.size() + runningCancels_.size();
}

void JobRunner::workerMain() {
    // 单串行 worker（maxConcurrent 默认 1）
    while (running_.load()) {
        std::string id;
        {
            std::unique_lock<std::mutex> lk(mu_);
            cv_.wait(lk, [&] { return !queue_.empty() || !running_.load(); });
            if (!running_.load()) break;
            id = queue_.front();
            queue_.erase(queue_.begin());
            runningCancels_[id] = std::make_shared<std::atomic<bool>>(false);
        }
        executeOne(id);
        {
            std::lock_guard<std::mutex> lk(mu_);
            runningCancels_.erase(id);
        }
        cv_.notify_one();
    }
}

void JobRunner::executeOne(const std::string& id) {
    ProjectMeta meta;
    {
        // 通过 list 间接拿，避免需要 get 的 shared_ptr
        auto all = store_.listAll();
        for (const auto& p : all) if (p.id == id) { meta = p; break; }
    }
    if (meta.id.empty()) {
        store_.setError(id, "PROJECT_NOT_FOUND", "项目不存在");
        return;
    }

    auto readCancelFlag = [this, &id]() -> std::shared_ptr<std::atomic<bool>> {
        std::lock_guard<std::mutex> lk(mu_);
        auto it = runningCancels_.find(id);
        if (it == runningCancels_.end()) return nullptr;
        return it->second;
    };
    std::atomic<bool>* cancelFlagPtr = nullptr;
    {
        auto f = readCancelFlag();
        if (f) cancelFlagPtr = f.get();
    }

    // 构造 NormalizedJob（ExportMesh）
    job::NormalizedJob job;
    job.type = job::JobType::ExportMesh;
    job.output = (fs::path(projectsRoot_) / id / "artifacts" / "terrain.mesh").string();
    // 闭合 region
    auto rawRing = toDoubleVectors(meta.region);
    if (rawRing.size() >= 2 &&
        std::abs(rawRing.front()[0] - rawRing.back()[0]) < 1e-12 &&
        std::abs(rawRing.front()[1] - rawRing.back()[1]) < 1e-12) {
        rawRing.pop_back();
    }
    rawRing.push_back(rawRing.front()); // 明确闭合
    job.region = rawRing;

    job.demLevel = meta.params.value("demLevel", 14u);
    job.imageLevel = meta.params.value("imageLevel", 16u);
    job.threads = meta.params.value("threads", 4u);
    if (meta.params.contains("mapSource") && meta.params["mapSource"].is_string())
        job.mapSource = meta.params["mapSource"].get<std::string>();

    if (meta.params.contains("mesh") && meta.params["mesh"].is_object()) {
        const auto& m = meta.params["mesh"];
        job.mesh.maxErrorMeters = m.value("maxErrorMeters", 0.0);
        job.mesh.minAngleDeg = m.value("minAngleDeg", 15.0);
        job.mesh.maxEdgeMeters = m.value("maxEdgeMeters", 30.0);
        job.mesh.quantizeBits = m.value("quantizeBits", 15u);
    }

    // RuntimeConfig：从环境拿，覆盖 cacheDir / workspaceRoot 到项目目录
    auto cfg = job::RuntimeConfig::fromEnv();
    cfg.cacheDir = (fs::path(projectsRoot_) / id / "temp").string();
    cfg.workspaceRoot = (fs::path(projectsRoot_) / id / "temp").string();

    // 创建 artifacts / temp 目录
    std::error_code ec;
    fs::create_directories(fs::path(job.output).parent_path(), ec);
    fs::create_directories(cfg.cacheDir, ec);

    // JobContext + 事件回调（维护本地 currentProgress，因为 JobContext 无 getter）
    double currentProgress = 0.0;
    job::JobContext ctx(job, cfg, id);
    if (cancelFlagPtr) {
        ctx.setEventCallback([&, cancelFlagPtr](const job::Event& e) {
            store_.appendEvent(id, e.level, e.phase, e.message, e.progress);
            if (e.progress >= 0) {
                currentProgress = e.progress;
                store_.updateStatus(id, ProjectStatus::Downloading, e.phase, e.progress, e.message);
            } else {
                store_.updateStatus(id, ProjectStatus::Downloading, e.phase, currentProgress, e.message);
            }
            if (cancelFlagPtr->load()) ctx.requestCancel();
        });
    } else {
        ctx.setEventCallback([&](const job::Event& e) {
            store_.appendEvent(id, e.level, e.phase, e.message, e.progress);
            if (e.progress >= 0) {
                currentProgress = e.progress;
                store_.updateStatus(id, ProjectStatus::Downloading, e.phase, e.progress, e.message);
            }
        });
    }

    // 阶段 1：ExportMesh
    store_.updateStatus(id, ProjectStatus::Downloading, "terrain", 0.02, "下载地形瓦片");
    store_.appendEvent(id, "info", "terrain", "开始下载地形瓦片", 0.0);
    auto result = pipeline::runJob(ctx, {});

    if (ctx.cancelled()) {
        store_.updateStatus(id, ProjectStatus::Cancelled, "cancelled", currentProgress, "已取消");
        store_.appendEvent(id, "warn", "cancelled", "用户取消（ExportMesh）", currentProgress);
        return;
    }

    if (result.code != GEOFORGE_OK) {
        store_.setError(id, geoforge_error_code_name(result.code),
                        "地形下载失败: " + result.message);
        store_.appendEvent(id, "error", "failed", result.message, currentProgress);
        return;
    }

    store_.appendEvent(id, "info", "meshing", "地形瓦片处理完成", 0.55);
    store_.updateStatus(id, ProjectStatus::Downloading, "meshing", 0.55, "地形瓦片处理完成");

    // 阶段 2（可选）：ExportImage
    bool includeImagery = meta.params.value("includeImagery", true);
    std::uint32_t terrainTiles = estimateTerrainTiles(meta.bbox, job.demLevel);
    std::uint32_t imageryTiles = 0;
    std::uint32_t packedTiles = terrainTiles;

    if (includeImagery && !ctx.cancelled()) {
        job::NormalizedJob imgJob;
        imgJob.type = job::JobType::ExportImage;
        imgJob.output = (fs::path(projectsRoot_) / id / "artifacts" / "imagery.jpg").string();
        imgJob.region = job.region;
        imgJob.imageLevel = job.imageLevel;
        imgJob.threads = job.threads;
        imgJob.mapSource = job.mapSource;

        job::RuntimeConfig imgCfg = cfg; // 复用同一 cacheDir / workspaceRoot（管线内部会按源分目录）

        job::JobContext imgCtx(imgJob, imgCfg, id);
        std::atomic<bool>* imgCancel = cancelFlagPtr;
        if (imgCancel) {
            imgCtx.setEventCallback([&, imgCancel](const job::Event& e) {
                store_.appendEvent(id, e.level, e.phase, e.message, e.progress);
                double phaseProg = 0.55 + (e.progress < 0 ? 0.0 : e.progress) * 0.40;
                store_.updateStatus(id, ProjectStatus::Downloading, "imagery", phaseProg, e.message);
                if (imgCancel->load()) imgCtx.requestCancel();
            });
        } else {
            imgCtx.setEventCallback([&](const job::Event& e) {
                store_.appendEvent(id, e.level, e.phase, e.message, e.progress);
                double phaseProg = 0.55 + (e.progress < 0 ? 0.0 : e.progress) * 0.40;
                store_.updateStatus(id, ProjectStatus::Downloading, "imagery", phaseProg, e.message);
            });
        }

        store_.updateStatus(id, ProjectStatus::Downloading, "imagery", 0.56, "下载影像");
        store_.appendEvent(id, "info", "imagery", "开始下载影像", 0.56);
        auto imgResult = pipeline::runJob(imgCtx, {});

        if (imgCtx.cancelled()) {
            store_.updateStatus(id, ProjectStatus::Cancelled, "cancelled", 0.56, "已取消");
            store_.appendEvent(id, "warn", "cancelled", "用户取消（ExportImage）", 0.56);
            return;
        }

        if (imgResult.code != GEOFORGE_OK) {
            // 影像失败不阻塞项目（Phase 2 简化处理），只 warn
            store_.appendEvent(id, "warn", "imagery",
                               "影像下载失败（不阻塞）: " + imgResult.message, 0.96);
            store_.appendEvent(id, "warn", "imagery", "项目仍可使用地形；影像贴图层为空", 0.96);
        } else {
            imageryTiles = estimateImageryTiles(meta.bbox, imgJob.imageLevel);
            store_.appendEvent(id, "info", "imagery", "影像下载完成", 0.95);
        }
    }

    // 成功收尾
    json tiles = {{"terrain", terrainTiles}, {"imagery", imageryTiles}, {"packed", packedTiles}};
    store_.setSuccess(id, tiles);
    store_.appendEvent(id, "info", "ready", "项目下载完成", 1.0);
}

} // namespace geoforge::service
