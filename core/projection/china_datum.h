// 中国坐标系纠偏：GCJ-02（火星坐标）/ BD-09（百度坐标）/ WGS84 互转。
// 公式直搬自 ZcGisWorker common.cpp（gcj02_To_Bd09 等 4 个函数），
// 入参/返回值均为 {lat, lon}（度），纯函数无状态。
#pragma once

#include <utility>

namespace geoforge {

// GCJ-02 → BD-09，返回 {lat, lon}
std::pair<double, double> gcj02ToBd09(double lat, double lon);

// BD-09 → GCJ-02，返回 {lat, lon}
std::pair<double, double> bd09ToGcj02(double lat, double lon);

// WGS84 → GCJ-02（国外坐标原样返回），返回 {lat, lon}
std::pair<double, double> wgs84ToGcj02(double lat, double lon);

// GCJ-02 → WGS84（国外坐标原样返回），返回 {lat, lon}
std::pair<double, double> gcj02ToWgs84(double lat, double lon);

} // namespace geoforge
