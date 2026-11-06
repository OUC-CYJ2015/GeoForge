// ExportDnm：共享地形构网流程 → DNM v1 网格写出。
#include "pipeline_internal.h"

#include "geoforge/dnm/dnm.h"

#include "projection/crs_type.h"

#include <optional>

namespace geoforge::pipeline::detail {

namespace {

JobResult fail(job::JobContext& ctx, geoforge_error_code code,
               const std::string& message, const char* phase)
{
    ctx.error(message, phase);
    return JobResult{code, message, {}};
}

} // namespace

JobResult runExportDnm(job::JobContext& ctx, const PipelineDeps& deps)
{
    const job::NormalizedJob& job = ctx.job();

    ctx.progress(0.02, "校验作业参数", "validate");
    if (job.output.empty())
        return fail(ctx, GEOFORGE_E_JOB_SCHEMA, "ExportDnm 缺少 output", "validate");
    if (job.crs.empty())
        return fail(ctx, GEOFORGE_E_JOB_SCHEMA, "ExportDnm 缺少 crs", "validate");
    if (job.imageLevel < 1 || job.imageLevel > 22)
        return fail(ctx, GEOFORGE_E_JOB_SCHEMA, "imageLevel 必须在 1..22", "validate");

    const std::optional<CrsType> crs = crsFromString(job.crs);
    if (!crs)
        return fail(ctx, GEOFORGE_E_CRS, "未知坐标系: " + job.crs, "validate");

    RegionInfo region;
    terrain::ProjectionContext projection;
    tin::HalfEdgeMesh mesh;
    std::string message;
    const geoforge_error_code buildCode =
        buildTerrainMesh(ctx, deps, projection, region, mesh, message);
    if (buildCode != GEOFORGE_OK)
        return fail(ctx, buildCode, message, "build");

    if (ctx.cancelled())
        return fail(ctx, GEOFORGE_E_CANCELLED, "已取消", "encode");

    // ---- mesh → DNM ----
    ctx.progress(0.80, "生成 DNM 网格", "encode");
    dnm::DnmMesh out;
    out.crsId = static_cast<std::uint32_t>(*crs);
    out.centralMeridian =
        job.centralMeridian != 0.0 ? job.centralMeridian : job.regionCenterLon();
    out.minLon = region.minLon;
    out.maxLon = region.maxLon;
    out.minLat = region.minLat;
    out.maxLat = region.maxLat;

    const auto& verts = mesh.vertices();
    std::vector<std::uint32_t> forward(verts.size(), tin::kInvalidIndex);
    for (std::size_t i = 0; i < verts.size(); ++i) {
        const auto v = static_cast<std::uint32_t>(i);
        if (!mesh.isAliveVertex(v))
            continue;
        forward[i] = static_cast<std::uint32_t>(out.vertices.size());
        out.vertices.push_back(dnm::DnmVertex{
            verts[i].x, verts[i].y, static_cast<float>(verts[i].z)});
    }

    for (std::uint32_t face : mesh.aliveFaces()) {
        const std::vector<std::uint32_t> fv = mesh.faceVertices(face);
        if (fv.size() != 3)
            continue;
        bool valid = true;
        for (std::uint32_t v : fv)
            valid = valid && v < forward.size() && forward[v] != tin::kInvalidIndex;
        if (!valid) {
            message = "网格包含无效顶点索引";
            return fail(ctx, GEOFORGE_E_INTERNAL, message, "encode");
        }
        out.indices.push_back(forward[fv[0]]);
        out.indices.push_back(forward[fv[1]]);
        out.indices.push_back(forward[fv[2]]);
    }

    if (out.vertices.empty() || out.indices.empty())
        return fail(ctx, GEOFORGE_E_DATA, "构网结果为空", "encode");

    // ---- write ----
    ctx.progress(0.95, "写出产物", "write");
    const std::string outputPath = resolvePath(ctx.config(), job.output);
    dnm::DnmV1Writer writer;
    std::string err;
    if (!writer.write(out, outputPath, err))
        return fail(ctx, GEOFORGE_E_IO, err, "write");

    ctx.progress(1.0, "导出完成", "write");
    return JobResult{GEOFORGE_OK, "ExportDnm 完成", {job.output}};
}

} // namespace geoforge::pipeline::detail
