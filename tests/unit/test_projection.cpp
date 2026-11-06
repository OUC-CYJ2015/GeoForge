// projection 单元测试：CrsType 名称映射、CrsTransform 正反算与往返精度、地心坐标往返。
#include <projection/crs_transform.h>
#include <projection/crs_type.h>

#include <cmath>
#include <cstdio>

#ifndef GEOFORGE_TEST_PROJ_DATA
#define GEOFORGE_TEST_PROJ_DATA ""
#endif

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
    // ---- 名称映射 ----
    check(geoforge::crsFromString("blue") == geoforge::CrsType::BEIJING1954,
          "crsFromString(\"blue\") == BEIJING1954");
    check(geoforge::crsFromString("WGS84UTM").has_value(), "crsFromString(\"WGS84UTM\") 有值");
    check(geoforge::crsFromString("bogus") == std::nullopt, "crsFromString(\"bogus\") == nullopt");
    check(geoforge::crsToString(geoforge::CrsType::BEIJING1954) == "BEIJING1954",
          "crsToString 返回契约名");

    // ---- WGS84UTM 正算 ----
    geoforge::CrsTransform utm;
    utm.setSearchPath(GEOFORGE_TEST_PROJ_DATA); // proj.db 搜索目录（vcpkg share/proj）
    if (!utm.init(geoforge::CrsType::WGS84UTM, 117.0)) {
        std::printf("FAIL init WGS84UTM: %s\n", utm.error().c_str());
        ++failures;
    } else {
        double x = 0.0, y = 0.0;
        check(utm.forward(116.0, 40.0, x, y), "UTM forward 成功");
        check(x > 300000.0 && x < 600000.0, "UTM 东向在 300000-600000");
        check(y > 4.4e6 && y < 4.5e6, "UTM 北向在 4.4e6-4.5e6");

        // 往返：forward → inverse → forward，米级误差 < 1e-6
        const double points[][2] = {
            {116.0, 40.0}, {117.0, 39.5}, {115.2, 41.3}, {118.4, 38.7},
        };
        for (const auto& pt : points) {
            double x0 = 0.0, y0 = 0.0, lon1 = 0.0, lat1 = 0.0, x1 = 0.0, y1 = 0.0;
            check(utm.forward(pt[0], pt[1], x0, y0), "往返 forward 成功");
            check(utm.inverse(x0, y0, lon1, lat1), "往返 inverse 成功");
            check(utm.forward(lon1, lat1, x1, y1), "往返再 forward 成功");
            const double err = std::hypot(x1 - x0, y1 - y0);
            check(err < 1e-6, "UTM 往返误差 < 1e-6 m");
        }

        // 地心坐标往返：lon/lat 误差 < 1e-6 度，高程误差 < 1e-3 m
        double X = 0.0, Y = 0.0, Z = 0.0;
        check(utm.toGeocent(116.0, 40.0, 100.0, X, Y, Z), "toGeocent 成功");
        double lon2 = 0.0, lat2 = 0.0, h2 = 0.0;
        check(utm.toLonglat(X, Y, Z, lon2, lat2, h2), "toLonglat 成功");
        check(std::fabs(lon2 - 116.0) < 1e-6 && std::fabs(lat2 - 40.0) < 1e-6,
              "地心往返经纬度误差 < 1e-6 度");
        check(std::fabs(h2 - 100.0) < 1e-3, "地心往返高程误差 < 1e-3 m");
    }

    // ---- CGCS2000 高斯投影（k=1.0） ----
    geoforge::CrsTransform cgcs;
    cgcs.setSearchPath(GEOFORGE_TEST_PROJ_DATA);
    if (!cgcs.init(geoforge::CrsType::CGCS2000, 117.0)) {
        std::printf("FAIL init CGCS2000: %s\n", cgcs.error().c_str());
        ++failures;
    } else {
        double x = 0.0, y = 0.0;
        check(cgcs.forward(116.0, 40.0, x, y), "CGCS2000 forward 成功");
        check(y > 4.4e6 && y < 4.5e6, "CGCS2000 北向在 4.4e6-4.5e6");
        check(x > 300000.0 && x < 600000.0, "CGCS2000 东向在 300000-600000");
    }

    if (failures == 0) {
        std::printf("projection: CRS 映射 / 正反算 / 地心往返测试全部通过\n");
        return 0;
    }
    std::printf("projection: %d 项失败\n", failures);
    return failures;
}
