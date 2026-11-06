// Constrained Delaunay pipeline: validate -> unconstrained Delaunay -> recover constraints -> clip -> stats.
#include "geoforge/tin/cdt.h"

#include "cdt_util.h"
#include "geoforge/tin/delaunay.h"
#include "segment_recovery.h"

#include <algorithm>
#include <array>
#include <numeric>
#include <string>
#include <unordered_set>
#include <utility>
#include <vector>

namespace geoforge::tin {
namespace {

using Segment = std::array<std::uint32_t, 2>;

struct PolylineInfo {
    std::vector<std::uint32_t> vertices;
    bool ring = false;
    std::vector<Segment> segments;
};

void addSegment(std::vector<Segment>& out, std::uint32_t a, std::uint32_t b)
{
    if (a != b)
        out.push_back({a, b});
}

// Removes consecutive duplicate indices; for closed rings the repeated closing index is dropped.
bool normalizePolyline(const Polyline& p, std::size_t pointCount, bool ring,
                       std::vector<std::uint32_t>& out, std::vector<std::string>& warnings)
{
    out.clear();
    for (std::uint32_t idx : p.indices) {
        if (idx >= pointCount) {
            warnings.emplace_back("折线/环索引越界");
            return false;
        }
        if (!out.empty() && out.back() == idx)
            continue;
        out.push_back(idx);
    }
    if (ring) {
        while (out.size() > 1 && out.front() == out.back())
            out.pop_back();
        if (out.size() < 3) {
            warnings.emplace_back("环少于 3 个不同顶点");
            return false;
        }
    } else if (out.size() < 2) {
        warnings.emplace_back("折线少于 2 个不同顶点");
        return false;
    }
    return true;
}

void buildSegments(PolylineInfo& info)
{
    const std::size_t n = info.vertices.size();
    const std::size_t count = info.ring ? n : n - 1;
    for (std::size_t i = 0; i < count; ++i)
        addSegment(info.segments, info.vertices[i], info.vertices[(i + 1) % n]);
}

bool segmentsIntersectNonAdjacent(const std::vector<Point>& pts,
                                  const std::vector<std::uint32_t>& verts, bool ring)
{
    const std::size_t n = verts.size();
    const std::size_t count = ring ? n : n - 1;
    for (std::size_t i = 0; i < count; ++i) {
        for (std::size_t j = i + 1; j < count; ++j) {
            if (ring) {
                const bool adjacent = (j == i + 1) || (i == 0 && j == count - 1);
                if (adjacent)
                    continue;
            } else if (j == i + 1) {
                continue;
            }
            if (detail::segmentIntersectionKind(pts[verts[i]], pts[verts[(i + 1) % n]],
                                                pts[verts[j]], pts[verts[(j + 1) % n]]) != 0)
                return true;
        }
    }
    return false;
}

bool validateInput(const CdtInput& input, std::vector<PolylineInfo>& rings,
                   std::vector<PolylineInfo>& lines, std::vector<std::string>& warnings)
{
    if (input.points.size() < 3) {
        warnings.emplace_back("输入点少于 3 个");
        return false;
    }

    if (!input.outerLoop.indices.empty()) {
        PolylineInfo info;
        info.ring = true;
        if (!normalizePolyline(input.outerLoop, input.points.size(), true, info.vertices,
                               warnings))
            return false;
        buildSegments(info);
        rings.push_back(std::move(info));
    }

    for (const Polyline& h : input.holes) {
        PolylineInfo info;
        info.ring = true;
        if (!normalizePolyline(h, input.points.size(), true, info.vertices, warnings))
            return false;
        buildSegments(info);
        rings.push_back(std::move(info));
    }

    for (const Polyline& l : input.breaklines) {
        PolylineInfo info;
        info.ring = false;
        if (!normalizePolyline(l, input.points.size(), l.closed, info.vertices, warnings))
            return false;
        buildSegments(info);
        lines.push_back(std::move(info));
    }

    // 折线自身不能自交（相邻段共享端点除外）。
    for (const PolylineInfo& info : rings) {
        if (segmentsIntersectNonAdjacent(input.points, info.vertices, true)) {
            warnings.emplace_back("环自交");
            return false;
        }
    }
    for (const PolylineInfo& info : lines) {
        if (segmentsIntersectNonAdjacent(input.points, info.vertices, false)) {
            warnings.emplace_back("断裂线自交");
            return false;
        }
    }

    // 环与环之间不允许任何接触（包括共用顶点），否则边界在接触点非流形。
    for (std::size_t i = 0; i < rings.size(); ++i) {
        for (std::size_t j = i + 1; j < rings.size(); ++j) {
            for (const Segment& s : rings[i].segments) {
                for (const Segment& t : rings[j].segments) {
                    if (detail::segmentIntersectionKind(input.points[s[0]], input.points[s[1]],
                                                        input.points[t[0]],
                                                        input.points[t[1]]) != 0) {
                        warnings.emplace_back("环与环相交或共用顶点");
                        return false;
                    }
                }
            }
        }
    }

    // 环与断裂线、断裂线之间：允许恰好一个公共端点，其余相交/重叠拒绝。
    for (const PolylineInfo& ring : rings) {
        for (const PolylineInfo& line : lines) {
            for (const Segment& s : ring.segments) {
                for (const Segment& t : line.segments) {
                    if (detail::segmentsConflict(input.points[s[0]], input.points[s[1]],
                                                 input.points[t[0]], input.points[t[1]])) {
                        warnings.emplace_back("断裂线与环相交/重叠");
                        return false;
                    }
                }
            }
        }
    }
    for (std::size_t i = 0; i < lines.size(); ++i) {
        for (std::size_t j = i + 1; j < lines.size(); ++j) {
            for (const Segment& s : lines[i].segments) {
                for (const Segment& t : lines[j].segments) {
                    if (detail::segmentsConflict(input.points[s[0]], input.points[s[1]],
                                                 input.points[t[0]], input.points[t[1]])) {
                        warnings.emplace_back("断裂线之间相交/重叠");
                        return false;
                    }
                }
            }
        }
    }
    return true;
}

// Builds a local copy of a ring's coordinates for point-in-ring tests.
bool makeRingGeometry(const HalfEdgeMesh& mesh, const std::vector<std::uint32_t>& mapped,
                      std::vector<Point>& pts, std::vector<std::uint32_t>& idx)
{
    pts.clear();
    idx.clear();
    pts.reserve(mapped.size());
    idx.reserve(mapped.size());
    for (std::uint32_t v : mapped) {
        if (v == kInvalidIndex || !mesh.isAliveVertex(v))
            return false;
        const HalfEdgeMesh::Vertex& mv = mesh.vertices()[v];
        pts.push_back(Point{mv.x, mv.y, mv.z, 0});
        idx.push_back(static_cast<std::uint32_t>(pts.size() - 1));
    }
    return pts.size() >= 3;
}

} // namespace

CdtResult triangulateConstrained(const CdtInput& input, const CdtOptions& options)
{
    CdtResult result;
    std::vector<PolylineInfo> rings;
    std::vector<PolylineInfo> lines;

    if (!validateInput(input, rings, lines, result.warnings))
        return result;

    TriangulateResult base = triangulate(input.points, static_cast<const TriangulateOptions&>(options));
    result.mesh = std::move(base.mesh);
    result.vertexMap = std::move(base.vertexMap);
    for (std::string& w : base.warnings)
        result.warnings.push_back(std::move(w));
    if (result.mesh.faceCount() == 0)
        return result;

    // Map validated segments through the snapped vertex map, dropping degenerate/duplicate ones.
    std::vector<Segment> segments;
    for (const PolylineInfo& info : rings) {
        for (const Segment& s : info.segments)
            segments.push_back(s);
    }
    for (const PolylineInfo& info : lines) {
        for (const Segment& s : info.segments)
            segments.push_back(s);
    }
    result.constraints.segmentCount = static_cast<std::uint32_t>(segments.size());

    std::unordered_set<std::uint64_t> seen;
    seen.reserve(segments.size() * 2);
    for (const Segment& s : segments) {
        if (options.cancelFlag && options.cancelFlag->load()) {
            result.warnings.emplace_back("作业已取消");
            result.mesh.clear();
            break;
        }

        const std::uint32_t a = result.vertexMap[s[0]];
        const std::uint32_t b = result.vertexMap[s[1]];
        if (a == kInvalidIndex || b == kInvalidIndex) {
            ++result.constraints.skippedSegmentCount;
            continue;
        }
        if (a == b) {
            ++result.constraints.skippedSegmentCount;
            continue;
        }
        const std::uint64_t key = (static_cast<std::uint64_t>(std::min(a, b)) << 32) |
                                  std::max(a, b);
        if (!seen.insert(key).second) {
            ++result.constraints.skippedSegmentCount;
            continue;
        }

        const std::uint32_t existing = result.mesh.findHalfEdge(a, b);
        if (existing != kInvalidIndex) {
            result.mesh.setConstrained(existing);
            ++result.constraints.recoveredSegmentCount;
            continue;
        }

        if (detail::recoverSegment(result.mesh, a, b, result.warnings)) {
            ++result.constraints.recoveredSegmentCount;
        } else {
            ++result.constraints.failedSegmentCount;
            if (options.stopOnFirstFailure) {
                result.mesh.clear();
                result.warnings.emplace_back("约束恢复失败，已按要求终止构网");
                result.topology = TopologyStats{};
                result.quality = QualityStats{};
                return result;
            }
        }
    }

    // Clip faces outside the outer loop and inside holes.
    const bool hasOuter = !input.outerLoop.indices.empty();
    std::vector<Point> outerPts;
    std::vector<std::uint32_t> outerIdx;
    bool clipOuter = false;
    if (hasOuter) {
        std::vector<std::uint32_t> mapped;
        mapped.reserve(rings.front().vertices.size());
        for (std::uint32_t v : rings.front().vertices)
            mapped.push_back(result.vertexMap[v]);
        clipOuter = options.clipOutsideOuterLoop &&
                    makeRingGeometry(result.mesh, mapped, outerPts, outerIdx);
        if (options.clipOutsideOuterLoop && !clipOuter)
            result.warnings.emplace_back("外边界环无法用于裁剪");
    }

    struct HoleGeometry {
        std::vector<Point> pts;
        std::vector<std::uint32_t> idx;
    };
    std::vector<HoleGeometry> holeGeom;
    for (std::size_t i = hasOuter ? 1 : 0; i < rings.size(); ++i) {
        HoleGeometry hg;
        std::vector<std::uint32_t> mapped;
        mapped.reserve(rings[i].vertices.size());
        for (std::uint32_t v : rings[i].vertices)
            mapped.push_back(result.vertexMap[v]);
        if (makeRingGeometry(result.mesh, mapped, hg.pts, hg.idx))
            holeGeom.push_back(std::move(hg));
        else
            result.warnings.emplace_back("孔洞环无法用于裁剪");
    }

    if (clipOuter || !holeGeom.empty()) {
        std::vector<std::uint32_t> doomed;
        for (std::uint32_t f : result.mesh.aliveFaces()) {
            const std::vector<std::uint32_t> vs = result.mesh.faceVertices(f);
            Point centroid;
            for (std::uint32_t v : vs) {
                centroid.x += result.mesh.vertices()[v].x;
                centroid.y += result.mesh.vertices()[v].y;
                centroid.z += result.mesh.vertices()[v].z;
            }
            centroid.x /= 3.0;
            centroid.y /= 3.0;
            centroid.z /= 3.0;

            bool keep = true;
            if (clipOuter && !detail::pointInRing(centroid, outerPts, outerIdx))
                keep = false;
            if (keep) {
                for (const HoleGeometry& hg : holeGeom) {
                    if (detail::pointInRing(centroid, hg.pts, hg.idx)) {
                        keep = false;
                        break;
                    }
                }
            }
            if (!keep)
                doomed.push_back(f);
        }
        result.mesh.removeFaces(doomed);
        result.mesh.pruneIsolatedVertices();
    }

    // Rebuild boundary vertex flags and clean the input -> mesh map.
    for (std::uint32_t v = 0; v < result.mesh.vertices().size(); ++v) {
        if (result.mesh.isAliveVertex(v))
            result.mesh.vertices()[v].flags &= ~vertex_flags::kBoundary;
    }
    for (std::uint32_t h = 0; h < result.mesh.halfEdges().size(); ++h) {
        if (!result.mesh.isAliveHalfEdge(h) || result.mesh.halfEdges()[h].face != kInvalidIndex)
            continue;
        const std::uint32_t v = result.mesh.halfEdges()[h].origin;
        if (result.mesh.isAliveVertex(v))
            result.mesh.vertices()[v].flags |= vertex_flags::kBoundary;
    }
    for (std::uint32_t& v : result.vertexMap) {
        if (v == kInvalidIndex)
            continue;
        if (!result.mesh.isAliveVertex(v) ||
            result.mesh.vertices()[v].outgoing == kInvalidIndex)
            v = kInvalidIndex;
    }

    if (options.enableQualityOptimize && result.mesh.faceCount() > 0) {
        std::vector<std::string> optWarnings;
        result.optimizeReport = optimizeMesh(
            result.mesh, options.minAngleDeg, options.maxEdgeMeters,
            options.maxOptimizePasses, options.maxSplitPoints, optWarnings);
        for (const auto& w : optWarnings)
            result.warnings.push_back("quality: " + w);
    }

    result.topology = result.mesh.topologyStats();
    result.quality = computeQualityStats(result.mesh);

    std::string err;
    if (!result.mesh.validate(&err))
        result.warnings.push_back("网格校验失败: " + err);
    if (result.mesh.faceCount() == 0)
        result.warnings.emplace_back("未生成任何三角形");
    return result;
}

} // namespace geoforge::tin
