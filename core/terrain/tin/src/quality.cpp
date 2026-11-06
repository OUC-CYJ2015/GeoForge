// 网格质量统计：遍历活面，余弦定理求最小角（度）与最大边长。
#include "geoforge/tin/delaunay.h"

#include <algorithm>
#include <cmath>

namespace geoforge::tin {

namespace {

constexpr double kPi = 3.14159265358979323846;

double dist(const HalfEdgeMesh::Vertex& a, const HalfEdgeMesh::Vertex& b)
{
    double dx = a.x - b.x;
    double dy = a.y - b.y;
    return std::sqrt(dx * dx + dy * dy);
}

} // namespace

QualityStats computeQualityStats(const HalfEdgeMesh& mesh)
{
    QualityStats q;
    bool first = true;
    for (std::uint32_t f : mesh.aliveFaces()) {
        std::vector<std::uint32_t> vs = mesh.faceVertices(f);
        if (vs.size() != 3)
            continue;
        const HalfEdgeMesh::Vertex& A = mesh.vertices()[vs[0]];
        const HalfEdgeMesh::Vertex& B = mesh.vertices()[vs[1]];
        const HalfEdgeMesh::Vertex& C = mesh.vertices()[vs[2]];
        // l0 对顶点 A，l1 对 B，l2 对 C。
        double l0 = dist(B, C);
        double l1 = dist(A, C);
        double l2 = dist(A, B);
        double lens[3] = {l0, l1, l2};
        double maxEdge = std::max({l0, l1, l2});
        q.maxEdgeMeters = std::max(q.maxEdgeMeters, maxEdge);
        for (int i = 0; i < 3; ++i) {
            double lj = lens[(i + 1) % 3];
            double lk = lens[(i + 2) % 3];
            double li = lens[i];
            if (lj <= 0.0 || lk <= 0.0)
                continue; // 退化边（零长）不产生角度
            double cosA = (lj * lj + lk * lk - li * li) / (2.0 * lj * lk);
            cosA = std::max(-1.0, std::min(1.0, cosA));
            double angDeg = std::acos(cosA) * 180.0 / kPi;
            if (first || angDeg < q.minAngleDeg) {
                q.minAngleDeg = angDeg;
                first = false;
            }
        }
    }
    return q;
}

} // namespace geoforge::tin
