// 影像瓦片拼接：GDAL 解码每张瓦片，按行列拼成 EPSG:3857 无缝镶嵌。
#include "geoforge/imagery/raster.h"

#include <gdal_priv.h>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <limits>
#include <mutex>
#include <string>
#include <vector>

#include "tile/tile_math.h"

namespace geoforge::imagery {

namespace {

constexpr double kPi = 3.14159265358979323846;
constexpr double kEarthRadius = 6378137.0;

void ensureGdal()
{
    static std::once_flag once;
    std::call_once(once, [] { GDALAllRegister(); });
}

double mercatorX(double lonDeg)
{
    return kEarthRadius * lonDeg * kPi / 180.0;
}

double mercatorY(double latDeg)
{
    const double rad = latDeg * kPi / 180.0;
    return kEarthRadius * std::log(std::tan(kPi / 4.0 + rad / 2.0));
}

bool decodeTile(const ImageryTileResult& tile, std::size_t index,
                std::vector<std::uint8_t>& rgba, int& width, int& height,
                std::string& err)
{
    const std::string memName = "/vsimem/gf_img_" + std::to_string(index) + ".bin";

    VSILFILE* fp = VSIFOpenL(memName.c_str(), "wb");
    if (fp == nullptr) {
        err = "无法创建内存瓦片";
        return false;
    }
    VSIFWriteL(tile.data->data(), 1, tile.data->size(), fp);
    VSIFCloseL(fp);

    GDALDataset* ds = static_cast<GDALDataset*>(
        GDALOpenEx(memName.c_str(), GDAL_OF_RASTER | GDAL_OF_READONLY,
                   nullptr, nullptr, nullptr));
    if (ds == nullptr) {
        VSIUnlink(memName.c_str());
        err = "瓦片解码失败: level=" + std::to_string(tile.level) +
              " x=" + std::to_string(tile.x) + " y=" + std::to_string(tile.y);
        return false;
    }

    width = ds->GetRasterXSize();
    height = ds->GetRasterYSize();
    const int bands = ds->GetRasterCount();
    if (width <= 0 || height <= 0 || bands <= 0) {
        GDALClose(ds);
        VSIUnlink(memName.c_str());
        err = "瓦片尺寸无效";
        return false;
    }

    const std::size_t pixelCount = static_cast<std::size_t>(width) * static_cast<std::size_t>(height);
    std::vector<std::vector<std::uint8_t>> planes(
        static_cast<std::size_t>(std::min(bands, 4)),
        std::vector<std::uint8_t>(pixelCount, 0));
    for (int b = 0; b < static_cast<int>(planes.size()); ++b) {
        GDALRasterBand* band = ds->GetRasterBand(b + 1);
        if (band == nullptr)
            continue;
        band->RasterIO(GF_Read, 0, 0, width, height, planes[static_cast<std::size_t>(b)].data(),
                       width, height, GDT_Byte, 0, 0, nullptr);
    }
    GDALClose(ds);
    VSIUnlink(memName.c_str());

    rgba.assign(pixelCount * 4u, 255);
    for (std::size_t i = 0; i < pixelCount; ++i) {
        std::uint8_t r = 0, g = 0, b = 0, a = 255;
        if (planes.size() == 1) {
            r = g = b = planes[0][i];
        } else if (planes.size() == 2) {
            r = g = b = planes[0][i];
            a = planes[1][i];
        } else if (planes.size() >= 3) {
            r = planes[0][i];
            g = planes[1][i];
            b = planes[2][i];
            if (planes.size() == 4)
                a = planes[3][i];
        }
        rgba[i * 4u + 0u] = r;
        rgba[i * 4u + 1u] = g;
        rgba[i * 4u + 2u] = b;
        rgba[i * 4u + 3u] = a;
    }
    return true;
}

} // namespace

bool stitchTiles(const std::vector<ImageryTileResult>& tiles, std::uint32_t level,
                 GeoRaster& out, std::string& err)
{
    out = GeoRaster{};
    err.clear();
    if (tiles.empty()) {
        err = "没有可拼接的瓦片";
        return false;
    }

    ensureGdal();

    std::uint32_t x0 = tiles.front().x;
    std::uint32_t x1 = tiles.front().x;
    std::uint32_t y0 = tiles.front().y;
    std::uint32_t y1 = tiles.front().y;
    for (const auto& tile : tiles) {
        if (!tile.data || tile.data->empty()) {
            err = "瓦片数据缺失: level=" + std::to_string(tile.level) +
                  " x=" + std::to_string(tile.x) + " y=" + std::to_string(tile.y);
            return false;
        }
        x0 = std::min(x0, tile.x);
        x1 = std::max(x1, tile.x);
        y0 = std::min(y0, tile.y);
        y1 = std::max(y1, tile.y);
    }

    int tileWidth = 0;
    int tileHeight = 0;
    const std::uint32_t columns = x1 - x0 + 1u;
    const std::uint32_t rows = y1 - y0 + 1u;

    std::vector<std::uint8_t> rgba;
    for (std::size_t i = 0; i < tiles.size(); ++i) {
        int w = 0;
        int h = 0;
        if (!decodeTile(tiles[i], i, rgba, w, h, err))
            return false;
        if (tileWidth == 0) {
            tileWidth = w;
            tileHeight = h;
        }
        if (w != tileWidth || h != tileHeight) {
            err = "瓦片尺寸不一致";
            return false;
        }
    }

    const std::uint64_t mosaicWidth = static_cast<std::uint64_t>(columns) * tileWidth;
    const std::uint64_t mosaicHeight = static_cast<std::uint64_t>(rows) * tileHeight;
    if (mosaicWidth == 0 || mosaicHeight == 0 ||
        mosaicWidth * mosaicHeight > 4096ull * 4096ull) {
        err = "影像镶嵌尺寸超出上限，请缩小区域或降低 imageLevel";
        return false;
    }

    out.width = static_cast<int>(mosaicWidth);
    out.height = static_cast<int>(mosaicHeight);
    out.channels = 4;
    out.pixels.assign(static_cast<std::size_t>(mosaicWidth * mosaicHeight) * 4u, 0);

    for (std::size_t i = 0; i < tiles.size(); ++i) {
        const ImageryTileResult& tile = tiles[i];
        int w = 0;
        int h = 0;
        if (!decodeTile(tile, i, rgba, w, h, err))
            return false;
        const int offsetX = static_cast<int>(tile.x - x0) * tileWidth;
        const int offsetY = static_cast<int>(tile.y - y0) * tileHeight;
        for (int row = 0; row < tileHeight; ++row) {
            const std::size_t src =
                static_cast<std::size_t>(row) * static_cast<std::size_t>(tileWidth) * 4u;
            const std::size_t dst =
                (static_cast<std::size_t>(offsetY + row) * static_cast<std::size_t>(mosaicWidth) +
                 static_cast<std::size_t>(offsetX)) * 4u;
            std::memcpy(out.pixels.data() + dst, rgba.data() + src,
                        static_cast<std::size_t>(tileWidth) * 4u);
        }
    }

    out.minX = mercatorX(tileXToLng(x0, static_cast<int>(level)));
    out.maxX = mercatorX(tileXToLng(x1 + 1u, static_cast<int>(level)));
    out.maxY = mercatorY(tileYToLat(y0, static_cast<int>(level)));
    out.minY = mercatorY(tileYToLat(y1 + 1u, static_cast<int>(level)));
    if (!(out.minX < out.maxX) || !(out.minY < out.maxY)) {
        err = "镶嵌范围无效";
        return false;
    }
    return true;
}

} // namespace geoforge::imagery
