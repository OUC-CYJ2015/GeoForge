// DNM（数字导航模型）v1 读写。
// 自有格式，不依赖 Windows-only 的 Eicad DnmFileIO。
//
// 布局（显式小端）：
//   8 字节 magic "GFDNM1\0\0"
//   u32 version = 1
//   u32 crsId
//   f64 centralMeridian
//   f64 minLon / f64 maxLon / f64 minLat / f64 maxLat
//   u32 vertexCount / u32 triangleCount
//   每顶点 f64 x / f64 y / f32 z
//   每三角形 3 × u32 顶点索引
#pragma once

#include <cstdint>
#include <string>
#include <vector>

namespace geoforge::dnm {

constexpr std::uint32_t kDnmVersion = 1;

struct DnmVertex {
    double x = 0.0;  // 投影坐标 X（米）
    double y = 0.0;  // 投影坐标 Y（米）
    float z = 0.0f;  // 高程（米）
};

struct DnmMesh {
    std::uint32_t crsId = 0;
    double centralMeridian = 0.0;
    double minLon = 0.0;
    double maxLon = 0.0;
    double minLat = 0.0;
    double maxLat = 0.0;
    std::vector<DnmVertex> vertices;
    std::vector<std::uint32_t> indices;  // 每 3 个一组
};

// 可替换写出器：默认 DnmV1Writer；后续 Eicad 适配器可实现同一接口。
class IDnmWriter {
public:
    virtual ~IDnmWriter() = default;
    virtual bool write(const DnmMesh& mesh, const std::string& pathUtf8,
                       std::string& err) const = 0;
};

class DnmV1Writer final : public IDnmWriter {
public:
    bool write(const DnmMesh& mesh, const std::string& pathUtf8,
               std::string& err) const override;
};

// 读取 v1 文件；格式错误时返回 false 并写入 err。
bool readDnmV1(const std::string& pathUtf8, DnmMesh& out, std::string& err);

} // namespace geoforge::dnm
