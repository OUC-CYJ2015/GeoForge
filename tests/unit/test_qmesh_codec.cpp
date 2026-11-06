// quantized-mesh 编解码与几何工具测试：zigzag/量化、往返一致、截断与越界、ECEF 互转、包围球、遮挡点。
#include <geoforge/qmesh/codec.h>
#include <geoforge/qmesh/geo.h>
#include <geoforge/qmesh/types.h>

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <limits>
#include <string>
#include <vector>

static int failures = 0;

static void check(bool condition, const char* what)
{
    if (!condition) {
        std::printf("FAIL %s\n", what);
        ++failures;
    }
}

namespace {

constexpr double kWgs84A = 6378137.0;
constexpr double kWgs84F = 1.0 / 298.257223563;
constexpr double kWgs84B = kWgs84A * (1.0 - kWgs84F);

using geoforge::qmesh::Tile;
using geoforge::qmesh::Vec3;

// 3×3 网格 9 顶点 8 三角形，四边各 3 个边缘索引。
Tile makeGridTile()
{
    Tile t;
    t.header.centerX = 1.0;
    t.header.centerY = 2.0;
    t.header.centerZ = 3.0;
    t.header.minimumHeight = 0.0f;
    t.header.maximumHeight = 800.0f;
    t.header.boundingSphereCenterX = 1.5;
    t.header.boundingSphereCenterY = 2.5;
    t.header.boundingSphereCenterZ = 3.5;
    t.header.boundingSphereRadius = 42.0;
    t.header.horizonOcclusionPointX = 4.0;
    t.header.horizonOcclusionPointY = 5.0;
    t.header.horizonOcclusionPointZ = 6.0;

    const std::uint16_t q[3] = {0, 16384, 32767};
    for (int r = 0; r < 3; ++r) {
        for (int c = 0; c < 3; ++c) {
            t.u.push_back(q[c]);
            t.v.push_back(q[r]);
            t.h.push_back(static_cast<std::uint16_t>((r * 3 + c) * 100));
        }
    }
    for (int r = 0; r < 2; ++r) {
        for (int c = 0; c < 2; ++c) {
            const std::uint32_t a = static_cast<std::uint32_t>(r * 3 + c);
            const std::uint32_t b = a + 1;
            const std::uint32_t d = a + 3;
            const std::uint32_t e = a + 4;
            t.indices.insert(t.indices.end(), {a, b, e, a, e, d});
        }
    }
    t.westIndices = {0, 3, 6};
    t.southIndices = {0, 1, 2};
    t.eastIndices = {2, 5, 8};
    t.northIndices = {6, 7, 8};
    return t;
}

bool headerEqual(const geoforge::qmesh::Header& a, const geoforge::qmesh::Header& b)
{
    return a.centerX == b.centerX && a.centerY == b.centerY && a.centerZ == b.centerZ &&
           a.minimumHeight == b.minimumHeight && a.maximumHeight == b.maximumHeight &&
           a.boundingSphereCenterX == b.boundingSphereCenterX &&
           a.boundingSphereCenterY == b.boundingSphereCenterY &&
           a.boundingSphereCenterZ == b.boundingSphereCenterZ &&
           a.boundingSphereRadius == b.boundingSphereRadius &&
           a.horizonOcclusionPointX == b.horizonOcclusionPointX &&
           a.horizonOcclusionPointY == b.horizonOcclusionPointY &&
           a.horizonOcclusionPointZ == b.horizonOcclusionPointZ;
}

bool tileEqual(const Tile& a, const Tile& b)
{
    return headerEqual(a.header, b.header) && a.u == b.u && a.v == b.v && a.h == b.h &&
           a.indices == b.indices && a.westIndices == b.westIndices &&
           a.southIndices == b.southIndices && a.eastIndices == b.eastIndices &&
           a.northIndices == b.northIndices;
}

double vecLength(const Vec3& p)
{
    return std::sqrt(p.x * p.x + p.y * p.y + p.z * p.z);
}

}  // namespace

