#include "geoforge/job/job_types.h"
#include "geoforge/job/job_context.h"
#include <algorithm>
#include <limits>
#include <nlohmann/json.hpp>

namespace geoforge::job {

std::string jobTypeToString(JobType t) {
    switch (t) {
        case JobType::ExportDnm:     return "ExportDnm";
        case JobType::ExportMesh:     return "ExportMesh";
        case JobType::ExportImage:    return "ExportImage";
        case JobType::DownloadBrd:    return "DownloadBrd";
        case JobType::CutMesh:        return "CutMesh";
        case JobType::CutImage:       return "CutImage";
    }
    return "";
}

std::optional<JobType> stringToJobType(const std::string& s) {
    if (s == "ExportDnm")   return JobType::ExportDnm;
    if (s == "ExportMesh")   return JobType::ExportMesh;
    if (s == "ExportImage")  return JobType::ExportImage;
    if (s == "DownloadBrd")  return JobType::DownloadBrd;
    if (s == "CutMesh")      return JobType::CutMesh;
    if (s == "CutImage")     return JobType::CutImage;
    return std::nullopt;
}

void NormalizedJob::regionBBox(double& minLon, double& minLat, double& maxLon, double& maxLat) const {
    minLon = std::numeric_limits<double>::infinity();
    minLat = std::numeric_limits<double>::infinity();
    maxLon = -std::numeric_limits<double>::infinity();
    maxLat = -std::numeric_limits<double>::infinity();
    for (const auto& pt : region) {
        if (pt.empty()) continue;
        double lon = pt[0];
        double lat = pt.size() > 1 ? pt[1] : 0.0;
        minLon = std::min(minLon, lon);
        minLat = std::min(minLat, lat);
        maxLon = std::max(maxLon, lon);
        maxLat = std::max(maxLat, lat);
    }
}

double NormalizedJob::regionCenterLon() const {
    double minLon, minLat, maxLon, maxLat;
    regionBBox(minLon, minLat, maxLon, maxLat);
    return (minLon + maxLon) * 0.5;
}

double NormalizedJob::regionCenterLat() const {
    double minLon, minLat, maxLon, maxLat;
    regionBBox(minLon, minLat, maxLon, maxLat);
    return (minLat + maxLat) * 0.5;
}

// nlohmann/json ADL 友好的序列化
void to_json(nlohmann::json& j, const MeshParams& m) {
    j = nlohmann::json{
        {"maxErrorMeters", m.maxErrorMeters},
        {"minAngleDeg", m.minAngleDeg},
        {"maxEdgeMeters", m.maxEdgeMeters},
        {"keepBreaklines", m.keepBreaklines},
        {"quantizeBits", m.quantizeBits}
    };
}

void to_json(nlohmann::json& j, const NormalizedJob& job) {
    j = nlohmann::json{
        {"version", job.version},
        {"type", jobTypeToString(job.type)},
        {"output", job.output},
        {"input", job.input},
        {"region", job.region},
        {"holes", job.holes},
        {"breaklines", job.breaklines},
        {"crs", job.crs},
        {"centralMeridian", job.centralMeridian},
        {"demLevel", job.demLevel},
        {"imageLevel", job.imageLevel},
        {"mapSource", job.mapSource},
        {"terrainSource", job.terrainSource},
        {"featureType", job.featureType},
        {"threads", job.threads},
        {"useCache", job.useCache},
        {"retry", job.retry},
        {"mesh", job.mesh}
    };
}

// Event 序列化
void to_json(nlohmann::json& j, const Event& e) {
    j = nlohmann::json{
        {"seq", e.seq},
        {"ts", e.ts},
        {"level", e.level},
        {"phase", e.phase},
        {"message", e.message},
        {"progress", e.progress}
    };
}

std::string jobToJsonText(const NormalizedJob& job) {
    nlohmann::json j = job;
    return j.dump(2);
}

std::string eventToJsonText(const Event& e) {
    nlohmann::json j = e;
    return j.dump();
}

} // namespace geoforge::job
