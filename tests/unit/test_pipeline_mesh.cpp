// 离线端到端：ExportMesh / CutMesh / 取消 / 瓦片失败 / 非法区域 / 未知影像源。
// 使用 MockTileFetcher 注入合成 quantized-mesh 瓦片，全程不访问网络。
#include "geoforge/job/job_context.h"
#include "geoforge/job/job_types.h"
#include "geoforge/job/runtime_config.h"
#include "geoforge/pipeline/job_result.h"
#include "geoforge/pipeline/pipeline.h"
#include "geoforge/qmesh/codec.h"
#include "geoforge/qmesh/types.h"
#include "geoforge/terrain/tile_fetcher.h"

#include <atomic>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace fs = std::filesystem;
using geoforge::job::JobContext;
using geoforge::job::JobType;
using geoforge::job::NormalizedJob;
using geoforge::job::RuntimeConfig;

static int g_failures = 0;

static void check(bool cond, const char* msg)
{
    if (!cond) {
        std::printf("FAIL: %s\n", msg);
        ++g_failures;
    }
}

namespace {

constexpr std::uint8_t kGeoBoundsExtension = 0x47;

// 3×3 网格、8 个三角形、高度 100..200 的合成瓦片。
std::vector<std::uint8_t> makeSyntheticTile()
{
    geoforge::qmesh::Tile t;
    t.header.centerX = 1.0;
    t.header.centerY = 2.0;
    t.header.centerZ = 3.0;
    t.header.minimumHeight = 100.0f;
    t.header.maximumHeight = 200.0f;
    t.header.boundingSphereCenterX = 1.5;
    t.header.boundingSphereCenterY = 2.5;
    t.header.boundingSphereCenterZ = 3.5;
    t.header.boundingSphereRadius = 42.0;
    t.header.horizonOcclusionPointX = 4.0;
    t.header.horizonOcclusionPointY = 5.0;
    t.header.horizonOcclusionPointZ = 6.0;

    const std::uint16_t q[3] = {0, 16384, 32767};
    for (int r = 0; r < 3; ++r) {
        for (int c = 0; c < 3; ++c) {
            t.u.push_back(q[c]);
            t.v.push_back(q[r]);
            t.h.push_back(static_cast<std::uint16_t>(r * 3 + c < 4 ? 100 : 200));
        }
    }
    for (int r = 0; r < 2; ++r) {
        for (int c = 0; c < 2; ++c) {
            const std::uint32_t a = static_cast<std::uint32_t>(r * 3 + c);
            const std::uint32_t b = a + 1;
            const std::uint32_t d = a + 3;
            const std::uint32_t e = a + 4;
            t.indices.insert(t.indices.end(), {a, b, e, a, e, d});
        }
    }
    t.westIndices = {0, 3, 6};
    t.southIndices = {0, 1, 2};
    t.eastIndices = {2, 5, 8};
    t.northIndices = {6, 7, 8};

    std::vector<std::uint8_t> bytes;
    std::string err;
    if (!geoforge::qmesh::encode(t, bytes, err)) {
        std::printf("FAIL: synthetic tile encode: %s\n", err.c_str());
        ++g_failures;
    }
    return bytes;
}

class MockTileFetcher : public geoforge::terrain::ITileFetcher {
public:
    explicit MockTileFetcher(std::vector<std::uint8_t> bytes, bool failAll = false)
        : bytes_(std::move(bytes)), failAll_(failAll)
    {
    }

