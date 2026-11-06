// 增量 Delaunay 构网。
//
// 流程：归一化/吸附去重 → 超三角包裹 → 按输入顺序插入（可见性行走定位 +
// Bowyer-Watson 空腔重连）→ 拆除超三角 → 统计。
//
// 确定性：插入顺序固定；BFS 邻接顺序由面内半边环序决定；incircle==0 时用
// "插入点与对顶点的索引小者视作在圆内" 仲裁；全程无随机数、无指针序依赖。

#include "geoforge/tin/delaunay.h"

#include "geoforge/tin/predicates.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <unordered_map>
#include <vector>

namespace geoforge::tin {
namespace {

struct Pt2 {
    double x;
    double y;
};

// 吸附网格键（量化坐标对）。
struct CellKey {
    std::int64_t i;
    std::int64_t j;
    bool operator==(const CellKey& o) const { return i == o.i && j == o.j; }
};

struct CellKeyHash {
    size_t operator()(const CellKey& k) const
    {
        std::uint64_t a = static_cast<std::uint64_t>(k.i);
        std::uint64_t b = static_cast<std::uint64_t>(k.j);
        a = (a ^ (a >> 30)) * 0xbf58476d1ce4e5b9ull;
        b = (b ^ (b >> 30)) * 0x94d049bb133111ebull;
        a = (a ^ (a >> 27)) * 0x2545f4914f6cdd1dull;
        b = (b ^ (b >> 31)) * 0xff51afd7ed558ccdull;
        return static_cast<size_t>(a ^ (b + 0x9e3779b97f4a7c15ull + (a << 6) + (a >> 2)));
    }
};

} // namespace

TriangulateResult triangulate(const std::vector<Point>& points, const TriangulateOptions& options)
{
    TriangulateResult result;
    result.vertexMap.assign(points.size(), kInvalidIndex);
    const std::uint32_t n = static_cast<std::uint32_t>(points.size());

    if (n == 0) {
        result.warnings.emplace_back("输入为空，无法构网");
        return result;
    }
    if (n < 3) {
        result.warnings.emplace_back("输入点数不足 3 个，无法构网");
        return result;
    }

    // ---- 归一化：平移到 bbox 中心 ----
    double minx = points[0].x, maxx = points[0].x;
    double miny = points[0].y, maxy = points[0].y;
    for (const Point& p : points) {
        minx = std::min(minx, p.x);
        maxx = std::max(maxx, p.x);
        miny = std::min(miny, p.y);
        maxy = std::max(maxy, p.y);
    }
    const double cx = options.normalizeCoordinates ? (minx + maxx) * 0.5 : 0.0;
    const double cy = options.normalizeCoordinates ? (miny + maxy) * 0.5 : 0.0;

    std::vector<Pt2> norm(n);
    for (std::uint32_t i = 0; i < n; ++i)
        norm[i] = Pt2{points[i].x - cx, points[i].y - cy};

    // ---- 吸附去重：同格合并，保留首个 ----
    const double spacing = options.minSpacingMeters;
    std::unordered_map<CellKey, std::uint32_t, CellKeyHash> cellOwner;
    cellOwner.reserve(n * 2);
    std::vector<std::uint32_t> keptOf(n, kInvalidIndex); // 输入 i → 保留序号
    std::vector<std::uint32_t> inputOf;                  // 保留序号 → 输入 i
    std::uint32_t merged = 0;
    for (std::uint32_t i = 0; i < n; ++i) {
        CellKey key;
        if (spacing > 0.0) {
            key.i = static_cast<std::int64_t>(std::llround(norm[i].x / spacing));
            key.j = static_cast<std::int64_t>(std::llround(norm[i].y / spacing));
        } else {
            key.i = static_cast<std::int64_t>(std::llround(norm[i].x));
            key.j = static_cast<std::int64_t>(std::llround(norm[i].y));
        }
        auto it = cellOwner.find(key);
        if (it != cellOwner.end()) {
            keptOf[i] = it->second;
            ++merged;
        } else {
            std::uint32_t idx = static_cast<std::uint32_t>(inputOf.size());
            cellOwner.emplace(key, idx);
            keptOf[i] = idx;
            inputOf.push_back(i);
        }
    }
    if (merged > 0)
        result.warnings.emplace_back("合并了 " + std::to_string(merged) + " 个间距小于阈值的重复点");

    const std::uint32_t m = static_cast<std::uint32_t>(inputOf.size());
    if (m < 3) {
        result.warnings.emplace_back("去重后点数不足 3 个，无法构网");
        return result;
    }

    // ---- 非共线检查：任找一对不重合点 + 一个线外点 ----
    std::uint32_t p0 = 0, p1 = kInvalidIndex, p2 = kInvalidIndex;
    for (std::uint32_t i = 1; i < m; ++i) {
        if (norm[inputOf[i]].x != norm[inputOf[p0]].x ||
            norm[inputOf[i]].y != norm[inputOf[p0]].y) {
            p1 = i;
            break;
        }
    }
    if (p1 != kInvalidIndex) {
        const Pt2& A = norm[inputOf[p0]];
        const Pt2& B = norm[inputOf[p1]];
        double pa[2] = {A.x, A.y};
        double pb[2] = {B.x, B.y};
        for (std::uint32_t i = 0; i < m; ++i) {
            if (i == p0 || i == p1)
                continue;
            double pc[2] = {norm[inputOf[i]].x, norm[inputOf[i]].y};
            if (orient2d(pa, pb, pc) != 0.0) {
                p2 = i;
                break;
            }
        }
    }
    if (p2 == kInvalidIndex) {
        result.warnings.emplace_back("全部点共线（或重合），无法构成三角形");
        return result;
    }

    // ---- 超三角：bbox 外接放大 10 倍 ----
    double r = std::max(maxx - minx, maxy - miny) * 0.5;
    if (r <= 0.0)
        r = 1.0;
    const double R = r * 10.0;
    HalfEdgeMesh& mesh = result.mesh;
    const std::uint32_t s0 = mesh.addVertex(-2.0 * R, -R, 0.0);
    const std::uint32_t s1 = mesh.addVertex(2.0 * R, -R, 0.0);
    const std::uint32_t s2 = mesh.addVertex(0.0, 3.0 * R, 0.0);
    std::uint32_t lastFace = mesh.addFace(s0, s1, s2);

    // ---- 增量插入 ----
    std::vector<std::uint32_t> meshVertexOf(m, kInvalidIndex); // 保留序号 → 网格顶点
    std::vector<std::uint32_t> faceStamp;                      // BFS 标记数组（stamp 模式）
    std::uint32_t stamp = 0;                                   // 当前 BFS 轮次唯一值
    std::vector<std::uint32_t> bfsQueue;
    std::vector<std::uint32_t> cavity;
    struct HoleEdge {
        std::uint32_t a, b; // 空腔内侧方向的定向边（a→b 属于空腔面，ccw）
    };
    std::vector<HoleEdge> holeEdges;

    for (std::uint32_t ki = 0; ki < m; ++ki) {
        const std::uint32_t src = inputOf[ki];
        const double px = norm[src].x;
        const double py = norm[src].y;
        const double p[2] = {px, py};

        // 定位：可见性行走（共线视作命中当前面）。
        std::uint32_t f = lastFace;
        if (!mesh.isAliveFace(f)) {
            std::vector<std::uint32_t> af = mesh.aliveFaces();
            f = af.empty() ? kInvalidIndex : af[0];
        }
        bool found = false;
        if (f != kInvalidIndex) {
            const std::uint32_t maxSteps = mesh.faceCount() * 2 + 16;
            for (std::uint32_t step = 0; step < maxSteps && !found; ++step) {
                std::vector<std::uint32_t> hs = mesh.faceHalfEdges(f);
                bool allInside = true;
                for (std::uint32_t h : hs) {
                    const HalfEdgeMesh::HalfEdge& e = mesh.halfEdges()[h];
                    std::uint32_t o = e.origin;
                    std::uint32_t d = mesh.halfEdges()[e.twin].origin;
                    const HalfEdgeMesh::Vertex& A = mesh.vertices()[o];
                    const HalfEdgeMesh::Vertex& B = mesh.vertices()[d];
                    double pa[2] = {A.x, A.y};
                    double pb[2] = {B.x, B.y};
                    if (orient2d(pa, pb, p) < 0.0) {
                        std::uint32_t t = e.twin;
                        if (mesh.halfEdges()[t].face != kInvalidIndex) {
                            f = mesh.halfEdges()[t].face;
                            allInside = false;
                            break;
                        }
                        // 穿出边界：不应发生（点在超三角内），按当前面处理。
                    }
                }
                if (allInside)
                    found = true;
            }
        }
        if (!found) {
            result.warnings.emplace_back("点定位失败，跳过插入");
            continue;
        }

        // 与现有顶点重合（未被吸附捕获的零距离对）：合并到该顶点。
        std::vector<std::uint32_t> fvs = mesh.faceVertices(f);
        std::uint32_t dupOf = kInvalidIndex;
        for (std::uint32_t v : fvs) {
            const HalfEdgeMesh::Vertex& V = mesh.vertices()[v];
            if (V.x == px && V.y == py)
                dupOf = v;
        }
        if (dupOf != kInvalidIndex) {
            meshVertexOf[ki] = dupOf;
            continue;
        }

        const std::uint32_t v = mesh.addVertex(px, py, 0.0, points[src].flags);
        meshVertexOf[ki] = v;

        // Bowyer-Watson：BFS 收集 incircle>0（或 ==0 且插入点索引小于对顶点）的面。
        if (faceStamp.size() < mesh.faces().size())
            faceStamp.resize(mesh.faces().size() * 2 + 16, 0);
        ++stamp;
        if (stamp == 0) {
            stamp = 1; // 避免和初始 0 值混淆
            // 极端情况：uint32 溢出重置时，把已标记的 face 全清（罕见，几乎不会发生）
            std::fill(faceStamp.begin(), faceStamp.end(), 0u);
        }
        bfsQueue.clear();
        cavity.clear();
        holeEdges.clear();

        auto inCavity = [&](std::uint32_t g, std::uint32_t opposite) {
            std::vector<std::uint32_t> gvs = mesh.faceVertices(g);
            const HalfEdgeMesh::Vertex& A = mesh.vertices()[gvs[0]];
            const HalfEdgeMesh::Vertex& B = mesh.vertices()[gvs[1]];
            const HalfEdgeMesh::Vertex& C = mesh.vertices()[gvs[2]];
            double pa[2] = {A.x, A.y};
            double pb[2] = {B.x, B.y};
            double pc[2] = {C.x, C.y};
            double d = incircle(pa, pb, pc, p);
            if (d > 0.0)
                return true;
            if (d < 0.0)
                return false;
            // 退化仲裁：索引小者"在圆内"，保证确定性且不死循环。
            return v < opposite;
        };

        faceStamp[f] = stamp;
        bfsQueue.push_back(f);
        for (size_t qi = 0; qi < bfsQueue.size(); ++qi) {
            std::uint32_t g = bfsQueue[qi];
            cavity.push_back(g);
            std::vector<std::uint32_t> hs = mesh.faceHalfEdges(g);
            for (std::uint32_t h : hs) {
                const HalfEdgeMesh::HalfEdge& e = mesh.halfEdges()[h];
                std::uint32_t t = e.twin;
                std::uint32_t g2 = mesh.halfEdges()[t].face;
                if (g2 == kInvalidIndex) {
                    holeEdges.push_back(HoleEdge{e.origin, mesh.halfEdges()[t].origin});
                    continue;
                }
                if (faceStamp[g2] == stamp)
                    continue;
                std::uint32_t opposite = mesh.halfEdges()[mesh.halfEdges()[t].prev].origin;
                if (inCavity(g2, opposite)) {
                    faceStamp[g2] = stamp;
                    bfsQueue.push_back(g2);
                } else {
                    holeEdges.push_back(HoleEdge{e.origin, mesh.halfEdges()[t].origin});
                }
            }
        }

        // 拆空腔 → 沿空腔边界重连。
        for (std::uint32_t g : cavity)
            mesh.removeFace(g);
        std::uint32_t newFace = kInvalidIndex;
        for (const HoleEdge& he : holeEdges) {
            std::uint32_t nf = mesh.addFace(he.a, he.b, v);
            if (nf != kInvalidIndex)
                newFace = nf;
        }
        if (newFace != kInvalidIndex)
            lastFace = newFace;
    }

    // ---- 拆除超三角：删去所有含超顶点的面，再墓碑化超顶点 ----
    {
        std::vector<std::uint32_t> doomed;
        for (std::uint32_t f : mesh.aliveFaces()) {
            std::vector<std::uint32_t> vs = mesh.faceVertices(f);
            bool hasSuper = false;
            for (std::uint32_t vtx : vs)
                hasSuper = hasSuper || vtx == s0 || vtx == s1 || vtx == s2;
            if (hasSuper)
                doomed.push_back(f);
        }
        for (std::uint32_t f : doomed)
            mesh.removeFace(f);
        mesh.removeVertex(s0);
        mesh.removeVertex(s1);
        mesh.removeVertex(s2);
    }

    // 边界顶点标记 + 反归一化。
    for (std::uint32_t h = 0; h < mesh.halfEdges().size(); ++h) {
        const HalfEdgeMesh::HalfEdge& e = mesh.halfEdges()[h];
        if (e.origin != kInvalidIndex && e.face == kInvalidIndex)
            mesh.vertices()[e.origin].flags |= vertex_flags::kBoundary;
    }
    if (options.normalizeCoordinates) {
        for (HalfEdgeMesh::Vertex& vtx : mesh.vertices()) {
            vtx.x += cx;
            vtx.y += cy;
        }
    }

    // ---- 输出映射与统计 ----
    for (std::uint32_t i = 0; i < n; ++i)
        result.vertexMap[i] = meshVertexOf[keptOf[i]];
    result.topology = mesh.topologyStats();
    result.quality = computeQualityStats(mesh);
    if (result.topology.faceCount == 0)
        result.warnings.emplace_back("构网结果为空");
    return result;
}

} // namespace geoforge::tin
