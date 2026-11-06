// 影像瓦片解码 / 镶嵌 / 重投影 / 裁切。
#pragma once

#include "geometry/ring.h"
#include "geoforge/imagery/tile_fetcher.h"

#include <cstdint>
#include <string>
#include <vector>

namespace geoforge::imagery {

// EPSG:3857 下的镶嵌栅格（RGBA，8 位）。
struct GeoRaster {
    int width = 0;
    int height = 0;
    int channels = 0;
    std::vector<std::uint8_t> pixels;
    double minX = 0.0;
    double minY = 0.0;
    double maxX = 0.0;
    double maxY = 0.0;
};

// 把同一层级的瓦片拼成无缝镶嵌；缺瓦片时返回 false。
bool stitchTiles(const std::vector<ImageryTileResult>& tiles, std::uint32_t level,
                 GeoRaster& out, std::string& err);

struct ClipRequest {
    double minLon = 0.0;
    double minLat = 0.0;
    double maxLon = 0.0;
    double maxLat = 0.0;
    std::vector<Vec2> ring;  // WGS84 外环（闭合），用于 cutline
    bool cutline = true;     // JPEG 不支持透明，实际会被忽略
    bool jpeg = false;
};

// 镶嵌栅格 → EPSG:4326 → 按区域 bbox 与 ring 裁剪 → 写 GeoTIFF/JPEG。
bool warpMosaicToRegion(const GeoRaster& mosaic, const ClipRequest& request,
                        const std::string& outPath, std::string& err);

// 已有栅格文件（如 CutImage 输入）→ EPSG:4326 → 区域裁剪 → 写出。
bool warpFileToRegion(const std::string& inputPath, const ClipRequest& request,
                      const std::string& outPath, std::string& err);

} // namespace geoforge::imagery
