// 半边网格实现。要点：
//  - 每条无向边恰为一对 twin 半边，全部活半边（含边界半边）登记在 edgeMap_
//    (origin,dest)→索引 中，缝合与查重都走该表；
//  - 边界半边 face=kInvalidIndex，next/prev 构成闭合环；环链接不做增量精巧维护，
//    而是在每次增删面之后用 relinkBoundary() 全量重建：对边界半边 g(b→a)，从 g.twin
//    (a→b) 出发在顶点 a 周围沿 prev→twin 旋转，找到的第一条边界半边即 g.next。
//    边界规模小且旋转只经过顶点扇，代价可忽略，换来实现的简单与确定性；
//  - 删除统一走墓碑（origin / face.halfEdge 置 kInvalidIndex），统计与遍历只数活元素。

#include "geoforge/tin/half_edge_mesh.h"

#include "geoforge/tin/predicates.h"

#include <cstdio>

namespace geoforge::tin {

namespace {

void setErr(std::string* err, const char* msg)
{
    if (err)
        *err = msg;
}

} // namespace

void HalfEdgeMesh::clear()
{
    vertices_.clear();
    halfEdges_.clear();
    faces_.clear();
    vertexAlive_.clear();
    edgeMap_.clear();
}

bool HalfEdgeMesh::isAliveVertex(std::uint32_t v) const
{
    return v < vertices_.size() && vertexAlive_[v];
}

bool HalfEdgeMesh::isAliveHalfEdge(std::uint32_t h) const
{
    return h < halfEdges_.size() && halfEdges_[h].origin != kInvalidIndex;
}

bool HalfEdgeMesh::isAliveFace(std::uint32_t f) const
{
    return f < faces_.size() && faces_[f].halfEdge != kInvalidIndex;
}

std::uint32_t HalfEdgeMesh::newHalfEdge()
{
    halfEdges_.emplace_back();
    return static_cast<std::uint32_t>(halfEdges_.size() - 1);
}

void HalfEdgeMesh::killHalfEdge(std::uint32_t h)
{
    HalfEdge& e = halfEdges_[h];
    e.origin = kInvalidIndex;
    e.twin = kInvalidIndex;
    e.next = kInvalidIndex;
    e.prev = kInvalidIndex;
    e.face = kInvalidIndex;
    e.flags = 0;
}

std::uint32_t HalfEdgeMesh::addVertex(double x, double y, double z, std::uint32_t flags)
{
    Vertex v;
    v.x = x;
    v.y = y;
    v.z = z;
    v.flags = flags;
    vertices_.push_back(v);
    vertexAlive_.push_back(1);
    return static_cast<std::uint32_t>(vertices_.size() - 1);
}

bool HalfEdgeMesh::removeVertex(std::uint32_t v)
{
    if (!isAliveVertex(v))
        return false;
    for (const HalfEdge& e : halfEdges_) {
        if (e.origin == kInvalidIndex)
            continue;
        if (e.origin == v || halfEdges_[e.twin].origin == v)
            return false; // 仍有活半边关联
    }
    vertexAlive_[v] = 0;
    vertices_[v].outgoing = kInvalidIndex;
    vertices_[v].flags = 0;
    return true;
}

std::uint32_t HalfEdgeMesh::addFace(std::uint32_t v0, std::uint32_t v1, std::uint32_t v2)
{
    return addFaceInternal(v0, v1, v2, false);
}

std::vector<std::uint32_t> HalfEdgeMesh::addFaces(
    const std::vector<std::array<std::uint32_t, 3>>& triangles)
{
    std::vector<std::uint32_t> ids;
    ids.reserve(triangles.size());
    for (const auto& t : triangles)
        ids.push_back(addFaceInternal(t[0], t[1], t[2], true));
    relinkBoundary();
    return ids;
}

std::uint32_t HalfEdgeMesh::addFaceInternal(std::uint32_t v0, std::uint32_t v1, std::uint32_t v2,
                                            bool deferRelink)
{
    const std::uint32_t vs[3] = {v0, v1, v2};
    if (v0 == v1 || v1 == v2 || v2 == v0)
        return kInvalidIndex;
    for (std::uint32_t v : vs) {
        if (!isAliveVertex(v))
            return kInvalidIndex;
    }

    // 先检测后变更：同向内部半边已存在即非流形；同向边界半边则是可对接的占位。
    std::uint32_t boundaryTwin[3] = {kInvalidIndex, kInvalidIndex, kInvalidIndex};
    for (int i = 0; i < 3; ++i) {
        std::uint32_t a = vs[i];
        std::uint32_t b = vs[(i + 1) % 3];
        auto it = edgeMap_.find(edgeKey(a, b));
        if (it != edgeMap_.end()) {
            const HalfEdge& g = halfEdges_[it->second];
            if (g.face != kInvalidIndex)
                return kInvalidIndex; // 同向内部半边已存在：非流形
            boundaryTwin[i] = it->second; // 占位边界半边，稍后对接
        }
    }

    const std::uint32_t f = static_cast<std::uint32_t>(faces_.size());
    faces_.emplace_back();
    std::uint32_t h[3] = {newHalfEdge(), newHalfEdge(), newHalfEdge()};
    for (int i = 0; i < 3; ++i) {
        HalfEdge& e = halfEdges_[h[i]];
        e.origin = vs[i];
        e.next = h[(i + 1) % 3];
        e.prev = h[(i + 2) % 3];
        e.face = f;
        if (vertices_[vs[i]].outgoing == kInvalidIndex)
            vertices_[vs[i]].outgoing = h[i];
    }
    faces_[f].halfEdge = h[0];

    for (int i = 0; i < 3; ++i) {
        std::uint32_t a = vs[i];
        std::uint32_t b = vs[(i + 1) % 3];
        if (boundaryTwin[i] != kInvalidIndex) {
            // 对侧已有内部半边 t(b→a)：占位边界半边 g(a→b) 墓碑化，h 与 t 互缝。
            std::uint32_t g = boundaryTwin[i];
            std::uint32_t t = halfEdges_[g].twin;
            edgeMap_.erase(edgeKey(a, b));
            if (vertices_[a].outgoing == g)
                vertices_[a].outgoing = h[i]; // g 即将墓碑化，改指新内部半边
            killHalfEdge(g);
            halfEdges_[h[i]].twin = t;
            halfEdges_[t].twin = h[i];
            edgeMap_[edgeKey(a, b)] = h[i];
        } else {
            auto it = edgeMap_.find(edgeKey(b, a));
            if (it != edgeMap_.end()) {
                // 对侧是开口边界半边 g(b→a)：直接复用为 twin，仍留在边界环。
                std::uint32_t g = it->second;
                halfEdges_[h[i]].twin = g;
                halfEdges_[g].twin = h[i];
                edgeMap_[edgeKey(a, b)] = h[i];
            } else {
                // 全新边：新建边界半边 g(b→a)。
                std::uint32_t g = newHalfEdge();
                HalfEdge& be = halfEdges_[g];
                be.origin = b;
                be.twin = h[i];
                be.face = kInvalidIndex;
                halfEdges_[h[i]].twin = g;
                edgeMap_[edgeKey(a, b)] = h[i];
                edgeMap_[edgeKey(b, a)] = g;
                if (vertices_[b].outgoing == kInvalidIndex)
                    vertices_[b].outgoing = g;
            }
        }
    }

    if (!deferRelink)
        relinkBoundary();
    return f;
}

void HalfEdgeMesh::removeFace(std::uint32_t face)
{
    removeFaceInternal(face, false);
}

void HalfEdgeMesh::removeFaces(const std::vector<std::uint32_t>& faces)
{
    for (std::uint32_t f : faces)
        removeFaceInternal(f, true);
    relinkBoundary();
}

void HalfEdgeMesh::removeFaceInternal(std::uint32_t face, bool deferRelink)
{
    if (!isAliveFace(face))
        return;
    std::uint32_t h[3];
    h[0] = faces_[face].halfEdge;
    h[1] = halfEdges_[h[0]].next;
    h[2] = halfEdges_[h[1]].next;
    std::uint32_t org[3] = {halfEdges_[h[0]].origin, halfEdges_[h[1]].origin,
                            halfEdges_[h[2]].origin};
    std::uint32_t tw[3] = {halfEdges_[h[0]].twin, halfEdges_[h[1]].twin,
                           halfEdges_[h[2]].twin};

    for (int i = 0; i < 3; ++i) {
        std::uint32_t a = org[i];
        std::uint32_t b = org[(i + 1) % 3];
        std::uint32_t t = tw[i];
        if (t != kInvalidIndex && halfEdges_[t].origin != kInvalidIndex &&
            halfEdges_[t].face != kInvalidIndex) {
            // 邻居仍存活：本面半边 h[i](a→b) 转为边界半边，twin 链保持不变。
            halfEdges_[h[i]].face = kInvalidIndex;
        } else {
            // 对侧已是边界半边（或无对侧）：整条边消失，两条半边一起墓碑化。
            edgeMap_.erase(edgeKey(a, b));
            if (t != kInvalidIndex && halfEdges_[t].origin != kInvalidIndex) {
                edgeMap_.erase(edgeKey(b, a));
                killHalfEdge(t);
            }
            killHalfEdge(h[i]);
        }
    }
    faces_[face].halfEdge = kInvalidIndex;

    // 修正顶点出射半边：优先用 h[prev].twin 或转边界的 h[i]；都不行时全表扫描，
    // 确保不把一个仍有其他关联半边的顶点误判为孤立。
    for (int i = 0; i < 3; ++i) {
        std::uint32_t v = org[i];
        std::uint32_t o = vertices_[v].outgoing;
        if (o != kInvalidIndex && o < halfEdges_.size() && halfEdges_[o].origin == v)
            continue;
        std::uint32_t cand = tw[(i + 2) % 3];
        if (cand != kInvalidIndex && halfEdges_[cand].origin == v) {
            vertices_[v].outgoing = cand;
            continue;
        }
        if (halfEdges_[h[i]].origin == v) {
            vertices_[v].outgoing = h[i]; // h[i] 转为边界半边仍可用
            continue;
        }
        vertices_[v].outgoing = kInvalidIndex;
        for (std::uint32_t g = 0; g < halfEdges_.size(); ++g) {
            if (halfEdges_[g].origin == v) {
                vertices_[v].outgoing = g;
                break;
            }
        }
    }

    if (!deferRelink)
        relinkBoundary();
}

std::uint32_t HalfEdgeMesh::findHalfEdge(std::uint32_t origin, std::uint32_t dest) const
{
    auto it = edgeMap_.find(edgeKey(origin, dest));
    if (it == edgeMap_.end())
        return kInvalidIndex;
    return isAliveHalfEdge(it->second) ? it->second : kInvalidIndex;
}

void HalfEdgeMesh::setConstrained(std::uint32_t halfEdge, bool on)
{
    if (!isAliveHalfEdge(halfEdge))
        return;
    const std::uint32_t t = halfEdges_[halfEdge].twin;
    if (on) {
        halfEdges_[halfEdge].flags |= edge_flags::kConstrained;
        if (isAliveHalfEdge(t))
            halfEdges_[t].flags |= edge_flags::kConstrained;
    } else {
        halfEdges_[halfEdge].flags &= ~edge_flags::kConstrained;
        if (isAliveHalfEdge(t))
            halfEdges_[t].flags &= ~edge_flags::kConstrained;
    }
}

bool HalfEdgeMesh::isConstrained(std::uint32_t halfEdge) const
{
    return isAliveHalfEdge(halfEdge) && (halfEdges_[halfEdge].flags & edge_flags::kConstrained) != 0;
}

std::uint32_t HalfEdgeMesh::pruneIsolatedVertices()
{
    std::vector<char> hasOutgoing(vertices_.size(), 0);
    for (const HalfEdge& e : halfEdges_) {
        if (e.origin != kInvalidIndex && e.origin < hasOutgoing.size())
            hasOutgoing[e.origin] = 1;
    }
    std::uint32_t pruned = 0;
    for (std::uint32_t v = 0; v < vertices_.size(); ++v) {
        if (!isAliveVertex(v) || hasOutgoing[v])
            continue;
        vertexAlive_[v] = 0;
        vertices_[v].outgoing = kInvalidIndex;
        vertices_[v].flags = 0;
        ++pruned;
    }
    return pruned;
}

std::uint32_t HalfEdgeMesh::splitEdge(std::uint32_t halfEdge, double t, std::uint32_t vertexFlags)
{
    if (!isAliveHalfEdge(halfEdge) || !(t > 0.0 && t < 1.0))
        return kInvalidIndex;
    const std::uint32_t twin = halfEdges_[halfEdge].twin;
    if (!isAliveHalfEdge(twin) || halfEdges_[halfEdge].origin == halfEdges_[twin].origin)
        return kInvalidIndex;

    // 边界半边统一转成"内部半边"方向处理，避免两套对称逻辑。
    if (halfEdges_[halfEdge].face == kInvalidIndex) {
        if (halfEdges_[twin].face == kInvalidIndex)
            return kInvalidIndex; // 孤立边
        return splitEdge(twin, 1.0 - t, vertexFlags);
    }

    const std::uint32_t a = halfEdges_[halfEdge].origin;
    const std::uint32_t b = halfEdges_[twin].origin;
    const Vertex& va = vertices_[a];
    const Vertex& vb = vertices_[b];
    const std::uint32_t inherited = (halfEdges_[halfEdge].flags | halfEdges_[twin].flags) &
                                    edge_flags::kConstrained;
    const bool boundaryEdge = halfEdges_[twin].face == kInvalidIndex;
    if (boundaryEdge)
        vertexFlags |= vertex_flags::kBoundary;

    const std::uint32_t v = addVertex(va.x + (vb.x - va.x) * t, va.y + (vb.y - va.y) * t,
                                      va.z + (vb.z - va.z) * t, vertexFlags);

    const std::uint32_t f1 = halfEdges_[halfEdge].face;
    const std::uint32_t hn = halfEdges_[halfEdge].next;  // b→c
    const std::uint32_t hp = halfEdges_[halfEdge].prev;  // c→a
    const std::uint32_t c = halfEdges_[hp].origin;

    if (boundaryEdge) {
        // 单侧面：f1=(a,b,c) 拆成 (a,v,c) 与 (v,b,c)，另一侧生成两条边界半边。
        const std::uint32_t hvc = newHalfEdge(), hcv = newHalfEdge(), hvb = newHalfEdge();
        const std::uint32_t hva = newHalfEdge(); // 边界侧 v→a

        auto set = [&](std::uint32_t h, std::uint32_t o, std::uint32_t nx, std::uint32_t pv,
                       std::uint32_t tw, std::uint32_t fc, std::uint32_t fl) {
            HalfEdge& e = halfEdges_[h];
            e.origin = o;
            e.next = nx;
            e.prev = pv;
            e.twin = tw;
            e.face = fc;
            e.flags = fl;
        };

        set(halfEdge, a, hvc, hp, hva, f1, inherited);
        set(hp, c, halfEdge, hvc, halfEdges_[hp].twin, f1, halfEdges_[hp].flags);
        set(hvc, v, hp, halfEdge, hcv, f1, 0);

        const std::uint32_t f1b = static_cast<std::uint32_t>(faces_.size());
        faces_.emplace_back();
        faces_[f1b].halfEdge = hvb;
        set(hcv, c, hvb, hn, hvc, f1b, 0);
        set(hvb, v, hn, hcv, twin, f1b, inherited);
        set(hn, b, hcv, hvb, halfEdges_[hn].twin, f1b, halfEdges_[hn].flags);

        // 边界侧：twin 复用为 b→v，hva 为 v→a；next/prev 交给 relinkBoundary。
        set(twin, b, kInvalidIndex, kInvalidIndex, hvb, kInvalidIndex, inherited);
        set(hva, v, kInvalidIndex, kInvalidIndex, halfEdge, kInvalidIndex, inherited);

        edgeMap_.erase(edgeKey(a, b));
        edgeMap_.erase(edgeKey(b, a));
        edgeMap_[edgeKey(a, v)] = halfEdge;
        edgeMap_[edgeKey(v, a)] = hva;
        edgeMap_[edgeKey(v, b)] = hvb;
        edgeMap_[edgeKey(b, v)] = twin;
        edgeMap_[edgeKey(v, c)] = hvc;
        edgeMap_[edgeKey(c, v)] = hcv;

        vertices_[v].outgoing = hvc;
        relinkBoundary();
        return v;
    }

    // 双侧面：f1=(a,b,c)、f2=(b,a,d)，各一分为二。
    const std::uint32_t tp = halfEdges_[twin].prev; // d→b
    const std::uint32_t tn = halfEdges_[twin].next; // a→d
    const std::uint32_t d = halfEdges_[tp].origin;
    const std::uint32_t f2 = halfEdges_[twin].face;

    const std::uint32_t hvc = newHalfEdge(), hcv = newHalfEdge();
    const std::uint32_t hvd = newHalfEdge(), hdv = newHalfEdge();
    const std::uint32_t hva = newHalfEdge(), hvb = newHalfEdge();

    auto set = [&](std::uint32_t h, std::uint32_t o, std::uint32_t nx, std::uint32_t pv,
                   std::uint32_t tw, std::uint32_t fc, std::uint32_t fl) {
        HalfEdge& e = halfEdges_[h];
        e.origin = o;
        e.next = nx;
        e.prev = pv;
        e.twin = tw;
        e.face = fc;
        e.flags = fl;
    };

    // f1 = (a,v,c)
    set(halfEdge, a, hvc, hp, hva, f1, inherited);
    set(hvc, v, hp, halfEdge, hcv, f1, 0);
    set(hp, c, halfEdge, hvc, halfEdges_[hp].twin, f1, halfEdges_[hp].flags);

    // f1b = (v,b,c)
    const std::uint32_t f1b = static_cast<std::uint32_t>(faces_.size());
    faces_.emplace_back();
    faces_[f1b].halfEdge = hvb;
    set(hvb, v, hn, hcv, twin, f1b, inherited);
    set(hcv, c, hvb, hn, hvc, f1b, 0);
    set(hn, b, hcv, hvb, halfEdges_[hn].twin, f1b, halfEdges_[hn].flags);

    // f2 = (b,v,d)
    set(twin, b, hvd, tp, hvb, f2, inherited);
    set(hvd, v, tp, twin, hdv, f2, 0);
    set(tp, d, twin, hvd, halfEdges_[tp].twin, f2, halfEdges_[tp].flags);

    // f2b = (v,a,d)
    const std::uint32_t f2b = static_cast<std::uint32_t>(faces_.size());
    faces_.emplace_back();
    faces_[f2b].halfEdge = hva;
    set(hva, v, tn, hdv, halfEdge, f2b, inherited);
    set(hdv, d, hva, tn, hvd, f2b, 0);
    set(tn, a, hdv, hva, halfEdges_[tn].twin, f2b, halfEdges_[tn].flags);

    edgeMap_.erase(edgeKey(a, b));
    edgeMap_.erase(edgeKey(b, a));
    edgeMap_[edgeKey(a, v)] = halfEdge;
    edgeMap_[edgeKey(v, a)] = hva;
    edgeMap_[edgeKey(v, b)] = hvb;
    edgeMap_[edgeKey(b, v)] = twin;
    edgeMap_[edgeKey(v, c)] = hvc;
    edgeMap_[edgeKey(c, v)] = hcv;
    edgeMap_[edgeKey(v, d)] = hvd;
    edgeMap_[edgeKey(d, v)] = hdv;

    vertices_[v].outgoing = hvc;
    return v;
}

std::uint32_t HalfEdgeMesh::insertVertexInFace(std::uint32_t face, std::uint32_t vertex)
{
    if (!isAliveFace(face) || !isAliveVertex(vertex))
        return kInvalidIndex;
    std::uint32_t h0 = faces_[face].halfEdge;
    std::uint32_t h1 = halfEdges_[h0].next;
    std::uint32_t h2 = halfEdges_[h1].next;
    const std::uint32_t a = halfEdges_[h0].origin;
    const std::uint32_t b = halfEdges_[h1].origin;
    const std::uint32_t c = halfEdges_[h2].origin;
    if (vertex == a || vertex == b || vertex == c)
        return kInvalidIndex;

    // 复用 h0/h1/h2 为三条外边，新建 6 条辐条半边（三对 twin）。
    std::uint32_t f1 = face;
    std::uint32_t f2 = static_cast<std::uint32_t>(faces_.size());
    faces_.emplace_back();
    std::uint32_t f3 = static_cast<std::uint32_t>(faces_.size());
    faces_.emplace_back();

    std::uint32_t ebv = newHalfEdge(), eva = newHalfEdge();
    std::uint32_t ecv = newHalfEdge(), evb = newHalfEdge();
    std::uint32_t eav = newHalfEdge(), evc = newHalfEdge();

    auto init = [&](std::uint32_t h, std::uint32_t o, std::uint32_t next, std::uint32_t prev,
                    std::uint32_t twin, std::uint32_t f) {
        HalfEdge& e = halfEdges_[h];
        e.origin = o;
        e.next = next;
        e.prev = prev;
        e.twin = twin;
        e.face = f;
    };

    // f1 = (a,b,v)：h0(a→b) ebv(b→v) eva(v→a)
    init(ebv, b, eva, h0, evb, f1);
    init(eva, vertex, h0, ebv, eav, f1);
    halfEdges_[h0].next = ebv;
    halfEdges_[h0].prev = eva;
    halfEdges_[h0].face = f1;
    faces_[f1].halfEdge = h0;

    // f2 = (b,c,v)：h1(b→c) ecv(c→v) evb(v→b)
    init(ecv, c, evb, h1, evc, f2);
    init(evb, vertex, h1, ecv, ebv, f2);
    halfEdges_[h1].next = ecv;
    halfEdges_[h1].prev = evb;
    halfEdges_[h1].face = f2;
    faces_[f2].halfEdge = h1;

    // f3 = (c,a,v)：h2(c→a) eav(a→v) evc(v→c)
    init(eav, a, evc, h2, eva, f3);
    init(evc, vertex, h2, eav, ecv, f3);
    halfEdges_[h2].next = eav;
    halfEdges_[h2].prev = evc;
    halfEdges_[h2].face = f3;
    faces_[f3].halfEdge = h2;

    // 登记 6 条新内部半边（twin.origin 均已就绪）。
    edgeMap_[edgeKey(b, vertex)] = ebv;
    edgeMap_[edgeKey(vertex, a)] = eva;
    edgeMap_[edgeKey(c, vertex)] = ecv;
    edgeMap_[edgeKey(vertex, b)] = evb;
    edgeMap_[edgeKey(a, vertex)] = eav;
    edgeMap_[edgeKey(vertex, c)] = evc;

    vertices_[vertex].outgoing = eva;
    // 边界环不受影响（新半边全部内部）。
    return f2;
}

bool HalfEdgeMesh::flipEdge(std::uint32_t h)
{
    if (!isAliveHalfEdge(h))
        return false;
    HalfEdge& e = halfEdges_[h];
    if (e.face == kInvalidIndex)
        return false; // 边界半边
    std::uint32_t t = e.twin;
    if (!isAliveHalfEdge(t) || halfEdges_[t].face == kInvalidIndex)
        return false;
    if ((e.flags | halfEdges_[t].flags) & edge_flags::kConstrained)
        return false;

    const std::uint32_t f1 = e.face;
    const std::uint32_t f2 = halfEdges_[t].face;
    const std::uint32_t hn = e.next, hp = e.prev;
    const std::uint32_t tn = halfEdges_[t].next, tp = halfEdges_[t].prev;

    const std::uint32_t a = e.origin;                 // h: a→b
    const std::uint32_t b = halfEdges_[t].origin;
    const std::uint32_t c = halfEdges_[hp].origin;    // f1 = (a,b,c)
    const std::uint32_t d = halfEdges_[tp].origin;    // f2 = (b,a,d)
    if (c == d)
        return false;
    // 目标对角线已存在 → 翻转会产生重边（非流形）。
    if (edgeMap_.find(edgeKey(c, d)) != edgeMap_.end() ||
        edgeMap_.find(edgeKey(d, c)) != edgeMap_.end())
        return false;

    // 四边形 (b,c,a,d) 必须严格凸：四个转角全部 ccw。
    const double* pa = &vertices_[a].x;
    const double* pb = &vertices_[b].x;
    const double* pc = &vertices_[c].x;
    const double* pd = &vertices_[d].x;
    if (orient2d(pb, pc, pa) <= 0.0 || orient2d(pc, pa, pd) <= 0.0 ||
        orient2d(pa, pd, pb) <= 0.0 || orient2d(pd, pb, pc) <= 0.0)
        return false;

    edgeMap_.erase(edgeKey(a, b));
    edgeMap_.erase(edgeKey(b, a));

    // h: a→b 变 c→d；t: b→a 变 d→c。
    halfEdges_[h].origin = c;
    halfEdges_[t].origin = d;

    // f1' = (c,d,b)：h(c→d) → tp(d→b) → hn(b→c)
    halfEdges_[h].next = tp;
    halfEdges_[h].prev = hn;
    halfEdges_[tp].next = hn;
    halfEdges_[tp].prev = h;
    halfEdges_[hn].next = h;
    halfEdges_[hn].prev = tp;
    halfEdges_[tp].face = f1;
    halfEdges_[hn].face = f1;
    faces_[f1].halfEdge = h;

    // f2' = (d,c,a)：t(d→c) → hp(c→a) → tn(a→d)
    halfEdges_[t].next = hp;
    halfEdges_[t].prev = tn;
    halfEdges_[hp].next = tn;
    halfEdges_[hp].prev = t;
    halfEdges_[tn].next = t;
    halfEdges_[tn].prev = hp;
    halfEdges_[hp].face = f2;
    halfEdges_[tn].face = f2;
    faces_[f2].halfEdge = t;

    edgeMap_[edgeKey(c, d)] = h;
    edgeMap_[edgeKey(d, c)] = t;

    if (vertices_[a].outgoing == h)
        vertices_[a].outgoing = tn;
    if (vertices_[b].outgoing == t)
        vertices_[b].outgoing = hn;
    // 边界环不受影响（翻转只动内部半边）。
    return true;
}

void HalfEdgeMesh::relinkBoundary()
{
    const std::uint32_t n = static_cast<std::uint32_t>(halfEdges_.size());
    std::vector<std::uint32_t> nextOf(n, kInvalidIndex);

    for (std::uint32_t g = 0; g < n; ++g) {
        if (!isAliveHalfEdge(g) || halfEdges_[g].face != kInvalidIndex)
            continue;
        // g: b→a 边界半边；在顶点 a 周围从 g.twin 旋转找下一条边界半边。
        std::uint32_t h = halfEdges_[g].twin;
        std::uint32_t start = h;
        std::uint32_t found = kInvalidIndex;
        if (isAliveHalfEdge(h)) {
            for (;;) {
                std::uint32_t p = halfEdges_[h].prev; // c→a（同面内部半边）
                std::uint32_t t = halfEdges_[p].twin; // a→c
                if (!isAliveHalfEdge(t))
                    break;
                if (halfEdges_[t].face == kInvalidIndex) {
                    found = t;
                    break;
                }
                if (t == start)
                    break; // 顶点扇闭合（不应发生于边界顶点）
                h = t;
            }
        }
        nextOf[g] = (found != kInvalidIndex) ? found : g; // 容错：自环，validate 会报错
    }

    for (std::uint32_t g = 0; g < n; ++g) {
        if (nextOf[g] == kInvalidIndex)
            continue;
        halfEdges_[g].next = nextOf[g];
    }
    for (std::uint32_t g = 0; g < n; ++g) {
        if (nextOf[g] == kInvalidIndex)
            continue;
        halfEdges_[nextOf[g]].prev = g;
    }
}

std::vector<std::vector<std::uint32_t>> HalfEdgeMesh::traceBoundary() const
{
    std::vector<std::vector<std::uint32_t>> rings;
    std::vector<char> visited(halfEdges_.size(), 0);
    const std::uint32_t n = static_cast<std::uint32_t>(halfEdges_.size());
    for (std::uint32_t s = 0; s < n; ++s) {
        if (!isAliveHalfEdge(s) || halfEdges_[s].face != kInvalidIndex || visited[s])
            continue;
        std::vector<std::uint32_t> ring;
        std::uint32_t h = s;
        std::uint32_t guard = 0;
        do {
            visited[h] = 1;
            ring.push_back(halfEdges_[h].origin);
            h = halfEdges_[h].next;
            if (++guard > n)
                break; // 损坏数据防护
        } while (h != s && h != kInvalidIndex);
        rings.push_back(std::move(ring));
    }
    return rings;
}

std::vector<std::uint32_t> HalfEdgeMesh::faceVertices(std::uint32_t face) const
{
    std::vector<std::uint32_t> out;
    if (!isAliveFace(face))
        return out;
    std::uint32_t h = faces_[face].halfEdge;
    out.reserve(3);
    out.push_back(halfEdges_[h].origin);
    h = halfEdges_[h].next;
    out.push_back(halfEdges_[h].origin);
    h = halfEdges_[h].next;
    out.push_back(halfEdges_[h].origin);
    return out;
}

std::vector<std::uint32_t> HalfEdgeMesh::faceHalfEdges(std::uint32_t face) const
{
    std::vector<std::uint32_t> out;
    if (!isAliveFace(face))
        return out;
    std::uint32_t h = faces_[face].halfEdge;
    out.reserve(3);
    out.push_back(h);
    out.push_back(halfEdges_[h].next);
    out.push_back(halfEdges_[halfEdges_[h].next].next);
    return out;
}

std::vector<std::uint32_t> HalfEdgeMesh::aliveFaces() const
{
    std::vector<std::uint32_t> out;
    for (std::uint32_t f = 0; f < faces_.size(); ++f) {
        if (isAliveFace(f))
            out.push_back(f);
    }
    return out;
}

std::uint32_t HalfEdgeMesh::vertexCount() const
{
    std::uint32_t n = 0;
    for (std::uint32_t v = 0; v < vertices_.size(); ++v)
        if (isAliveVertex(v))
            ++n;
    return n;
}

std::uint32_t HalfEdgeMesh::halfEdgeCount() const
{
    std::uint32_t n = 0;
    for (std::uint32_t h = 0; h < halfEdges_.size(); ++h)
        if (isAliveHalfEdge(h))
            ++n;
    return n;
}

std::uint32_t HalfEdgeMesh::edgeCount() const
{
    return halfEdgeCount() / 2;
}

std::uint32_t HalfEdgeMesh::faceCount() const
{
    std::uint32_t n = 0;
    for (std::uint32_t f = 0; f < faces_.size(); ++f)
        if (isAliveFace(f))
            ++n;
    return n;
}

std::uint32_t HalfEdgeMesh::boundaryRingCount() const
{
    return static_cast<std::uint32_t>(traceBoundary().size());
}

TopologyStats HalfEdgeMesh::topologyStats() const
{
    TopologyStats s;
    s.vertexCount = vertexCount();
    s.halfEdgeCount = halfEdgeCount();
    s.edgeCount = s.halfEdgeCount / 2;
    s.faceCount = faceCount();
    s.boundaryRingCount = boundaryRingCount();
    std::uint32_t constrained = 0;
    std::uint32_t vConnected = 0;
    for (std::uint32_t h = 0; h < halfEdges_.size(); ++h) {
        if (!isAliveHalfEdge(h))
            continue;
        if ((halfEdges_[h].flags & edge_flags::kConstrained) && h < halfEdges_[h].twin)
            ++constrained;
    }
    for (std::uint32_t v = 0; v < vertices_.size(); ++v) {
        if (isAliveVertex(v) && vertices_[v].outgoing != kInvalidIndex &&
            isAliveHalfEdge(vertices_[v].outgoing))
            ++vConnected;
    }
    s.constrainedEdgeCount = constrained;
    s.eulerCharacteristic =
        static_cast<int>(vConnected) - static_cast<int>(s.edgeCount) +
        static_cast<int>(s.faceCount);
    return s;
}

bool HalfEdgeMesh::validate(std::string* err) const
{
    const std::uint32_t nh = static_cast<std::uint32_t>(halfEdges_.size());
    const std::uint32_t nv = static_cast<std::uint32_t>(vertices_.size());

    std::uint32_t aliveH = 0, aliveF = 0;
    for (std::uint32_t h = 0; h < nh; ++h) {
        const HalfEdge& e = halfEdges_[h];
        if (e.origin == kInvalidIndex)
            continue;
        ++aliveH;
        if (e.origin >= nv || !isAliveVertex(e.origin)) {
            setErr(err, "半边 origin 指向死亡/非法顶点");
            return false;
        }
        if (e.twin >= nh || halfEdges_[e.twin].origin == kInvalidIndex) {
            setErr(err, "半边 twin 死亡或非法");
            return false;
        }
        const HalfEdge& t = halfEdges_[e.twin];
        if (t.twin != h) {
            setErr(err, "twin 关系不互逆");
            return false;
        }
        if ((e.flags & edge_flags::kConstrained) != (t.flags & edge_flags::kConstrained)) {
            setErr(err, "约束标记在 twin 上不一致");
            return false;
        }
        if (t.origin == e.origin) {
            setErr(err, "半边两端顶点相同");
            return false;
        }
        if (e.next >= nh || halfEdges_[e.next].origin == kInvalidIndex ||
            e.prev >= nh || halfEdges_[e.prev].origin == kInvalidIndex) {
            setErr(err, "半边 next/prev 死亡或非法");
            return false;
        }
        if (halfEdges_[e.next].prev != h || halfEdges_[e.prev].next != h) {
            setErr(err, "next/prev 不互逆");
            return false;
        }
        if (halfEdges_[e.next].origin != t.origin) {
            setErr(err, "半边终点与下一条起点不闭合");
            return false;
        }
        auto it = edgeMap_.find(edgeKey(e.origin, t.origin));
        if (it == edgeMap_.end() || it->second != h) {
            setErr(err, "edgeMap 登记缺失或不一致");
            return false;
        }
        if (e.face != kInvalidIndex) {
            if (e.face >= faces_.size() || faces_[e.face].halfEdge == kInvalidIndex) {
                setErr(err, "内部半边指向死亡/非法面");
                return false;
            }
            if (halfEdges_[e.next].face != e.face || halfEdges_[e.prev].face != e.face) {
                setErr(err, "面内半边 face 不一致");
                return false;
            }
            if (halfEdges_[halfEdges_[e.next].next].next != h) {
                setErr(err, "面不是三边闭合");
                return false;
            }
        }
    }
    if (edgeMap_.size() != aliveH) {
        setErr(err, "edgeMap 大小与活半边数不符");
        return false;
    }

    for (std::uint32_t f = 0; f < faces_.size(); ++f) {
        if (faces_[f].halfEdge == kInvalidIndex)
            continue;
        ++aliveF;
        std::uint32_t h = faces_[f].halfEdge;
        if (h >= nh || halfEdges_[h].origin == kInvalidIndex || halfEdges_[h].face != f) {
            setErr(err, "面 halfEdge 非法");
            return false;
        }
    }

    // 顶点 outgoing 一致性与边界出射计数。
    std::vector<std::uint32_t> boundaryOut(nv, 0);
    for (std::uint32_t v = 0; v < nv; ++v) {
        if (!isAliveVertex(v))
            continue;
        std::uint32_t o = vertices_[v].outgoing;
        if (o == kInvalidIndex)
            continue; // 孤立活顶点（不参与欧拉计数）
        if (o >= nh || halfEdges_[o].origin != v) {
            setErr(err, "顶点 outgoing 非法");
            return false;
        }
    }
    for (std::uint32_t g = 0; g < nh; ++g) {
        if (!isAliveHalfEdge(g) || halfEdges_[g].face != kInvalidIndex)
            continue;
        ++boundaryOut[halfEdges_[g].origin];
    }
    for (std::uint32_t v = 0; v < nv; ++v) {
        if (boundaryOut[v] != 0 && boundaryOut[v] != 1) {
            setErr(err, "边界顶点出射边界半边数不为 1");
            return false;
        }
    }

    // 边界环闭合：沿 next 必须回到起点且全为边界半边。
    for (std::uint32_t s = 0; s < nh; ++s) {
        if (!isAliveHalfEdge(s) || halfEdges_[s].face != kInvalidIndex)
            continue;
        std::uint32_t h = halfEdges_[s].next;
        std::uint32_t guard = 0;
        while (h != s) {
            if (h >= nh || !isAliveHalfEdge(h) || halfEdges_[h].face != kInvalidIndex) {
                setErr(err, "边界环未闭合");
                return false;
            }
            if (++guard > nh) {
                setErr(err, "边界环遍历溢出");
                return false;
            }
            h = halfEdges_[h].next;
        }
    }

    // 欧拉特征（开网格，B 条边界环）：V - E + F = 2 - B。
    // 单外边界时退化为 1；每挖一个孔洞边界环 +1，特征数 -1。
    // 空网格（无半边/面无）不适用该恒等式，直接视为通过。
    if (aliveH == 0)
        return true;
    std::uint32_t vConnected = 0;
    for (std::uint32_t v = 0; v < nv; ++v) {
        if (isAliveVertex(v) && vertices_[v].outgoing != kInvalidIndex)
            ++vConnected;
    }
    const int ringCount = static_cast<int>(boundaryRingCount());
    int euler = static_cast<int>(vConnected) - static_cast<int>(aliveH / 2) +
                static_cast<int>(aliveF);
    if (euler != 2 - ringCount) {
        setErr(err, "欧拉特征与边界环数不匹配");
        return false;
    }
    return true;
}

std::uint32_t HalfEdgeMesh::collapseEdge(std::uint32_t h)
{
    // 参数校验：活着、非约束、twin 活着且都是内部面
    if (!isAliveHalfEdge(h) || isConstrained(h))
        return kInvalidIndex;
    const std::uint32_t t = halfEdges_[h].twin;
    if (t == kInvalidIndex || !isAliveHalfEdge(t))
        return kInvalidIndex;
    const std::uint32_t f1 = halfEdges_[h].face;
    const std::uint32_t f2 = halfEdges_[t].face;
    if (f1 == kInvalidIndex || f2 == kInvalidIndex)
        return kInvalidIndex;
    if (!isAliveFace(f1) || !isAliveFace(f2))
        return kInvalidIndex;

    const std::uint32_t a = halfEdges_[h].origin;
    const std::uint32_t b = halfEdges_[t].origin;

    // 不允许收缩边界顶点
    if ((vertices_[a].flags & vertex_flags::kBoundary) != 0 ||
        (vertices_[b].flags & vertex_flags::kBoundary) != 0)
        return kInvalidIndex;

    // 预检缝合边：移除两个面后，对顶点两侧的存活半边需要重新配成一对 twin。
    // 每个被移除的面只有 apex 两侧的两条边需要缝合（a-b 边自身会消失）；
    // 若某侧一条边随之消失而另一条需要缝合，说明局部拓扑不满足流形塌缩条件。
    std::uint32_t seam[2][2] = {{kInvalidIndex, kInvalidIndex}, {kInvalidIndex, kInvalidIndex}};
    const std::uint32_t removedFaces[2] = {f1, f2};
    for (int fi = 0; fi < 2; ++fi) {
        int count = 0;
        for (std::uint32_t e : faceHalfEdges(removedFaces[fi])) {
            const std::uint32_t tw = halfEdges_[e].twin;
            if (tw == kInvalidIndex || !isAliveHalfEdge(tw))
                continue;
            const std::uint32_t o1 = halfEdges_[e].origin;
            const std::uint32_t o2 = halfEdges_[tw].origin;
            // a-b 边会随两个面一起消失，不参与缝合。
            if ((o1 == a && o2 == b) || (o1 == b && o2 == a))
                continue;
            // 对侧已是边界：该边随面一起消失，无需缝合。
            if (halfEdges_[tw].face == kInvalidIndex)
                continue;
            // 合并两侧约束状态不同的边会破坏约束一致性。
            if (((halfEdges_[e].flags | halfEdges_[tw].flags) & edge_flags::kConstrained) != 0u)
                return kInvalidIndex;
            if (count >= 2)
                return kInvalidIndex;
            seam[fi][count++] = e;
        }
        if (count != 0 && count != 2)
            return kInvalidIndex;
    }

    // 新顶点置于中点
    const std::uint32_t v = addVertex(
        (vertices_[a].x + vertices_[b].x) * 0.5,
        (vertices_[a].y + vertices_[b].y) * 0.5,
        (vertices_[a].z + vertices_[b].z) * 0.5);

    // 先移除两个相邻面（deferRelink，最后统一 relinkBoundary）
    removeFaceInternal(f1, true);
    removeFaceInternal(f2, true);

    // 重路由所有 origin 为 a 或 b 的活着半边 → v；同步更新 edgeMap_
    const std::uint32_t nhe = static_cast<std::uint32_t>(halfEdges_.size());
    for (std::uint32_t i = 0; i < nhe; ++i) {
        HalfEdge& he = halfEdges_[i];
        if (he.origin == kInvalidIndex)
            continue;
        if (he.origin != a && he.origin != b)
            continue;

        const std::uint32_t ht = he.twin;
        const bool twinAlive = (ht != kInvalidIndex && halfEdges_[ht].origin != kInvalidIndex);
        const std::uint32_t dest = twinAlive ? halfEdges_[ht].origin : kInvalidIndex;

        if (dest != kInvalidIndex) {
            edgeMap_.erase(edgeKey(he.origin, dest));
            edgeMap_.erase(edgeKey(dest, he.origin));
        }

        he.origin = v;

        if (dest != kInvalidIndex) {
            edgeMap_[edgeKey(v, dest)] = i;
            if (twinAlive)
                edgeMap_[edgeKey(dest, v)] = ht;
        }
    }

    // 缝合：把 apex 两侧的留存半边重新配成 twin，并墓碑化原来的边界残留。
    for (int fi = 0; fi < 2; ++fi) {
        const std::uint32_t l1 = seam[fi][0];
        const std::uint32_t l2 = seam[fi][1];
        if (l1 == kInvalidIndex || l2 == kInvalidIndex)
            continue;
        if (!isAliveHalfEdge(l1) || !isAliveHalfEdge(l2))
            continue;
        const std::uint32_t t1 = halfEdges_[l1].twin;
        const std::uint32_t t2 = halfEdges_[l2].twin;
        if (!isAliveHalfEdge(t1) || !isAliveHalfEdge(t2))
            continue;

        const std::uint32_t apex =
            (halfEdges_[l1].origin == v) ? halfEdges_[t1].origin : halfEdges_[l1].origin;
        std::uint32_t hv2a = (halfEdges_[t1].origin == v) ? t1 : t2;
        const std::uint32_t ha2v = (hv2a == t1) ? t2 : t1;
        if (halfEdges_[hv2a].origin != v || halfEdges_[ha2v].origin != apex)
            continue;

        halfEdges_[hv2a].twin = ha2v;
        halfEdges_[ha2v].twin = hv2a;
        edgeMap_.erase(edgeKey(v, apex));
        edgeMap_.erase(edgeKey(apex, v));
        edgeMap_[edgeKey(v, apex)] = hv2a;
        edgeMap_[edgeKey(apex, v)] = ha2v;
        killHalfEdge(l1);
        killHalfEdge(l2);
    }

    // 墓碑化 a 和 b
    vertexAlive_[a] = 0;
    vertexAlive_[b] = 0;
    vertices_[a].outgoing = kInvalidIndex;
    vertices_[b].outgoing = kInvalidIndex;

    // 为新顶点设置 outgoing
    for (std::uint32_t i = 0; i < nhe; ++i) {
        if (halfEdges_[i].origin == v) {
            vertices_[v].outgoing = i;
            break;
        }
    }

    relinkBoundary();

    // 修复悬空 outgoing 引用
    for (std::uint32_t vi = 0; vi < vertices_.size(); ++vi) {
        if (!isAliveVertex(vi)) continue;
        std::uint32_t out = vertices_[vi].outgoing;
        if (out == kInvalidIndex || !isAliveHalfEdge(out) || halfEdges_[out].origin != vi) {
            std::uint32_t newOut = kInvalidIndex;
            for (std::uint32_t i = 0; i < halfEdges_.size(); ++i) {
                if (halfEdges_[i].origin == vi && isAliveHalfEdge(i)) { newOut = i; break; }
            }
            vertices_[vi].outgoing = newOut;
        }
    }

    return v;
}

} // namespace geoforge::tin
