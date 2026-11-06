#include "geoforge/qmesh/geo.h"

#include <cmath>

namespace geoforge::qmesh {

namespace {

// WGS84 椭球常量。
constexpr double kWgs84A = 6378137.0;                  // 长半轴（米）
constexpr double kWgs84F = 1.0 / 298.257223563;        // 扁率
constexpr double kWgs84B = kWgs84A * (1.0 - kWgs84F);  // 短半轴（米）
constexpr double kWgs84E2 = kWgs84F * (2.0 - kWgs84F); // 第一偏心率平方
constexpr double kPi = 3.14159265358979323846;
constexpr double kDegToRad = kPi / 180.0;
constexpr double kRadToDeg = 180.0 / kPi;

double length(const Vec3& p) { return std::sqrt(p.x * p.x + p.y * p.y + p.z * p.z); }

}  // namespace

std::uint32_t zigzagEncode(std::int32_t v)
{
    return (static_cast<std::uint32_t>(v) << 1) ^ static_cast<std::uint32_t>(v >> 31);
}

std::int32_t zigzagDecode(std::uint32_t v)
{
    return static_cast<std::int32_t>(v >> 1) ^ -static_cast<std::int32_t>(v & 1u);
}

std::uint16_t quantize(double value, double minV, double maxV)
{
    double t = (maxV > minV) ? (value - minV) / (maxV - minV) : 0.0;
    if (t < 0.0) t = 0.0;
    if (t > 1.0) t = 1.0;
    return static_cast<std::uint16_t>(std::lround(t * 32767.0));
}

double dequantize(std::uint16_t q, double minV, double maxV)
{
    return minV + (static_cast<double>(q) / 32767.0) * (maxV - minV);
}

Vec3 geodeticToEcef(double lonDeg, double latDeg, double heightMeters)
{
    const double lon = lonDeg * kDegToRad;
    const double lat = latDeg * kDegToRad;
    const double sinLat = std::sin(lat);
    const double cosLat = std::cos(lat);
    const double n = kWgs84A / std::sqrt(1.0 - kWgs84E2 * sinLat * sinLat);

    Vec3 out;
    out.x = (n + heightMeters) * cosLat * std::cos(lon);
    out.y = (n + heightMeters) * cosLat * std::sin(lon);
    out.z = (n * (1.0 - kWgs84E2) + heightMeters) * sinLat;
    return out;
}

void ecefToGeodetic(double x, double y, double z, double& lonDeg, double& latDeg, double& heightMeters)
{
    const double p = std::hypot(x, y);
    lonDeg = std::atan2(y, x) * kRadToDeg;

    if (p < 1e-12) {
        // 极点退化情形：经度取 0，纬度 ±90°，高程为到短半轴端面的距离。
        latDeg = (z >= 0.0) ? 90.0 : -90.0;
        heightMeters = std::fabs(z) - kWgs84B;
        return;
    }

    // Bowring 起步后迭代，纬度 1e-12 弧度收敛。
    double lat = std::atan2(z, p * (1.0 - kWgs84E2));
    double h = 0.0;
    for (int i = 0; i < 16; ++i) {
        const double sinLat = std::sin(lat);
        const double n = kWgs84A / std::sqrt(1.0 - kWgs84E2 * sinLat * sinLat);
        const double hNew = p / std::cos(lat) - n;
        const double latNew = std::atan2(z, p * (1.0 - kWgs84E2 * n / (n + hNew)));
        if (std::fabs(latNew - lat) < 1e-12) {
            lat = latNew;
            h = hNew;
            break;
        }
        lat = latNew;
        h = hNew;
    }
    const double sinLat = std::sin(lat);
    const double n = kWgs84A / std::sqrt(1.0 - kWgs84E2 * sinLat * sinLat);
    h = p / std::cos(lat) - n;

    latDeg = lat * kRadToDeg;
    heightMeters = h;
}

BoundingSphere computeBoundingSphere(const std::vector<Vec3>& ecefPoints)
{
    BoundingSphere sphere;
    if (ecefPoints.empty()) return sphere;

    // 以最远点对作为初始球，再 Ritter 扩张。
    const Vec3& seed = ecefPoints.front();
    std::size_t i1 = 0;
    double d1 = -1.0;
    for (std::size_t i = 0; i < ecefPoints.size(); ++i) {
        const double dx = ecefPoints[i].x - seed.x;
        const double dy = ecefPoints[i].y - seed.y;
        const double dz = ecefPoints[i].z - seed.z;
        const double d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > d1) {
            d1 = d2;
            i1 = i;
        }
    }
    std::size_t i2 = i1;
    double d2max = -1.0;
    for (std::size_t i = 0; i < ecefPoints.size(); ++i) {
        const double dx = ecefPoints[i].x - ecefPoints[i1].x;
        const double dy = ecefPoints[i].y - ecefPoints[i1].y;
        const double dz = ecefPoints[i].z - ecefPoints[i1].z;
        const double d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > d2max) {
            d2max = d2;
            i2 = i;
        }
    }

    Vec3 c{(ecefPoints[i1].x + ecefPoints[i2].x) * 0.5,
           (ecefPoints[i1].y + ecefPoints[i2].y) * 0.5,
           (ecefPoints[i1].z + ecefPoints[i2].z) * 0.5};
    double r = 0.0;
    {
        const double dx = ecefPoints[i2].x - ecefPoints[i1].x;
        const double dy = ecefPoints[i2].y - ecefPoints[i1].y;
        const double dz = ecefPoints[i2].z - ecefPoints[i1].z;
        r = 0.5 * std::sqrt(dx * dx + dy * dy + dz * dz);
    }

    for (const Vec3& p : ecefPoints) {
        const double dx = p.x - c.x;
        const double dy = p.y - c.y;
        const double dz = p.z - c.z;
        const double d = std::sqrt(dx * dx + dy * dy + dz * dz);
        if (d > r) {
            const double newR = 0.5 * (r + d);
            const double k = (d > 0.0) ? (newR - r) / d : 0.0;
            c.x += dx * k;
            c.y += dy * k;
            c.z += dz * k;
            r = newR;
        }
    }

    sphere.center = c;
    sphere.radius = r;
    return sphere;
}

Vec3 computeHorizonOcclusionPoint(const std::vector<Vec3>& ecefPoints, const BoundingSphere& sphere)
{
    // 顶点变换到椭球缩放空间（该空间内椭球为单位球）。
    std::vector<Vec3> scaled;
    scaled.reserve(ecefPoints.size());
    for (const Vec3& p : ecefPoints) {
        scaled.push_back(Vec3{p.x / kWgs84A, p.y / kWgs84A, p.z / kWgs84B});
    }

    Vec3 c;
    double r = 0.0;
    if (!scaled.empty()) {
        const BoundingSphere bs = computeBoundingSphere(scaled);
        c = bs.center;
        r = bs.radius;
    } else {
        c = Vec3{sphere.center.x / kWgs84A, sphere.center.y / kWgs84A, sphere.center.z / kWgs84B};
        r = sphere.radius;
    }

    const double m = length(c);
    Vec3 resultScaled = c;
    if (m > 0.0 && r < m) {
        const double d = m * m / std::sqrt(m * m - r * r);
        const double k = d / m;
        resultScaled = Vec3{c.x * k, c.y * k, c.z * k};
    }

    // 反缩放回 ECEF。
    return Vec3{resultScaled.x * kWgs84A, resultScaled.y * kWgs84A, resultScaled.z * kWgs84B};
}

}  // namespace geoforge::qmesh
