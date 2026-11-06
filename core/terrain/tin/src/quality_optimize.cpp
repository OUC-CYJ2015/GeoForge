// Mesh quality optimization: iterative edge flip (Lawson + Chew) then edge split.
//
// Pass 1 (flip): for each interior face's non-constrained edge, attempt flip when the
// quad is convex (orient2d), satisfies the incircle criterion, AND the minimum angle
// of the two post-flip faces is >= the minimum angle of the original adjacent faces.
// Each face participates in at most one flip per pass (avoids runaway oscillation).
// Uses the Lawson stack-traversal pattern from segment_recovery.cpp::legalize().
//
// Pass 2 (split): collect non-constrained edges whose adjacent faces still violate
// targetAngleDeg; split at midpoint (splitEdge(h, 0.5)). Split count capped by maxSplitPoints.
//
// After each pass: validate topology; on any failure push a warning and continue.
// A pass with zero net improvement breaks the loop early.

#include "geoforge/tin/quality_optimize.h"
#include "geoforge/tin/delaunay.h"
#include "geoforge/tin/predicates.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <string>
#include <unordered_set>
#include <vector>

namespace geoforge::tin {

namespace {

constexpr double kPi = 3.14159265358979323846;

const double* P(const HalfEdgeMesh& m, std::uint32_t v)
{
    return &m.vertices()[v].x;
}

double orientV(const HalfEdgeMesh& m, std::uint32_t a, std::uint32_t b, std::uint32_t c)
{
    return orient2d(P(m, a), P(m, b), P(m, c));
}

// Law of cosines: minimum interior angle of triangle (va, vb, vc), in degrees.
// Returns 0.0 for degenerate (zero-length) triangles.
double faceMinAngleDeg(const HalfEdgeMesh& m, std::uint32_t f)
{
    auto vs = m.faceVertices(f);
    if (vs.size() != 3)
        return 0.0;
    const auto& A = m.vertices()[vs[0]];
    const auto& B = m.vertices()[vs[1]];
    const auto& C = m.vertices()[vs[2]];
    double l0 = std::sqrt((B.x - C.x) * (B.x - C.x) + (B.y - C.y) * (B.y - C.y));
    double l1 = std::sqrt((A.x - C.x) * (A.x - C.x) + (A.y - C.y) * (A.y - C.y));
    double l2 = std::sqrt((A.x - B.x) * (A.x - B.x) + (A.y - B.y) * (A.y - B.y));
    double lens[3] = {l0, l1, l2};
    double minAng = 180.0;
    bool anyValid = false;
    for (int i = 0; i < 3; ++i) {
        double lj = lens[(i + 1) % 3];
        double lk = lens[(i + 2) % 3];
        double li = lens[i];
        if (lj <= 0.0 || lk <= 0.0)
            continue;
        double cosA = (lj * lj + lk * lk - li * li) / (2.0 * lj * lk);
        cosA = std::max(-1.0, std::min(1.0, cosA));
        double ang = std::acos(cosA) * 180.0 / kPi;
        if (ang < minAng)
            minAng = ang;
        anyValid = true;
    }
    return anyValid ? minAng : 0.0;
}

// Length of the undirected edge carried by half-edge h.
double edgeLength(const HalfEdgeMesh& m, std::uint32_t h)
{
    const auto& he = m.halfEdges()[h];
    const auto& a = m.vertices()[he.origin];
    const auto& b = m.vertices()[m.halfEdges()[he.twin].origin];
    double dx = a.x - b.x;
    double dy = a.y - b.y;
    return std::sqrt(dx * dx + dy * dy);
}

// Collects the two face angles adjacent to edge h:
//   fMinA = min angle of face on h's side (may be boundary -> 0)
//   fMinB = min angle of face on twin side (may be boundary -> 0)
// Returns the smaller of the two.
double adjacentFacesMinAngle(const HalfEdgeMesh& m, std::uint32_t h)
{
    const auto& he = m.halfEdges()[h];
    double fMinA = (he.face != kInvalidIndex && m.isAliveFace(he.face))
                       ? faceMinAngleDeg(m, he.face) : 180.0;
    const std::uint32_t t = he.twin;
    double fMinB = (t != kInvalidIndex && m.isAliveHalfEdge(t) &&
                    m.halfEdges()[t].face != kInvalidIndex && m.isAliveFace(m.halfEdges()[t].face))
                       ? faceMinAngleDeg(m, m.halfEdges()[t].face) : 180.0;
    return std::min(fMinA, fMinB);
}

// Check whether flipping h would improve minimum angle.
// Preconditions (caller must ensure): h is alive, interior (has face and alive twin with face),
// not constrained.
// Criteria:
//   1. quadrilateral (a,b,c,d) is strictly convex: orient2d(a,b,d) > 0 and orient2d(b,c,d) > 0
//      (the two outer triangles of the quad; original triangle is ccw so a,b,c is ccw, d is opposite).
//   2. incircle criterion (Lawson): d lies strictly inside circumcircle of (a,b,c).
//   3. Chew criterion: the post-flip minimum angle >= pre-flip minimum angle.
// Note: we only test convexity+incircle+angle improvement; actual flip is done by flipEdge().
bool flipWouldImprove(const HalfEdgeMesh& m, std::uint32_t h, double /*targetAngleDeg*/,
                      const std::vector<double>& faceMinAngles)
{
    const auto& e = m.halfEdges()[h];
    const std::uint32_t t = e.twin;
    if (!m.isAliveHalfEdge(t) || m.halfEdges()[t].face == kInvalidIndex)
        return false;
    if (m.isConstrained(h))
        return false;

    // a -> b is h; c is the third vertex of h's face; d is the third vertex of twin's face.
    const std::uint32_t a = e.origin;
    const std::uint32_t b = m.halfEdges()[t].origin;
    const std::uint32_t c = m.halfEdges()[e.prev].origin;
    const std::uint32_t d = m.halfEdges()[m.halfEdges()[t].prev].origin;

    // Strictly convex quadrilateral: both "outer" triangles must be CCW
    if (orientV(m, a, b, c) <= 0.0)
        return false;
    if (orientV(m, a, b, d) <= 0.0)
        return false;

    // incircle: d inside circumcircle of (a,b,c)
    if (incircle(P(m, a), P(m, b), P(m, c), P(m, d)) <= 0.0)
        return false;

    // Chew: post-flip two new faces both have min angle >= the smaller of the two original faces.
    // Original pre-flip min angle（从缓存读取，避免重复余弦定理计算）:
    const double preMinA = faceMinAngles[e.face];
    const double preMinB = faceMinAngles[m.halfEdges()[t].face];
    const double preMin = std::min(preMinA, preMinB);

    // Post-flip, the two new faces are (a,c,d) and (b,d,c) [ccw after flip].
    // We check them hypothetically — if either would be worse than preMin, skip.
    // face (a, c, d):
    double l_ac = std::sqrt((m.vertices()[a].x - m.vertices()[c].x) * (m.vertices()[a].x - m.vertices()[c].x) +
                            (m.vertices()[a].y - m.vertices()[c].y) * (m.vertices()[a].y - m.vertices()[c].y));
    double l_cd = std::sqrt((m.vertices()[c].x - m.vertices()[d].x) * (m.vertices()[c].x - m.vertices()[d].x) +
                            (m.vertices()[c].y - m.vertices()[d].y) * (m.vertices()[c].y - m.vertices()[d].y));
    double l_da = std::sqrt((m.vertices()[d].x - m.vertices()[a].x) * (m.vertices()[d].x - m.vertices()[a].x) +
                            (m.vertices()[d].y - m.vertices()[a].y) * (m.vertices()[d].y - m.vertices()[a].y));
    double lens_newA[3] = {l_cd, l_da, l_ac}; // opposite A, C, D respectively
    double minNewA = 180.0;
    for (int i = 0; i < 3; ++i) {
        double lj = lens_newA[(i + 1) % 3];
        double lk = lens_newA[(i + 2) % 3];
        double li = lens_newA[i];
        if (lj <= 0.0 || lk <= 0.0)
            continue;
        double cosA = (lj * lj + lk * lk - li * li) / (2.0 * lj * lk);
        cosA = std::max(-1.0, std::min(1.0, cosA));
        double ang = std::acos(cosA) * 180.0 / kPi;
        if (ang < minNewA)
            minNewA = ang;
    }

    // face (b, d, c):
    double l_bd = std::sqrt((m.vertices()[b].x - m.vertices()[d].x) * (m.vertices()[b].x - m.vertices()[d].x) +
                            (m.vertices()[b].y - m.vertices()[d].y) * (m.vertices()[b].y - m.vertices()[d].y));
    double l_dc = l_cd;
    double l_cb = std::sqrt((m.vertices()[c].x - m.vertices()[b].x) * (m.vertices()[c].x - m.vertices()[b].x) +
                            (m.vertices()[c].y - m.vertices()[b].y) * (m.vertices()[c].y - m.vertices()[b].y));
    double lens_newB[3] = {l_dc, l_cb, l_bd}; // opposite B, D, C respectively
    double minNewB = 180.0;
    for (int i = 0; i < 3; ++i) {
        double lj = lens_newB[(i + 1) % 3];
        double lk = lens_newB[(i + 2) % 3];
        double li = lens_newB[i];
        if (lj <= 0.0 || lk <= 0.0)
            continue;
        double cosA = (lj * lj + lk * lk - li * li) / (2.0 * lj * lk);
        cosA = std::max(-1.0, std::min(1.0, cosA));
        double ang = std::acos(cosA) * 180.0 / kPi;
        if (ang < minNewB)
            minNewB = ang;
    }

    const double postMin = std::min(minNewA, minNewB);
    return postMin >= preMin; // Chew: don't allow worse minimum
}

} // namespace

OptimizeReport optimizeMesh(HalfEdgeMesh& mesh, double targetAngleDeg,
                           double maxEdgeMeters, std::uint32_t maxPasses,
                           std::uint32_t maxSplitPoints,
                           std::vector<std::string>& warnings)
{
    OptimizeReport report;
    if (targetAngleDeg <= 0.0) {
        report.finalQuality = computeQualityStats(mesh);
        return report;
    }

    // Iterative pass loop.
    std::uint32_t totalFlips = 0;
    std::uint32_t totalSplits = 0;
    bool reachedTarget = false;
    std::uint32_t passCount = 0;

    for (std::uint32_t pass = 0; pass < maxPasses; ++pass) {
        std::uint32_t passFlips = 0;
        std::uint32_t passSplits = 0;

        // 预计算所有 alive face 的 min angle（避免 flipWouldImprove 里重复余弦定理调用）
        std::vector<double> faceMinAngles(mesh.faces().size(), -1.0);
        for (std::uint32_t f : mesh.aliveFaces())
            faceMinAngles[f] = faceMinAngleDeg(mesh, f);

        // Bad faces：min angle < target 的 face 集合（只扫这些关联的边）
        std::unordered_set<std::uint32_t> badFaces;
        for (std::uint32_t f : mesh.aliveFaces())
            if (faceMinAngles[f] >= 0.0 && faceMinAngles[f] < targetAngleDeg)
                badFaces.insert(f);

        // ---------- Pass 1: flip small-angle edges (Lawson stack + Chew) ----------
        std::vector<std::uint32_t> stack;
        std::unordered_set<std::uint32_t> flippedFaces; // each face flips at most once per pass

        for (std::uint32_t f : badFaces) {
            if (!mesh.isAliveFace(f)) continue;
            auto hs = mesh.faceHalfEdges(f);
            for (std::uint32_t h : hs) {
                const auto& e = mesh.halfEdges()[h];
                if (!mesh.isAliveHalfEdge(h)) continue;
                if (e.face != f) continue;
                if (mesh.isConstrained(h)) continue;
                const std::uint32_t t = e.twin;
                if (!mesh.isAliveHalfEdge(t) || mesh.halfEdges()[t].face == kInvalidIndex) continue;
                if (h > t) continue; // dedup
                stack.push_back(h);
            }
        }

        const std::uint32_t maxFlipSteps = static_cast<std::uint32_t>(stack.size()) * 12u + 64u;
        for (std::uint32_t step = 0; step < maxFlipSteps && !stack.empty(); ++step) {
            const std::uint32_t h = stack.back();
            stack.pop_back();
            if (!mesh.isAliveHalfEdge(h)) continue;
            const auto& e = mesh.halfEdges()[h];
            if (e.face == kInvalidIndex) continue;
            if (flippedFaces.count(e.face)) continue; // already flipped this face this pass
            const std::uint32_t t = e.twin;
            if (!mesh.isAliveHalfEdge(t) || mesh.halfEdges()[t].face == kInvalidIndex) continue;
            if (flippedFaces.count(mesh.halfEdges()[t].face)) continue;
            if (mesh.isConstrained(h)) continue;

            if (!flipWouldImprove(mesh, h, targetAngleDeg, faceMinAngles)) continue;

            const std::uint32_t faceA_before = e.face;
            const std::uint32_t faceB_before = mesh.halfEdges()[t].face;

            if (mesh.flipEdge(h)) {
                ++passFlips;
                flippedFaces.insert(faceA_before);
                flippedFaces.insert(faceB_before);
                // flip 后两个相邻 face 拓扑变了，重新计算 min angle 并更新 badFaces
                auto refreshFace = [&](std::uint32_t f) {
                    if (f != kInvalidIndex && mesh.isAliveFace(f)) {
                        faceMinAngles[f] = faceMinAngleDeg(mesh, f);
                        if (faceMinAngles[f] < targetAngleDeg)
                            badFaces.insert(f);
                        else
                            badFaces.erase(f);
                    }
                };
                refreshFace(faceA_before);
                refreshFace(faceB_before);
                // Push neighbors for further propagation (Lawson pattern)
                stack.push_back(h);
                stack.push_back(mesh.halfEdges()[h].twin);
                stack.push_back(mesh.halfEdges()[h].next);
                stack.push_back(mesh.halfEdges()[h].prev);
            }
        }

        totalFlips += passFlips;

        // ---------- Pass 2: split edges that still violate min angle (and max edge if set) ----------
        // Collect candidate half-edges from badFaces-adjacent edges, one per undirected edge.
        if (totalSplits < maxSplitPoints) {
            std::vector<std::uint32_t> candidates;
            std::unordered_set<std::uint32_t> seenH;
            for (std::uint32_t f : badFaces) {
                if (!mesh.isAliveFace(f)) continue;
                auto hs = mesh.faceHalfEdges(f);
                for (std::uint32_t h : hs) {
                    const auto& e = mesh.halfEdges()[h];
                    if (!mesh.isAliveHalfEdge(h)) continue;
                    if (e.face != f) continue;
                    if (mesh.isConstrained(h)) continue;
                    const std::uint32_t t = e.twin;
                    if (!mesh.isAliveHalfEdge(t) || mesh.halfEdges()[t].face == kInvalidIndex) continue;
                    const std::uint32_t key = std::min(h, t);
                    if (!seenH.insert(key).second) continue;

                    bool bad = false;
                    // 从缓存取 min angle（缓存是本 pass 开头 + flip 后刷新的，已足够精确）
                    double fMin = std::min(faceMinAngles[f],
                                           faceMinAngles[mesh.halfEdges()[t].face]);
                    if (fMin < targetAngleDeg) bad = true;
                    if (!bad && maxEdgeMeters > 0.0) {
                        if (edgeLength(mesh, h) > maxEdgeMeters) bad = true;
                    }
                    if (bad) candidates.push_back(h);
                }
            }

            for (std::uint32_t h : candidates) {
                if (totalSplits >= maxSplitPoints) break;
                if (!mesh.isAliveHalfEdge(h)) continue;
                // Re-check — topology may have changed since collection
                if (mesh.isConstrained(h)) continue;
                const std::uint32_t nv = mesh.splitEdge(h, 0.5);
                if (nv != kInvalidIndex) {
                    ++passSplits;
                    ++totalSplits;
                }
            }
        }

        totalSplits += passSplits;

        // ---------- Validate ----------
        std::string err;
        if (!mesh.validate(&err)) {
            warnings.push_back("quality_optimize pass " + std::to_string(pass) +
                               " topology invalid: " + err);
        }

        ++passCount;

        // Early exit: no improvement this pass
        if (passFlips == 0 && passSplits == 0) {
            break;
        }

        // Check if target reached
        QualityStats q = computeQualityStats(mesh);
        if (q.minAngleDeg >= targetAngleDeg - 1e-6) {
            reachedTarget = true;
            break;
        }
    }

    report.flipCount = totalFlips;
    report.splitCount = totalSplits;
    report.passes = passCount;
    report.reachedTarget = reachedTarget;
    report.finalQuality = computeQualityStats(mesh);

    return report;
}

} // namespace geoforge::tin
