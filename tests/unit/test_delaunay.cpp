// Delaunay 构网测试：随机点集（3/4/10/100/1000）validate + 空外接圆性质 +
// 两遍哈希确定性 + 退化输入不崩溃 + 3x3 规则网格角度 + vertexMap 尺寸。
#include <geoforge/tin/delaunay.h>
#include <geoforge/tin/predicates.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <random>
#include <string>
#include <vector>

using namespace geoforge::tin;

static int failures = 0;

static void check(bool condition, const char* what)
{
    if (!condition) {
        std::printf("FAIL %s\n", what);
        ++failures;
    }
}

// 面集（顶点三元组排序后再排序）的 FNV-1a 哈希。
static std::uint64_t faceSetHash(const HalfEdgeMesh& mesh)
{
    std::vector<std::vector<std::uint32_t>> tris;
    for (std::uint32_t f : mesh.aliveFaces()) {
        auto vs = mesh.faceVertices(f);
        if (vs.size() == 3) {
            std::sort(vs.begin(), vs.end());
            tris.push_back(std::move(vs));
        }
    }
    std::sort(tris.begin(), tris.end());
    std::uint64_t h = 1469598103934665603ull;
    auto mix = [&](std::uint32_t v) {
        for (int i = 0; i < 4; ++i) {
            h ^= (v >> (i * 8)) & 0xFFu;
            h *= 1099511628211ull;
        }
    };
    for (const auto& t : tris)
        for (std::uint32_t v : t)
            mix(v);
    return h;
}

// 空外接圆性质：每个活面（定向为 ccw 后）对每个顶点 incircle <= 0。
static bool emptyCircumcircle(const HalfEdgeMesh& mesh)
{
    for (std::uint32_t f : mesh.aliveFaces()) {
        auto vs = mesh.faceVertices(f);
        if (vs.size() != 3)
            return false;
        double pa[2] = {mesh.vertices()[vs[0]].x, mesh.vertices()[vs[0]].y};
        double pb[2] = {mesh.vertices()[vs[1]].x, mesh.vertices()[vs[1]].y};
        double pc[2] = {mesh.vertices()[vs[2]].x, mesh.vertices()[vs[2]].y};
        if (orient2d(pa, pb, pc) <= 0.0)
            return false; // 面必须为 ccw
        for (std::uint32_t v = 0; v < mesh.vertices().size(); ++v) {
            if (!mesh.isAliveVertex(v) || v == vs[0] || v == vs[1] || v == vs[2])
                continue;
            double pd[2] = {mesh.vertices()[v].x, mesh.vertices()[v].y};
            if (incircle(pa, pb, pc, pd) > 0.0)
                return false;
        }
    }
    return true;
}

static void runRandomSet(std::uint32_t n, std::uint64_t seed)
{
    std::mt19937 rng(seed);
    std::uniform_real_distribution<double> U(-1000.0, 1000.0);
    std::vector<Point> pts(n);
    for (auto& p : pts) {
        p.x = U(rng);
        p.y = U(rng);
    }
    TriangulateOptions opt;
    opt.minSpacingMeters = 1e-6; // 随机点几乎不会靠得更近，避免误合并
    TriangulateResult r1 = triangulate(pts, opt);
    char tag[64];
    std::snprintf(tag, sizeof(tag), "随机 %u 点", n);

    std::string err;
    bool meshOk = r1.mesh.validate(&err);
    check(meshOk, (std::string(tag) + " validate: " + err).c_str());
    check(r1.vertexMap.size() == n, (std::string(tag) + " vertexMap 尺寸").c_str());
    for (std::uint32_t i = 0; i < n; ++i)
        check(r1.vertexMap[i] != kInvalidIndex && r1.mesh.isAliveVertex(r1.vertexMap[i]),
              (std::string(tag) + " vertexMap 有效").c_str());
    check(r1.topology.eulerCharacteristic == 1, (std::string(tag) + " 欧拉=1").c_str());
    check(r1.topology.boundaryRingCount == 1, (std::string(tag) + " 边界环 1 条").c_str());
    if (n >= 3)
        check(r1.topology.faceCount >= 1, (std::string(tag) + " 有面").c_str());
    check(emptyCircumcircle(r1.mesh), (std::string(tag) + " 空外接圆性质").c_str());

    // 确定性：同输入两遍，面集哈希一致。
    TriangulateResult r2 = triangulate(pts, opt);
    check(faceSetHash(r1.mesh) == faceSetHash(r2.mesh),
          (std::string(tag) + " 两遍面集哈希一致").c_str());
}

int main()
{
    runRandomSet(3, 42);
    runRandomSet(4, 43);
    runRandomSet(10, 44);
    runRandomSet(100, 45);
    runRandomSet(1000, 46);

    // ---- 退化输入：不崩溃且有 warning ----
    {
        TriangulateResult r = triangulate({});
        check(!r.warnings.empty() && r.topology.faceCount == 0, "空输入 warning");
        check(r.vertexMap.empty(), "空输入 vertexMap 为空");
    }
    {
        TriangulateResult r = triangulate({Point{1, 2, 0, 0}});
        check(!r.warnings.empty() && r.topology.faceCount == 0, "单点 warning");
    }
    {
        TriangulateResult r = triangulate({Point{0, 0, 0, 0}, Point{1, 1, 0, 0}});
        check(!r.warnings.empty() && r.topology.faceCount == 0, "两点 warning");
    }
    {
        std::vector<Point> col;
        for (int i = 0; i < 8; ++i)
            col.push_back(Point{static_cast<double>(i), 0, 0, 0});
        TriangulateResult r = triangulate(col);
        check(!r.warnings.empty() && r.topology.faceCount == 0, "全共线 warning");
        check(r.vertexMap.size() == col.size(), "全共线 vertexMap 尺寸");
    }
    {
        std::vector<Point> dup(6, Point{1, 1, 0, 0});
        dup.push_back(Point{0, 0, 0, 0});
        dup.push_back(Point{2, 0, 0, 0});
        TriangulateResult r = triangulate(dup);
        check(!r.warnings.empty(), "重复点 warning");
        check(r.vertexMap.size() == dup.size(), "重复点 vertexMap 尺寸");
    }

    // ---- 3x3 规则网格：minAngleDeg == 45 ----
    {
        std::vector<Point> grid;
        for (int i = 0; i < 3; ++i)
            for (int j = 0; j < 3; ++j)
                grid.push_back(Point{static_cast<double>(i), static_cast<double>(j), 0, 0});
        TriangulateResult r = triangulate(grid);
        std::string err;
        bool gridOk = r.mesh.validate(&err);
        check(gridOk, (std::string("3x3 网格 validate: ") + err).c_str());
        check(std::fabs(r.quality.minAngleDeg - 45.0) < 1e-6, "3x3 网格 minAngleDeg==45");
        check(emptyCircumcircle(r.mesh), "3x3 网格 空外接圆（允许共圆等号）");
        check(r.vertexMap.size() == 9, "3x3 网格 vertexMap 尺寸");
    }

    if (failures == 0) {
        std::printf("delaunay: 随机点集/空外接圆/确定性/退化输入/规则网格全部通过\n");
        return 0;
    }
    std::printf("delaunay: %d 项失败\n", failures);
    return 1;
}
