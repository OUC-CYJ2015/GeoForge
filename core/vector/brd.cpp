#include "vector/brd.h"

#include <cstring>
#include <fstream>
#include <limits>

namespace geoforge {

namespace {

void appendU32(std::vector<std::uint8_t>& out, std::uint32_t v)
{
    for (int i = 0; i < 4; ++i) out.push_back(static_cast<std::uint8_t>((v >> (8 * i)) & 0xFFu));
}

void appendU64(std::vector<std::uint8_t>& out, std::uint64_t v)
{
    for (int i = 0; i < 8; ++i) out.push_back(static_cast<std::uint8_t>((v >> (8 * i)) & 0xFFu));
}

void appendI32(std::vector<std::uint8_t>& out, std::int32_t v)
{
    appendU32(out, static_cast<std::uint32_t>(v));
}

void appendF64(std::vector<std::uint8_t>& out, double v)
{
    std::uint64_t bits = 0;
    static_assert(sizeof(double) == sizeof(std::uint64_t));
    std::memcpy(&bits, &v, sizeof(bits));
    appendU64(out, bits);
}

struct Reader {
    const std::uint8_t* data = nullptr;
    std::size_t size = 0;
    std::size_t pos = 0;

    std::size_t remaining() const { return size - pos; }

    bool bytes(char* dst, std::size_t n)
    {
        if (remaining() < n) return false;
        std::memcpy(dst, data + pos, n);
        pos += n;
        return true;
    }

    bool u32(std::uint32_t& v)
    {
        if (remaining() < 4) return false;
        v = 0;
        for (int i = 0; i < 4; ++i) v |= static_cast<std::uint32_t>(data[pos + i]) << (8 * i);
        pos += 4;
        return true;
    }

    bool u64(std::uint64_t& v)
    {
        if (remaining() < 8) return false;
        v = 0;
        for (int i = 0; i < 8; ++i) v |= static_cast<std::uint64_t>(data[pos + i]) << (8 * i);
        pos += 8;
        return true;
    }

    bool i32(std::int32_t& v)
    {
        std::uint32_t u = 0;
        if (!u32(u)) return false;
        v = static_cast<std::int32_t>(u);
        return true;
    }

    bool f64(double& v)
    {
        std::uint64_t bits = 0;
        if (!u64(bits)) return false;
        std::memcpy(&v, &bits, sizeof(v));
        return true;
    }
};

}  // namespace

bool BrdFile::save(const std::string& pathUtf8) const
{
    std::vector<std::uint8_t> buf;
    buf.push_back('R');
    buf.push_back('B');
    buf.push_back('D');
    appendU32(buf, static_cast<std::uint32_t>(version));
    appendU64(buf, static_cast<std::uint64_t>(regions.size()));

    for (const BrdRegion& region : regions) {
        if (version > 1) appendI32(buf, static_cast<std::int32_t>(region.type));
        appendF64(buf, region.elv);
        appendU64(buf, static_cast<std::uint64_t>(region.pts.size()));
        for (const Vec2& pt : region.pts) {
            appendF64(buf, pt.x);
            appendF64(buf, pt.y);
        }
    }

    std::ofstream ofs(pathUtf8, std::ios::out | std::ios::binary);
    if (!ofs.is_open()) {
        error = u8"打开文件失败：" + pathUtf8;
        return false;
    }
    ofs.write(reinterpret_cast<const char*>(buf.data()), static_cast<std::streamsize>(buf.size()));
    ofs.close();
    if (!ofs) {
        error = u8"写入文件失败：" + pathUtf8;
        return false;
    }
    return true;
}

bool BrdFile::load(const std::string& pathUtf8)
{
    error.clear();
    regions.clear();

    std::ifstream ifs(pathUtf8, std::ios::in | std::ios::binary);
    if (!ifs.is_open()) {
        error = u8"打开文件失败：" + pathUtf8;
        return false;
    }
    ifs.seekg(0, std::ios::end);
    const std::streamoff end = ifs.tellg();
    if (end < 0) {
        error = u8"读取文件失败：" + pathUtf8;
        return false;
    }
    ifs.seekg(0, std::ios::beg);
    std::vector<std::uint8_t> buf(static_cast<std::size_t>(end));
    if (!buf.empty()) {
        ifs.read(reinterpret_cast<char*>(buf.data()), static_cast<std::streamsize>(buf.size()));
        if (!ifs) {
            error = u8"读取文件失败：" + pathUtf8;
            return false;
        }
    }
    ifs.close();

    Reader r{buf.data(), buf.size(), 0};

    char magic[3] = {0, 0, 0};
    if (!r.bytes(magic, 3)) {
        error = u8"文件格式错误（截断）：" + pathUtf8;
        return false;
    }
    if (magic[0] != 'R' || magic[1] != 'B' || magic[2] != 'D') {
        error = u8"文件格式错误（非 RBD 头）：" + pathUtf8;
        return false;
    }

    std::uint32_t fileVersion = 0;
    if (!r.u32(fileVersion)) {
        error = u8"文件格式错误（版本号截断）：" + pathUtf8;
        return false;
    }

    std::uint64_t regionCount = 0;
    if (!r.u64(regionCount)) {
        error = u8"文件格式错误（区域数截断）：" + pathUtf8;
        return false;
    }
    // 每个区域至少 16 字节（f64 elv + u64 点数），先防恶意分配。
    if (regionCount > r.remaining() / 16u) {
        error = u8"文件格式错误（区域数越界）：" + pathUtf8;
        return false;
    }

    std::vector<BrdRegion> loaded;
    loaded.reserve(static_cast<std::size_t>(regionCount));
    for (std::uint64_t i = 0; i < regionCount; ++i) {
        BrdRegion region;

        if (fileVersion > 1) {
            std::int32_t type = 0;
            if (!r.i32(type)) {
                error = u8"文件格式错误（区域类型截断）：" + pathUtf8;
                return false;
            }
            region.type = (type == static_cast<std::int32_t>(BrdType::Water)) ? BrdType::Water : BrdType::Building;
        } else {
            region.type = BrdType::Building;
        }

        if (!r.f64(region.elv)) {
            error = u8"文件格式错误（高程截断）：" + pathUtf8;
            return false;
        }

        std::uint64_t pointCount = 0;
        if (!r.u64(pointCount)) {
            error = u8"文件格式错误（点数截断）：" + pathUtf8;
            return false;
        }
        if (pointCount > r.remaining() / 16u) {
            error = u8"文件格式错误（点数越界）：" + pathUtf8;
            return false;
        }
        region.pts.reserve(static_cast<std::size_t>(pointCount));
        for (std::uint64_t n = 0; n < pointCount; ++n) {
            Vec2 pt;
            if (!r.f64(pt.x) || !r.f64(pt.y)) {
                error = u8"文件格式错误（坐标截断）：" + pathUtf8;
                return false;
            }
            region.pts.push_back(pt);
        }
        loaded.push_back(std::move(region));
    }

    version = static_cast<int>(fileVersion);
    regions = std::move(loaded);
    return true;
}

}  // namespace geoforge
