// GeoForge 作业类型 + 规范化作业结构。
// 只依赖标准库，不链接任何 GeoForge 模块。
#pragma once

#include <cstdint>
#include <optional>
#include <string>
#include <vector>

namespace geoforge::job {

enum class JobType {
    ExportDnm,
    ExportMesh,
    ExportImage,
    DownloadBrd,
    CutMesh,
    CutImage
};

std::string jobTypeToString(JobType t);
std::optional<JobType> stringToJobType(const std::string& s);

struct MeshParams {
    double maxErrorMeters = 0.0;
    double minAngleDeg = 15.0;
    double maxEdgeMeters = 30.0;
    bool keepBreaklines = true;
    std::uint32_t quantizeBits = 15;
};

struct NormalizedJob {
    // 原始 JSON 的 version 字段；缺省视为 1。
    std::uint32_t version = 1;
    JobType type;
    std::string output;
    std::string input;              // 仅 CutMesh / CutImage 需要
    std::vector<std::vector<double>> region; // [ [lon,lat], ... ]
    // 孔洞环与断裂线折线（WGS84 经纬度）；仅 ExportMesh / ExportDnm 使用。
    // holes 每环至少 3 点，breaklines 每条至少 2 点；breaklines 在 mesh.keepBreaklines=false 时忽略。
    std::vector<std::vector<std::vector<double>>> holes;
    std::vector<std::vector<std::vector<double>>> breaklines;
    std::string crs;                // 空字符串 = 未指定
    double centralMeridian = 0.0;   // 0 = 未指定
    std::uint32_t demLevel = 14;
    std::uint32_t imageLevel = 16;
    std::string mapSource;          // 空字符串 = 未指定
    std::string terrainSource;      // 空字符串 = 未指定
    std::string featureType;        // 空字符串 = 未指定
    std::uint32_t threads = 4;
    bool useCache = true;
    std::uint32_t retry = 2;        // 瓦片/矢量下载失败后的重试次数（0 = 不重试）
    MeshParams mesh;                // ExportMesh / ExportDnm 可指定

    // 辅助：region 的 bbox
    void regionBBox(double& minLon, double& minLat, double& maxLon, double& maxLat) const;
    // 区域中心经度（用于 UTM 带号或高斯投影中央子午线）
    double regionCenterLon() const;
    double regionCenterLat() const;
};

// 规范化作业的 JSON 文本（用于写出 job.json）。
std::string jobToJsonText(const NormalizedJob& job);

} // namespace geoforge::job
