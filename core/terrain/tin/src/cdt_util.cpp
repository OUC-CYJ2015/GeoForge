#include "cdt_util.h"

#include "geoforge/tin/predicates.h"

#include <algorithm>

namespace geoforge::tin::detail {
namespace {

int sign(double v)
{
    return (v > 0.0) - (v < 0.0);
}

bool samePoint(const Point& a, const Point& b)
{
    return a.x == b.x && a.y == b.y;
}

} // namespace

bool pointOnSegment(const Point& p, const Point& a, const Point& b)
{
    const double pa[2] = {a.x, a.y};
    const double pb[2] = {b.x, b.y};
    const double pp[2] = {p.x, p.y};
    if (orient2d(pa, pb, pp) != 0.0)
        return false;
    return p.x >= std::min(a.x, b.x) && p.x <= std::max(a.x, b.x) && p.y >= std::min(a.y, b.y) &&
           p.y <= std::max(a.y, b.y);
}

bool pointInRing(const Point& p, const std::vector<Point>& points,
                 const std::vector<std::uint32_t>& ring)
{
    if (ring.size() < 3)
        return false;
    bool inside = false;
    const std::size_t n = ring.size();
    for (std::size_t i = 0; i < n; ++i) {
        const Point& a = points[ring[i]];
        const Point& b = points[ring[(i + 1) % n]];
        if (pointOnSegment(p, a, b))
            return true;
        if ((a.y > p.y) == (b.y > p.y))
            continue;
        const double pa[2] = {a.x, a.y};
        const double pb[2] = {b.x, b.y};
        const double pp[2] = {p.x, p.y};
        const double o = orient2d(pa, pb, pp);
        if (b.y > a.y ? o > 0.0 : o < 0.0)
            inside = !inside;
    }
    return inside;
}

int segmentIntersectionKind(const Point& a, const Point& b, const Point& c, const Point& d)
{
    const double pa[2] = {a.x, a.y};
    const double pb[2] = {b.x, b.y};
    const double pc[2] = {c.x, c.y};
    const double pd[2] = {d.x, d.y};
    const int s1 = sign(orient2d(pa, pb, pc));
    const int s2 = sign(orient2d(pa, pb, pd));
    const int s3 = sign(orient2d(pc, pd, pa));
    const int s4 = sign(orient2d(pc, pd, pb));

    if (s1 * s2 < 0 && s3 * s4 < 0)
        return 1;
    if ((s1 == 0 && pointOnSegment(c, a, b)) || (s2 == 0 && pointOnSegment(d, a, b)) ||
        (s3 == 0 && pointOnSegment(a, c, d)) || (s4 == 0 && pointOnSegment(b, c, d)))
        return 2;
    return 0;
}

bool segmentsConflict(const Point& a, const Point& b, const Point& c, const Point& d)
{
    const int kind = segmentIntersectionKind(a, b, c, d);
    if (kind == 0)
        return false;
    if (kind == 1)
        return true;

    const bool ac = samePoint(a, c);
    const bool ad = samePoint(a, d);
    const bool bc = samePoint(b, c);
    const bool bd = samePoint(b, d);
    const int shared = (ac ? 1 : 0) + (ad ? 1 : 0) + (bc ? 1 : 0) + (bd ? 1 : 0);
    if (shared != 1)
        return true; // 无公共端点（T 形接触）或整段重合

    // 恰有一个公共端点：若另一端点落在对方段内，则是共线重叠。
    if (ac)
        return pointOnSegment(b, c, d) || pointOnSegment(d, a, b);
    if (ad)
        return pointOnSegment(b, c, d) || pointOnSegment(c, a, b);
    if (bc)
        return pointOnSegment(a, c, d) || pointOnSegment(d, a, b);
    return pointOnSegment(a, c, d) || pointOnSegment(c, a, b);
}

bool ringSelfIntersects(const std::vector<Point>& points,
                        const std::vector<std::uint32_t>& ring)
{
    const std::size_t n = ring.size();
    if (n < 4)
        return false;
    for (std::size_t i = 0; i < n; ++i) {
        const std::size_t i2 = (i + 1) % n;
        for (std::size_t j = i + 1; j < n; ++j) {
            const std::size_t j2 = (j + 1) % n;
            if (j == i2 || j2 == i)
                continue; // 相邻段共端点
            if (segmentIntersectionKind(points[ring[i]], points[ring[i2]], points[ring[j]],
                                        points[ring[j2]]) != 0)
                return true;
        }
    }
    return false;
}

} // namespace geoforge::tin::detail
