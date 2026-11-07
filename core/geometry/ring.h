// 几何环工具：面积 / 点包含 / 自交检测 / 闭合与去重。
#pragma once

#include <vector>

namespace geoforge {

struct Vec2 {
    double x = 0;
    double y = 0;
};

// 鞋带公式有符号面积，逆时针为正。
double ringSignedArea(const std::vector<Vec2>& ring);

// 射线法点包含，边界上算 true。
bool pointInRing(const std::vector<Vec2>& ring, Vec2 p);

// O(n²) 段交检测：相邻段共端点不算，共线重叠算相交。
bool ringSelfIntersects(const std::vector<Vec2>& ring);

// 开放折线自交检测：相邻段共端点不算，首尾不环绕。
bool polylineSelfIntersects(const std::vector<Vec2>& line);

// 首尾不同则补首点，使环闭合（幂等）。
void closeRing(std::vector<Vec2>& ring);

// 去连续重复点（含首尾闭合重复）；eps 为距离容差，0 表示精确比较。
void dedupeRing(std::vector<Vec2>& ring, double eps = 0.0);

}  // namespace geoforge
