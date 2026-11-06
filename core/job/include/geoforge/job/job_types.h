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
    std::string crs;                // 空字符串 = 未指定
    double centralMeridian = 0.0;   // 0 = 未指定
    std::uint32_t demLevel = 14;
    std::uint32_t imageLevel = 16;
    std::string mapSource;          // 空字符串 = 未指定
    std::string terrainSource;      // 空字符串 = 未指定
    std::string featureType;        // 空字符串 = 未指定
    std::uint32_t threads = 4;
    bool useCache = true;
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
