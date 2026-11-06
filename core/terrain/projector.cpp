// Terrain projection transforms implementation.
#include "geoforge/terrain/projector.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <utility>

namespace geoforge::terrain {

bool ProjectionContext::init(const std::string& crsName, double centralMeridianOverride,
                              const std::vector<std::vector<double>>& region,
                              const std::string& projDbPath_)
{
    this->projDbPath = projDbPath_;
    if (!projDbPath.empty()) {
        transform.setSearchPath(projDbPath);
    }

    // Determine CRS type
    if (!crsName.empty()) {
        auto opt = crsFromString(crsName);
        if (!opt.has_value()) {
            enabled = false;
            return false;
        }
        crsType = *opt;
    } else {
        // Default WGS84 UTM
        crsType = CrsType::WGS84UTM;
    }

    // Compute central meridian
    if (centralMeridianOverride != 0.0) {
        centralMeridian = centralMeridianOverride;
    } else if (!region.empty()) {
        // Compute region center longitude
        double minLon = std::numeric_limits<double>::infinity();
        double maxLon = -std::numeric_limits<double>::infinity();
        for (const auto& pt : region) {
            if (pt.size() >= 2) {
                minLon = std::min(minLon, pt[0]);
                maxLon = std::max(maxLon, pt[0]);
            }
        }
        if (minLon != std::numeric_limits<double>::infinity()) {
            const double centerLon = (minLon + maxLon) * 0.5;
            // UTM zone: floor(lon / 6) + 1; central meridian = (zone - 1) * 6 - 180 + 3
            const int zone = static_cast<int>(std::floor(centerLon / 6.0)) + 1;
            centralMeridian = (zone - 1) * 6.0 - 180.0 + 3.0;
        } else {
            centralMeridian = 0.0;
        }
    } else {
        centralMeridian = 0.0;
    }

    if (!transform.init(crsType, centralMeridian)) {
        enabled = false;
        return false;
    }

    enabled = true;
    return true;
}

std::pair<std::uint32_t, std::vector<std::uint32_t>> forwardPoints(
    ProjectionContext& ctx, std::vector<tin::Point>& pts)
{
    std::vector<std::uint32_t> failedIndices;
    failedIndices.reserve(4);
    for (std::size_t i = 0; i < pts.size(); ++i) {
        auto& p = pts[i];
        double x = 0, y = 0;
        if (ctx.transform.forward(p.x, p.y, x, y)) {
            p.x = x;
            p.y = y;
        } else {
            failedIndices.push_back(static_cast<std::uint32_t>(i));
        }
    }
    return {static_cast<std::uint32_t>(failedIndices.size()), std::move(failedIndices)};
}

std::uint32_t inverseMeshVertices(ProjectionContext& ctx, tin::HalfEdgeMesh& mesh)
{
    std::uint32_t failures = 0;
    auto& verts = mesh.vertices();
    for (std::size_t i = 0; i < verts.size(); ++i) {
        if (!mesh.isAliveVertex(static_cast<std::uint32_t>(i))) continue;
        double lon = 0, lat = 0;
        if (ctx.transform.inverse(verts[i].x, verts[i].y, lon, lat)) {
            verts[i].x = lon;
            verts[i].y = lat;
        } else {
            ++failures;
        }
    }
    return failures;
}

}  // namespace geoforge::terrain