int main()
{
    using namespace geoforge::qmesh;

    // ---- zigzag 已知向量 ----
    check(zigzagEncode(0) == 0u, "zigzagEncode(0)");
    check(zigzagEncode(-1) == 1u, "zigzagEncode(-1)");
    check(zigzagEncode(1) == 2u, "zigzagEncode(1)");
    check(zigzagEncode(-2) == 3u, "zigzagEncode(-2)");
    check(zigzagEncode(std::numeric_limits<std::int32_t>::max()) == 4294967294u, "zigzagEncode(INT32_MAX)");
    check(zigzagEncode(std::numeric_limits<std::int32_t>::min()) == 4294967295u, "zigzagEncode(INT32_MIN)");
    check(zigzagDecode(0u) == 0, "zigzagDecode(0)");
    check(zigzagDecode(1u) == -1, "zigzagDecode(1)");
    check(zigzagDecode(2u) == 1, "zigzagDecode(2)");
    check(zigzagDecode(3u) == -2, "zigzagDecode(3)");
    check(zigzagDecode(4294967294u) == std::numeric_limits<std::int32_t>::max(), "zigzagDecode(4294967294)");
    check(zigzagDecode(4294967295u) == std::numeric_limits<std::int32_t>::min(), "zigzagDecode(4294967295)");

    // ---- 量化 ----
    check(quantize(10.0, 10.0, 110.0) == 0, "quantize(min) == 0");
    check(quantize(110.0, 10.0, 110.0) == 32767, "quantize(max) == 32767");
    check(quantize(-5.0, 10.0, 110.0) == 0, "quantize clamp low");
    check(quantize(1e9, 10.0, 110.0) == 32767, "quantize clamp high");
    {
        const double minV = -100.0, maxV = 250.0;
        const double tol = (maxV - minV) / 32767.0 / 2.0;
        bool ok = true;
        for (double v = minV; v <= maxV; v += 7.31) {
            const double back = dequantize(quantize(v, minV, maxV), minV, maxV);
            if (std::fabs(back - v) > tol + 1e-9) ok = false;
        }
        check(ok, "dequantize(quantize(v)) 误差在半个量化步内");
    }

    // ---- 3×3 网格 encode→decode 全字段相等 ----
    {
        const Tile src = makeGridTile();
        std::vector<std::uint8_t> bytes;
        std::string err;
        check(encode(src, bytes, err), "encode grid tile");
        Tile dst;
        check(decode(bytes, dst, err), "decode grid tile");
        check(tileEqual(src, dst), "grid tile round-trip 全字段相等");
    }

    // ---- 奇数 u16 索引数（补 2 字节对齐）往返 ----
    {
        Tile t;
        t.header.minimumHeight = 0.0f;
        t.header.maximumHeight = 10.0f;
        t.u = {0, 32767, 0};
        t.v = {0, 0, 32767};
        t.h = {5, 6, 7};
        t.indices = {0, 1, 2};  // 3 个，奇数
        t.westIndices = {0, 2};
        t.southIndices = {0, 1};
        t.eastIndices = {1};
        t.northIndices = {2};
        std::vector<std::uint8_t> bytes;
        std::string err;
        check(encode(t, bytes, err), "encode odd-index tile");
        Tile dst;
        check(decode(bytes, dst, err), "decode odd-index tile");
        check(tileEqual(t, dst), "odd-index tile round-trip 相等");
    }

    // ---- 65537 顶点走 u32 索引路径 ----
    {
        Tile t;
        t.header.minimumHeight = 0.0f;
        t.header.maximumHeight = 1.0f;
        const std::uint32_t n = 65537;
        t.u.resize(n);
        t.v.resize(n);
        t.h.assign(n, 0);
        for (std::uint32_t i = 0; i < n; ++i) {
            t.u[i] = static_cast<std::uint16_t>(i % 32768u);
            t.v[i] = static_cast<std::uint16_t>((i * 7u) % 32768u);
        }
        t.indices = {0, 1, 65536, 2, 3, 4};
        t.westIndices = {0, 1};
        t.eastIndices = {65536};
        std::vector<std::uint8_t> bytes;
        std::string err;
        check(encode(t, bytes, err), "encode 65537-vertex tile");
        Tile dst;
        check(decode(bytes, dst, err), "decode 65537-vertex tile");
        check(tileEqual(t, dst), "65537-vertex tile round-trip 相等");
    }

    // ---- 截断数据解码失败 ----
    {
        const Tile src = makeGridTile();
        std::vector<std::uint8_t> bytes;
        std::string err;
        encode(src, bytes, err);
        const std::size_t cuts[] = {0, 10, 87, 88, 91, bytes.size() / 2, bytes.size() - 1};
        for (std::size_t cut : cuts) {
            Tile dst;
            std::string derr;
            check(!decode(bytes.data(), cut, dst, derr), "truncated decode fails");
            check(!derr.empty(), "truncated decode fills err");
        }
    }

    // ---- 扩展段保留，垃圾扩展失败 ----
    {
        const Tile src = makeGridTile();
        std::vector<std::uint8_t> bytes;
        std::string err;
        encode(src, bytes, err);
        const std::size_t baseSize = bytes.size();
        // extensionId=1, length=5, payload；extensionId=2, length=0。
        bytes.push_back(1);
        for (int i = 0; i < 4; ++i) bytes.push_back(0);
        bytes[baseSize + 1] = 5;
        for (int i = 0; i < 5; ++i) bytes.push_back(static_cast<std::uint8_t>(0xA0 + i));
        bytes.push_back(2);
        for (int i = 0; i < 4; ++i) bytes.push_back(0);
        Tile dst;
        check(decode(bytes, dst, err), "decode retains extensions");
        check(tileEqual(src, dst), "tile with extensions round-trip 相等");
        check(dst.extensions.size() == 2, "decode retains two extensions");
        if (dst.extensions.size() == 2) {
            check(dst.extensions[0].extensionId == 1 && dst.extensions[0].data.size() == 5,
                  "extension 1 id/length");
            check(dst.extensions[0].data[0] == 0xA0 && dst.extensions[0].data[4] == 0xA4,
                  "extension 1 payload");
            check(dst.extensions[1].extensionId == 2 && dst.extensions[1].data.empty(),
                  "extension 2 empty payload");
        }

        bytes.push_back(9);  // 不完整扩展头
        Tile dst2;
        std::string derr;
        check(!decode(bytes, dst2, derr), "truncated extension fails");
    }

    // ---- 索引引用越界编码失败 ----
    {
        Tile t = makeGridTile();
        t.indices[0] = 9;  // vertexCount == 9
        std::vector<std::uint8_t> bytes;
        std::string err;
        check(!encode(t, bytes, err), "encode rejects out-of-range triangle index");
        check(!err.empty(), "encode failure fills err");

        Tile t2 = makeGridTile();
        t2.northIndices[2] = 100;
        err.clear();
        check(!encode(t2, bytes, err), "encode rejects out-of-range edge index");

        Tile t3 = makeGridTile();
        t3.indices.pop_back();  // 23 个索引，非 3 的倍数
        err.clear();
        check(!encode(t3, bytes, err), "encode rejects index count not multiple of 3");

        Tile t4 = makeGridTile();
        t4.h.pop_back();  // u/v/h 不等长
        err.clear();
        check(!encode(t4, bytes, err), "encode rejects mismatched vertex arrays");
    }

    // ---- geodeticToEcef / ecefToGeodetic 往返 ----
    {
        const double lon = 116.0, lat = 40.0, h = 1000.0;
        const Vec3 ecef = geodeticToEcef(lon, lat, h);
        double lon2 = 0, lat2 = 0, h2 = 0;
        ecefToGeodetic(ecef.x, ecef.y, ecef.z, lon2, lat2, h2);
        check(std::fabs(lon2 - lon) < 1e-9, "ecef round-trip lon < 1e-9");
        check(std::fabs(lat2 - lat) < 1e-9, "ecef round-trip lat < 1e-9");
        check(std::fabs(h2 - h) < 1e-3, "ecef round-trip h < 1e-3");
    }

    // ---- 包围球包住所有点 ----
    std::vector<Vec3> points;
    for (int i = 0; i <= 4; ++i) {
        for (int j = 0; j <= 4; ++j) {
            points.push_back(
                geodeticToEcef(116.0 + 0.01 * i / 4.0, 40.0 + 0.01 * j / 4.0, 100.0 + 200.0 * ((i + j) % 5)));
        }
    }
    {
        const BoundingSphere bs = computeBoundingSphere(points);
        bool ok = true;
        for (const Vec3& p : points) {
            const double d = vecLength(Vec3{p.x - bs.center.x, p.y - bs.center.y, p.z - bs.center.z});
            if (d > bs.radius * (1.0 + 1e-9) + 1e-6) ok = false;
        }
        check(ok, "computeBoundingSphere 包住所有点");
    }

    // ---- 地平线遮挡点：有限且缩放空间模长 > 包围球心模长 ----
    {
        const BoundingSphere bs = computeBoundingSphere(points);
        const Vec3 hop = computeHorizonOcclusionPoint(points, bs);
        check(std::isfinite(hop.x) && std::isfinite(hop.y) && std::isfinite(hop.z),
              "computeHorizonOcclusionPoint 有限");

        std::vector<Vec3> scaled;
        scaled.reserve(points.size());
        for (const Vec3& p : points) {
            scaled.push_back(Vec3{p.x / kWgs84A, p.y / kWgs84A, p.z / kWgs84B});
        }
        const BoundingSphere scaledBs = computeBoundingSphere(scaled);
        const Vec3 hopScaled{hop.x / kWgs84A, hop.y / kWgs84A, hop.z / kWgs84B};
        check(vecLength(hopScaled) > vecLength(scaledBs.center),
              "遮挡点缩放空间模长 > 包围球心模长");
    }

    if (failures == 0) {
        std::printf("qmesh_codec: 全部通过\n");
        return 0;
    }
    std::printf("qmesh_codec: %d 项失败\n", failures);
    return failures;
}
