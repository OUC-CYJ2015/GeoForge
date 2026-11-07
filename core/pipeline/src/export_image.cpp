// ExportImage：下载影像瓦片 → 镶嵌 → 重投影/裁剪 → GeoTIFF/JPEG。
#include "pipeline_internal.h"

#include "geoforge/core/thread_pool.h"
#include "geoforge/imagery/raster.h"
#include "geoforge/imagery/tile_fetcher.h"

#include "tile/tile_math.h"

#include <algorithm>
#include <cmath>
#include <filesystem>
#include <string>
#include <tuple>
#include <vector>

namespace geoforge::pipeline::detail {

namespace {

constexpr double kMercatorMaxLat = 85.05112878;

JobResult fail(job::JobContext& ctx, geoforge_error_code code,
               const std::string& message, const char* phase)
{
    ctx.error(message, phase);
    return JobResult{code, message, {}};
}

std::string lowerCase(std::string value)
{
    std::transform(value.begin(), value.end(), value.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return value;
}

bool isJpegPath(const std::string& path)
{
    std::string ext = std::filesystem::path(path).extension().string();
    std::transform(ext.begin(), ext.end(), ext.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return ext == ".jpg" || ext == ".jpeg" || ext == ".jpe";
}

} // namespace

JobResult runExportImage(job::JobContext& ctx, const PipelineDeps& deps)
{
    const job::NormalizedJob& job = ctx.job();

    ctx.progress(0.02, "校验作业参数", "validate");
    if (job.output.empty())
        return fail(ctx, GEOFORGE_E_JOB_SCHEMA, "ExportImage 缺少 output", "validate");
    if (job.imageLevel < 1 || job.imageLevel > 22)
        return fail(ctx, GEOFORGE_E_JOB_SCHEMA, "imageLevel 必须在 1..22", "validate");
    if (job.threads < 1 || job.threads > 64)
        return fail(ctx, GEOFORGE_E_ARGUMENT, "threads 必须在 1..64", "validate");

    const std::string mapSource = job.mapSource.empty() ? "Tianditu" : job.mapSource;
    if (!imagery::isSupportedMapSource(mapSource))
        return fail(ctx, GEOFORGE_E_PROVIDER,
                    "不支持的影像源: " + mapSource, "validate");
    if (lowerCase(mapSource) == "tianditu" && ctx.config().terraServiceToken.empty())
        return fail(ctx, GEOFORGE_E_PROVIDER,
                    "天地图影像源需要在配置中提供令牌", "validate");

    RegionInfo region;
    std::string message;
    if (validateRegion(job, region, message) != GEOFORGE_OK)
        return fail(ctx, GEOFORGE_E_REGION, message, "validate");

    // ---- enumerate（Web Mercator） ----
    ctx.progress(0.10, "枚举影像瓦片", "enumerate");
    const int zoom = static_cast<int>(job.imageLevel);
    const std::uint32_t tileCountPerAxis = 1u << static_cast<unsigned int>(zoom);
    const double clampedMinLat = std::max(region.minLat, -kMercatorMaxLat);
    const double clampedMaxLat = std::min(region.maxLat, kMercatorMaxLat);

    std::uint32_t x0 = lngToTileX(region.minLon, zoom);
    std::uint32_t x1 = lngToTileX(region.maxLon, zoom);
    std::uint32_t y0 = latToTileY(clampedMaxLat, zoom);
    std::uint32_t y1 = latToTileY(clampedMinLat, zoom);
    x0 = std::min(x0, tileCountPerAxis - 1u);
    x1 = std::min(x1, tileCountPerAxis - 1u);
    y0 = std::min(y0, tileCountPerAxis - 1u);
    y1 = std::min(y1, tileCountPerAxis - 1u);

    if (x1 > x0 && tileXToLng(x1, zoom) >= region.maxLon - 1e-12)
        --x1;
    if (y1 > y0 && tileYToLat(y1, zoom) <= clampedMinLat + 1e-12)
        --y1;
    if (x1 < x0 || y1 < y0)
        return fail(ctx, GEOFORGE_E_REGION, "无法为 region 计算影像瓦片范围", "enumerate");

    const std::uint64_t count = static_cast<std::uint64_t>(x1 - x0 + 1u) *
                                static_cast<std::uint64_t>(y1 - y0 + 1u);
    if (count > kMaxTiles)
        return fail(ctx, GEOFORGE_E_ARGUMENT,
                    "所需影像瓦片数 " + std::to_string(count) + " 超过上限 " +
                        std::to_string(kMaxTiles) + "，请缩小区域或降低 imageLevel",
                    "enumerate");

    std::vector<std::tuple<std::uint32_t, std::uint32_t, std::uint32_t>> requests;
    requests.reserve(static_cast<std::size_t>(count));
    for (std::uint32_t x = x0; x <= x1; ++x) {
        for (std::uint32_t y = y0; y <= y1; ++y)
            requests.emplace_back(static_cast<std::uint32_t>(zoom), x, y);
    }

    // ---- fetch ----
    ctx.progress(0.15, "下载影像瓦片", "fetch");
    std::unique_ptr<imagery::IImageryTileFetcher> fetcher;
    if (deps.makeImageryFetcher) {
        fetcher = deps.makeImageryFetcher(job, ctx.config());
    } else {
        std::string cacheDir;
        if (job.useCache) {
            cacheDir = ctx.config().cacheDir;
            if (cacheDir.empty())
                cacheDir = (std::filesystem::path(ctx.tempDir()) / "imagery").string();
        }
        fetcher = imagery::makeHttpImageryFetcher(mapSource, cacheDir,
                                                  ctx.config().terraServiceToken,
                                                  job.retry);
    }
    if (!fetcher)
        return fail(ctx, GEOFORGE_E_PROVIDER, "无法创建影像下载器", "fetch");

    core::ThreadPool pool(static_cast<std::size_t>(job.threads));
    std::vector<imagery::ImageryTileResult> tiles =
        fetcher->fetchBatch(pool, requests, ctx.cancelFlag());
    if (ctx.cancelled())
        return fail(ctx, GEOFORGE_E_CANCELLED, "已取消", "fetch");
    if (tiles.size() != requests.size())
        return fail(ctx, GEOFORGE_E_TILE, "影像瓦片下载结果不完整", "fetch");
    for (const auto& tile : tiles) {
        if (!tile.data)
            return fail(ctx, GEOFORGE_E_TILE,
                        "影像瓦片下载失败: level=" + std::to_string(tile.level) +
                            " x=" + std::to_string(tile.x) + " y=" + std::to_string(tile.y),
                        "fetch");
    }

    // ---- stitch ----
    ctx.progress(0.55, "拼接影像瓦片", "stitch");
    imagery::GeoRaster mosaic;
    if (!imagery::stitchTiles(tiles, static_cast<std::uint32_t>(zoom), mosaic, message))
        return fail(ctx, GEOFORGE_E_DATA, message, "stitch");
    if (ctx.cancelled())
        return fail(ctx, GEOFORGE_E_CANCELLED, "已取消", "stitch");

    // ---- warp / clip / write ----
    ctx.progress(0.80, "重投影并裁剪", "clip");
    imagery::ClipRequest request;
    request.minLon = region.minLon;
    request.minLat = region.minLat;
    request.maxLon = region.maxLon;
    request.maxLat = region.maxLat;
    request.ring = region.ring;
    request.jpeg = isJpegPath(job.output);
    request.cutline = !request.jpeg;

    const std::string outputPath = resolvePath(ctx.config(), job.output);
    if (!imagery::warpMosaicToRegion(mosaic, request, outputPath, message))
        return fail(ctx, GEOFORGE_E_DATA, message, "clip");

    ctx.progress(1.0, "导出完成", "write");
    return JobResult{GEOFORGE_OK, "ExportImage 完成", {job.output}};
}

} // namespace geoforge::pipeline::detail
