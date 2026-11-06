// Convert a HalfEdgeMesh (geodetic vertices, lon/lat/h) into a quantized-mesh Tile.
#pragma once

#include "geoforge/qmesh/types.h"
#include "geoforge/tin/half_edge_mesh.h"

#include <array>
#include <atomic>
#include <string>
#include <vector>

namespace geoforge::terrain {

// Compute per-vertex normals (area-weighted face normals). Returns a normal per alive vertex.
std::vector<std::array<double, 3>> computeVertexNormals(const tin::HalfEdgeMesh& mesh);

// Converts a triangulated mesh whose vertex coordinates carry (lon=x, lat=y, height=z)
// into a quantized-mesh Tile. `minLon..maxLon` / `minLat..maxLat` define the quantization
// domain; height range is auto-derived from mesh extrema.
//
// Edge rings (west/south/east/north indices) are populated from the boundary vertices
// projected onto the quantized grid. An empty mesh returns false with err set.
// When cancel is non-null and becomes true during computation, the function aborts and
// returns false with err = "cancelled".
bool meshToQMeshTile(const tin::HalfEdgeMesh& mesh,
                     double minLon, double maxLon,
                     double minLat, double maxLat,
                     qmesh::Tile& outTile,
                     std::string* err = nullptr,
                     std::atomic<bool>* cancel = nullptr);

}  // namespace geoforge::terrain
