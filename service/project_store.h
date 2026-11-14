// project_store.h —— 项目存储模型与文件操作
#pragma once

#include <nlohmann/json.hpp>

#include <cstdint>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

namespace geoforge::service {

using nlohmann::json;

enum class ProjectStatus {
    Queued,
    Downloading,
    Ready,
    Failed,
    Cancelled,
};
const char* statusToString(ProjectStatus s);
ProjectStatus stringToStatus(const std::string& s);

struct ProjectMeta {
    std::string id;
    std::string name;
    json region;          // [[lng,lat], ...]，不含闭合首点
    json params;          // 前端下载参数
    json bbox;            // [minLon, minLat, maxLon, maxLat]
    double areaSqKm = 0.0;
    double perimeterKm = 0.0;
    ProjectStatus status = ProjectStatus::Queued;
    std::string phase;
    double progress = 0.0;
    std::string message;
    json tiles;           // {terrain, imagery, packed}
    std::string thumbnailUrl;
    std::string errorCode;
    std::string errorMessage;
    std::string createdAtIso;
    std::string updatedAtIso;

    json toJson() const;
    static ProjectMeta fromJson(const json& j);
};

class ProjectStore {
public:
    explicit ProjectStore(std::string projectsRoot);

    const std::string& root() const { return root_; }

    // 启动时扫描 root_，重建内存列表；非终态自动置为 Failed。
    void reloadFromDisk();

    std::vector<ProjectMeta> listAll();
    ProjectMeta get(const std::string& id);

    // 创建项目；原子写 project.json；同时写 events.jsonl 初始行。
    ProjectMeta create(std::string name, json region, json params);

    // 更新状态/进度/阶段/错误等。原子写 project.json。
    void updateStatus(const std::string& id, ProjectStatus s,
                      std::string phase, double progress, std::string message);
    void setError(const std::string& id, std::string code, std::string msg);
    void setSuccess(const std::string& id, json tiles);
    void setThumbnailUrl(const std::string& id, std::string url);

    void appendEvent(const std::string& id, const std::string& level,
                     const std::string& phase, const std::string& message,
                     double progress = -1.0);

    // 删除项目目录；运行中返回 false。
    bool remove(const std::string& id);

    // 生成唯一 ID：p-YYYYMMDD-HHMMSS-xxxx
    static std::string generateId();

private:
    ProjectMeta* findMutLocked(const std::string& id);
    void saveProjectLocked(const ProjectMeta& m);

    std::string root_;
    std::mutex mu_;
    std::vector<ProjectMeta> projects_;

    // 事件序号：events.jsonl 每行一条，同一项目内从 0 单调递增。
    std::mutex eventMu_;
    std::unordered_map<std::string, std::uint64_t> eventSeq_;
};

// 简单工具：球面面积 / 周长（与前端口径一致，标注"约"）
double ringAreaSqKm(const std::vector<std::array<double,2>>& ring);
double ringPerimeterKm(const std::vector<std::array<double,2>>& ring);
json ringBBox(const std::vector<std::array<double,2>>& ring);

} // namespace geoforge::service
