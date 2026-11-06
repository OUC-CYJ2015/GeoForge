// 几何环测试：有符号面积、点包含（含边界）、自交检测、去重与闭合。
#include "geometry/ring.h"

#include <cmath>
#include <cstdio>
#include <vector>

static int failures = 0;

static void check(bool condition, const char* what)
{
    if (!condition) {
        std::printf("FAIL %s\n", what);
        ++failures;
    }
}

int main()
{
    using geoforge::Vec2;

    // ---- 单位正方形面积：逆时针 +1，顺时针 -1 ----
    const std::vector<Vec2> squareCcw{{0, 0}, {1, 0}, {1, 1}, {0, 1}};
    const std::vector<Vec2> squareCw{{0, 0}, {0, 1}, {1, 1}, {1, 0}};
    check(std::fabs(geoforge::ringSignedArea(squareCcw) - 1.0) < 1e-12, "ccw 面积 +1");
    check(std::fabs(geoforge::ringSignedArea(squareCw) + 1.0) < 1e-12, "cw 面积 -1");

    // ---- 点包含：内 / 外 / 边界 ----
    check(geoforge::pointInRing(squareCcw, Vec2{0.5, 0.5}), "内部点在环内");
    check(!geoforge::pointInRing(squareCcw, Vec2{2.0, 0.5}), "外部点在环外");
    check(!geoforge::pointInRing(squareCcw, Vec2{-0.5, 0.5}), "左侧外部点在环外");
    check(geoforge::pointInRing(squareCcw, Vec2{0.5, 0.0}), "下边界点算内");
    check(geoforge::pointInRing(squareCcw, Vec2{1.0, 0.5}), "右边界点算内");
    check(geoforge::pointInRing(squareCcw, Vec2{0.0, 0.0}), "角点算内");
    check(geoforge::pointInRing(squareCcw, Vec2{0.5, 1.0}), "上边界点算内");

    // ---- 自交：领结形检出，方形/三角形/闭合方形不检 ----
    const std::vector<Vec2> bowtie{{0, 0}, {1, 1}, {1, 0}, {0, 1}};
    check(geoforge::ringSelfIntersects(bowtie), "bowtie 自交检出");
    check(!geoforge::ringSelfIntersects(squareCcw), "方形不自交");
    const std::vector<Vec2> triangle{{0, 0}, {1, 0}, {0.5, 1}};
    check(!geoforge::ringSelfIntersects(triangle), "三角形不自交");
    const std::vector<Vec2> closedSquare{{0, 0}, {1, 0}, {1, 1}, {0, 1}, {0, 0}};
    check(!geoforge::ringSelfIntersects(closedSquare), "闭合方形不自交");

    // 共线重叠算相交：{(0,0),(2,0),(2,1),(1,0),(1,1),(0,1)} 段 (0,0)-(2,0) 与 (2,1)-(1,0)？不共线。
    // 构造明确共线重叠：段 A (0,0)-(2,0) 与段 C (1,0)-(3,0)。
    const std::vector<Vec2> collinearOverlap{{0, 0}, {2, 0}, {2, -1}, {3, 0}, {1, 0}, {1, 1}};
    check(geoforge::ringSelfIntersects(collinearOverlap), "共线重叠算相交");

    // ---- dedupeRing 去连续重复（含首尾闭合重复） ----
    {
        std::vector<Vec2> ring{{0, 0}, {0, 0}, {1, 0}, {1, 0}, {1, 1}, {0, 1}, {0, 0}};
        geoforge::dedupeRing(ring);
        check(ring.size() == 4, "dedupe 后剩 4 点");
        check(ring.size() == 4 && ring[0].x == 0 && ring[0].y == 0 && ring[1].x == 1 && ring[1].y == 0 &&
                  ring[2].x == 1 && ring[2].y == 1 && ring[3].x == 0 && ring[3].y == 1,
              "dedupe 内容正确");
        // 带 eps 容差。
        std::vector<Vec2> ring2{{0, 0}, {0.001, 0.0}, {1, 0}, {1, 1}};
        geoforge::dedupeRing(ring2, 0.01);
        check(ring2.size() == 3, "dedupe eps 容差生效");
    }

    // ---- closeRing 幂等 ----
    {
        std::vector<Vec2> ring{{0, 0}, {1, 0}, {1, 1}, {0, 1}};
        geoforge::closeRing(ring);
        check(ring.size() == 5, "closeRing 补首点");
        check(ring.front().x == ring.back().x && ring.front().y == ring.back().y, "closeRing 首尾一致");
        geoforge::closeRing(ring);
        check(ring.size() == 5, "closeRing 幂等");
        std::vector<Vec2> empty;
        geoforge::closeRing(empty);
        check(empty.empty(), "closeRing 空环安全");
    }

    if (failures == 0) {
        std::printf("ring: 全部通过\n");
        return 0;
    }
    std::printf("ring: %d 项失败\n", failures);
    return failures;
}
