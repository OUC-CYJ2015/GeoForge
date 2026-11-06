// CutImage：把已有影像重投影并按区域裁剪后写出。
#include "pipeline_internal.h"

#include "geoforge/imagery/raster.h"

#include <algorithm>
#include <filesystem>
#include <string>

namespace geoforge::pipeline::detail {

namespace {

JobResult fail(job::JobContext& ctx, geoforge_error_code code,
               const std::string& message, const char* phase)
{
    ctx.error(message, phase);
    return JobResult{code, message, {}};
}

bool isJpegPath(const std::string& path)
{
    std::string ext = std::filesystem::path(path).extension().string();
    std::transform(ext.begin(), ext.end(), ext.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return ext == ".jpg" || ext == ".jpeg" || ext == ".jpe";
}

} // namespace

JobResult runCutImage(job::JobContext& ctx, const PipelineDeps& deps)
{
    (void)deps;
    const job::NormalizedJob& job = ctx.job();

    ctx.progress(0.02, "校验作业参数", "validate");
    if (job.output.empty())
        return fail(ctx, GEOFORGE_E_JOB_SCHEMA, "CutImage 缺少 output", "validate");
    if (job.input.empty())
        return fail(ctx, GEOFORGE_E_JOB_SCHEMA, "CutImage 缺少 input", "validate");

    RegionInfo region;
    std::string message;
    if (validateRegion(job, region, message) != GEOFORGE_OK)
        return fail(ctx, GEOFORGE_E_REGION, message, "validate");

    const std::string inputPath = resolvePath(ctx.config(), job.input);
    std::error_code ec;
    if (!std::filesystem::exists(inputPath, ec))
        return fail(ctx, GEOFORGE_E_IO, "输入影像不存在: " + job.input, "validate");

    ctx.progress(0.20, "裁剪影像", "clip");
    imagery::ClipRequest request;
    request.minLon = region.minLon;
    request.minLat = region.minLat;
    request.maxLon = region.maxLon;
    request.maxLat = region.maxLat;
    request.ring = region.ring;
    request.jpeg = isJpegPath(job.output);
    request.cutline = !request.jpeg;

    if (ctx.cancelled())
        return fail(ctx, GEOFORGE_E_CANCELLED, "已取消", "clip");

    const std::string outputPath = resolvePath(ctx.config(), job.output);
    if (!imagery::warpFileToRegion(inputPath, request, outputPath, message))
        return fail(ctx, GEOFORGE_E_DATA, message, "clip");

    ctx.progress(1.0, "裁剪完成", "write");
    return JobResult{GEOFORGE_OK, "CutImage 完成", {job.output}};
}

} // namespace geoforge::pipeline::detail
