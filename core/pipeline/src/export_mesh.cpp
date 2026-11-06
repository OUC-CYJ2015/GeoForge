// ExportMesh：下载地形瓦片 → 采样 → 投影 → 约束三角化 → LOD → quantized-mesh。
#include "pipeline_internal.h"

#include "geoforge/core/thread_pool.h"
#include "geoforge/qmesh/codec.h"
#include "geoforge/terrain/terrain_sampler.h"

#include <cmath>
#include <filesystem>
#include <tuple>
#include <unordered_set>

namespace geoforge::pipeline::detail {

namespace {

JobResult fail(job::JobContext& ctx, geoforge_error_code code,
               const std::string& message, const char* phase)
{
    ctx.error(message, phase);
    return JobResult{code, message, {}};
}

std::unique_ptr<terrain::ITileFetcher> makeFetcher(job::JobContext& ctx,
                                                    const PipelineDeps& deps)
{
    if (deps.makeTerrainFetcher)
        return deps.makeTerrainFetcher(ctx.job(), ctx.config());

    std::string cacheDir = ctx.config().cacheDir;
    if (cacheDir.empty())
        cacheDir = (std::filesystem::path(ctx.tempDir()) / "tiles").string();
    return terrain::makeHttpTileFetcher(deps.cesiumAssetId, cacheDir, deps.terrainVersion);
}

} // namespace

JobResult runExportMesh(job::JobContext& ctx, const PipelineDeps& deps)
{
    const job::NormalizedJob& job = ctx.job();

    // ---- validate ----
    ctx.progress(0.02, "校验作业参数", "validate");
    if (job.output.empty())
        return fail(ctx, GEOFORGE_E_JOB_SCHEMA, "ExportMesh 缺少 output", "validate");
    if (job.demLevel < 1 || job.demLevel > 23)
        return fail(ctx, GEOFORGE_E_JOB_SCHEMA, "demLevel 必须在 1..23", "validate");
    if (job.threads < 1 || job.threads > 64)
        return fail(ctx, GEOFORGE_E_ARGUMENT, "threads 必须在 1..64", "validate");
    if (!job.terrainSource.empty() && job.terrainSource != "CesiumIon")
        return fail(ctx, GEOFORGE_E_PROVIDER,
                    "暂不支持地形数据源: " + job.terrainSource, "validate");

    RegionInfo region;
    std::string message;
    if (validateRegion(job, region, message) != GEOFORGE_OK)
        return fail(ctx, GEOFORGE_E_REGION, message, "validate");

    // ---- enumerate ----
    ctx.progress(0.05, "枚举地形瓦片", "enumerate");
    std::vector<TileCoord> tiles;
    const geoforge_error_code enumCode =
        enumerateTiles(region, job.demLevel, tiles, message);
    if (enumCode != GEOFORGE_OK)
        return fail(ctx, enumCode, message, "enumerate");
    if (tiles.empty())
        return fail(ctx, GEOFORGE_E_REGION, "region 未覆盖任何瓦片", "enumerate");

    auto fetcher = makeFetcher(ctx, deps);
    if (!fetcher)
        return fail(ctx, GEOFORGE_E_PROVIDER, "无法创建地形下载器", "fetch");

    // ---- fetch ----
    ctx.progress(0.10, "下载地形瓦片", "fetch");
    std::vector<std::tuple<std::uint32_t, std::uint32_t, std::uint32_t>> requests;
    requests.reserve(tiles.size());
    for (const auto& tile : tiles)
        requests.emplace_back(tile.level, tile.x, tile.y);

    core::ThreadPool pool(static_cast<std::size_t>(job.threads));
    std::vector<terrain::TileResult> fetched =
        fetcher->fetchBatch(pool, requests, ctx.cancelFlag());
    if (ctx.cancelled())
        return fail(ctx, GEOFORGE_E_CANCELLED, "已取消", "fetch");
    if (fetched.size() != requests.size())
        return fail(ctx, GEOFORGE_E_TILE, "地形瓦片下载结果不完整", "fetch");

    // ---- decode / sample ----
    ctx.progress(0.15, "解码并采样瓦片", "decode/sample");
    std::vector<tin::Point> samples;
    std::unordered_set<std::uint64_t> seen;
    for (std::size_t i = 0; i < fetched.size(); ++i) {
        if (ctx.cancelled())
            return fail(ctx, GEOFORGE_E_CANCELLED, "已取消", "decode/sample");

        const terrain::TileResult& result = fetched[i];
        if (!result.data)
            return fail(ctx, GEOFORGE_E_TILE,
                        "瓦片下载失败: level=" + std::to_string(result.level) +
                            " x=" + std::to_string(result.x) + " y=" + std::to_string(result.y),
                        "fetch");

        qmesh::Tile tile;
        std::string err;
        if (!qmesh::decode(*result.data, tile, err))
            return fail(ctx, GEOFORGE_E_TILE, "瓦片解码失败: " + err, "decode/sample");

        terrain::TileBounds bounds;
        if (!tileBounds(result.level, result.x, result.y, tile, bounds, err))
            return fail(ctx, GEOFORGE_E_TILE, "瓦片范围无效: " + err, "decode/sample");

        terrain::SamplerOptions samplerOptions;
        samplerOptions.err = &err;
        const std::vector<tin::Point> points =
            terrain::sampleTileVertices(tile, bounds, samplerOptions);
        if (!err.empty())
            return fail(ctx, GEOFORGE_E_TILE, "瓦片采样失败: " + err, "decode/sample");

        for (const auto& p : points) {
            if (seen.insert(lonLatKey(p.x, p.y)).second)
                samples.push_back(p);
        }
        if (samples.size() > kMaxPoints)
            return fail(ctx, GEOFORGE_E_ARGUMENT,
                        "采样点数超过上限 " + std::to_string(kMaxPoints) +
                            "，请缩小区域或降低 demLevel",
                        "decode/sample");

        const double ratio = static_cast<double>(i + 1) / static_cast<double>(fetched.size());
        ctx.progress(0.15 + 0.30 * ratio, "解码并采样瓦片", "decode/sample");
    }
    if (samples.empty())
        return fail(ctx, GEOFORGE_E_DATA, "瓦片未产生任何采样点", "decode/sample");

    // ---- project ----
    ctx.progress(0.47, "投影采样点", "project");
    terrain::ProjectionContext projection;
    if (!projection.init(job.crs, job.centralMeridian, job.region, ctx.config().projDbPath))
        return fail(ctx, GEOFORGE_E_CRS,
                    "投影初始化失败（检查 crs / centralMeridian / GEOFORGE_PROJ_DB）",
                    "project");

    const auto failed = terrain::forwardPoints(projection, samples);
    if (failed.first != 0)
        return fail(ctx, GEOFORGE_E_CRS,
                    "采样点投影失败（" + std::to_string(failed.first) + " 个点）", "project");

    tin::Polyline outerLoop;
    const geoforge_error_code boundaryCode = projectAndDensifyBoundary(
        projection, region.ring, samples, job.mesh.maxEdgeMeters, samples, outerLoop,
        ctx.cancelFlag(), message);
    if (boundaryCode != GEOFORGE_OK)
        return fail(ctx, boundaryCode, message, "project");

    // ---- cdt / simplify ----
    tin::HalfEdgeMesh mesh;
    const geoforge_error_code meshCode = triangulateAndSimplify(
        ctx, std::move(samples), std::move(outerLoop), job.mesh, mesh, message);
    if (meshCode != GEOFORGE_OK)
        return fail(ctx, meshCode, message, "cdt");

    // ---- encode / write ----
    std::vector<std::uint8_t> bytes;
    const geoforge_error_code encodeCode =
        inverseAndEncode(ctx, mesh, projection, region, bytes, message);
    if (encodeCode != GEOFORGE_OK)
        return fail(ctx, encodeCode, message, "encode");

    ctx.progress(0.95, "写出产物", "write");
    const std::string outputPath = resolvePath(ctx.config(), job.output);
    if (!writeQMeshFile(outputPath, bytes, message))
        return fail(ctx, GEOFORGE_E_IO, message, "write");

    ctx.progress(1.0, "导出完成", "write");
    return JobResult{GEOFORGE_OK, "ExportMesh 完成", {job.output}};
}

} // namespace geoforge::pipeline::detail
