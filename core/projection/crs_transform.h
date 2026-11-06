// 投影坐标转换：移植自 ZcGisWorker CProj4Wrapper。
// WGS84 经纬度 ↔ 目标投影坐标（WKT1 模板 + PROJ），以及 WGS84 经纬度 ↔ 地心坐标。
// pimpl 封装 PROJ，头文件不暴露 proj.h。
#pragma once

#include <memory>
#include <string>

#include "crs_type.h"

namespace geoforge {

class CrsTransform {
public:
    CrsTransform();
    ~CrsTransform();
    CrsTransform(CrsTransform&&) noexcept;
    CrsTransform& operator=(CrsTransform&&) noexcept;
    CrsTransform(const CrsTransform&) = delete;
    CrsTransform& operator=(const CrsTransform&) = delete;

    // 设置 proj.db 搜索目录（UTF-8），须在 init 前调用；置空则用 PROJ 默认搜索路径。
    void setSearchPath(const std::string& pathUtf8);

    // 初始化转换对象：targetCrs 目标投影坐标系，centralMeridian 中央子午线经度。
    bool init(CrsType targetCrs, double centralMeridian);

    // 地理坐标（WGS84 经纬度，度）→ 投影坐标（米）
    bool forward(double lonDeg, double latDeg, double& x, double& y) const;
    // 投影坐标（米）→ 地理坐标（WGS84 经纬度，度）
    bool inverse(double x, double y, double& lonDeg, double& latDeg) const;

    // WGS84 经纬度（度）+ 椭球高（米）→ 地心坐标（米）
    bool toGeocent(double lonDeg, double latDeg, double h, double& X, double& Y, double& Z) const;
    // 地心坐标（米）→ WGS84 经纬度（度）+ 椭球高（米）
    bool toLonglat(double X, double Y, double Z, double& lonDeg, double& latDeg, double& h) const;

    const std::string& error() const;

private:
    struct Impl;
    std::unique_ptr<Impl> m_impl;
};

} // namespace geoforge
