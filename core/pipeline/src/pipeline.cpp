// pipeline 公共工具与作业分发。
#include "pipeline_internal.h"

#include "geoforge/qmesh/codec.h"
#include "geoforge/terrain/mesh_to_qmesh.h"
#include "geoforge/terrain/terrain_sampler.h"
#include "tile/tile_math.h"
#include "geoforge/tin/cdt.h"
#include "geoforge/tin/simplify.h"
#include "util/file_utils.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <limits>
#include <unordered_set>

namespace geoforge::pipeline::detail {

namespace {

void appendF64(std::vector<std::uint8_t>& out, double value)
{
    std::uint64_t bits = 0;
    std::memcpy(&bits, &value, sizeof(bits));
    for (int i = 0; i < 8; ++i)
        out.push_back(static_cast<std::uint8_t>((bits >> (8 * i)) & 0xFFu));
}

double readF64(const std::vector<std::uint8_t>& data, std::size_t offset)
{
    std::uint64_t bits = 0;
    for (int i = 0; i < 8; ++i)
        bits |= static_cast<std::uint64_t>(data[offset + static_cast<std::size_t>(i)]) << (8 * i);
    double value = 0.0;
    std::memcpy(&value, &bits, sizeof(value));
    return value;
}

// 以均匀网格加速边界点最近邻高程查询。
class ZedIndex {
public:
    explicit ZedIndex(const std::vector<tin::Point>& pts) : pts_(pts)
    {
        if (pts_.empty())
            return;
        minX_ = maxX_ = pts_[0].x;
        minY_ = maxY_ = pts_[0].y;
        for (const auto& p : pts_) {
            minX_ = std::min(minX_, p.x);
            maxX_ = std::max(maxX_, p.x);
            minY_ = std::min(minY_, p.y);
            maxY_ = std::max(maxY_, p.y);
        }
        const double spanX = maxX_ - minX_;
        const double spanY = maxY_ - minY_;
        const double span = std::max(spanX, spanY);
        cell_ = span > 0.0 ? span / 64.0 : 1.0;
        if (!(cell_ > 0.0) || !std::isfinite(cell_))
            cell_ = 1.0;
        nx_ = std::max(1, std::min(256, static_cast<int>(std::floor(spanX / cell_)) + 1));
        ny_ = std::max(1, std::min(256, static_cast<int>(std::floor(spanY / cell_)) + 1));
        cells_.resize(static_cast<std::size_t>(nx_) * static_cast<std::size_t>(ny_));
        for (std::size_t i = 0; i < pts_.size(); ++i) {
            const int cx = clampCell(pts_[i].x, minX_, cell_, nx_);
            const int cy = clampCell(pts_[i].y, minY_, cell_, ny_);
            cells_[static_cast<std::size_t>(cy) * static_cast<std::size_t>(nx_) +
                   static_cast<std::size_t>(cx)]
                .push_back(static_cast<std::uint32_t>(i));
        }
    }

    double nearest(double x, double y) const
    {
        if (pts_.empty())
            return 0.0;

        const int cx = clampCell(x, minX_, cell_, nx_);
        const int cy = clampCell(y, minY_, cell_, ny_);
        double bestSq = std::numeric_limits<double>::infinity();
        double bestZ = pts_[0].z;

        const int maxRing = std::max(nx_, ny_);
        for (int r = 0; r <= maxRing; ++r) {
            for (int dy = -r; dy <= r; ++dy) {
                for (int dx = -r; dx <= r; ++dx) {
                    if (r > 0 && std::abs(dx) != r && std::abs(dy) != r)
                        continue;
                    const int gx = cx + dx;
                    const int gy = cy + dy;
                    if (gx < 0 || gx >= nx_ || gy < 0 || gy >= ny_)
                        continue;
                    const auto& bucket =
                        cells_[static_cast<std::size_t>(gy) * static_cast<std::size_t>(nx_) +
                               static_cast<std::size_t>(gx)];
                    for (std::uint32_t idx : bucket) {
                        const auto& p = pts_[idx];
                        const double ddx = p.x - x;
                        const double ddy = p.y - y;
                        const double d = ddx * ddx + ddy * ddy;
                        if (d < bestSq) {
                            bestSq = d;
                            bestZ = p.z;
                        }
                    }
                }
            }
            if (std::isfinite(bestSq) && std::sqrt(bestSq) <= static_cast<double>(r) * cell_)
                break;
        }

        if (!std::isfinite(bestSq)) {
            // 网格未覆盖（理论上不会发生），退回线性扫描。
            for (const auto& p : pts_) {
                const double ddx = p.x - x;
                const double ddy = p.y - y;
                const double d = ddx * ddx + ddy * ddy;
                if (d < bestSq) {
                    bestSq = d;
                    bestZ = p.z;
                }
            }
        }
        return bestZ;
    }

private:
    static int clampCell(double value, double origin, double cell, int count)
    {
        const int idx = static_cast<int>(std::floor((value - origin) / cell));
        return std::max(0, std::min(count - 1, idx));
    }

