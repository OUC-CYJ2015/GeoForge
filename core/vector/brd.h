// BRD 矢量格式（建筑 / 水系轮廓多边形）读写，显式小端二进制。
#pragma once

#include <cstdint>
#include <string>
#include <vector>

#include "geometry/ring.h"

namespace geoforge {

enum class BrdType : std::int32_t { Building = 0, Water = 1 };

struct BrdRegion {
    BrdType type = BrdType::Building;
    double elv = 0.0;  // 建筑高度 / 水位高程
    std::vector<geoforge::Vec2> pts;
};

// 布局："RBD" + u32 version + u64 区域数 + 每区域（version>1 时 i32 type +
// f64 elv + u64 点数 + 每点 f64 x/f64 y；version==1 无 type，按 Building 读）。
class BrdFile {
public:
    int version = 2;
    std::vector<BrdRegion> regions;
    mutable std::string error;  // save 为 const，错误信息仍要可写

    bool save(const std::string& pathUtf8) const;
    bool load(const std::string& pathUtf8);
};

}  // namespace geoforge
