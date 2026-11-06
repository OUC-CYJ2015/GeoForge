#include "china_datum.h"

#include <cmath>

namespace geoforge {

namespace {

// 同旧 common.cpp：Krasovsky 椭球长半轴与偏心率平方
constexpr double kPi = 3.1415926535897932384626433832795;
constexpr double kA = 6378245.0;
constexpr double kEE = 0.00669342162296594323;

bool outOfChina(double lat, double lon)
{
    if (lon < 72.004 || lon > 137.8347) return true;
    if (lat < 0.8293 || lat > 55.8271) return true;
    return false;
}

double transformLat(double x, double y)
{
    double ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * std::sqrt(std::abs(x));
    ret += (20.0 * std::sin(6.0 * x * kPi) + 20.0 * std::sin(2.0 * x * kPi)) * 2.0 / 3.0;
    ret += (20.0 * std::sin(y * kPi) + 40.0 * std::sin(y / 3.0 * kPi)) * 2.0 / 3.0;
    ret += (160.0 * std::sin(y / 12.0 * kPi) + 320 * std::sin(y * kPi / 30.0)) * 2.0 / 3.0;
    return ret;
}

double transformLon(double x, double y)
{
    double ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * std::sqrt(std::abs(x));
    ret += (20.0 * std::sin(6.0 * x * kPi) + 20.0 * std::sin(2.0 * x * kPi)) * 2.0 / 3.0;
    ret += (20.0 * std::sin(x * kPi) + 40.0 * std::sin(x / 3.0 * kPi)) * 2.0 / 3.0;
    ret += (150.0 * std::sin(x / 12.0 * kPi) + 300.0 * std::sin(x / 30.0 * kPi)) * 2.0 / 3.0;
    return ret;
}

// WGS84 → GCJ-02 单向偏移（旧版 transform）
void transform(double& lat, double& lon)
{
    if (outOfChina(lat, lon)) return;

    double dLat = transformLat(lon - 105.0, lat - 35.0);
    double dLon = transformLon(lon - 105.0, lat - 35.0);

    const double radLat = lat / 180.0 * kPi;
    double magic = std::sin(radLat);
    magic = 1.0 - kEE * magic * magic;
    const double sqrtMagic = std::sqrt(magic);
    dLat = (dLat * 180.0) / ((kA * (1 - kEE)) / (magic * sqrtMagic) * kPi);
    dLon = (dLon * 180.0) / (kA / sqrtMagic * std::cos(radLat) * kPi);
    lat += dLat;
    lon += dLon;
}

} // namespace

std::pair<double, double> gcj02ToBd09(double lat, double lon)
{
    const double x = lon, y = lat;
    const double z = std::sqrt(x * x + y * y) + 0.00002 * std::sin(y * kPi);
    const double theta = std::atan2(y, x) + 0.000003 * std::cos(x * kPi);
    return {z * std::sin(theta) + 0.006, z * std::cos(theta) + 0.0065};
}

std::pair<double, double> bd09ToGcj02(double lat, double lon)
{
    const double x = lon - 0.0065, y = lat - 0.006;
    const double z = std::sqrt(x * x + y * y) - 0.00002 * std::sin(y * kPi);
    const double theta = std::atan2(y, x) - 0.000003 * std::cos(x * kPi);
    return {z * std::sin(theta), z * std::cos(theta)};
}

std::pair<double, double> wgs84ToGcj02(double lat, double lon)
{
    // 同旧 gps84_To_Gcj02
    if (outOfChina(lat, lon)) {
        return {lat, lon};
    }
    double dLat = transformLat(lon - 105.0, lat - 35.0);
    double dLon = transformLon(lon - 105.0, lat - 35.0);
    const double radLat = lat / 180.0 * kPi;
    double magic = std::sin(radLat);
    magic = 1.0 - kEE * magic * magic;
    const double sqrtMagic = std::sqrt(magic);
    dLat = (dLat * 180.0) / ((kA * (1.0 - kEE)) / (magic * sqrtMagic) * kPi);
    dLon = (dLon * 180.0) / (kA / sqrtMagic * std::cos(radLat) * kPi);
    return {lat + dLat, lon + dLon};
}

std::pair<double, double> gcj02ToWgs84(double lat, double lon)
{
    // 同旧 gcj_To_Gps84：以 GCJ-02 坐标再做一次正向偏移，取镜像
    double lat0 = lat;
    double lon0 = lon;
    transform(lat0, lon0);
    return {lat * 2.0 - lat0, lon * 2.0 - lon0};
}

} // namespace geoforge
