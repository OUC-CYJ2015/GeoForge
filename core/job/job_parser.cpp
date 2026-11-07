#include "geoforge/job/job_parser.h"
#include <fstream>
#include <nlohmann/json.hpp>
#include <algorithm>

using json = nlohmann::json;

namespace geoforge::job {

// 允许的 CRS 名称
static const char* kCrsNames[] = {"WGS84UTM", "CGCS2000", "BEIJING1954", "XIAN1980", "VN2000"};

std::pair<NormalizedJob, std::string> parseJobJson(const std::string& jsonText) {
    NormalizedJob job;
    try {
        json j = json::parse(jsonText);
        
        // type
        if (!j.contains("type") || !j["type"].is_string())
            return {job, "缺失 type 字段"};
        auto typeStr = j["type"].get<std::string>();
        auto typeOpt = stringToJobType(typeStr);
        if (!typeOpt)
            return {job, "未知作业类型: " + typeStr};
        job.type = *typeOpt;
        
        // output
        if (!j.contains("output") || !j["output"].is_string())
            return {job, "缺失 output 字段"};
        job.output = j["output"].get<std::string>();
        
        // version (optional, default 1)
        if (j.contains("version") && j["version"].is_number())
            job.version = j["version"].get<std::uint32_t>();
        
        // region
        if (!j.contains("region") || !j["region"].is_array())
            return {job, "缺失 region 字段"};
        const auto& regionArr = j["region"];
        if (regionArr.size() < 3)
            return {job, "region 点数不足 3"};
        for (const auto& pt : regionArr) {
            if (!pt.is_array() || pt.size() < 2)
                return {job, "region 点格式错误"};
            job.region.push_back({pt[0].get<double>(), pt[1].get<double>()});
        }
        // 去除闭合重复首点
        while (job.region.size() > 1 && job.region.front()[0] == job.region.back()[0] && job.region.front()[1] == job.region.back()[1])
            job.region.pop_back();
        if (job.region.size() < 3)
            return {job, "region 点数（去重后）不足 3"};

        // holes / breaklines（可选，仅 ExportMesh / ExportDnm 使用）
        auto parsePolylines = [&](const char* name, std::size_t minPoints,
                                  std::vector<std::vector<std::vector<double>>>& out) -> std::string {
            if (!j.contains(name))
                return "";
            const auto& arr = j[name];
            if (!arr.is_array())
                return std::string(name) + " 必须是数组";
            for (const auto& line : arr) {
                if (!line.is_array())
                    return std::string(name) + " 元素必须是点数组";
                std::vector<std::vector<double>> pts;
                for (const auto& pt : line) {
                    if (!pt.is_array() || pt.size() < 2)
                        return std::string(name) + " 点格式错误";
                    pts.push_back({pt[0].get<double>(), pt[1].get<double>()});
                }
                // 去除闭合重复首点后再判定点数
                while (pts.size() > 1 && pts.front()[0] == pts.back()[0] && pts.front()[1] == pts.back()[1])
                    pts.pop_back();
                if (pts.size() < minPoints)
                    return std::string(name) + " 单条点数不足 " + std::to_string(minPoints);
                out.push_back(std::move(pts));
            }
            return "";
        };
        if (std::string err = parsePolylines("holes", 3, job.holes); !err.empty())
            return {job, err};
        if (std::string err = parsePolylines("breaklines", 2, job.breaklines); !err.empty())
            return {job, err};

        // input (CutMesh / CutImage)
        if (j.contains("input") && j["input"].is_string())
            job.input = j["input"].get<std::string>();
        
        // crs
        if (j.contains("crs") && j["crs"].is_string()) {
            job.crs = j["crs"].get<std::string>();
            bool valid = false;
            for (auto* name : kCrsNames)
                if (job.crs == name) { valid = true; break; }
            if (!valid)
                return {job, "未知坐标系: " + job.crs};
        }
        
        // centralMeridian
        if (j.contains("centralMeridian") && j["centralMeridian"].is_number())
            job.centralMeridian = j["centralMeridian"].get<double>();
        
        // demLevel / imageLevel
        if (j.contains("demLevel") && j["demLevel"].is_number())
            job.demLevel = j["demLevel"].get<std::uint32_t>();
        if (j.contains("imageLevel") && j["imageLevel"].is_number())
            job.imageLevel = j["imageLevel"].get<std::uint32_t>();
        
        // mapSource / terrainSource / featureType
        if (j.contains("mapSource") && j["mapSource"].is_string())
            job.mapSource = j["mapSource"].get<std::string>();
        if (j.contains("terrainSource") && j["terrainSource"].is_string())
            job.terrainSource = j["terrainSource"].get<std::string>();
        if (j.contains("featureType") && j["featureType"].is_string())
            job.featureType = j["featureType"].get<std::string>();
        
        // threads / useCache / retry
        if (j.contains("threads") && j["threads"].is_number())
            job.threads = j["threads"].get<std::uint32_t>();
        if (j.contains("useCache") && j["useCache"].is_boolean())
            job.useCache = j["useCache"].get<bool>();
        if (j.contains("retry") && j["retry"].is_number())
            job.retry = j["retry"].get<std::uint32_t>();
        
        // mesh (optional)
        if (j.contains("mesh") && j["mesh"].is_object()) {
            const auto& m = j["mesh"];
            if (m.contains("maxErrorMeters") && m["maxErrorMeters"].is_number())
                job.mesh.maxErrorMeters = m["maxErrorMeters"].get<double>();
            if (m.contains("minAngleDeg") && m["minAngleDeg"].is_number())
                job.mesh.minAngleDeg = m["minAngleDeg"].get<double>();
            if (m.contains("maxEdgeMeters") && m["maxEdgeMeters"].is_number())
                job.mesh.maxEdgeMeters = m["maxEdgeMeters"].get<double>();
            if (m.contains("keepBreaklines") && m["keepBreaklines"].is_boolean())
                job.mesh.keepBreaklines = m["keepBreaklines"].get<bool>();
            if (m.contains("quantizeBits") && m["quantizeBits"].is_number())
                job.mesh.quantizeBits = m["quantizeBits"].get<std::uint32_t>();
        }
        
    } catch (const std::exception& e) {
        return {job, std::string("JSON 解析失败: ") + e.what()};
    }
    return {job, ""};
}

std::pair<NormalizedJob, std::string> parseJobFile(const std::string& filePath) {
    std::ifstream f(filePath);
    if (!f) return {{}, "无法打开文件: " + filePath};
    std::string content((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
    return parseJobJson(content);
}

} // namespace geoforge::job
