#include "crs_type.h"

namespace geoforge {

std::optional<CrsType> crsFromString(const std::string& name)
{
    // 契约名 + 旧名（blue），同旧 m_crsMap
    static const struct {
        const char* name;
        CrsType type;
    } kNameMap[] = {
        {"WGS84UTM", CrsType::WGS84UTM},
        {"CGCS2000", CrsType::CGCS2000},
        {"BEIJING1954", CrsType::BEIJING1954},
        {"XIAN1980", CrsType::XIAN1980},
        {"VN2000", CrsType::VN2000},
        {"blue", CrsType::BEIJING1954}, // 旧项目代号
    };

    for (const auto& entry : kNameMap) {
        if (name == entry.name) {
            return entry.type;
        }
    }
    return std::nullopt;
}

std::string crsToString(CrsType crs)
{
    switch (crs) {
    case CrsType::WGS84UTM: return "WGS84UTM";
    case CrsType::CGCS2000: return "CGCS2000";
    case CrsType::BEIJING1954: return "BEIJING1954";
    case CrsType::XIAN1980: return "XIAN1980";
    case CrsType::VN2000: return "VN2000";
    }
    return "";
}

} // namespace geoforge
