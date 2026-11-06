// ExportMesh：共享构网流程 → quantized-mesh 编码 → 写文件。
#include "pipeline_internal.h"

#include "geoforge/qmesh/codec.h"

namespace geoforge::pipeline::detail {

namespace {

JobResult fail(job::JobContext& ctx, geoforge_error_code code,
               const std::string& message, const char* phase)
{
    ctx.error(message, phase);
    return JobResult{code, message, {}};
}

} // namespace

JobResult runExportMesh(job::JobContext& ctx, const PipelineDeps& deps)
{
    const job::NormalizedJob& job = ctx.job();

    ctx.progress(0.02, "校验作业参数", "validate");
    if (job.output.empty())
        return fail(ctx, GEOFORGE_E_JOB_SCHEMA, "ExportMesh 缺少 output", "validate");

    RegionInfo region;
    terrain::ProjectionContext projection;
    tin::HalfEdgeMesh mesh;
    std::string message;
    const geoforge_error_code buildCode =
        buildTerrainMesh(ctx, deps, projection, region, mesh, message);
    if (buildCode != GEOFORGE_OK)
        return fail(ctx, buildCode, message, "build");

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
