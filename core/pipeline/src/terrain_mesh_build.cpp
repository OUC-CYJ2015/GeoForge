// 共享地形构网流程：瓦片下载 → 采样 → 投影 → 约束三角化 → LOD。
// ExportMesh 与 ExportDnm 都基于同一份投影坐标网格，仅最终编码不同。
#include "pipeline_internal.h"

#include "geoforge/core/thread_pool.h"
#include "geoforge/qmesh/codec.h"
#include "geoforge/terrain/terrain_sampler.h"
#include "tile/tile_math.h"

#include <cmath>
#include <filesystem>
#include <tuple>
#include <unordered_set>

namespace geoforge::pipeline::detail {

namespace {

std::unique_ptr<terrain::ITileFetcher> makeFetcher(job::JobContext& ctx,
                                                    const PipelineDeps& deps)
{
    if (deps.makeTerrainFetcher)
        return deps.makeTerrainFetcher(ctx.job(), ctx.config());

    std::string cacheDir = ctx.config().cacheDir;
    if (cacheDir.empty())
        cacheDir = (std::filesystem::path(ctx.tempDir()) / "tiles").string();
    return terrain::makeHttpTileFetcher(deps.cesiumAssetId, cacheDir,
                                        deps.terrainVersion, ctx.job().retry,
                                        ctx.config().terraServiceToken);
}

} // namespace

geoforge_error_code buildTerrainMesh(job::JobContext& ctx, const PipelineDeps& deps,
                                     terrain::ProjectionContext& projection,
                                     RegionInfo& region,
                                     tin::HalfEdgeMesh& mesh,
                                     std::string& msg)
{
    const job::NormalizedJob& job = ctx.job();

    // ---- validate ----
    ctx.progress(0.02, "校验作业参数", "validate");
    if (job.demLevel < 1 || job.demLevel > 23) {
        msg = "demLevel 必须在 1..23";
        return GEOFORGE_E_JOB_SCHEMA;
    }
    if (job.threads < 1 || job.threads > 64) {
        msg = "threads 必须在 1..64";
        return GEOFORGE_E_ARGUMENT;
    }
    if (!job.terrainSource.empty() && job.terrainSource != "CesiumIon") {
        msg = "暂不支持地形数据源: " + job.terrainSource;
        return GEOFORGE_E_PROVIDER;
    }

    if (validateRegion(job, region, msg) != GEOFORGE_OK)
        return GEOFORGE_E_REGION;

    // 孔洞/断裂线（WGS84）校验：断裂线仅在 keepBreaklines 时参与构网。
    std::vector<std::vector<Vec2>> holeRings;
    std::vector<std::vector<Vec2>> breaklineLines;
    const geoforge_error_code constraintCode =
        validateHolesAndBreaklines(job, region, holeRings, breaklineLines, msg);
    if (constraintCode != GEOFORGE_OK)
        return constraintCode;

    // ---- enumerate ----
    ctx.progress(0.05, "枚举地形瓦片", "enumerate");
    std::vector<TileCoord> tiles;
    const geoforge_error_code enumCode =
        enumerateTiles(region, job.demLevel, tiles, msg);
    if (enumCode != GEOFORGE_OK)
        return enumCode;
    if (tiles.empty()) {
        msg = "region 未覆盖任何瓦片";
        return GEOFORGE_E_REGION;
    }

    auto fetcher = makeFetcher(ctx, deps);
    if (!fetcher) {
        msg = "无法创建地形下载器";
        return GEOFORGE_E_PROVIDER;
    }

    // ---- fetch ----
    ctx.progress(0.10, "下载地形瓦片", "fetch");
    std::vector<std::tuple<std::uint32_t, std::uint32_t, std::uint32_t>> requests;
    requests.reserve(tiles.size());
    for (const auto& tile : tiles)
        requests.emplace_back(tile.level, tile.x, tile.y);

    core::ThreadPool pool(static_cast<std::size_t>(job.threads));
    std::vector<terrain::TileResult> fetched =
        fetcher->fetchBatch(pool, requests, ctx.cancelFlag());
    if (ctx.cancelled()) {
        msg = "已取消";
        return GEOFORGE_E_CANCELLED;
    }
    if (fetched.size() != requests.size()) {
        msg = "地形瓦片下载结果不完整";
        return GEOFORGE_E_TILE;
    }

    // ---- 祖先瓦片：仅写入缓存供 Cesium 使用，不参与采样 ----
    // Cesium 的 TileAvailability 只在 level 0 创建根节点，缓存缺少祖先时高层瓦片不会被请求。
    {
        std::vector<std::tuple<std::uint32_t, std::uint32_t, std::uint32_t>> ancestors;
        const double cLon = (region.minLon + region.maxLon) * 0.5;
        const double cLat = (region.minLat + region.maxLat) * 0.5;
        for (std::uint32_t lv = 0; lv < job.demLevel; ++lv) {
            const std::uint32_t nX = 1u << (lv + 1u);
            const std::uint32_t nY = 1u << lv;
            std::uint32_t ax = lngToTileX0(cLon, static_cast<int>(lv));
            std::uint32_t ay = latToTileY0(cLat, static_cast<int>(lv));
            if (ax >= nX) ax = nX - 1u;
            if (ay >= nY) ay = nY - 1u;
            ancestors.emplace_back(lv, ax, ay);
        }
        if (!ancestors.empty())
            fetcher->fetchBatch(pool, ancestors, ctx.cancelFlag());
    }

    // ---- decode / sample ----
    ctx.progress(0.15, "解码并采样瓦片", "decode/sample");
    std::vector<tin::Point> samples;
    std::unordered_set<std::uint64_t> seen;
    for (std::size_t i = 0; i < fetched.size(); ++i) {
        if (ctx.cancelled()) {
            msg = "已取消";
            return GEOFORGE_E_CANCELLED;
        }

        const terrain::TileResult& result = fetched[i];
        if (!result.data) {
            msg = "瓦片下载失败: level=" + std::to_string(result.level) +
                  " x=" + std::to_string(result.x) + " y=" + std::to_string(result.y);
            return GEOFORGE_E_TILE;
        }

        qmesh::Tile tile;
        std::string err;
        if (!qmesh::decode(*result.data, tile, err)) {
            msg = "瓦片解码失败: " + err;
            return GEOFORGE_E_TILE;
        }

        terrain::TileBounds bounds;
        if (!tileBounds(result.level, result.x, result.y, tile, bounds, err)) {
            msg = "瓦片范围无效: " + err;
            return GEOFORGE_E_TILE;
        }

        terrain::SamplerOptions samplerOptions;
        samplerOptions.err = &err;
        const std::vector<tin::Point> points =
            terrain::sampleTileVertices(tile, bounds, samplerOptions);
        if (!err.empty()) {
            msg = "瓦片采样失败: " + err;
            return GEOFORGE_E_TILE;
        }

        for (const auto& p : points) {
            if (seen.insert(lonLatKey(p.x, p.y)).second)
                samples.push_back(p);
        }
        if (samples.size() > kMaxPoints) {
            msg = "采样点数超过上限 " + std::to_string(kMaxPoints) +
                  "，请缩小区域或降低 demLevel";
            return GEOFORGE_E_ARGUMENT;
        }

        const double ratio = static_cast<double>(i + 1) / static_cast<double>(fetched.size());
        ctx.progress(0.15 + 0.30 * ratio, "解码并采样瓦片", "decode/sample");
    }
    if (samples.empty()) {
        msg = "瓦片未产生任何采样点";
        return GEOFORGE_E_DATA;
    }

    // ---- project ----
    ctx.progress(0.47, "投影采样点", "project");
    if (!projection.init(job.crs, job.centralMeridian, job.region, ctx.config().projDbPath)) {
        msg = "投影初始化失败（检查 crs / centralMeridian / GEOFORGE_PROJ_DB）";
        return GEOFORGE_E_CRS;
    }

    const auto failed = terrain::forwardPoints(projection, samples);
    if (failed.first != 0) {
        msg = "采样点投影失败（" + std::to_string(failed.first) + " 个点）";
        return GEOFORGE_E_CRS;
    }

    tin::Polyline outerLoop;
    const geoforge_error_code boundaryCode = projectAndDensifyBoundary(
        projection, region.ring, samples, job.mesh.maxEdgeMeters, samples, outerLoop,
        ctx.cancelFlag(), msg);
    if (boundaryCode != GEOFORGE_OK)
        return boundaryCode;

    // ---- project holes / breaklines ----
    std::vector<tin::Polyline> holes;
    std::vector<tin::Polyline> breaklines;
    if (!holeRings.empty()) {
        ctx.progress(0.51, "投影并加密孔洞环", "project/holes");
        const geoforge_error_code code = projectAndDensifyPolylines(
            projection, holeRings, samples, job.mesh.maxEdgeMeters, true, samples,
            holes, ctx.cancelFlag(), msg);
        if (code != GEOFORGE_OK)
            return code;
    }
    if (job.mesh.keepBreaklines && !breaklineLines.empty()) {
        ctx.progress(0.53, "投影并加密断裂线", "project/breaklines");
        const geoforge_error_code code = projectAndDensifyPolylines(
            projection, breaklineLines, samples, job.mesh.maxEdgeMeters, false, samples,
            breaklines, ctx.cancelFlag(), msg);
        if (code != GEOFORGE_OK)
            return code;
    }

    // ---- cdt / simplify ----
    return triangulateAndSimplify(ctx, std::move(samples), std::move(outerLoop),
                                  std::move(holes), std::move(breaklines),
                                  job.mesh, mesh, msg);
}

} // namespace geoforge::pipeline::detail
