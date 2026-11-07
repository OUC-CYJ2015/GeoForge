#include "geometry/ring.h"

#include <algorithm>
#include <cmath>

namespace geoforge {

namespace {

double cross(const Vec2& a, const Vec2& b, const Vec2& c)
{
    return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

// 点 p 是否在线段 ab 上（含端点），带比例容差。
bool pointOnSegment(const Vec2& a, const Vec2& b, Vec2 p)
{
    const double c = cross(a, b, p);
    const double len = std::hypot(b.x - a.x, b.y - a.y);
    const double tol = 1e-12 * std::max(1.0, len * len);
    if (std::fabs(c) > tol) return false;
    const double dot = (p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y);
    if (dot < -1e-12) return false;
    const double lenSq = (b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y);
    if (dot - lenSq > 1e-12) return false;
    return true;
}

// 一维区间重叠检测（含端点相接）。
bool rangesOverlap(double a0, double a1, double b0, double b1)
{
    if (a0 > a1) std::swap(a0, a1);
    if (b0 > b1) std::swap(b0, b1);
    return std::max(a0, b0) <= std::min(a1, b1);
}

// 线段 p1p2 与 p3p4 是否相交（共线重叠、端点接触都算）。
bool segmentsIntersect(const Vec2& p1, const Vec2& p2, const Vec2& p3, const Vec2& p4)
{
    const double d1 = cross(p3, p4, p1);
    const double d2 = cross(p3, p4, p2);
    const double d3 = cross(p1, p2, p3);
    const double d4 = cross(p1, p2, p4);

    if (d1 == 0.0 && d2 == 0.0 && d3 == 0.0 && d4 == 0.0) {
        // 共线：投影区间重叠才算相交。
        if (p1.x != p2.x || p3.x != p4.x) {
            return rangesOverlap(p1.x, p2.x, p3.x, p4.x);
        }
        return rangesOverlap(p1.y, p2.y, p3.y, p4.y);
    }

    return ((d1 > 0.0 && d2 < 0.0) || (d1 < 0.0 && d2 > 0.0) || d1 == 0.0 || d2 == 0.0) &&
           ((d3 > 0.0 && d4 < 0.0) || (d3 < 0.0 && d4 > 0.0) || d3 == 0.0 || d4 == 0.0);
}

bool samePoint(const Vec2& a, const Vec2& b, double eps)
{
    if (eps <= 0.0) return a.x == b.x && a.y == b.y;
    return std::hypot(a.x - b.x, a.y - b.y) <= eps;
}

}  // namespace

double ringSignedArea(const std::vector<Vec2>& ring)
{
    const std::size_t n = ring.size();
    if (n < 3) return 0.0;
    double sum = 0.0;
    for (std::size_t i = 0; i < n; ++i) {
        const Vec2& a = ring[i];
        const Vec2& b = ring[(i + 1) % n];
        sum += a.x * b.y - b.x * a.y;
    }
    return sum * 0.5;
}

bool pointInRing(const std::vector<Vec2>& ring, Vec2 p)
{
    const std::size_t n = ring.size();
    if (n < 3) return false;

    bool inside = false;
    for (std::size_t i = 0; i < n; ++i) {
        const Vec2& a = ring[i];
        const Vec2& b = ring[(i + 1) % n];
        // 显式闭合环的末段（首点 == 尾点）为零长度段，须跳过，
        // 否则 pointOnSegment 退化对任意点返回 true。
        if (a.x == b.x && a.y == b.y) continue;
        if (pointOnSegment(a, b, p)) return true;
        // 向 +x 方向射线穿越计数。
        if ((a.y > p.y) != (b.y > p.y)) {
            const double xInt = a.x + (p.y - a.y) * (b.x - a.x) / (b.y - a.y);
            if (xInt > p.x) inside = !inside;
        }
    }
    return inside;
}

bool ringSelfIntersects(const std::vector<Vec2>& ring)
{
    std::size_t n = ring.size();
    // 显式闭合环（首点 == 尾点）按唯一顶点处理，避免闭合点处相邻段误判。
    if (n >= 2 && ring.front().x == ring.back().x && ring.front().y == ring.back().y) --n;
    if (n < 4) return false;

    for (std::size_t i = 0; i < n; ++i) {
        const Vec2& a1 = ring[i];
        const Vec2& a2 = ring[(i + 1) % n];
        for (std::size_t j = i + 1; j < n; ++j) {
            // 相邻段（含跨闭合的首尾相邻）共享端点，跳过。
            if (j == i || j == i + 1) continue;
            if (i == 0 && j == n - 1) continue;
            const Vec2& b1 = ring[j];
            const Vec2& b2 = ring[(j + 1) % n];
            if (segmentsIntersect(a1, a2, b1, b2)) return true;
        }
    }
    return false;
}

bool polylineSelfIntersects(const std::vector<Vec2>& line)
{
    const std::size_t n = line.size();
    if (n < 4) return false;  // 少于 3 段不可能存在非相邻段

    const std::size_t segCount = n - 1;
    for (std::size_t i = 0; i < segCount; ++i) {
        const Vec2& a1 = line[i];
        const Vec2& a2 = line[i + 1];
        for (std::size_t j = i + 1; j < segCount; ++j) {
            // 相邻段共享端点，跳过；开放折线无首尾环绕段。
            if (j == i + 1) continue;
            const Vec2& b1 = line[j];
            const Vec2& b2 = line[j + 1];
            if (segmentsIntersect(a1, a2, b1, b2)) return true;
        }
    }
    return false;
}

void closeRing(std::vector<Vec2>& ring)
{
    if (ring.empty()) return;
    if (!(ring.front().x == ring.back().x && ring.front().y == ring.back().y)) {
        ring.push_back(ring.front());
    }
}

void dedupeRing(std::vector<Vec2>& ring, double eps)
{
    if (ring.empty()) return;

    std::vector<Vec2> out;
    out.reserve(ring.size());
    for (const Vec2& p : ring) {
        if (out.empty() || !samePoint(out.back(), p, eps)) out.push_back(p);
    }
    if (out.size() > 1 && samePoint(out.front(), out.back(), eps)) out.pop_back();
    ring = std::move(out);
}

}  // namespace geoforge
