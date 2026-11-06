#include "geoid.h"

#include <GeographicLib/Geoid.hpp>

#include <limits>

namespace geoforge {

struct Geoid::Impl {
    std::unique_ptr<GeographicLib::Geoid> geoid;
    std::string error;
};

Geoid::Geoid()
    : m_impl(new Impl())
{
}

Geoid::~Geoid() = default;
Geoid::Geoid(Geoid&&) noexcept = default;
Geoid& Geoid::operator=(Geoid&&) noexcept = default;

bool Geoid::init(const std::string& dirUtf8)
{
    try {
        // 同旧版：模型名 egm2008-1，cubic/threadsafe 取默认
        m_impl->geoid.reset(new GeographicLib::Geoid("egm2008-1", dirUtf8));
        m_impl->error.clear();
        return true;
    } catch (const std::exception& e) {
        m_impl->geoid.reset();
        m_impl->error = e.what();
        return false;
    }
}

bool Geoid::isValid() const
{
    return m_impl->geoid != nullptr;
}

double Geoid::height(double lonDeg, double latDeg) const
{
    if (m_impl->geoid == nullptr) {
        return std::numeric_limits<double>::quiet_NaN();
    }
    // GeographicLib 形参顺序为 (lat, lon)
    return (*m_impl->geoid)(latDeg, lonDeg);
}

const std::string& Geoid::error() const
{
    return m_impl->error;
}

} // namespace geoforge