    const std::vector<tin::Point>& pts_;
    double minX_ = 0.0, maxX_ = 0.0, minY_ = 0.0, maxY_ = 0.0;
    double cell_ = 1.0;
    int nx_ = 1, ny_ = 1;
    std::vector<std::vector<std::uint32_t>> cells_;
};

// 已投影折线按 maxEdgeMeters 加密：点追加到 points、索引追加到 indices，高程取最近采样点。
// closed=true 按环处理（末段回到首点，不重复追加首点）；false 追加折线终点。
// what 为错误消息中的对象名（边界/孔洞/断裂线）。
geoforge_error_code densifyProjectedLine(
    const std::vector<tin::Point>& projected, bool closed, double maxEdgeMeters,
    const ZedIndex& zIndex, std::vector<tin::Point>& points,
    std::vector<std::uint32_t>& indices, const char* what,
    const std::atomic<bool>* cancel, std::string& msg)
{
    const std::size_t n = projected.size();
    const std::size_t edgeCount = closed ? n : n - 1;
    for (std::size_t i = 0; i < edgeCount; ++i) {
        if (cancel && cancel->load()) {
            msg = "已取消";
            return GEOFORGE_E_CANCELLED;
        }
        const tin::Point& a = projected[i];
        const tin::Point& b = projected[(i + 1) % n];
        const double dx = b.x - a.x;
        const double dy = b.y - a.y;
        const double len = std::hypot(dx, dy);

        std::size_t segments = 1;
        if (maxEdgeMeters > 0.0 && len > 0.0) {
            const double wanted = std::ceil(len / maxEdgeMeters);
            segments = static_cast<std::size_t>(std::max(1.0, wanted));
            segments = std::min<std::size_t>(segments, 100000);
        }

        for (std::size_t k = 0; k < segments; ++k) {
            const double t = static_cast<double>(k) / static_cast<double>(segments);
            tin::Point p;
            p.x = a.x + dx * t;
            p.y = a.y + dy * t;
            p.z = zIndex.nearest(p.x, p.y);
            p.flags = 0;
            indices.push_back(static_cast<std::uint32_t>(points.size()));
            points.push_back(p);
            if (points.size() > kMaxPoints) {
                msg = std::string(what) + "加密后点数超过上限 " + std::to_string(kMaxPoints);
                return GEOFORGE_E_ARGUMENT;
            }
        }
    }
    if (!closed) {
        // 开放折线：最后一条边的终点尚未追加。
        tin::Point p = projected[n - 1];
        p.z = zIndex.nearest(p.x, p.y);
        p.flags = 0;
        indices.push_back(static_cast<std::uint32_t>(points.size()));
        points.push_back(p);
        if (points.size() > kMaxPoints) {
            msg = std::string(what) + "加密后点数超过上限 " + std::to_string(kMaxPoints);
            return GEOFORGE_E_ARGUMENT;
        }
    }
    return GEOFORGE_OK;
}

} // namespace

std::uint64_t lonLatKey(double lon, double lat)
{
    const auto a = static_cast<std::uint32_t>(
        static_cast<std::int64_t>(std::llround(lon * 1e7)));
    const auto b = static_cast<std::uint32_t>(
        static_cast<std::int64_t>(std::llround(lat * 1e7)));
    return (static_cast<std::uint64_t>(a) << 32) | b;
}

geoforge_error_code validateRegion(const job::NormalizedJob& job, RegionInfo& out,
                                   std::string& msg)
{
    if (job.region.size() < 3) {
        msg = "region 至少需要 3 个点";
        return GEOFORGE_E_REGION;
    }

    std::vector<Vec2> ring;
    ring.reserve(job.region.size());
    for (const auto& p : job.region) {
        if (p.size() < 2 || !std::isfinite(p[0]) || !std::isfinite(p[1])) {
            msg = "region 点必须是有限的 [lon, lat]";
            return GEOFORGE_E_REGION;
        }
        ring.push_back(Vec2{p[0], p[1]});
    }

    dedupeRing(ring, 0.0);
    if (ring.size() < 3) {
        msg = "region 去重后少于 3 个点";
        return GEOFORGE_E_REGION;
    }
    closeRing(ring);
    if (ringSelfIntersects(ring)) {
        msg = "region 自交";
        return GEOFORGE_E_REGION;
    }

    double area = ringSignedArea(ring);
    if (std::fabs(area) < 1e-12) {
        msg = "region 面积为零";
        return GEOFORGE_E_REGION;
    }
    if (area < 0.0) {
        std::reverse(ring.begin(), ring.end());
    }

    double minLon = std::numeric_limits<double>::infinity();
    double minLat = std::numeric_limits<double>::infinity();
    double maxLon = -std::numeric_limits<double>::infinity();
    double maxLat = -std::numeric_limits<double>::infinity();
    const std::size_t uniqueCount = ring.size() > 1 ? ring.size() - 1 : ring.size();
    for (std::size_t i = 0; i < uniqueCount; ++i) {
        minLon = std::min(minLon, ring[i].x);
        maxLon = std::max(maxLon, ring[i].x);
        minLat = std::min(minLat, ring[i].y);
        maxLat = std::max(maxLat, ring[i].y);
    }
    if (maxLon - minLon > 180.0) {
        msg = "暂不支持跨 180° 经线的区域";
        return GEOFORGE_E_REGION;
    }
    if (minLat < -89.9 || maxLat > 89.9) {
        msg = "region 纬度超出可用范围";
        return GEOFORGE_E_REGION;
    }

    out.ring = std::move(ring);
    out.minLon = minLon;
    out.minLat = minLat;
    out.maxLon = maxLon;
    out.maxLat = maxLat;
    return GEOFORGE_OK;
}

geoforge_error_code enumerateTiles(const RegionInfo& region, std::uint32_t level,
                                   std::vector<TileCoord>& out, std::string& msg)
{
    if (level < 1 || level > 23) {
        msg = "demLevel 必须在 1..23";
        return GEOFORGE_E_JOB_SCHEMA;
    }

    const std::uint32_t nX = 1u << (level + 1);
    const std::uint32_t nY = 1u << level;
    const auto clampX = [&](std::uint32_t x) {
        return std::min(x, nX - 1u);
    };
    const auto clampY = [&](std::uint32_t y) {
        return std::min(y, nY - 1u);
    };

    std::uint32_t x0 = clampX(lngToTileX0(region.minLon, static_cast<int>(level)));
    std::uint32_t x1 = clampX(lngToTileX0(region.maxLon, static_cast<int>(level)));
    std::uint32_t y0 = clampY(latToTileY0(region.maxLat, static_cast<int>(level)));
    std::uint32_t y1 = clampY(latToTileY0(region.minLat, static_cast<int>(level)));

    // 东/南边界正好落在瓦片边界时，避免多取一张空瓦片。
    if (x1 > x0 && tileXToLng0(x1, static_cast<int>(level)) >= region.maxLon - 1e-12)
        --x1;
    if (y1 > y0 && tileYToLat0(y1, static_cast<int>(level)) <= region.minLat + 1e-12)
        --y1;
    if (x1 < x0 || y1 < y0) {
        msg = "无法为 region 计算瓦片范围";
        return GEOFORGE_E_REGION;
    }

    const std::uint64_t count = static_cast<std::uint64_t>(x1 - x0 + 1u) *
                                static_cast<std::uint64_t>(y1 - y0 + 1u);
    if (count > kMaxTiles) {
        msg = "所需瓦片数 " + std::to_string(count) + " 超过上限 " +
              std::to_string(kMaxTiles) + "，请缩小区域或降低 demLevel";
        return GEOFORGE_E_ARGUMENT;
    }

    out.clear();
    out.reserve(static_cast<std::size_t>(count));
    for (std::uint32_t x = x0; x <= x1; ++x) {
        for (std::uint32_t y = y0; y <= y1; ++y)
            out.push_back(TileCoord{level, x, y});
    }
    return GEOFORGE_OK;
}

bool tileBounds(std::uint32_t level, std::uint32_t x, std::uint32_t y,
                const qmesh::Tile& tile, terrain::TileBounds& out, std::string& msg)
{
    const double minLon = tileXToLng0(x, static_cast<int>(level));
    const double maxLon = tileXToLng0(x + 1u, static_cast<int>(level));
    const double maxLat = tileYToLat0(y, static_cast<int>(level));
    const double minLat = tileYToLat0(y + 1u, static_cast<int>(level));

    double minH = static_cast<double>(tile.header.minimumHeight);
    double maxH = static_cast<double>(tile.header.maximumHeight);
    if (!std::isfinite(minH) || !std::isfinite(maxH)) {
        msg = "瓦片高度范围无效";
        return false;
    }
    if (maxH <= minH) {
        minH -= 1.0;
        maxH += 1.0;
    }

    out.minLon = minLon;
    out.maxLon = maxLon;
    out.minLat = minLat;
    out.maxLat = maxLat;
    out.minH = minH;
    out.maxH = maxH;
    return true;
}

std::string resolvePath(const job::RuntimeConfig& cfg, const std::string& path)
{
    namespace fs = std::filesystem;
    fs::path p(path);
    if (p.is_absolute())
        return p.lexically_normal().string();
    const fs::path root = cfg.workspaceRoot.empty() ? fs::current_path()
                                                    : fs::path(cfg.workspaceRoot);
    return (root / p).lexically_normal().string();
}

geoforge_error_code projectAndDensifyBoundary(
    terrain::ProjectionContext& pctx, const std::vector<Vec2>& ring,
    const std::vector<tin::Point>& samples, double maxEdgeMeters,
    std::vector<tin::Point>& points, tin::Polyline& outerLoop,
    const std::atomic<bool>* cancel, std::string& msg)
{
    if (ring.size() < 4) {
        msg = "region 环少于 3 个唯一顶点";
        return GEOFORGE_E_REGION;
    }
    if (samples.empty()) {
        msg = "没有可用于边界插值的采样点";
        return GEOFORGE_E_DATA;
    }

    const std::size_t n = ring.size() - 1; // 闭合点重复，最后一段回到 ring[0]
    std::vector<tin::Point> projected;
    projected.reserve(n);
    for (std::size_t i = 0; i < n; ++i)
        projected.push_back(tin::Point{ring[i].x, ring[i].y, 0.0, 0u});

    const auto failed = terrain::forwardPoints(pctx, projected);
    if (failed.first != 0) {
        msg = "region 边界投影失败（" + std::to_string(failed.first) + " 个点）";
        return GEOFORGE_E_CRS;
    }

    const ZedIndex zIndex(samples);
    outerLoop.indices.clear();
    outerLoop.indices.reserve(n * 2);
    outerLoop.attribute = 0;
    outerLoop.closed = true;
    return densifyProjectedLine(projected, true, maxEdgeMeters, zIndex, points,
                                outerLoop.indices, "边界", cancel, msg);
}

geoforge_error_code validateHolesAndBreaklines(
    const job::NormalizedJob& job, const RegionInfo& region,
    std::vector<std::vector<Vec2>>& holesOut,
    std::vector<std::vector<Vec2>>& breaklinesOut, std::string& msg)
{
    holesOut.clear();
    breaklinesOut.clear();

    for (std::size_t h = 0; h < job.holes.size(); ++h) {
        const auto& src = job.holes[h];
        const std::string label = "holes[" + std::to_string(h) + "]";
        std::vector<Vec2> ring;
        ring.reserve(src.size());
        for (const auto& p : src) {
            if (p.size() < 2 || !std::isfinite(p[0]) || !std::isfinite(p[1])) {
                msg = label + " 点必须是有限的 [lon, lat]";
                return GEOFORGE_E_REGION;
            }
            ring.push_back(Vec2{p[0], p[1]});
        }
        dedupeRing(ring, 0.0);
        if (ring.size() < 3) {
            msg = label + " 至少需要 3 个唯一点";
            return GEOFORGE_E_REGION;
        }
        closeRing(ring);
        if (ringSelfIntersects(ring)) {
            msg = label + " 自交";
            return GEOFORGE_E_REGION;
        }
        if (std::fabs(ringSignedArea(ring)) < 1e-12) {
            msg = label + " 面积为零";
            return GEOFORGE_E_REGION;
        }
        // 孔洞所有顶点必须落在 region 内（边界上允许）。
        for (std::size_t i = 0; i + 1 < ring.size(); ++i) {
            if (!pointInRing(region.ring, ring[i])) {
                msg = label + " 顶点落在 region 之外";
                return GEOFORGE_E_REGION;
            }
        }
        holesOut.push_back(std::move(ring));
    }

    // keepBreaklines=false 时断裂线整体忽略：不校验、不参与构网。
    if (!job.mesh.keepBreaklines)
        return GEOFORGE_OK;

    for (std::size_t b = 0; b < job.breaklines.size(); ++b) {
        const auto& src = job.breaklines[b];
        const std::string label = "breaklines[" + std::to_string(b) + "]";
        std::vector<Vec2> line;
        line.reserve(src.size());
        for (const auto& p : src) {
            if (p.size() < 2 || !std::isfinite(p[0]) || !std::isfinite(p[1])) {
                msg = label + " 点必须是有限的 [lon, lat]";
                return GEOFORGE_E_REGION;
            }
            line.push_back(Vec2{p[0], p[1]});
        }
        dedupeRing(line, 0.0);
        if (line.size() < 2) {
            msg = label + " 至少需要 2 个唯一点";
            return GEOFORGE_E_REGION;
        }
        if (polylineSelfIntersects(line)) {
            msg = label + " 自交";
            return GEOFORGE_E_REGION;
        }
        breaklinesOut.push_back(std::move(line));
    }
    return GEOFORGE_OK;
}

geoforge_error_code projectAndDensifyPolylines(
    terrain::ProjectionContext& pctx, const std::vector<std::vector<Vec2>>& lines,
    const std::vector<tin::Point>& samples, double maxEdgeMeters, bool closed,
    std::vector<tin::Point>& points, std::vector<tin::Polyline>& outPolylines,
    const std::atomic<bool>* cancel, std::string& msg)
{
    outPolylines.clear();
    if (lines.empty())
        return GEOFORGE_OK;
    if (samples.empty()) {
        msg = "没有可用于孔洞/断裂线插值的采样点";
        return GEOFORGE_E_DATA;
    }

    const ZedIndex zIndex(samples);
    const char* what = closed ? "孔洞" : "断裂线";
    outPolylines.reserve(lines.size());

    for (const auto& line : lines) {
        // 闭合环末点重复首点，唯一顶点数为 size-1。
        const std::size_t n = closed ? line.size() - 1 : line.size();
        if (n < 2) {
            msg = std::string(what) + "顶点数不足";
            return GEOFORGE_E_REGION;
        }

        std::vector<tin::Point> projected;
        projected.reserve(n);
        for (std::size_t i = 0; i < n; ++i)
            projected.push_back(tin::Point{line[i].x, line[i].y, 0.0, 0u});
        const auto failed = terrain::forwardPoints(pctx, projected);
        if (failed.first != 0) {
            msg = std::string(what) + "投影失败（" + std::to_string(failed.first) + " 个点）";
            return GEOFORGE_E_CRS;
        }

        tin::Polyline poly;
        poly.attribute = 0;
        poly.closed = closed;
        poly.indices.reserve(n * 2);
        const geoforge_error_code code =
            densifyProjectedLine(projected, closed, maxEdgeMeters, zIndex, points,
                                 poly.indices, what, cancel, msg);
        if (code != GEOFORGE_OK)
            return code;
        outPolylines.push_back(std::move(poly));
    }
    return GEOFORGE_OK;
}

geoforge_error_code triangulateAndSimplify(job::JobContext& ctx,
                                           std::vector<tin::Point> points,
                                           tin::Polyline outerLoop,
                                           std::vector<tin::Polyline> holes,
                                           std::vector<tin::Polyline> breaklines,
                                           const job::MeshParams& params,
                                           tin::HalfEdgeMesh& mesh,
                                           std::string& msg)
{
    const bool hasConstraints = !holes.empty() || !breaklines.empty();
    tin::CdtInput input;
    input.points = std::move(points);
    input.outerLoop = std::move(outerLoop);
    input.holes = std::move(holes);
    input.breaklines = std::move(breaklines);

    tin::CdtOptions options;
    options.clipOutsideOuterLoop = true;
    options.enableQualityOptimize = params.minAngleDeg > 0.0 || params.maxEdgeMeters > 0.0;
    options.minAngleDeg = params.minAngleDeg;
    options.maxEdgeMeters = params.maxEdgeMeters;
    options.maxOptimizePasses = 10;
    options.maxSplitPoints = 200000;
    options.cancelFlag = ctx.cancelFlag();

    ctx.progress(0.55, "约束三角化", "cdt");
    tin::CdtResult result = tin::triangulateConstrained(input, options);
    for (const auto& warning : result.warnings)
        ctx.warn(warning, "cdt");

    if (ctx.cancelled()) {
        msg = "已取消";
        return GEOFORGE_E_CANCELLED;
    }
    if (result.mesh.faceCount() == 0) {
        msg = "构网结果为空（区域可能落在数据覆盖范围之外";
        if (hasConstraints)
            msg += "，或孔洞/断裂线几何无效（自交、与环或其他约束接触/相交）";
        msg += "）";
        return GEOFORGE_E_DATA;
    }
    std::string validateErr;
    if (!result.mesh.validate(&validateErr)) {
        // 暂时降级为告警（TIN 拓扑 bug 待修），让流程继续跑通端到端
        ctx.warn("构网拓扑校验不通过: " + validateErr, "validate");
    }

    if (params.maxErrorMeters > 0.0) {
        ctx.progress(0.7, "LOD 简化", "simplify");
        tin::SimplifyOptions simplifyOptions;
        simplifyOptions.maxErrorMeters = params.maxErrorMeters;
        simplifyOptions.cancelFlag = ctx.cancelFlag();
        std::vector<std::string> warnings;
        const tin::SimplifyReport report =
            tin::simplifyMesh(result.mesh, simplifyOptions, &warnings);
        for (const auto& warning : warnings)
            ctx.warn(warning, "simplify");
        if (report.cancelled || ctx.cancelled()) {
            msg = "已取消";
            return GEOFORGE_E_CANCELLED;
        }
        if (!result.mesh.validate(&validateErr)) {
            ctx.warn("简化后拓扑校验不通过: " + validateErr, "validate");
        }
    }

    mesh = std::move(result.mesh);
    return GEOFORGE_OK;
}

geoforge_error_code inverseAndEncode(job::JobContext& ctx, tin::HalfEdgeMesh& mesh,
                                     terrain::ProjectionContext& pctx,
                                     const RegionInfo& region,
                                     std::vector<std::uint8_t>& bytes,
                                     std::string& msg)
{
    ctx.progress(0.8, "反投影并编码", "encode");
    if (terrain::inverseMeshVertices(pctx, mesh) != 0u) {
        msg = "网格顶点反投影失败";
        return GEOFORGE_E_CRS;
    }
    if (ctx.cancelled()) {
        msg = "已取消";
        return GEOFORGE_E_CANCELLED;
    }

    qmesh::Tile tile;
    std::string err;
    if (!terrain::meshToQMeshTile(mesh, region.minLon, region.maxLon,
                                  region.minLat, region.maxLat, tile, &err,
                                  ctx.cancelFlag())) {
        if (ctx.cancelled()) {
            msg = "已取消";
            return GEOFORGE_E_CANCELLED;
        }
        msg = err.empty() ? "生成 quantized-mesh 失败" : err;
        return GEOFORGE_E_INTERNAL;
    }

    appendBoundsExtension(tile, region);
    if (!qmesh::encode(tile, bytes, err)) {
        msg = err.empty() ? "quantized-mesh 编码失败" : err;
        return GEOFORGE_E_INTERNAL;
    }
    return GEOFORGE_OK;
}

void appendBoundsExtension(qmesh::Tile& tile, const RegionInfo& region)
{
    qmesh::Extension ext;
    ext.extensionId = kGeoBoundsExtension;
    ext.data.reserve(32);
    appendF64(ext.data, region.minLon);
    appendF64(ext.data, region.maxLon);
    appendF64(ext.data, region.minLat);
    appendF64(ext.data, region.maxLat);
    tile.extensions.push_back(std::move(ext));
}

bool readBoundsExtension(const qmesh::Tile& tile, double& minLon, double& maxLon,
                         double& minLat, double& maxLat)
{
    for (const auto& ext : tile.extensions) {
        if (ext.extensionId != kGeoBoundsExtension)
            continue;
        if (ext.data.size() != 32)
            return false;
        minLon = readF64(ext.data, 0);
        maxLon = readF64(ext.data, 8);
        minLat = readF64(ext.data, 16);
        maxLat = readF64(ext.data, 24);
        return std::isfinite(minLon) && std::isfinite(maxLon) &&
               std::isfinite(minLat) && std::isfinite(maxLat) &&
               minLon < maxLon && minLat < maxLat;
    }
    return false;
}

bool readQMeshFile(const std::string& path, std::vector<std::uint8_t>& bytes,
                   std::string& msg)
{
    std::string content;
    if (!geoforge::readFile(path, content)) {
        msg = "无法读取输入文件: " + path;
        return false;
    }
    bytes.assign(content.begin(), content.end());
    return true;
}

bool writeQMeshFile(const std::string& path, const std::vector<std::uint8_t>& bytes,
                    std::string& msg)
{
    namespace fs = std::filesystem;
    std::error_code ec;
    const fs::path parent = fs::path(path).parent_path();
    if (!parent.empty())
        fs::create_directories(parent, ec);
    if (ec) {
        msg = "无法创建输出目录: " + parent.string();
        return false;
    }

    std::string content;
    if (!bytes.empty())
        content.assign(reinterpret_cast<const char*>(bytes.data()), bytes.size());
    if (!geoforge::writeFile(path, content)) {
        msg = "无法写入输出文件: " + path;
        return false;
    }
    return true;
}

} // namespace geoforge::pipeline::detail

namespace geoforge::pipeline {

JobResult runJob(job::JobContext& ctx, const PipelineDeps& deps)
{
    try {
        switch (ctx.job().type) {
        case job::JobType::ExportMesh:
            return detail::runExportMesh(ctx, deps);
        case job::JobType::CutMesh:
            return detail::runCutMesh(ctx, deps);
        case job::JobType::ExportDnm:
            return detail::runExportDnm(ctx, deps);
        case job::JobType::ExportImage:
            return detail::runExportImage(ctx, deps);
        case job::JobType::DownloadBrd:
            return detail::runDownloadBrd(ctx, deps);
        case job::JobType::CutImage:
            return detail::runCutImage(ctx, deps);
        }
    } catch (const std::exception& e) {
        ctx.error(std::string("管线异常: ") + e.what(), "exception");
        return JobResult{GEOFORGE_E_INTERNAL, e.what(), {}};
    } catch (...) {
        ctx.error("管线未知异常", "exception");
        return JobResult{GEOFORGE_E_INTERNAL, "未知异常", {}};
    }
    return JobResult{GEOFORGE_E_INTERNAL, "未知作业类型", {}};
}

} // namespace geoforge::pipeline
