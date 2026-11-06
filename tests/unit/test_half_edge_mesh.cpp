// 半边网格测试：单三角形、面内插点、共享边四边形、翻转（成功/三类失败）、
// 删面边界环，以及随机插入 200 点 + 随机翻转后的不变式。
#include <geoforge/tin/half_edge_mesh.h>

#include <array>
#include <cstdio>
#include <random>
#include <string>
#include <vector>

using geoforge::tin::HalfEdgeMesh;
using geoforge::tin::kInvalidIndex;

static int failures = 0;

static void check(bool condition, const char* what)
{
    if (!condition) {
        std::printf("FAIL %s\n", what);
        ++failures;
    }
}

static bool valid(HalfEdgeMesh& m, const char* what)
{
    std::string err;
    bool ok = m.validate(&err);
    if (!ok)
        std::printf("FAIL %s: %s\n", what, err.c_str());
    return ok;
}

int main()
{
    // ---- 单三角形 ----
    {
        HalfEdgeMesh m;
        std::uint32_t a = m.addVertex(0, 0);
        std::uint32_t b = m.addVertex(1, 0);
        std::uint32_t c = m.addVertex(0, 1);
        std::uint32_t f = m.addFace(a, b, c);
        check(f != kInvalidIndex, "单三角形 addFace 成功");
        check(valid(m, "单三角形 validate"), "单三角形 validate");
        check(m.vertexCount() == 3 && m.faceCount() == 1, "单三角形 V=3 F=1");
        check(m.edgeCount() == 3, "单三角形 E=3");
        auto rings = m.traceBoundary();
        check(rings.size() == 1 && rings[0].size() == 3, "单三角形边界环 1 条 3 顶点");
        auto topo = m.topologyStats();
        check(topo.eulerCharacteristic == 1, "单三角形欧拉=1");

        // 非流形：同向重复面
        check(m.addFace(a, b, c) == kInvalidIndex, "重复同向面被拒绝");

        // ---- 面内插点：一分为三 ----
        std::uint32_t v = m.addVertex(0.2, 0.2);
        std::uint32_t nf = m.insertVertexInFace(f, v);
        check(nf != kInvalidIndex, "insertVertexInFace 成功");
        check(m.vertexCount() == 4 && m.faceCount() == 3, "插点后 V=4 F=3");
        check(valid(m, "插点后 validate"), "插点后 validate");
        check(m.topologyStats().eulerCharacteristic == 1, "插点后欧拉=1");
        auto rings2 = m.traceBoundary();
        check(rings2.size() == 1 && rings2[0].size() == 3, "插点后边界环仍 3 顶点");
    }

    // ---- 两个 addFace 拼四边形（共享边）----
    {
        HalfEdgeMesh m;
        std::uint32_t a = m.addVertex(0, 0);
        std::uint32_t b = m.addVertex(2, 0);
        std::uint32_t c = m.addVertex(0, 2);
        std::uint32_t d = m.addVertex(2, 2);
        std::uint32_t f1 = m.addFace(a, b, c); // (0,0)(2,0)(0,2)
        check(f1 != kInvalidIndex, "四边形面 1");
        std::uint32_t f2 = m.addFace(c, b, d); // (0,2)(2,0)(2,2)，共享边 b-c（正方形对角线）
        check(f2 != kInvalidIndex, "四边形面 2（共享边缝合）");
        check(valid(m, "四边形 validate"), "四边形 validate");
        check(m.faceCount() == 2 && m.edgeCount() == 5, "四边形 F=2 E=5");
        auto rings = m.traceBoundary();
        check(rings.size() == 1 && rings[0].size() == 4, "四边形边界环 4 顶点");
        check(m.topologyStats().eulerCharacteristic == 1, "四边形欧拉=1");

        // 凸四边形 flipEdge：找到共享内部边
        std::uint32_t diag = kInvalidIndex;
        for (std::uint32_t h = 0; h < m.halfEdges().size(); ++h) {
            const auto& e = m.halfEdges()[h];
            if (e.origin != kInvalidIndex && e.face != kInvalidIndex &&
                m.halfEdges()[e.twin].face != kInvalidIndex) {
                diag = h;
                break;
            }
        }
        check(diag != kInvalidIndex, "找到内部对角线半边");
        check(m.flipEdge(diag), "凸四边形 flipEdge 成功");
        check(valid(m, "翻转后 validate"), "翻转后 validate");
        check(m.flipEdge(diag), "再次翻转还原");
        check(valid(m, "还原后 validate"), "还原后 validate");

        // 边界半边翻转被拒绝
        std::uint32_t bh = kInvalidIndex;
        for (std::uint32_t h = 0; h < m.halfEdges().size(); ++h) {
            const auto& e = m.halfEdges()[h];
            if (e.origin != kInvalidIndex && e.face == kInvalidIndex) {
                bh = h;
                break;
            }
        }
        check(bh != kInvalidIndex && !m.flipEdge(bh), "边界半边 flipEdge 返回 false");

        // 约束标记边翻转被拒绝
        m.halfEdges()[diag].flags |= geoforge::tin::edge_flags::kConstrained;
        check(!m.flipEdge(diag), "约束边 flipEdge 返回 false");
        m.halfEdges()[diag].flags = 0;
        check(m.flipEdge(diag), "解除约束后可翻转");
    }

    // ---- 非凸四边形 flipEdge 返回 false ----
    {
        HalfEdgeMesh m;
        // 四边形 (b,c,a,d) 在 a 处为凹角：d 位于 a 的左下方。
        std::uint32_t a = m.addVertex(0, 0);
        std::uint32_t b = m.addVertex(2, 0);
        std::uint32_t c = m.addVertex(0, 2);
        std::uint32_t d = m.addVertex(-1, -0.5);
        std::uint32_t f1 = m.addFace(a, b, c);
        std::uint32_t f2 = m.addFace(b, a, d); // 共享边 a-b，四边形 (b,c,a,d) 非凸
        check(f1 != kInvalidIndex && f2 != kInvalidIndex, "非凸四边形两面建立");
        check(valid(m, "非凸四边形 validate"), "非凸四边形 validate");
        std::uint32_t diag = kInvalidIndex;
        for (std::uint32_t h = 0; h < m.halfEdges().size(); ++h) {
            const auto& e = m.halfEdges()[h];
            if (e.origin != kInvalidIndex && e.face != kInvalidIndex &&
                m.halfEdges()[e.twin].face != kInvalidIndex) {
                diag = h;
                break;
            }
        }
        check(diag != kInvalidIndex && !m.flipEdge(diag), "非凸四边形 flipEdge 返回 false");
        check(valid(m, "非凸拒绝后 validate"), "非凸拒绝后 validate");

        // removeFace：删去第二个面 → 回到单三角形
        m.removeFace(f2);
        check(valid(m, "removeFace 后 validate"), "removeFace 后 validate");
        check(m.faceCount() == 1, "removeFace 后 F=1");
        auto rings = m.traceBoundary();
        check(rings.size() == 1 && rings[0].size() == 3, "removeFace 后边界环 3 顶点");
    }

    // ---- 随机插入 200 点 + 随机翻转 ----
    {
        HalfEdgeMesh m;
        std::mt19937 rng(20261105);
        // 外框
        std::uint32_t a = m.addVertex(-10, -10);
        std::uint32_t b = m.addVertex(10, -10);
        std::uint32_t c = m.addVertex(10, 10);
        std::uint32_t d = m.addVertex(-10, 10);
        m.addFace(a, b, c);
        m.addFace(a, c, d);
        check(valid(m, "随机测试初始 validate"), "随机测试初始 validate");

        std::uniform_real_distribution<double> U(-9.0, 9.0);
        for (int i = 0; i < 200; ++i) {
            auto faces = m.aliveFaces();
            std::uniform_int_distribution<size_t> pick(0, faces.size() - 1);
            std::uint32_t f = faces[pick(rng)];
            std::uint32_t v = m.addVertex(U(rng), U(rng));
            if (m.insertVertexInFace(f, v) == kInvalidIndex) {
                std::printf("FAIL 第 %d 次 insertVertexInFace 失败\n", i);
                ++failures;
                break;
            }
        }
        check(m.vertexCount() == 204, "随机插入后 V=204");
        check(valid(m, "随机插入 200 点后 validate"), "随机插入 200 点后 validate");
        check(m.topologyStats().eulerCharacteristic == 1, "随机插入后欧拉=1");

        // 随机翻转若干次（失败不影响不变式）
        for (int i = 0; i < 500; ++i) {
            std::uniform_int_distribution<std::uint32_t> pick(
                0, static_cast<std::uint32_t>(m.halfEdges().size() - 1));
            m.flipEdge(pick(rng));
        }
        check(valid(m, "随机翻转后 validate"), "随机翻转后 validate");
        check(m.topologyStats().eulerCharacteristic == 1, "随机翻转后欧拉=1");
        auto rings = m.traceBoundary();
        check(rings.size() == 1 && rings[0].size() == 4, "随机测试边界环为外框 4 顶点");
    }

    // ---- 查边/约束标记/批量增删/孤立点清理 ----
    {
        HalfEdgeMesh m;
        std::uint32_t a = m.addVertex(0, 0);
        std::uint32_t b = m.addVertex(2, 0);
        std::uint32_t c = m.addVertex(0, 2);
        std::uint32_t d = m.addVertex(2, 2);
        check(m.findHalfEdge(a, b) == kInvalidIndex, "空网格 findHalfEdge 无效");

        const std::vector<std::array<std::uint32_t, 3>> tris = {{{a, b, c}}, {{c, b, d}}};
        const std::vector<std::uint32_t> fs = m.addFaces(tris);
        check(fs.size() == 2 && fs[0] != kInvalidIndex && fs[1] != kInvalidIndex,
              "addFaces 批量建面");
        check(valid(m, "addFaces 后 validate"), "addFaces 后 validate");
        check(m.faceCount() == 2 && m.edgeCount() == 5, "addFaces 后 F=2 E=5");

        const std::uint32_t ab = m.findHalfEdge(a, b);
        const std::uint32_t ba = m.findHalfEdge(b, a);
        const std::uint32_t bc = m.findHalfEdge(b, c);
        check(ab != kInvalidIndex && ba != kInvalidIndex, "findHalfEdge 双向命中");
        check(m.halfEdges()[ab].twin == ba, "findHalfEdge 正反互为 twin");
        check(m.findHalfEdge(a, c) != kInvalidIndex, "findHalfEdge 命中边界半边");
        check(m.findHalfEdge(a, d) == kInvalidIndex, "findHalfEdge 不存在的边返回无效");

        check(!m.isConstrained(ab), "初始未约束");
        m.setConstrained(ab);
        check(m.isConstrained(ab) && m.isConstrained(ba), "setConstrained 同步 twin");
        m.setConstrained(ab, false);
        check(!m.isConstrained(ab) && !m.isConstrained(ba), "清除约束同步 twin");
        m.setConstrained(bc);
        check(valid(m, "约束标记后 validate"), "约束标记后 validate（twin 一致）");

        // 孤立点清理
        std::uint32_t orphan = m.addVertex(9, 9);
        check(m.vertexCount() == 5, "加孤立点后 V=5");
        check(m.pruneIsolatedVertices() == 1, "pruneIsolatedVertices 清理 1 个");
        check(m.vertexCount() == 4 && !m.isAliveVertex(orphan), "孤立点被墓碑化");
        check(valid(m, "清理后 validate"), "清理后 validate");

        m.removeFaces(fs);
        check(valid(m, "removeFaces 批量删面后 validate"), "removeFaces 后 validate");
        check(m.faceCount() == 0, "removeFaces 后 F=0");
    }

    // ---- splitEdge：内部边一分为四 ----
    {
        HalfEdgeMesh m;
        std::uint32_t a = m.addVertex(0, 0);
        std::uint32_t b = m.addVertex(2, 0);
        std::uint32_t c = m.addVertex(0, 2);
        std::uint32_t d = m.addVertex(2, 2);
        m.addFace(a, b, c);
        m.addFace(c, b, d); // 共享对角线 b-c
        const std::uint32_t bc = m.findHalfEdge(b, c);
        check(bc != kInvalidIndex, "内部对角线存在");
        m.setConstrained(bc);

        const std::uint32_t mid = m.splitEdge(bc, 0.5);
        check(mid != kInvalidIndex && m.isAliveVertex(mid), "splitEdge 内部边返回新顶点");
        check(m.vertexCount() == 5 && m.faceCount() == 4 && m.edgeCount() == 8,
              "内部切边后 V=5 F=4 E=8");
        check(valid(m, "内部切边后 validate"), "内部切边后 validate");
        check(m.topologyStats().eulerCharacteristic == 1, "内部切边后欧拉=1");
        check(m.findHalfEdge(b, mid) != kInvalidIndex && m.findHalfEdge(mid, c) != kInvalidIndex,
              "内部切边后边被替换为两段");
        check(m.findHalfEdge(b, c) == kInvalidIndex, "内部切边后原边消失");
        check(m.isConstrained(m.findHalfEdge(b, mid)) && m.isConstrained(m.findHalfEdge(mid, c)),
              "内部切边后两段继承约束");
        check(m.vertices()[mid].x == 1.0 && m.vertices()[mid].y == 1.0, "内部切边坐标插值");
        auto rings = m.traceBoundary();
        check(rings.size() == 1 && rings[0].size() == 4, "内部切边后边界环仍 4 顶点");
    }

    // ---- splitEdge：边界边单侧二分 + 多边界环 validate ----
    {
        HalfEdgeMesh m;
        std::uint32_t a = m.addVertex(0, 0);
        std::uint32_t b = m.addVertex(4, 0);
        std::uint32_t c = m.addVertex(0, 4);
        m.addFace(a, b, c);
        const std::uint32_t ab = m.findHalfEdge(a, b);
        check(ab != kInvalidIndex, "边界边 a-b 存在");

        const std::uint32_t mid = m.splitEdge(ab, 0.25);
        check(mid != kInvalidIndex, "splitEdge 边界边返回新顶点");
        check(m.vertexCount() == 4 && m.faceCount() == 2 && m.edgeCount() == 5,
              "边界切边后 V=4 F=2 E=5");
        check(valid(m, "边界切边后 validate"), "边界切边后 validate");
        check((m.vertices()[mid].flags & geoforge::tin::vertex_flags::kBoundary) != 0,
              "边界新顶点带边界标记");
        check(m.vertices()[mid].x == 1.0 && m.vertices()[mid].y == 0.0, "边界切边坐标插值");
        auto rings = m.traceBoundary();
        check(rings.size() == 1 && rings[0].size() == 4, "边界切边后边界环 4 顶点");
    }
    {
        // 单个连通分量含一个孔洞：两条边界环，欧拉=0。
        HalfEdgeMesh m;
        const std::uint32_t o0 = m.addVertex(0, 0);
        const std::uint32_t o1 = m.addVertex(3, 0);
        const std::uint32_t o2 = m.addVertex(3, 3);
        const std::uint32_t o3 = m.addVertex(0, 3);
        const std::uint32_t i0 = m.addVertex(1, 1);
        const std::uint32_t i1 = m.addVertex(2, 1);
        const std::uint32_t i2 = m.addVertex(2, 2);
        const std::uint32_t i3 = m.addVertex(1, 2);
        const std::uint32_t outer[4] = {o0, o1, o2, o3};
        const std::uint32_t inner[4] = {i0, i1, i2, i3};
        std::vector<std::array<std::uint32_t, 3>> tris;
        for (int i = 0; i < 4; ++i) {
            const int j = (i + 1) % 4;
            tris.push_back({outer[i], outer[j], inner[j]});
            tris.push_back({outer[i], inner[j], inner[i]});
        }
        const std::vector<std::uint32_t> fs = m.addFaces(tris);
        bool allOk = fs.size() == 8;
        for (std::uint32_t f : fs)
            allOk = allOk && f != kInvalidIndex;
        check(allOk, "环形网格 8 面全部建立");
        check(valid(m, "环形网格 validate"), "环形网格 validate");
        check(m.boundaryRingCount() == 2, "环形网格边界环 2 条");
        check(m.topologyStats().eulerCharacteristic == 0, "环形网格欧拉=0");
        auto rings = m.traceBoundary();
        check(rings.size() == 2 && rings[0].size() == 4 && rings[1].size() == 4,
              "环形网格两条 4 顶点边界环");
    }

    if (failures == 0) {
        std::printf("halfedge: 单三角形/插点/四边形/翻转/删面/查边/约束/批量/切边/清理/多环/随机压力全部通过\n");
        return 0;
    }
    std::printf("halfedge: %d 项失败\n", failures);
    return 1;
}
