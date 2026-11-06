// tile 单元测试：global-mercator 与 global-geodetic 瓦片编号已知值与往返一致性。
#include <tile/tile_math.h>

#include <cstdio>
#include <random>

static int failures = 0;

static void check(bool condition, const char* what)
{
    if (!condition) {
        std::printf("FAIL %s\n", what);
        ++failures;
    }
}

int main()
{
    // ---- global-mercator 已知值 ----
    check(geoforge::lngToTileX(-180.0, 0) == 0, "mercator zoom0 lngToTileX(-180) == 0");
    check(geoforge::latToTileY(85.05112878, 0) == 0, "mercator zoom0 latToTileY(85.05112878) == 0");
    check(geoforge::lngToTileX(0.0, 1) == 1, "mercator zoom1 lngToTileX(0) == 1");
    check(geoforge::latToTileY(0.0, 1) == 1, "mercator zoom1 latToTileY(0) == 1");

    // ---- mercator 往返一致性：tileXToLng(x,z) <= lng < tileXToLng(x+1,z) ----
    std::mt19937 rng(20261105);
    std::uniform_real_distribution<double> lngDist(-179.999999, 179.999999);
    std::uniform_real_distribution<double> latDist(-85.0, 85.0);
    std::uniform_int_distribution<int> zoomDist(0, 16);
    bool consistent = true;
    for (int i = 0; i < 1000; ++i) {
        const double lng = lngDist(rng);
        const double lat = latDist(rng);
        const int zoom = zoomDist(rng);

        const unsigned int x = geoforge::lngToTileX(lng, zoom);
        if (!(geoforge::tileXToLng(x, zoom) <= lng && lng < geoforge::tileXToLng(x + 1, zoom))) {
            consistent = false;
        }

        // 纬度方向：瓦片 Y 的北边缘纬度 >= lat > 南边缘纬度
        const unsigned int y = geoforge::latToTileY(lat, zoom);
        if (!(geoforge::tileYToLat(y, zoom) >= lat && lat > geoforge::tileYToLat(y + 1, zoom))) {
            consistent = false;
        }
    }
    check(consistent, "mercator 随机点往返一致（1000 点）");

    // ---- global-geodetic（*0 变体）已知值：0 级 2×1 瓦片 ----
    check(geoforge::lngToTileX0(-180.0, 0) == 0, "geodetic zoom0 lngToTileX0(-180) == 0");
    check(geoforge::lngToTileX0(0.0, 0) == 1, "geodetic zoom0 lngToTileX0(0) == 1");
    check(geoforge::latToTileY0(90.0, 0) == 0, "geodetic zoom0 latToTileY0(90) == 0");

    // ---- geodetic 往返一致性 ----
    std::uniform_real_distribution<double> latDist0(-89.999999, 89.999999);
    bool consistent0 = true;
    for (int i = 0; i < 1000; ++i) {
        const double lng = lngDist(rng);
        const double lat = latDist0(rng);
        const int zoom = zoomDist(rng);

        const unsigned int x = geoforge::lngToTileX0(lng, zoom);
        if (!(geoforge::tileXToLng0(x, zoom) <= lng && lng < geoforge::tileXToLng0(x + 1, zoom))) {
            consistent0 = false;
        }

        const unsigned int y = geoforge::latToTileY0(lat, zoom);
        if (!(geoforge::tileYToLat0(y, zoom) >= lat && lat > geoforge::tileYToLat0(y + 1, zoom))) {
            consistent0 = false;
        }
    }
    check(consistent0, "geodetic 随机点往返一致（1000 点）");

    if (failures == 0) {
        std::printf("tile: 瓦片编号已知值与往返一致性测试全部通过\n");
        return 0;
    }
    std::printf("tile: %d 项失败\n", failures);
    return failures;
}
