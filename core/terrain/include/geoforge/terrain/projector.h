// Terrain vertex / point projection transforms (WGS84 <-> target CRS).
#pragma once

#include "projection/crs_transform.h"
#include "projection/crs_type.h"
#include "geoforge/tin/half_edge_mesh.h"
#include "geoforge/tin/types.h"

#include <cstdint>
#include <string>
#include <utility>
#include <vector>

namespace geoforge::terrain {

struct ProjectionContext {
    bool enabled = false;
    CrsType crsType = CrsType::WGS84UTM;
    double centralMeridian = 0.0;
    std::string projDbPath;
    geoforge::CrsTransform transform;

    // Initialize projection context. Returns true on success.
    // crsName empty → compute UTM zone from region center longitude.
    bool init(const std::string& crsName, double centralMeridianOverride,
              const std::vector<std::vector<double>>& region,
              const std::string& projDbPath);
};

// Forward-project a point set (lon/lat -> projected x/y).
// Returns pair: first = 失败数量, second = 失败点在 pts 中的下标（未投影，值保持原样）。
std::pair<std::uint32_t, std::vector<std::uint32_t>> forwardPoints(
    ProjectionContext& ctx, std::vector<tin::Point>& pts);

// Inverse-project mesh alive vertices (projected x/y -> lon/lat). Returns failure count.
std::uint32_t inverseMeshVertices(ProjectionContext& ctx, tin::HalfEdgeMesh& mesh);

}  // namespace geoforge::terrain
