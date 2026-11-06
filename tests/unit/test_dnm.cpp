// DNM v1 读写往返与异常输入。
#include "geoforge/dnm/dnm.h"

#include <cstdio>
#include <filesystem>
#include <fstream>
#include <string>
#include <vector>

namespace fs = std::filesystem;

static int g_failures = 0;

static void check(bool cond, const char* msg)
{
    if (!cond) {
        std::printf("FAIL: %s\n", msg);
        ++g_failures;
    }
}

namespace {

geoforge::dnm::DnmMesh makeMesh()
{
    geoforge::dnm::DnmMesh mesh;
    mesh.crsId = 1;
    mesh.centralMeridian = 117.0;
    mesh.minLon = 116.999;
    mesh.maxLon = 117.001;
    mesh.minLat = 39.999;
    mesh.maxLat = 40.001;
    mesh.vertices = {
        {100.0, 200.0, 30.5f},
        {110.0, 200.0, 31.5f},
        {105.0, 210.0, 32.5f},
    };
    mesh.indices = {0, 1, 2};
    return mesh;
}

void writeBytes(const fs::path& path, const std::vector<std::uint8_t>& bytes)
{
    std::ofstream f(path, std::ios::binary | std::ios::trunc);
    if (!bytes.empty())
        f.write(reinterpret_cast<const char*>(bytes.data()),
                static_cast<std::streamsize>(bytes.size()));
}

std::vector<std::uint8_t> readBytes(const fs::path& path)
{
    std::ifstream f(path, std::ios::binary | std::ios::ate);
    if (!f.is_open())
        return {};
    const auto size = f.tellg();
    if (size <= 0)
        return {};
    f.seekg(0);
    std::vector<std::uint8_t> bytes(static_cast<std::size_t>(size));
    f.read(reinterpret_cast<char*>(bytes.data()), size);
    return bytes;
}

bool near(double a, double b, double eps)
{
    return (a > b ? a - b : b - a) <= eps;
}

} // namespace

int main()
{
    const fs::path root = fs::temp_directory_path() / "geoforge_dnm_test";
    std::error_code ec;
    fs::remove_all(root, ec);
    fs::create_directories(root, ec);

    // ---- 1. 往返 ----
    {
        const fs::path path = root / "a.dnm";
        geoforge::dnm::DnmV1Writer writer;
        std::string err;
        const bool written = writer.write(makeMesh(), path.string(), err);
        check(written, "DnmV1Writer writes");
        if (!written)
            std::printf("  error: %s\n", err.c_str());
        check(fs::exists(path), "DNM artifact exists");

        geoforge::dnm::DnmMesh loaded;
        const bool read = geoforge::dnm::readDnmV1(path.string(), loaded, err);
        check(read, "readDnmV1 reads back");
        if (read) {
            check(loaded.crsId == 1, "crsId roundtrip");
            check(near(loaded.centralMeridian, 117.0, 1e-12), "centralMeridian roundtrip");
            check(near(loaded.minLon, 116.999, 1e-12), "minLon roundtrip");
            check(near(loaded.maxLat, 40.001, 1e-12), "maxLat roundtrip");
            check(loaded.vertices.size() == 3, "vertex count roundtrip");
            check(loaded.indices.size() == 3, "index count roundtrip");
            if (loaded.vertices.size() == 3) {
                check(near(loaded.vertices[0].x, 100.0, 1e-9), "vertex x roundtrip");
                check(near(loaded.vertices[0].y, 200.0, 1e-9), "vertex y roundtrip");
                check(near(loaded.vertices[0].z, 30.5, 1e-5), "vertex z roundtrip");
            }
        }
    }

    // ---- 2. 坏 magic ----
    {
        const fs::path path = root / "bad_magic.dnm";
        writeBytes(path, std::vector<std::uint8_t>(32, 0xAB));
        geoforge::dnm::DnmMesh loaded;
        std::string err;
        check(!geoforge::dnm::readDnmV1(path.string(), loaded, err),
              "bad magic rejected");
    }

    // ---- 3. 截断 ----
    {
        const fs::path source = root / "a.dnm";
        std::vector<std::uint8_t> bytes = readBytes(source);
        check(!bytes.empty(), "source bytes available");
        if (bytes.size() > 20)
            bytes.resize(bytes.size() - 20);
        const fs::path path = root / "truncated.dnm";
        writeBytes(path, bytes);
        geoforge::dnm::DnmMesh loaded;
        std::string err;
        check(!geoforge::dnm::readDnmV1(path.string(), loaded, err),
              "truncated file rejected");
    }

    // ---- 4. 索引越界 ----
    {
        geoforge::dnm::DnmMesh bad = makeMesh();
        bad.indices = {0, 1, 9};
        geoforge::dnm::DnmV1Writer writer;
        std::string err;
        check(!writer.write(bad, (root / "bad_index.dnm").string(), err),
              "out-of-range index rejected");
    }

    fs::remove_all(root, ec);

    if (g_failures != 0) {
        std::printf("%d check(s) failed\n", g_failures);
        return 1;
    }
    std::printf("dnm: all checks passed\n");
    return 0;
}
