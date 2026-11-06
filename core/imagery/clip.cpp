// 影像裁切：GDALWarp 重投影到 WGS84，按区域 bbox 输出，GeoTIFF 额外按 ring 裁边。
#include "geoforge/imagery/raster.h"

#include <cpl_conv.h>
#include <gdal_priv.h>
#include <gdal_utils.h>
#include <ogr_spatialref.h>

#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <sstream>
#include <string>
#include <vector>

namespace geoforge::imagery {

namespace {

constexpr const char* kWarpTemp = "/vsimem/gf_warp_out.tif";
constexpr const char* kCutlineTemp = "/vsimem/gf_cutline.geojson";

void ensureGdal()
{
    static std::once_flag once;
    std::call_once(once, [] { GDALAllRegister(); });
}

std::string lowerCase(std::string value)
{
    std::transform(value.begin(), value.end(), value.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return value;
}

std::string mercatorWkt()
{
    OGRSpatialReference srs;
    srs.importFromEPSG(3857);
    srs.SetAxisMappingStrategy(OAMS_TRADITIONAL_GIS_ORDER);
    char* wkt = nullptr;
    srs.exportToWkt(&wkt);
    std::string out = wkt ? wkt : std::string();
    CPLFree(wkt);
    return out;
}

bool writeCutline(const std::vector<Vec2>& ring, std::string& err)
{
    if (ring.size() < 4) {
        err = "裁切环点数不足";
        return false;
    }
    std::ostringstream oss;
    oss.precision(12);
    oss << "{\"type\":\"FeatureCollection\",\"features\":[{\"type\":\"Feature\","
           "\"properties\":{},\"geometry\":{\"type\":\"Polygon\",\"coordinates\":[[";
    for (std::size_t i = 0; i < ring.size(); ++i) {
        if (i != 0)
            oss << ',';
        oss << '[' << ring[i].x << ',' << ring[i].y << ']';
    }
    if (ring.front().x != ring.back().x || ring.front().y != ring.back().y)
        oss << ",[" << ring.front().x << ',' << ring.front().y << ']';
    oss << "]]}}]}";

    const std::string text = oss.str();
    VSILFILE* fp = VSIFOpenL(kCutlineTemp, "wb");
    if (fp == nullptr) {
        err = "无法创建裁切几何";
        return false;
    }
    VSIFWriteL(text.data(), 1, text.size(), fp);
    VSIFCloseL(fp);
    return true;
}

std::string lastGdalError()
{
    const char* msg = CPLGetLastErrorMsg();
    return (msg && *msg) ? std::string(msg) : std::string("GDAL 操作失败");
}

bool warpDataset(GDALDataset* src, const ClipRequest& request,
                 const std::string& outPath, std::string& err)
{
    if (src == nullptr) {
        err = "输入影像为空";
        return false;
    }
    if (!(request.minLon < request.maxLon) || !(request.minLat < request.maxLat)) {
        err = "裁剪范围无效";
        return false;
    }

    const bool jpeg = request.jpeg;
    const bool useCutline = request.cutline && !jpeg && request.ring.size() >= 4;
    const int bandCount = std::min(3, src->GetRasterCount());
    if (bandCount < 1) {
        err = "输入影像没有可用波段";
        return false;
    }

    if (useCutline && !writeCutline(request.ring, err))
        return false;

    std::vector<std::string> args = {
        "-of", "GTiff",
        "-t_srs", "EPSG:4326",
        "-te",
        std::to_string(request.minLon),
        std::to_string(request.minLat),
        std::to_string(request.maxLon),
        std::to_string(request.maxLat),
        "-r", "bilinear"};
    for (int band = 1; band <= bandCount; ++band) {
        args.push_back("-b");
        args.push_back(std::to_string(band));
    }
    if (!jpeg)
        args.push_back("-dstalpha");
    if (useCutline) {
        args.push_back("-cutline");
        args.push_back(kCutlineTemp);
        args.push_back("-crop_to_cutline");
    }

    std::vector<char*> argv;
    argv.reserve(args.size() + 1);
    for (std::string& arg : args)
        argv.push_back(arg.data());
    argv.push_back(nullptr);

    GDALWarpAppOptions* options = GDALWarpAppOptionsNew(argv.data(), nullptr);
    if (options == nullptr) {
        err = "无法创建 GDALWarp 选项";
        return false;
    }

    GDALDatasetH sources[1] = {static_cast<GDALDatasetH>(src)};
    int usageError = 0;
    GDALDatasetH warped = GDALWarp(kWarpTemp, nullptr, 1, sources, options, &usageError);
    GDALWarpAppOptionsFree(options);
    if (useCutline)
        VSIUnlink(kCutlineTemp);

    if (warped == nullptr) {
        err = usageError ? "GDALWarp 参数错误" : lastGdalError();
        return false;
    }

    std::error_code ec;
    const std::filesystem::path parent = std::filesystem::path(outPath).parent_path();
    if (!parent.empty()) {
        std::filesystem::create_directories(parent, ec);
        if (ec) {
            GDALClose(warped);
            VSIUnlink(kWarpTemp);
            err = "无法创建输出目录";
            return false;
        }
    }

    GDALDriver* driver = static_cast<GDALDriver*>(
        GetGDALDriverManager()->GetDriverByName(jpeg ? "JPEG" : "GTiff"));
    if (driver == nullptr) {
        GDALClose(warped);
        VSIUnlink(kWarpTemp);
        err = jpeg ? "GDAL 缺少 JPEG 驱动" : "GDAL 缺少 GTiff 驱动";
        return false;
    }

    char** creation = nullptr;
    if (jpeg) {
        creation = CSLSetNameValue(creation, "QUALITY", "90");
        creation = CSLSetNameValue(creation, "WORLDFILE", "YES");
    } else {
        creation = CSLSetNameValue(creation, "COMPRESS", "LZW");
        creation = CSLSetNameValue(creation, "TILED", "YES");
    }

    GDALDatasetH copied = GDALCreateCopy(
        driver, outPath.c_str(), warped, FALSE, creation, nullptr, nullptr);
    CSLDestroy(creation);
    GDALClose(warped);
    VSIUnlink(kWarpTemp);

    if (copied == nullptr) {
        err = lastGdalError();
        return false;
    }
    GDALClose(copied);
    return true;
}

} // namespace

bool warpMosaicToRegion(const GeoRaster& mosaic, const ClipRequest& request,
                        const std::string& outPath, std::string& err)
{
    err.clear();
    ensureGdal();

    if (mosaic.width <= 0 || mosaic.height <= 0 || mosaic.channels != 4 ||
        mosaic.pixels.size() !=
            static_cast<std::size_t>(mosaic.width) * static_cast<std::size_t>(mosaic.height) * 4u) {
        err = "镶嵌栅格数据无效";
        return false;
    }

    GDALDriver* memDriver =
        static_cast<GDALDriver*>(GetGDALDriverManager()->GetDriverByName("MEM"));
    if (memDriver == nullptr) {
        err = "GDAL 缺少 MEM 驱动";
        return false;
    }

    GDALDataset* src = memDriver->Create("", mosaic.width, mosaic.height, 4, GDT_Byte, nullptr);
    if (src == nullptr) {
        err = "无法创建内存栅格";
        return false;
    }

    const double geotransform[6] = {
        mosaic.minX,
        (mosaic.maxX - mosaic.minX) / static_cast<double>(mosaic.width),
        0.0,
        mosaic.maxY,
        0.0,
        -(mosaic.maxY - mosaic.minY) / static_cast<double>(mosaic.height)};
    src->SetGeoTransform(const_cast<double*>(geotransform));
    const std::string wkt = mercatorWkt();
    if (!wkt.empty())
        src->SetProjection(wkt.c_str());

    const std::size_t pixelCount =
        static_cast<std::size_t>(mosaic.width) * static_cast<std::size_t>(mosaic.height);
    std::vector<std::uint8_t> plane(pixelCount, 0);
    for (int band = 0; band < 4; ++band) {
        for (std::size_t i = 0; i < pixelCount; ++i)
            plane[i] = mosaic.pixels[i * 4u + static_cast<std::size_t>(band)];
        src->GetRasterBand(band + 1)->RasterIO(
            GF_Write, 0, 0, mosaic.width, mosaic.height, plane.data(),
            mosaic.width, mosaic.height, GDT_Byte, 0, 0, nullptr);
    }

    const bool ok = warpDataset(src, request, outPath, err);
    GDALClose(src);
    return ok;
}

bool warpFileToRegion(const std::string& inputPath, const ClipRequest& request,
                      const std::string& outPath, std::string& err)
{
    err.clear();
    ensureGdal();

    GDALDataset* src = static_cast<GDALDataset*>(
        GDALOpenEx(inputPath.c_str(), GDAL_OF_RASTER | GDAL_OF_READONLY,
                   nullptr, nullptr, nullptr));
    if (src == nullptr) {
        err = "无法打开输入影像: " + inputPath;
        return false;
    }

    const bool ok = warpDataset(src, request, outPath, err);
    GDALClose(src);
    return ok;
}

} // namespace geoforge::imagery
