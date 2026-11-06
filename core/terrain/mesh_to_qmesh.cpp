// Convert a tin HalfEdgeMesh into a quantized-mesh qmesh::Tile.
// Coordinate convention: mesh vertex (x, y, z) is (lon_deg, lat_deg, height_meters).
#include "geoforge/terrain/mesh_to_qmesh.h"
#include "geoforge/qmesh/geo.h"
#include "geoforge/tin/types.h"

#include <algorithm>
#include <cstddef>
#include <limits>
#include <string>
#include <vector>

namespace geoforge::terrain {

namespace {

using qmesh::quantize;

// Builds a vertex re-indexing table for alive vertices only (skips tombstones).
// Returns {aliveVertexIndices, newIndexForOldAliveVertex}.
struct VertexMap {
    std::vector<std::uint32_t> alive;      // original alive vertex indices, in order
    std::vector<std::uint32_t> forward;     // forward[old] = new, or kInvalidIndex for dead
};

VertexMap buildVertexMap(const tin::HalfEdgeMesh& mesh)
{
    VertexMap vm;
    const auto& verts = mesh.vertices();
    vm.forward.assign(verts.size(), tin::kInvalidIndex);
    for (std::size_t i = 0; i < verts.size(); ++i) {
        if (mesh.isAliveVertex(static_cast<std::uint32_t>(i))) {
            vm.forward[i] = static_cast<std::uint32_t>(vm.alive.size());
            vm.alive.push_back(static_cast<std::uint32_t>(i));
        }
    }
    return vm;
}

}  // namespace

bool meshToQMeshTile(const tin::HalfEdgeMesh& mesh,
                     double minLon, double maxLon,
                     double minLat, double maxLat,
                     qmesh::Tile& out,
                     std::string* err)
{
    const auto& verts = mesh.vertices();
    const auto aliveFaces = mesh.aliveFaces();

    if (verts.empty() || aliveFaces.empty()) {
        if (err)
            *err = "mesh has no alive vertices or no alive faces";
        return false;
    }

    // ---- 1. Build alive-vertex map ----
    const VertexMap vm = buildVertexMap(mesh);
    const auto vertexCount = static_cast<std::uint32_t>(vm.alive.size());

    // ---- 2. Quantize vertex coordinates ----
    // Compute height range from alive vertices
    double minH = std::numeric_limits<double>::infinity();
    double maxH = -std::numeric_limits<double>::infinity();
    for (auto oldIdx : vm.alive) {
        const auto& v = verts[oldIdx];
        if (v.z < minH) minH = v.z;
        if (v.z > maxH) maxH = v.z;
    }
    if (minH == maxH) {
        // degenerate flat surface — widen range so quantize doesn't clamp everything to zero
        minH -= 1.0;
        maxH += 1.0;
    }

    out.u.reserve(vertexCount);
    out.v.reserve(vertexCount);
    out.h.reserve(vertexCount);

    for (auto oldIdx : vm.alive) {
        const auto& v = verts[oldIdx];
        out.u.push_back(quantize(v.x, minLon, maxLon));
        out.v.push_back(quantize(v.y, minLat, maxLat));
        out.h.push_back(quantize(v.z, minH, maxH));
    }

    // ---- 3. Build triangle indices (re-indexed to alive-only) ----
    out.indices.clear();
    for (auto faceIdx : aliveFaces) {
        auto fv = mesh.faceVertices(faceIdx);
        if (fv.size() != 3) continue;
        for (auto old : fv) {
            const auto nw = vm.forward[old];
            if (nw == tin::kInvalidIndex) {
                if (err) *err = "face references a dead vertex";
                return false;
            }
            out.indices.push_back(nw);
        }
    }

    // ---- 4. Edge rings ----
    // West = u quantized to 0, East = u quantized to 32767
    // South = v quantized to 0, North = v quantized to 32767
    out.westIndices.clear();
    out.eastIndices.clear();
    out.southIndices.clear();
    out.northIndices.clear();
    for (std::uint32_t i = 0; i < vertexCount; ++i) {
        if (out.u[i] == 0)       out.westIndices.push_back(i);
        if (out.u[i] == 32767)   out.eastIndices.push_back(i);
        if (out.v[i] == 0)       out.southIndices.push_back(i);
        if (out.v[i] == 32767)   out.northIndices.push_back(i);
    }

    // ---- 5. Compute header ----
    const double centerLon = (minLon + maxLon) * 0.5;
    const double centerLat = (minLat + maxLat) * 0.5;
    const double centerH = (minH + maxH) * 0.5;

    const auto center = qmesh::geodeticToEcef(centerLon, centerLat, centerH);
    out.header.centerX = center.x;
    out.header.centerY = center.y;
    out.header.centerZ = center.z;
    out.header.minimumHeight = static_cast<float>(minH);
    out.header.maximumHeight = static_cast<float>(maxH);

    // ECEF for all vertices
    std::vector<qmesh::Vec3> ecef;
    ecef.reserve(vertexCount);
    for (auto oldIdx : vm.alive) {
        const auto& v = verts[oldIdx];
        ecef.push_back(qmesh::geodeticToEcef(v.x, v.y, v.z));
    }

    const auto bs = qmesh::computeBoundingSphere(ecef);
    out.header.boundingSphereCenterX = bs.center.x;
    out.header.boundingSphereCenterY = bs.center.y;
    out.header.boundingSphereCenterZ = bs.center.z;
    out.header.boundingSphereRadius = bs.radius;

    const auto hop = qmesh::computeHorizonOcclusionPoint(ecef, bs);
    out.header.horizonOcclusionPointX = hop.x;
    out.header.horizonOcclusionPointY = hop.y;
    out.header.horizonOcclusionPointZ = hop.z;

    return true;
}

}  // namespace geoforge::terrain
