// CutMesh：读取 GeoForge .mesh（含 bounds 扩展）→ 反量化 → 投影 → 按新区域重新构网。
#include "pipeline_internal.h"

#include "geoforge/qmesh/codec.h"
#include "geoforge/terrain/terrain_sampler.h"

#include <cmath>
#include <unordered_set>

namespace geoforge::pipeline::detail {

namespace {

JobResult fail(job::JobContext& ctx, geoforge_error_code code,
               const std::string& message, const char* phase)
{
    ctx.error(message, phase);
    return JobResult{code, message, {}};
}

} // namespace

JobResult runCutMesh(job::JobContext& ctx, const PipelineDeps& deps)
{
    (void)deps;
    const job::NormalizedJob& job = ctx.job();

    // ---- validate ----
    ctx.progress(0.02, "校验作业参数", "validate");
    if (job.output.empty())
        return fail(ctx, GEOFORGE_E_JOB_SCHEMA, "CutMesh 缺少 output", "validate");
    if (job.input.empty())
        return fail(ctx, GEOFORGE_E_JOB_SCHEMA, "CutMesh 缺少 input", "validate");
    if (job.threads < 1 || job.threads > 64)
        return fail(ctx, GEOFORGE_E_ARGUMENT, "threads 必须在 1..64", "validate");

    RegionInfo region;
    std::string message;
    if (validateRegion(job, region, message) != GEOFORGE_OK)
        return fail(ctx, GEOFORGE_E_REGION, message, "validate");

    // ---- read ----
    ctx.progress(0.10, "读取输入网格", "read");
    const std::string inputPath = resolvePath(ctx.config(), job.input);
    std::vector<std::uint8_t> bytes;
    if (!readQMeshFile(inputPath, bytes, message))
        return fail(ctx, GEOFORGE_E_IO, message, "read");

    // ---- decode ----
    ctx.progress(0.25, "解码 quantized-mesh", "decode");
    qmesh::Tile inputTile;
    if (!qmesh::decode(bytes, inputTile, message))
        return fail(ctx, GEOFORGE_E_DATA, "输入网格解码失败: " + message, "decode");

    double minLon = 0.0, maxLon = 0.0, minLat = 0.0, maxLat = 0.0;
    if (!readBoundsExtension(inputTile, minLon, maxLon, minLat, maxLat))
        return fail(ctx, GEOFORGE_E_DATA,
                    "输入网格缺少 GeoForge bounds 扩展（0x47），无法反量化；请使用新版 ExportMesh 产物",
                    "decode");

    double minH = static_cast<double>(inputTile.header.minimumHeight);
    double maxH = static_cast<double>(inputTile.header.maximumHeight);
    if (!std::isfinite(minH) || !std::isfinite(maxH))
        return fail(ctx, GEOFORGE_E_DATA, "输入网格高度范围无效", "decode");
    if (maxH <= minH) {
        minH -= 1.0;
        maxH += 1.0;
    }

    terrain::TileBounds bounds;
    bounds.minLon = minLon;
    bounds.maxLon = maxLon;
    bounds.minLat = minLat;
    bounds.maxLat = maxLat;
    bounds.minH = minH;
    bounds.maxH = maxH;

    terrain::SamplerOptions samplerOptions;
    samplerOptions.err = &message;
    const std::vector<tin::Point> decoded =
        terrain::sampleTileVertices(inputTile, bounds, samplerOptions);
    if (!message.empty())
        return fail(ctx, GEOFORGE_E_DATA, "输入网格顶点反量化失败: " + message, "decode");

    std::vector<tin::Point> samples;
    std::unordered_set<std::uint64_t> seen;
    samples.reserve(decoded.size());
    for (const auto& p : decoded) {
        if (seen.insert(lonLatKey(p.x, p.y)).second)
            samples.push_back(p);
    }
    if (samples.empty())
        return fail(ctx, GEOFORGE_E_DATA, "输入网格没有有效顶点", "decode");
    if (samples.size() > kMaxPoints)
        return fail(ctx, GEOFORGE_E_ARGUMENT,
                    "采样点数超过上限 " + std::to_string(kMaxPoints), "decode");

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
    // CutMesh 不接收孔洞/断裂线（契约限定 ExportMesh / ExportDnm）。
    tin::HalfEdgeMesh mesh;
    const geoforge_error_code meshCode = triangulateAndSimplify(
        ctx, std::move(samples), std::move(outerLoop), {}, {}, job.mesh, mesh, message);
    if (meshCode != GEOFORGE_OK)
        return fail(ctx, meshCode, message, "cdt");

    // ---- encode / write ----
    std::vector<std::uint8_t> outputBytes;
    const geoforge_error_code encodeCode =
        inverseAndEncode(ctx, mesh, projection, region, outputBytes, message);
    if (encodeCode != GEOFORGE_OK)
        return fail(ctx, encodeCode, message, "encode");

    ctx.progress(0.95, "写出产物", "write");
    const std::string outputPath = resolvePath(ctx.config(), job.output);
    if (!writeQMeshFile(outputPath, outputBytes, message))
        return fail(ctx, GEOFORGE_E_IO, message, "write");

    ctx.progress(1.0, "裁切完成", "write");
    return JobResult{GEOFORGE_OK, "CutMesh 完成", {job.output}};
}

} // namespace geoforge::pipeline::detail
