#include "tile_math.h"

#include <cmath>

namespace geoforge {

namespace {

constexpr double kPi = 3.1415926535897932384626433832795;

} // namespace

// ---- global-mercator ----

unsigned int lngToTileX(double lng, int zoom)
{
    return static_cast<unsigned int>((lng + 180.0) * std::pow(2.0, zoom) / 360.0);
}

unsigned int latToTileY(double lat, int zoom)
{
    const double radLat = kPi * lat / 180.0;
    const double merc = 0.5 * std::log((1.0 + std::sin(radLat)) / (1.0 - std::sin(radLat)));
    return static_cast<unsigned int>(((1.0 - merc / kPi) / 2.0) * std::pow(2.0, zoom));
}

double tileXToLng(unsigned int x, int zoom)
{
    const double n = std::pow(2.0, zoom);
    return x / n * 360.0 - 180.0;
}

double tileYToLat(unsigned int y, int zoom)
{
    const double n = std::pow(2.0, zoom);
    const double radLat = std::atan(std::sinh(kPi * (1.0 - 2.0 * y / n)));
    return radLat * 180.0 / kPi;
}

// ---- global-geodetic（zoom 对齐 TMS 层级，0 级 2×1 瓦片；同旧公式 zoom+1 档） ----

unsigned int lngToTileX0(double lng, int zoom)
{
    return static_cast<unsigned int>((lng + 180.0) * std::pow(2.0, zoom + 1) / 360.0);
}

unsigned int latToTileY0(double lat, int zoom)
{
    return static_cast<unsigned int>((90.0 - lat) * std::pow(2.0, zoom) / 180.0);
}

double tileXToLng0(unsigned int x, int zoom)
{
    const double n = std::pow(2.0, zoom + 1);
    return x / n * 360.0 - 180.0;
}

double tileYToLat0(unsigned int y, int zoom)
{
    const double n = std::pow(2.0, zoom);
    return 90.0 - y / n * 180.0;
}

} // namespace geoforge
