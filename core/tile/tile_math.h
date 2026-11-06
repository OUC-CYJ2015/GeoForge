// 瓦片编号与经纬度互算：global-mercator（Google 瓦片）与 global-geodetic（经纬度直投）两套。
// 公式移植自 ZcGisWorker common.cpp（LngToTileX/LatToTileY/TileXToLng/TileYToLat 及 *0 变体）。
//
// 有意偏离：*0 变体的 zoom 对齐 TMS global-geodetic 标准层级（0 级 = 2×1 瓦片），
// 等价于旧公式以 zoom+1 调用（旧约定 1 级 = 2×1 瓦片）。
#pragma once

namespace geoforge {

// ---- global-mercator：zoom 级共 2^zoom × 2^zoom 张瓦片 ----

// 经度 → 瓦片 X
unsigned int lngToTileX(double lng, int zoom);
// 纬度 → 瓦片 Y（Web Mercator，纬度有效范围约 ±85.05112878）
unsigned int latToTileY(double lat, int zoom);
// 瓦片 X → 瓦片西边缘经度
double tileXToLng(unsigned int x, int zoom);
// 瓦片 Y → 瓦片北边缘纬度
double tileYToLat(unsigned int y, int zoom);

// ---- global-geodetic：zoom 级共 2^(zoom+1) × 2^zoom 张瓦片（0 级 2×1） ----

// 经度 → 瓦片 X
unsigned int lngToTileX0(double lng, int zoom);
// 纬度 → 瓦片 Y
unsigned int latToTileY0(double lat, int zoom);
// 瓦片 X → 瓦片西边缘经度
double tileXToLng0(unsigned int x, int zoom);
// 瓦片 Y → 瓦片北边缘纬度
double tileYToLat0(unsigned int y, int zoom);

} // namespace geoforge
