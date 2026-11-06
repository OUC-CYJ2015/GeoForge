#include "geoforge/dnm/dnm.h"

#include <cstring>
#include <filesystem>
#include <fstream>

namespace geoforge::dnm {

namespace {

constexpr char kMagic[8] = {'G', 'F', 'D', 'N', 'M', '1', '\0', '\0'};

void appendU32(std::vector<std::uint8_t>& out, std::uint32_t v)
{
    for (int i = 0; i < 4; ++i)
        out.push_back(static_cast<std::uint8_t>((v >> (8 * i)) & 0xFFu));
}

void appendF32(std::vector<std::uint8_t>& out, float v)
{
    std::uint32_t bits = 0;
    static_assert(sizeof(float) == sizeof(std::uint32_t));
    std::memcpy(&bits, &v, sizeof(bits));
    appendU32(out, bits);
}

void appendF64(std::vector<std::uint8_t>& out, double v)
{
    std::uint64_t bits = 0;
    static_assert(sizeof(double) == sizeof(std::uint64_t));
    std::memcpy(&bits, &v, sizeof(bits));
    for (int i = 0; i < 8; ++i)
        out.push_back(static_cast<std::uint8_t>((bits >> (8 * i)) & 0xFFu));
}

struct Reader {
    const std::uint8_t* data = nullptr;
    std::size_t size = 0;
    std::size_t pos = 0;

    std::size_t remaining() const { return size - pos; }

    bool bytes(char* dst, std::size_t n)
    {
        if (remaining() < n)
            return false;
        std::memcpy(dst, data + pos, n);
        pos += n;
        return true;
    }

    bool u32(std::uint32_t& v)
    {
        if (remaining() < 4)
            return false;
        v = 0;
        for (int i = 0; i < 4; ++i)
            v |= static_cast<std::uint32_t>(data[pos + static_cast<std::size_t>(i)]) << (8 * i);
        pos += 4;
        return true;
    }

    bool f32(float& v)
    {
        std::uint32_t bits = 0;
        if (!u32(bits))
            return false;
        std::memcpy(&v, &bits, sizeof(v));
        return true;
    }

