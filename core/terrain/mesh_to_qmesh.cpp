// Convert a tin HalfEdgeMesh into a quantized-mesh qmesh::Tile.
// Coordinate convention: mesh vertex (x, y, z) is (lon_deg, lat_deg, height_meters).
#include "geoforge/terrain/mesh_to_qmesh.h"
#include "geoforge/qmesh/geo.h"
#include "geoforge/tin/types.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstddef>
#include <limits>
#include <optional>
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

inline void checkCancel(std::atomic<bool>* cancel, std::string* err)
{
    if (cancel && cancel->load()) {
        if (err) *err = "cancelled";
    }
}

// Helper: pack 3-component normalized normal into 3 bytes (signed [-127,127]).
void packNormal3Byte(const std::array<double, 3>& n, std::vector<std::uint8_t>& out)
{
    auto clampByte = [](double v) -> std::int8_t {
        double s = v * 127.0;
        if (s > 127.0) s = 127.0;
        if (s < -127.0) s = -127.0;
        return static_cast<std::int8_t>(static_cast<int>(s));
    };
    out.push_back(static_cast<std::uint8_t>(clampByte(n[0])));
    out.push_back(static_cast<std::uint8_t>(clampByte(n[1])));
    out.push_back(static_cast<std::uint8_t>(clampByte(n[2])));
}

}  // namespace

std::vector<std::array<double, 3>> computeVertexNormals(const tin::HalfEdgeMesh& mesh)
{
    const auto& verts = mesh.vertices();
    std::vector<std::array<double, 3>> accum(verts.size(), {{0.0, 0.0, 0.0}});

    // 预把所有 alive vertices 的 (lon_deg, lat_deg, h_meters) 转 ECEF（三维都是米），
    // 缓存到 ecefCache 避免跨面共享顶点时重复转换。
    std::vector<std::optional<qmesh::Vec3>> ecefCache(verts.size());
    auto toEcef = [&](std::uint32_t vIdx) -> qmesh::Vec3 {
        if (!ecefCache[vIdx]) {
            const auto& v = verts[vIdx];
            ecefCache[vIdx] = qmesh::geodeticToEcef(v.x, v.y, v.z);
        }
        return *ecefCache[vIdx];
    };

    for (auto faceIdx : mesh.aliveFaces()) {
        auto fv = mesh.faceVertices(faceIdx);
        if (fv.size() != 3) continue;
        const qmesh::Vec3 p0 = toEcef(fv[0]);
        const qmesh::Vec3 p1 = toEcef(fv[1]);
        const qmesh::Vec3 p2 = toEcef(fv[2]);

        // Edge vectors in ECEF (all three dims are meters — physically meaningful)
        double ax = p1.x - p0.x, ay = p1.y - p0.y, az = p1.z - p0.z;
        double bx = p2.x - p0.x, by = p2.y - p0.y, bz = p2.z - p0.z;

        // Cross product a x b in ECEF space (area-weighted face normal)
        double nx = ay * bz - az * by;
        double ny = az * bx - ax * bz;
        double nz = ax * by - ay * bx;

        accum[fv[0]][0] += nx; accum[fv[0]][1] += ny; accum[fv[0]][2] += nz;
        accum[fv[1]][0] += nx; accum[fv[1]][1] += ny; accum[fv[1]][2] += nz;
        accum[fv[2]][0] += nx; accum[fv[2]][1] += ny; accum[fv[2]][2] += nz;
    }

    // Normalize
    for (auto& a : accum) {
        const double len = std::sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
        if (len > 1e-30) {
            a[0] /= len; a[1] /= len; a[2] /= len;
        } else {
            a[0] = 0.0; a[1] = 0.0; a[2] = 1.0;
        }
    }

    return accum;
}

bool meshToQMeshTile(const tin::HalfEdgeMesh& mesh,
                     double minLon, double maxLon,
                     double minLat, double maxLat,
                     qmesh::Tile& out,
                     std::string* err,
                     std::atomic<bool>* cancel)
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

    checkCancel(cancel, err);
    if (cancel && cancel->load()) return false;

    // ---- 2. Compute vertex normals (extension data) ----
    const auto normals = computeVertexNormals(mesh);

    checkCancel(cancel, err);
    if (cancel && cancel->load()) return false;

    // ---- 3. Quantize vertex coordinates ----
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

    checkCancel(cancel, err);
    if (cancel && cancel->load()) return false;

    // ---- 4. Build triangle indices (re-indexed to alive-only) ----
    out.indices.clear();
    std::uint32_t pointCounter = 0;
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
        // Cancel check every 1000 face iterations (3000 points)
        pointCounter += 3;
        if (pointCounter % 3000 == 0) {
            if (cancel && cancel->load()) {
                if (err) *err = "cancelled";
                return false;
            }
        }
    }

    // ---- 5. Edge rings ----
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

    checkCancel(cancel, err);
    if (cancel && cancel->load()) return false;

    // ---- 6. Compute header ----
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

    checkCancel(cancel, err);
    if (cancel && cancel->load()) return false;

    // ---- 7. Extension: vertex normals (extensionId=1, 3 bytes per alive vertex) ----
    {
        qmesh::Extension ext;
        ext.extensionId = 1;  // Cesium vertex normals extension
        ext.data.reserve(static_cast<std::size_t>(vertexCount) * 3);
        for (auto oldIdx : vm.alive) {
            packNormal3Byte(normals[oldIdx], ext.data);
        }
        out.extensions.push_back(std::move(ext));
    }

    return true;
}

}  // namespace geoforge::terrain
