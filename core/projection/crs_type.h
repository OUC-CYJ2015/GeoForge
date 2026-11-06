// 坐标系类型与契约名映射。
// 移植自 ZcGisWorker CProj4Wrapper::eCRSType / strToCRSEnum / CRSEnumToStr；
// 有意偏离：未知名称返回 std::nullopt（旧版静默回退 WGS84UTM），由作业层映射 E_CRS。
#pragma once

#include <optional>
#include <string>

namespace geoforge {

enum class CrsType {
    WGS84UTM,    // WGS 84 UTM（Transverse_Mercator，k=0.9996）
    CGCS2000,    // CGCS 2000（Gauss_Kruger，k=1.0）
    BEIJING1954, // 北京 1954（Gauss_Kruger，k=1.0，Krasovsky 椭球）
    XIAN1980,    // 西安 1980（Gauss_Kruger，k=1.0，Xian 椭球）
    VN2000       // 越南 2000（Transverse_Mercator，k=0.9999，WGS84 椭球）
};

// 接受契约名与旧名（"blue" → BEIJING1954）；未知返回 std::nullopt。
std::optional<CrsType> crsFromString(const std::string& name);

// 返回契约名（与旧版一致：BEIJING1954 对应旧名 "blue"，此处返回契约名）。
std::string crsToString(CrsType crs);

} // namespace geoforge