    bool f64(double& v)
    {
        if (remaining() < 8)
            return false;
        std::uint64_t bits = 0;
        for (int i = 0; i < 8; ++i)
            bits |= static_cast<std::uint64_t>(data[pos + static_cast<std::size_t>(i)]) << (8 * i);
        pos += 8;
        std::memcpy(&v, &bits, sizeof(v));
        return true;
    }
};

} // namespace

bool DnmV1Writer::write(const DnmMesh& mesh, const std::string& pathUtf8,
                        std::string& err) const
{
    if (mesh.vertices.size() > 0xFFFFFFFFu) {
        err = "DNM 顶点数超过 u32 上限";
        return false;
    }
    if (mesh.indices.size() % 3 != 0) {
        err = "DNM 索引数必须是 3 的倍数";
        return false;
    }
    const std::size_t triangleCount = mesh.indices.size() / 3;
    if (triangleCount > 0xFFFFFFFFu) {
        err = "DNM 三角形数超过 u32 上限";
        return false;
    }
    for (std::uint32_t idx : mesh.indices) {
        if (idx >= mesh.vertices.size()) {
            err = "DNM 索引越界";
            return false;
        }
    }

    std::vector<std::uint8_t> buf;
    buf.reserve(8 + 4 + 4 + 8 * 5 + 8 + mesh.vertices.size() * 20 +
                mesh.indices.size() * 4);
    buf.insert(buf.end(), kMagic, kMagic + sizeof(kMagic));
    appendU32(buf, kDnmVersion);
    appendU32(buf, mesh.crsId);
    appendF64(buf, mesh.centralMeridian);
    appendF64(buf, mesh.minLon);
    appendF64(buf, mesh.maxLon);
    appendF64(buf, mesh.minLat);
    appendF64(buf, mesh.maxLat);
    appendU32(buf, static_cast<std::uint32_t>(mesh.vertices.size()));
    appendU32(buf, static_cast<std::uint32_t>(triangleCount));

    for (const DnmVertex& v : mesh.vertices) {
        appendF64(buf, v.x);
        appendF64(buf, v.y);
        appendF32(buf, v.z);
    }
    for (std::uint32_t idx : mesh.indices)
        appendU32(buf, idx);

    namespace fs = std::filesystem;
    const fs::path parent = fs::path(pathUtf8).parent_path();
    if (!parent.empty()) {
        std::error_code ec;
        fs::create_directories(parent, ec);
        if (ec) {
            err = "无法创建输出目录: " + parent.string();
            return false;
        }
    }

    std::ofstream ofs(pathUtf8, std::ios::out | std::ios::binary | std::ios::trunc);
    if (!ofs.is_open()) {
        err = "打开输出文件失败: " + pathUtf8;
        return false;
    }
    ofs.write(reinterpret_cast<const char*>(buf.data()),
              static_cast<std::streamsize>(buf.size()));
    ofs.close();
    if (!ofs) {
        err = "写入输出文件失败: " + pathUtf8;
        return false;
    }
    return true;
}

bool readDnmV1(const std::string& pathUtf8, DnmMesh& out, std::string& err)
{
    out = DnmMesh{};
    err.clear();

    std::ifstream ifs(pathUtf8, std::ios::in | std::ios::binary | std::ios::ate);
    if (!ifs.is_open()) {
        err = "打开输入文件失败: " + pathUtf8;
        return false;
    }
    const std::streamoff end = ifs.tellg();
    if (end < 0) {
        err = "读取输入文件失败: " + pathUtf8;
        return false;
    }
    ifs.seekg(0, std::ios::beg);
    std::vector<std::uint8_t> buf(static_cast<std::size_t>(end));
    if (!buf.empty()) {
        ifs.read(reinterpret_cast<char*>(buf.data()),
                 static_cast<std::streamsize>(buf.size()));
        if (!ifs) {
            err = "读取输入文件失败: " + pathUtf8;
            return false;
        }
    }

    Reader r{buf.data(), buf.size(), 0};
    char magic[8] = {0};
    if (!r.bytes(magic, sizeof(magic)) || std::memcmp(magic, kMagic, sizeof(kMagic)) != 0) {
        err = "DNM 格式错误（magic 不匹配）";
        return false;
    }

    std::uint32_t version = 0;
    if (!r.u32(version) || version != kDnmVersion) {
        err = "DNM 版本不支持";
        return false;
    }

    DnmMesh mesh;
    if (!r.u32(mesh.crsId) || !r.f64(mesh.centralMeridian) || !r.f64(mesh.minLon) ||
        !r.f64(mesh.maxLon) || !r.f64(mesh.minLat) || !r.f64(mesh.maxLat)) {
        err = "DNM 头部截断";
        return false;
    }

    std::uint32_t vertexCount = 0;
    std::uint32_t triangleCount = 0;
    if (!r.u32(vertexCount) || !r.u32(triangleCount)) {
        err = "DNM 计数段截断";
        return false;
    }
    if (vertexCount > r.remaining() / 20u) {
        err = "DNM 顶点数越界";
        return false;
    }
    mesh.vertices.resize(vertexCount);
    for (DnmVertex& v : mesh.vertices) {
        if (!r.f64(v.x) || !r.f64(v.y) || !r.f32(v.z)) {
            err = "DNM 顶点数据截断";
            return false;
        }
    }

    if (static_cast<std::uint64_t>(triangleCount) * 12u > r.remaining()) {
        err = "DNM 三角形数越界";
        return false;
    }
    mesh.indices.resize(static_cast<std::size_t>(triangleCount) * 3u);
    for (std::uint32_t& idx : mesh.indices) {
        if (!r.u32(idx)) {
            err = "DNM 索引数据截断";
            return false;
        }
        if (idx >= vertexCount) {
            err = "DNM 索引越界";
            return false;
        }
    }

    out = std::move(mesh);
    return true;
}

} // namespace geoforge::dnm
