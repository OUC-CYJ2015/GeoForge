// BRD 矢量格式测试：v2 往返、v1 兼容读、截断失败、0 区域往返。
#include "vector/brd.h"

#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <string>
#include <vector>

static int failures = 0;

static void check(bool condition, const char* what)
{
    if (!condition) {
        std::printf("FAIL %s\n", what);
        ++failures;
    }
}

namespace {

void appendU32(std::vector<std::uint8_t>& out, std::uint32_t v)
{
    for (int i = 0; i < 4; ++i) out.push_back(static_cast<std::uint8_t>((v >> (8 * i)) & 0xFFu));
}

void appendU64(std::vector<std::uint8_t>& out, std::uint64_t v)
{
    for (int i = 0; i < 8; ++i) out.push_back(static_cast<std::uint8_t>((v >> (8 * i)) & 0xFFu));
}

void appendF64(std::vector<std::uint8_t>& out, double v)
{
    std::uint64_t bits = 0;
    std::memcpy(&bits, &v, sizeof(bits));
    appendU64(out, bits);
}

std::string tempPath(const char* name)
{
    const auto stamp = std::to_string(std::chrono::steady_clock::now().time_since_epoch().count());
    return (std::filesystem::temp_directory_path() / (std::string("geoforge_brd_") + name + "_" + stamp + ".brd"))
        .string();
}

bool regionEqual(const geoforge::BrdRegion& a, const geoforge::BrdRegion& b)
{
    if (a.type != b.type || a.elv != b.elv || a.pts.size() != b.pts.size()) return false;
    for (std::size_t i = 0; i < a.pts.size(); ++i) {
        if (a.pts[i].x != b.pts[i].x || a.pts[i].y != b.pts[i].y) return false;
    }
    return true;
}

}  // namespace

int main()
{
    using geoforge::BrdFile;
    using geoforge::BrdRegion;
    using geoforge::BrdType;
    using geoforge::Vec2;

    // ---- v2 两区域往返 ----
    {
        BrdFile src;
        src.version = 2;
        BrdRegion building;
        building.type = BrdType::Building;
        building.elv = 23.5;
        building.pts = {Vec2{0.0, 0.0}, Vec2{10.0, 0.0}, Vec2{5.0, 8.5}};
        BrdRegion water;
        water.type = BrdType::Water;
        water.elv = -3.25;
        water.pts = {Vec2{1.0, 1.0}, Vec2{2.0, 1.5}, Vec2{3.5, 2.5}, Vec2{0.5, 3.0}};
        src.regions = {building, water};

        const std::string path = tempPath("v2");
        check(src.save(path), "v2 save");

        BrdFile dst;
        check(dst.load(path), "v2 load");
        check(dst.error.empty(), "v2 load error empty");
        check(dst.version == 2, "v2 version == 2");
        check(dst.regions.size() == 2, "v2 region count == 2");
        if (dst.regions.size() == 2) {
            check(regionEqual(src.regions[0], dst.regions[0]), "v2 region[0] 全字段相等");
            check(regionEqual(src.regions[1], dst.regions[1]), "v2 region[1] 全字段相等");
        }
        std::filesystem::remove(path);
    }

    // ---- 手工构造 v1 字节流（无 type 字段），按 Building 读 ----
    {
        std::vector<std::uint8_t> buf;
        buf.push_back('R');
        buf.push_back('B');
        buf.push_back('D');
        appendU32(buf, 1);  // version 1
        appendU64(buf, 1);  // 1 个区域
        appendF64(buf, 12.75);
        appendU64(buf, 3);
        appendF64(buf, 100.0);
        appendF64(buf, 200.0);
        appendF64(buf, 101.5);
        appendF64(buf, 200.5);
        appendF64(buf, 102.25);
        appendF64(buf, 201.25);

        const std::string path = tempPath("v1");
        {
            std::ofstream ofs(path, std::ios::out | std::ios::binary);
            ofs.write(reinterpret_cast<const char*>(buf.data()), static_cast<std::streamsize>(buf.size()));
        }

        BrdFile dst;
        check(dst.load(path), "v1 load");
        check(dst.version == 1, "v1 version == 1");
        check(dst.regions.size() == 1, "v1 region count == 1");
        if (!dst.regions.empty()) {
            const BrdRegion& r = dst.regions[0];
            check(r.type == BrdType::Building, "v1 无 type 字段按 Building 读");
            check(r.elv == 12.75, "v1 elv 相等");
            check(r.pts.size() == 3 && r.pts[0].x == 100.0 && r.pts[0].y == 200.0 &&
                      r.pts[1].x == 101.5 && r.pts[1].y == 200.5 && r.pts[2].x == 102.25 &&
                      r.pts[2].y == 201.25,
                  "v1 点序列相等");
        }
        std::filesystem::remove(path);
    }

    // ---- 截断文件 load 失败且 error 非空 ----
    {
        BrdFile src;
        src.regions = {BrdRegion{}};
        src.regions[0].pts = {Vec2{1.0, 2.0}, Vec2{3.0, 4.0}};
        const std::string full = tempPath("full");
        check(src.save(full), "truncated: save full");

        std::ifstream ifs(full, std::ios::in | std::ios::binary);
        std::vector<char> bytes((std::istreambuf_iterator<char>(ifs)), std::istreambuf_iterator<char>());
        ifs.close();
        check(bytes.size() > 20, "truncated: source size sane");

        const std::string cut = tempPath("cut");
        {
            std::ofstream ofs(cut, std::ios::out | std::ios::binary);
            ofs.write(bytes.data(), static_cast<std::streamsize>(bytes.size() / 2));
        }
        BrdFile dst;
        check(!dst.load(cut), "truncated load fails");
        check(!dst.error.empty(), "truncated load error 非空");

        // 坏 magic 也应失败。
        const std::string bad = tempPath("bad");
        {
            std::ofstream ofs(bad, std::ios::out | std::ios::binary);
            ofs.write("XYZ", 3);
            ofs.write(bytes.data() + 3, static_cast<std::streamsize>(bytes.size() - 3));
        }
        BrdFile dst2;
        check(!dst2.load(bad), "bad magic load fails");
        check(!dst2.error.empty(), "bad magic error 非空");

        std::filesystem::remove(full);
        std::filesystem::remove(cut);
        std::filesystem::remove(bad);
    }

    // ---- 0 区域往返 ----
    {
        BrdFile src;  // 默认 version 2，0 区域
        const std::string path = tempPath("empty");
        check(src.save(path), "empty save");
        BrdFile dst;
        check(dst.load(path), "empty load");
        check(dst.version == 2, "empty version == 2");
        check(dst.regions.empty(), "empty regions 为空");
        std::filesystem::remove(path);
    }

    // ---- 打不开的路径 ----
    {
        BrdFile dst;
        check(!dst.load("D:/nonexistent_dir_9f3a/x.brd"), "load 打不开失败");
        check(!dst.error.empty(), "load 打不开 error 非空");
    }

    if (failures == 0) {
        std::printf("brd: 全部通过\n");
        return 0;
    }
    std::printf("brd: %d 项失败\n", failures);
    return failures;
}
