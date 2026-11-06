// 约束段恢复：沿线段行进收集被穿过的三角形（空腔），删除后用两条边界链分别耳切
// 重三角化，最后把 a-b 标记为约束边并做局部 Lawson 合法化。
//
// 与 Sloan 反复翻转相比，空腔法的步数有界、结果确定，且天然处理"线段经过已有顶点"
// （在顶点处递归拆成两段），对应旧 TinMesher 修订记录中特征线重合/退化的失效场景。

#include "segment_recovery.h"

#include "cdt_util.h"
#include "geoforge/tin/predicates.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <unordered_map>
#include <string>
#include <vector>

namespace geoforge::tin::detail {
namespace {

using Mesh = HalfEdgeMesh;

const double* P(const Mesh& m, std::uint32_t v)
{
    return &m.vertices()[v].x;
}

Point pointOf(const Mesh& m, std::uint32_t v)
{
    const Mesh::Vertex& mv = m.vertices()[v];
    return Point{mv.x, mv.y, mv.z, 0};
}

double orientV(const Mesh& m, std::uint32_t a, std::uint32_t b, std::uint32_t c)
{
    return orient2d(P(m, a), P(m, b), P(m, c));
}

std::uint32_t dest(const Mesh& m, std::uint32_t h)
{
    return m.halfEdges()[m.halfEdges()[h].twin].origin;
}

bool validVertex(const Mesh& m, std::uint32_t v)
{
    return m.isAliveVertex(v) && m.vertices()[v].outgoing != kInvalidIndex;
}

// 在顶点 a 周围找包含 b 方向的扇形面；若 b 方向恰好经过已有顶点，通过 through 返回。
// 直接枚举 a 的每个相邻面（含边界侧的 twin 面），检查方向 a→b 是否落在该面的扇形内。
// 相比绕点旋转，避免边界扇区/退化扇区下的遍历终止问题；半边区数量级下开销可接受。
bool findStartFace(const Mesh& m, std::uint32_t a, std::uint32_t b, std::uint32_t& face,
                   std::uint32_t& through)
{
    face = kInvalidIndex;
    through = kInvalidIndex;
    for (std::uint32_t h = 0; h < m.halfEdges().size(); ++h) {
        if (!m.isAliveHalfEdge(h) || m.halfEdges()[h].origin != a)
            continue;
        const HalfEdgeMesh::HalfEdge& e = m.halfEdges()[h];
        std::uint32_t sectorFace = e.face;
        std::uint32_t y = kInvalidIndex;
        if (sectorFace != kInvalidIndex) {
            y = dest(m, e.next);
        } else {
            const std::uint32_t t = e.twin;
            if (!m.isAliveHalfEdge(t) || m.halfEdges()[t].face == kInvalidIndex)
                continue;
            sectorFace = m.halfEdges()[t].face;
            y = dest(m, m.halfEdges()[t].next); // a→z
        }
        const std::uint32_t x = dest(m, h);
        if (x == b || y == b)
            return false; // 边已存在（调用方应先查）

        // 目标方向与扇形边界射线共线：只有落在 a-b 段内部才算"过点"，
        // 反向/越过的共线边不属于该扇形（否则会在 180° 处误命中相邻扇形）。
        const double sx = orientV(m, a, b, x);
        const double sy = orientV(m, a, b, y);
        if (sx == 0.0) {
            if (pointOnSegment(pointOf(m, x), pointOf(m, a), pointOf(m, b))) {
                through = x;
                return true;
            }
            continue;
        }
        if (sy == 0.0) {
            if (pointOnSegment(pointOf(m, y), pointOf(m, a), pointOf(m, b))) {
                through = y;
                return true;
            }
            continue;
        }
        if (orientV(m, a, x, b) > 0.0 && orientV(m, a, y, b) < 0.0) {
            face = sectorFace;
            return true;
        }
    }
    return false;
}

bool pointInTriangle(const Mesh& m, std::uint32_t p, std::uint32_t a, std::uint32_t b,
                     std::uint32_t c)
{
    return orientV(m, a, b, p) >= 0.0 && orientV(m, b, c, p) >= 0.0 &&
           orientV(m, c, a, p) >= 0.0;
}

bool triangulateChain(const Mesh& m, std::vector<std::uint32_t> chain,
                      std::vector<std::array<std::uint32_t, 3>>& out)
{
    if (chain.size() < 3)
        return false;

    // 有符号面积（以首点为原点，减小大坐标下的乘法量级）。
    const Mesh::Vertex& o = m.vertices()[chain[0]];
    double area2 = 0.0;
    for (std::size_t i = 0; i < chain.size(); ++i) {
        const Mesh::Vertex& p = m.vertices()[chain[i]];
        const Mesh::Vertex& q = m.vertices()[chain[(i + 1) % chain.size()]];
        area2 += (p.x - o.x) * (q.y - o.y) - (q.x - o.x) * (p.y - o.y);
    }
    if (area2 < 0.0)
        std::reverse(chain.begin(), chain.end());
    else if (area2 == 0.0)
        return false;

    std::vector<std::uint32_t> poly = chain;
    while (poly.size() > 3) {
        bool earFound = false;
        const std::size_t n = poly.size();
        for (std::size_t i = 0; i < n; ++i) {
            const std::uint32_t prev = poly[(i + n - 1) % n];
            const std::uint32_t cur = poly[i];
            const std::uint32_t next = poly[(i + 1) % n];
            if (orientV(m, prev, cur, next) <= 0.0)
                continue; // 非严格凸耳
            bool contains = false;
            for (std::size_t j = 0; j < n; ++j) {
                const std::uint32_t v = poly[j];
                if (v == prev || v == cur || v == next)
                    continue;
                if (pointInTriangle(m, v, prev, cur, next)) {
                    contains = true;
                    break;
                }
            }
            if (contains)
                continue;
            out.push_back({prev, cur, next});
            poly.erase(poly.begin() + static_cast<std::ptrdiff_t>(i));
            earFound = true;
            break;
        }
        if (!earFound)
            return false;
    }
    if (orientV(m, poly[0], poly[1], poly[2]) <= 0.0)
        return false;
    out.push_back({poly[0], poly[1], poly[2]});
    return true;
}

void legalize(Mesh& m, const std::vector<std::uint32_t>& faces)
{
    std::vector<std::uint32_t> stack;
    for (std::uint32_t f : faces) {
        if (!m.isAliveFace(f))
            continue;
        for (std::uint32_t h : m.faceHalfEdges(f))
            stack.push_back(h);
    }
    const std::uint32_t maxSteps =
        static_cast<std::uint32_t>(faces.size()) * 12u + 64u;
    for (std::uint32_t step = 0; step < maxSteps && !stack.empty(); ++step) {
        const std::uint32_t h = stack.back();
        stack.pop_back();
        if (!m.isAliveHalfEdge(h))
            continue;
        const auto& e = m.halfEdges()[h];
        if (e.face == kInvalidIndex)
            continue;
        const std::uint32_t t = e.twin;
        if (!m.isAliveHalfEdge(t) || m.halfEdges()[t].face == kInvalidIndex)
            continue;
        if (m.isConstrained(h))
            continue;
        const std::uint32_t a = e.origin;
        const std::uint32_t b = m.halfEdges()[t].origin;
        const std::uint32_t c = m.halfEdges()[e.prev].origin;
        const std::uint32_t d = m.halfEdges()[m.halfEdges()[t].prev].origin;
        if (orientV(m, a, b, c) <= 0.0)
            continue;
        if (incircle(P(m, a), P(m, b), P(m, c), P(m, d)) <= 0.0)
            continue;
        if (!m.flipEdge(h))
            continue;
        stack.push_back(h);
        stack.push_back(m.halfEdges()[h].twin);
        stack.push_back(m.halfEdges()[h].next);
        stack.push_back(m.halfEdges()[h].prev);
    }
}

bool walk(const std::unordered_map<std::uint32_t, std::uint32_t>& nextOf, std::uint32_t from,
          std::uint32_t to, std::vector<std::uint32_t>& out)
{
    out.clear();
    out.push_back(from);
    std::uint32_t cur = from;
    const std::uint32_t maxSteps = static_cast<std::uint32_t>(nextOf.size()) + 1;
    for (std::uint32_t step = 0; step < maxSteps; ++step) {
        if (cur == to)
            return true;
        auto it = nextOf.find(cur);
        if (it == nextOf.end())
            return false;
        cur = it->second;
        out.push_back(cur);
    }
    return false;
}

bool recoverImpl(Mesh& mesh, std::uint32_t a, std::uint32_t b,
                 std::vector<std::string>& warnings, int depth)
{
    if (depth > 64) {
        warnings.emplace_back("约束段拆分深度超限");
        return false;
    }
    if (a == b)
        return true;
    if (!validVertex(mesh, a) || !validVertex(mesh, b)) {
        warnings.emplace_back("约束段端点不存在或已孤立");
        return false;
    }
    if (mesh.findHalfEdge(a, b) != kInvalidIndex ||
        mesh.findHalfEdge(b, a) != kInvalidIndex) {
        mesh.setConstrained(mesh.findHalfEdge(a, b));
        return true;
    }

    std::uint32_t face = kInvalidIndex;
    std::uint32_t through = kInvalidIndex;
    if (!findStartFace(mesh, a, b, face, through)) {
        warnings.emplace_back("约束段起点扇形定位失败");
        return false;
    }
    if (through != kInvalidIndex) {
        return recoverImpl(mesh, a, through, warnings, depth + 1) &&
               recoverImpl(mesh, through, b, warnings, depth + 1);
    }

    std::vector<std::uint32_t> cavity;
    std::uint32_t entry = kInvalidIndex;
    bool reached = false;
    const std::uint32_t maxSteps = mesh.faceCount() + 2;
    for (std::uint32_t step = 0; step < maxSteps && face != kInvalidIndex; ++step) {
        cavity.push_back(face);
        const std::vector<std::uint32_t> vs = mesh.faceVertices(face);
        if (std::find(vs.begin(), vs.end(), b) != vs.end()) {
            reached = true;
            break;
        }

        // 线段恰好穿过当前面的某个顶点：在该顶点拆段后递归。
        for (std::uint32_t v : vs) {
            if (v == a || v == b)
                continue;
            if (orientV(mesh, a, b, v) == 0.0 &&
                pointOnSegment(pointOf(mesh, v), pointOf(mesh, a), pointOf(mesh, b))) {
                return recoverImpl(mesh, a, v, warnings, depth + 1) &&
                       recoverImpl(mesh, v, b, warnings, depth + 1);
            }
        }

        std::uint32_t exit = kInvalidIndex;
        for (std::uint32_t h : mesh.faceHalfEdges(face)) {
            if (h == entry)
                continue;
            const std::uint32_t u = mesh.halfEdges()[h].origin;
            const std::uint32_t w = dest(mesh, h);
            if (u == a || w == a || u == b || w == b)
                continue;
            const double s1 = orientV(mesh, a, b, u);
            const double s2 = orientV(mesh, a, b, w);
            const double s3 = orientV(mesh, u, w, a);
            const double s4 = orientV(mesh, u, w, b);
            if (s1 * s2 < 0.0 && s3 * s4 < 0.0) {
                exit = h;
                break;
            }
        }
        if (exit == kInvalidIndex)
            break;
        entry = mesh.halfEdges()[exit].twin;
        face = mesh.halfEdges()[entry].face;
    }
    if (!reached) {
        warnings.emplace_back("约束段行进未到达终点");
        return false;
    }

    // 空腔边界（以空腔内侧为正方向）。
    std::vector<char> inCavity(mesh.faces().size(), 0);
    for (std::uint32_t f : cavity)
        inCavity[f] = 1;
    std::unordered_map<std::uint32_t, std::uint32_t> nextOf;
    nextOf.reserve(cavity.size() * 3);
    for (std::uint32_t f : cavity) {
        for (std::uint32_t h : mesh.faceHalfEdges(f)) {
            const std::uint32_t t = mesh.halfEdges()[h].twin;
            const std::uint32_t tf = mesh.halfEdges()[t].face;
            if (tf != kInvalidIndex && inCavity[tf])
                continue;
            const std::uint32_t u = mesh.halfEdges()[h].origin;
            const std::uint32_t w = dest(mesh, h);
            if (nextOf.count(u)) {
                warnings.emplace_back("空腔边界非简单环");
                return false;
            }
            nextOf[u] = w;
        }
    }

    std::vector<std::uint32_t> chain1, back, chain2;
    if (!walk(nextOf, a, b, chain1) || !walk(nextOf, b, a, back)) {
        warnings.emplace_back("空腔边界链行走失败");
        return false;
    }
    chain2.assign(back.rbegin(), back.rend());
    if (chain1.size() < 3 || chain2.size() < 3) {
        warnings.emplace_back("空腔边界链退化");
        return false;
    }

    std::vector<std::array<std::uint32_t, 3>> triangles;
    if (!triangulateChain(mesh, chain1, triangles) ||
        !triangulateChain(mesh, chain2, triangles)) {
        warnings.emplace_back("空腔多边形耳切失败");
        return false;
    }

    mesh.removeFaces(cavity);
    const std::vector<std::uint32_t> added = mesh.addFaces(triangles);
    const std::uint32_t ab = mesh.findHalfEdge(a, b);
    if (ab == kInvalidIndex) {
        warnings.emplace_back("约束边重连后缺失");
        return false;
    }
    mesh.setConstrained(ab);
    legalize(mesh, added);
    return true;
}

} // namespace

bool recoverSegment(HalfEdgeMesh& mesh, std::uint32_t a, std::uint32_t b,
                    std::vector<std::string>& warnings)
{
    return recoverImpl(mesh, a, b, warnings, 0);
}

} // namespace geoforge::tin::detail
