#include "geoforge/tin/simplify.h"

#include <algorithm>
#include <cmath>
#include <queue>
#include <utility>

namespace geoforge::tin {

namespace {

struct Candidate {
    double length = 0.0;
    std::uint32_t a = kInvalidIndex;
    std::uint32_t b = kInvalidIndex;
    std::uint32_t halfEdge = kInvalidIndex;
};

// 小根堆：先短边，再较小端点索引，最后半边索引，保证结果确定性。
struct CandidateGreater {
    bool operator()(const Candidate& lhs, const Candidate& rhs) const
    {
        if (lhs.length != rhs.length)
            return lhs.length > rhs.length;
        const std::uint32_t lm = std::min(lhs.a, lhs.b);
        const std::uint32_t rm = std::min(rhs.a, rhs.b);
        if (lm != rm)
            return lm > rm;
        return lhs.halfEdge > rhs.halfEdge;
    }
};

double edgeLength(const HalfEdgeMesh& mesh, std::uint32_t h)
{
    const auto& he = mesh.halfEdges();
    const auto& vs = mesh.vertices();
    const std::uint32_t a = he[h].origin;
    const std::uint32_t b = he[he[h].twin].origin;
    if (!mesh.isAliveVertex(a) || !mesh.isAliveVertex(b))
        return 0.0;
    const double dx = vs[a].x - vs[b].x;
    const double dy = vs[a].y - vs[b].y;
    return std::sqrt(dx * dx + dy * dy);
}

// 收集顶点的一环邻居（含边界情况）。
void collectNeighbors(const HalfEdgeMesh& mesh, std::uint32_t v,
                      std::vector<std::uint32_t>& out)
{
    out.clear();
    const auto& vs = mesh.vertices();
    const auto& he = mesh.halfEdges();
    const std::uint32_t start = vs[v].outgoing;
    if (start == kInvalidIndex || !mesh.isAliveHalfEdge(start))
        return;

    std::uint32_t h = start;
    std::size_t guard = 0;
    const std::size_t maxSteps = he.size() + 1u;
    do {
        if (!mesh.isAliveHalfEdge(h) || he[h].origin != v)
            break;
        const std::uint32_t twin = he[h].twin;
        if (twin == kInvalidIndex || !mesh.isAliveHalfEdge(twin))
            break;
        out.push_back(he[twin].origin);

        const std::uint32_t prev = he[h].prev;
        if (prev == kInvalidIndex || !mesh.isAliveHalfEdge(prev))
            break;
        h = he[prev].twin;
        if (h == kInvalidIndex || !mesh.isAliveHalfEdge(h))
            break;
        ++guard;
    } while (h != start && guard < maxSteps);
}

// 面 f 中除 a、b 之外的第三个顶点。
std::uint32_t thirdVertex(const HalfEdgeMesh& mesh, std::uint32_t face, std::uint32_t a,
                          std::uint32_t b)
{
    for (std::uint32_t v : mesh.faceVertices(face)) {
        if (v != a && v != b)
            return v;
    }
    return kInvalidIndex;
}

// 链接条件：a 与 b 的共同邻居必须恰好是两侧面的对顶点（否则塌缩会产生重边/非流形）。
bool satisfiesLinkCondition(const HalfEdgeMesh& mesh, std::uint32_t h)
{
    const auto& he = mesh.halfEdges();
    const std::uint32_t a = he[h].origin;
    const std::uint32_t b = he[he[h].twin].origin;
    const std::uint32_t apex1 = thirdVertex(mesh, he[h].face, a, b);
    const std::uint32_t apex2 = thirdVertex(mesh, he[he[h].twin].face, a, b);
    if (apex1 == kInvalidIndex || apex2 == kInvalidIndex || apex1 == apex2)
        return false;

    std::vector<std::uint32_t> na;
    std::vector<std::uint32_t> nb;
    collectNeighbors(mesh, a, na);
    collectNeighbors(mesh, b, nb);

    int shared = 0;
    for (std::uint32_t v : na) {
        if (std::find(nb.begin(), nb.end(), v) != nb.end())
            ++shared;
    }
    return shared == 2;
}

bool isCollapsible(const HalfEdgeMesh& mesh, std::uint32_t h, double minEdgeMeters,
                   const std::vector<char>& locked)
{
    if (!mesh.isAliveHalfEdge(h))
        return false;
    const auto& he = mesh.halfEdges();
    const std::uint32_t twin = he[h].twin;
    if (!mesh.isAliveHalfEdge(twin))
        return false;
    // 只处理内部边（两侧都有面）。
    if (he[h].face == kInvalidIndex || he[twin].face == kInvalidIndex)
        return false;
    // 约束边不参与简化。
    if ((he[h].flags & edge_flags::kConstrained) != 0u)
        return false;
    const std::uint32_t a = he[h].origin;
    const std::uint32_t b = he[twin].origin;
    if (!mesh.isAliveVertex(a) || !mesh.isAliveVertex(b))
        return false;
    // 边界顶点与约束边端点保持不动，避免简化改变外轮廓或破坏约束。
    if (a < locked.size() && locked[a] != 0)
        return false;
    if (b < locked.size() && locked[b] != 0)
        return false;
    const auto& vs = mesh.vertices();
    if ((vs[a].flags & vertex_flags::kBoundary) != 0u ||
        (vs[b].flags & vertex_flags::kBoundary) != 0u)
        return false;
    if (minEdgeMeters > 0.0 && edgeLength(mesh, h) < minEdgeMeters)
        return false;
    return satisfiesLinkCondition(mesh, h);
}

void pushEdge(const HalfEdgeMesh& mesh, std::uint32_t h, double minEdgeMeters,
              const std::vector<char>& locked,
              std::priority_queue<Candidate, std::vector<Candidate>, CandidateGreater>& queue)
{
    if (!isCollapsible(mesh, h, minEdgeMeters, locked))
        return;
    const auto& he = mesh.halfEdges();
    Candidate c;
    c.length = edgeLength(mesh, h);
    c.a = he[h].origin;
    c.b = he[he[h].twin].origin;
    c.halfEdge = h;
    queue.push(c);
}

// 把顶点 v 的所有出边重新加入候选队列（塌缩后新顶点的邻边需要重新参与）。
void pushIncidentEdges(const HalfEdgeMesh& mesh, std::uint32_t v, double minEdgeMeters,
                       const std::vector<char>& locked,
                       std::priority_queue<Candidate, std::vector<Candidate>, CandidateGreater>& queue)
{
    if (!mesh.isAliveVertex(v))
        return;
    const auto& vs = mesh.vertices();
    const auto& he = mesh.halfEdges();
    const std::uint32_t start = vs[v].outgoing;
    if (start == kInvalidIndex || !mesh.isAliveHalfEdge(start))
        return;

    std::uint32_t h = start;
    std::size_t guard = 0;
    const std::size_t maxSteps = he.size() + 1u;
    do {
        if (!mesh.isAliveHalfEdge(h))
            break;
        pushEdge(mesh, h, minEdgeMeters, locked, queue);
        const std::uint32_t prev = he[h].prev;
        if (prev == kInvalidIndex || !mesh.isAliveHalfEdge(prev))
            break;
        h = he[prev].twin;
        if (h == kInvalidIndex || !mesh.isAliveHalfEdge(h))
            break;
        ++guard;
    } while (h != start && guard < maxSteps);
}

} // namespace

SimplifyReport simplifyMesh(HalfEdgeMesh& mesh, const SimplifyOptions& opts,
                            std::vector<std::string>* warnings)
{
    SimplifyReport report;
    if (opts.maxErrorMeters <= 0.0)
        return report;

    const auto& he = mesh.halfEdges();
    if (he.empty())
        return report;

    std::vector<double> vertexError(mesh.vertices().size(), 0.0);
    // 约束边的两个端点锁定，避免通过其它边塌缩掉约束特征。
    std::vector<char> locked(mesh.vertices().size(), 0);
    for (std::uint32_t h = 0; h < he.size(); ++h) {
        if (!mesh.isAliveHalfEdge(h))
            continue;
        if ((he[h].flags & edge_flags::kConstrained) == 0u)
            continue;
        const std::uint32_t a = he[h].origin;
        const std::uint32_t twin = he[h].twin;
        if (a < locked.size())
            locked[a] = 1;
        if (twin != kInvalidIndex && mesh.isAliveHalfEdge(twin)) {
            const std::uint32_t b = he[twin].origin;
            if (b < locked.size())
                locked[b] = 1;
        }
    }

    std::priority_queue<Candidate, std::vector<Candidate>, CandidateGreater> queue;

    for (std::uint32_t h = 0; h < he.size(); ++h) {
        if (!mesh.isAliveHalfEdge(h))
            continue;
        const std::uint32_t twin = he[h].twin;
        if (twin == kInvalidIndex || h > twin)
            continue;  // 每条无向边只入队一次
        pushEdge(mesh, h, opts.minEdgeMeters, locked, queue);
    }

    while (!queue.empty() && report.collapsed < opts.maxCollapses) {
        // 原子读取开销很低，每轮检查一次，保证预取消与长任务都能及时退出。
        if (opts.cancelFlag && opts.cancelFlag->load()) {
            report.cancelled = true;
            break;
        }

        const Candidate c = queue.top();
        queue.pop();
        ++report.attempted;

        if (!isCollapsible(mesh, c.halfEdge, opts.minEdgeMeters, locked)) {
            ++report.rejected;
            continue;
        }

        const std::uint32_t a = mesh.halfEdges()[c.halfEdge].origin;
        const std::uint32_t b = mesh.halfEdges()[mesh.halfEdges()[c.halfEdge].twin].origin;
        const auto& vs = mesh.vertices();
        const double za = vs[a].z;
        const double zb = vs[b].z;
        const double parentError = std::max(vertexError[a], vertexError[b]);
        const double newError = parentError + std::abs(za - zb) * 0.5;
        if (newError > opts.maxErrorMeters) {
            ++report.rejected;
            continue;
        }

        const std::uint32_t merged = mesh.collapseEdge(c.halfEdge);
        if (merged == kInvalidIndex) {
            ++report.rejected;
            continue;
        }

        if (vertexError.size() <= merged)
            vertexError.resize(static_cast<std::size_t>(merged) + 1u, 0.0);
        vertexError[merged] = newError;
        report.maxErrorMeters = std::max(report.maxErrorMeters, newError);
        ++report.collapsed;

        pushIncidentEdges(mesh, merged, opts.minEdgeMeters, locked, queue);
    }

    if (warnings) {
        std::string err;
        if (!mesh.validate(&err))
            warnings->push_back("simplify: topology validation failed: " + err);
    }
    return report;
}

} // namespace geoforge::tin