    std::optional<std::vector<std::uint8_t>> fetch(
        std::uint32_t /*level*/, std::uint32_t /*x*/, std::uint32_t /*y*/,
        const std::atomic<bool>* /*cancel*/) override
    {
        if (failAll_)
            return std::nullopt;
        return bytes_;
    }

private:
    std::vector<std::uint8_t> bytes_;
    bool failAll_ = false;
};

double readF64(const std::vector<std::uint8_t>& data, std::size_t off)
{
    std::uint64_t bits = 0;
    for (int i = 0; i < 8; ++i)
        bits |= static_cast<std::uint64_t>(data[off + static_cast<std::size_t>(i)]) << (8 * i);
    double v = 0.0;
    std::memcpy(&v, &bits, sizeof(v));
    return v;
}

bool readBounds(const geoforge::qmesh::Tile& tile, double& minLon, double& maxLon,
                double& minLat, double& maxLat)
{
    for (const auto& ext : tile.extensions) {
        if (ext.extensionId != kGeoBoundsExtension || ext.data.size() != 32)
            continue;
        minLon = readF64(ext.data, 0);
        maxLon = readF64(ext.data, 8);
        minLat = readF64(ext.data, 16);
        maxLat = readF64(ext.data, 24);
        return true;
    }
    return false;
}

NormalizedJob makeJob(JobType type)
{
    NormalizedJob job;
    job.version = 1;
    job.type = type;
    job.crs = "WGS84UTM";
    job.centralMeridian = 117.0;
    job.demLevel = 14;
    job.threads = 2;
    job.region = {{116.999, 39.999}, {117.001, 39.999}, {117.001, 40.001}, {116.999, 40.001}};
    job.mesh.maxEdgeMeters = 30.0;
    job.mesh.minAngleDeg = 0.0;
    return job;
}

RuntimeConfig makeConfig(const fs::path& root)
{
    RuntimeConfig cfg;
    cfg.workspaceRoot = root.string();
#ifdef GEOFORGE_TEST_PROJ_DATA
    cfg.projDbPath = GEOFORGE_TEST_PROJ_DATA;
#endif
    return cfg;
}

geoforge::pipeline::PipelineDeps makeDeps(const std::vector<std::uint8_t>& bytes,
                                          bool failAll = false)
{
    geoforge::pipeline::PipelineDeps deps;
    deps.makeTerrainFetcher = [bytes, failAll](const NormalizedJob&,
                                               const RuntimeConfig&) {
        return std::unique_ptr<geoforge::terrain::ITileFetcher>(
            std::make_unique<MockTileFetcher>(bytes, failAll));
    };
    return deps;
}

bool near(double a, double b, double eps)
{
    return std::fabs(a - b) <= eps;
}

} // namespace

