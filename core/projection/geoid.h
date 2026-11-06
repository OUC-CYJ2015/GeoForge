// EGM2008 高程异常查询：GeographicLib::Geoid 薄封装（pimpl，头文件不暴露 GeographicLib）。
// 移植自 ZcGisWorker 中 egm2008-1.pgm 的用法，数据目录改为注入（旧版取主程序目录）。
#pragma once

#include <memory>
#include <string>

namespace geoforge {

class Geoid {
public:
    Geoid();
    ~Geoid();
    Geoid(Geoid&&) noexcept;
    Geoid& operator=(Geoid&&) noexcept;
    Geoid(const Geoid&) = delete;
    Geoid& operator=(const Geoid&) = delete;

    // 加载 dirUtf8 目录（UTF-8）内的 egm2008-1.pgm；失败返回 false 并置 error。
    bool init(const std::string& dirUtf8);

    bool isValid() const;

    // 高程异常（米，大地高 - 正常高）；未初始化时返回 NaN。
    double height(double lonDeg, double latDeg) const;

    const std::string& error() const;

private:
    struct Impl;
    std::unique_ptr<Impl> m_impl;
};

} // namespace geoforge