int main()
{
    const std::vector<std::uint8_t> tileBytes = makeSyntheticTile();
    if (tileBytes.empty())
        return 1;

    const fs::path root = fs::temp_directory_path() / "geoforge_pipeline_test";
    std::error_code ec;
    fs::remove_all(root, ec);
    fs::create_directories(root, ec);
    const RuntimeConfig cfg = makeConfig(root);

    // ---- 1. ExportMesh ----
    {
        NormalizedJob job = makeJob(JobType::ExportMesh);
        job.output = "out/mesh.terrain";
        JobContext ctx(job, cfg, "job-1");
        const auto result = geoforge::pipeline::runJob(ctx, makeDeps(tileBytes));
        check(result.code == GEOFORGE_OK, "ExportMesh -> Ok");
        if (result.code != GEOFORGE_OK)
            std::printf("  message: %s\n", result.message.c_str());

        const fs::path outPath = root / job.output;
        check(fs::exists(outPath), "ExportMesh writes artifact");
        check(result.artifacts.size() == 1 && result.artifacts[0] == job.output,
              "ExportMesh reports artifact");

        std::vector<std::uint8_t> bytes;
        if (fs::exists(outPath)) {
            std::string content;
            {
                std::FILE* f = nullptr;
                fopen_s(&f, outPath.string().c_str(), "rb");
                if (f != nullptr) {
                    char buf[4096];
                    std::size_t n = 0;
                    while ((n = std::fread(buf, 1, sizeof(buf), f)) > 0)
                        content.append(buf, n);
                    std::fclose(f);
                }
            }
            bytes.assign(content.begin(), content.end());
        }
        check(!bytes.empty(), "ExportMesh artifact has content");

        geoforge::qmesh::Tile decoded;
        std::string err;
        const bool ok = !bytes.empty() && geoforge::qmesh::decode(bytes, decoded, err);
        check(ok, "ExportMesh artifact decodes");
        if (ok) {
            double minLon = 0, maxLon = 0, minLat = 0, maxLat = 0;
            check(readBounds(decoded, minLon, maxLon, minLat, maxLat),
                  "artifact has 0x47 bounds extension");
            check(near(minLon, 116.999, 1e-6) && near(maxLon, 117.001, 1e-6) &&
                      near(minLat, 39.999, 1e-6) && near(maxLat, 40.001, 1e-6),
                  "bounds equal region bbox");
            check(!decoded.u.empty() && decoded.u.size() == decoded.v.size() &&
                      decoded.u.size() == decoded.h.size(),
                  "artifact vertices present");
            check(!decoded.indices.empty() && decoded.indices.size() % 3 == 0,
                  "artifact indices valid");
            for (std::uint32_t idx : decoded.indices)
                check(idx < decoded.u.size(), "artifact index in range");
        }
    }

    // ---- 2. CutMesh 子区域 ----
    {
        NormalizedJob job = makeJob(JobType::CutMesh);
        job.input = "out/mesh.terrain";
        job.output = "out/cut.terrain";
        job.region = {{116.9994, 39.9994}, {117.0006, 39.9994},
                      {117.0006, 40.0006}, {116.9994, 40.0006}};
        JobContext ctx(job, cfg, "job-2");
        const auto result = geoforge::pipeline::runJob(ctx, makeDeps(tileBytes));
        check(result.code == GEOFORGE_OK, "CutMesh -> Ok");
        if (result.code != GEOFORGE_OK)
            std::printf("  message: %s\n", result.message.c_str());

        const fs::path outPath = root / job.output;
        check(fs::exists(outPath), "CutMesh writes artifact");

        std::vector<std::uint8_t> bytes;
        if (fs::exists(outPath)) {
            std::string content;
            std::FILE* f = nullptr;
            fopen_s(&f, outPath.string().c_str(), "rb");
            if (f != nullptr) {
                char buf[4096];
                std::size_t n = 0;
                while ((n = std::fread(buf, 1, sizeof(buf), f)) > 0)
                    content.append(buf, n);
                std::fclose(f);
            }
            bytes.assign(content.begin(), content.end());
        }
        geoforge::qmesh::Tile decoded;
        std::string err;
        const bool ok = !bytes.empty() && geoforge::qmesh::decode(bytes, decoded, err);
        check(ok, "CutMesh artifact decodes");
        if (ok) {
            double minLon = 0, maxLon = 0, minLat = 0, maxLat = 0;
            check(readBounds(decoded, minLon, maxLon, minLat, maxLat),
                  "CutMesh artifact has bounds");
            check(near(minLon, 116.9994, 1e-6) && near(maxLon, 117.0006, 1e-6),
                  "CutMesh bounds equal sub region");
            check(!decoded.u.empty(), "CutMesh artifact has vertices");
        }
    }

    // ---- 3. 预取消 ----
    {
        NormalizedJob job = makeJob(JobType::ExportMesh);
        job.output = "out/cancel.terrain";
        JobContext ctx(job, cfg, "job-3");
        ctx.requestCancel();
        const auto result = geoforge::pipeline::runJob(ctx, makeDeps(tileBytes));
        check(result.code == GEOFORGE_E_CANCELLED, "pre-cancel -> Cancelled");
        check(!fs::exists(root / job.output), "cancelled job writes nothing");
    }

    // ---- 4. 瓦片下载失败 ----
    {
        NormalizedJob job = makeJob(JobType::ExportMesh);
        job.output = "out/fail.terrain";
        JobContext ctx(job, cfg, "job-4");
        const auto result = geoforge::pipeline::runJob(ctx, makeDeps(tileBytes, true));
        check(result.code == GEOFORGE_E_TILE, "tile failure -> Tile");
    }

    // ---- 5. 自交区域 ----
    {
        NormalizedJob job = makeJob(JobType::ExportMesh);
        job.output = "out/bad.terrain";
        job.region = {{116.999, 39.999}, {117.001, 40.001},
                      {117.001, 39.999}, {116.999, 40.001}};
        JobContext ctx(job, cfg, "job-5");
        const auto result = geoforge::pipeline::runJob(ctx, makeDeps(tileBytes));
        check(result.code == GEOFORGE_E_REGION, "self-intersecting region -> Region");
    }

    // ---- 6. 未知影像源 ----
    {
        NormalizedJob job = makeJob(JobType::ExportImage);
        job.output = "out/image.tif";
        job.imageLevel = 10;
        job.mapSource = "Nope";
        JobContext ctx(job, cfg, "job-6");
        const auto result = geoforge::pipeline::runJob(ctx, makeDeps(tileBytes));
        check(result.code == GEOFORGE_E_PROVIDER, "unsupported map source -> Provider");
    }

    fs::remove_all(root, ec);

    if (g_failures != 0) {
        std::printf("%d check(s) failed\n", g_failures);
        return 1;
    }
    std::printf("pipeline mesh: all checks passed\n");
    return 0;
}
