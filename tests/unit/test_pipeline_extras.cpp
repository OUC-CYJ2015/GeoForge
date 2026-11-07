// 离线端到端：ExportDnm / DownloadBrd（本地 GeoJSON）/ ExportImage / CutImage。
#include "geoforge/dnm/dnm.h"
#include "geoforge/imagery/tile_fetcher.h"
#include "geoforge/job/job_context.h"
#include "geoforge/job/job_parser.h"
#include "geoforge/job/job_types.h"
#include "geoforge/job/runtime_config.h"
#include "geoforge/pipeline/job_result.h"
#include "geoforge/pipeline/pipeline.h"
#include "geoforge/qmesh/codec.h"
#include "geoforge/qmesh/types.h"
#include "geoforge/terrain/tile_fetcher.h"
#include "vector/brd.h"

#include <gdal_priv.h>
#include <cpl_conv.h>

#include <atomic>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <fstream>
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

std::vector<std::uint8_t> makeSyntheticTerrainTile()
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
    geoforge::qmesh::encode(t, bytes, err);
    return bytes;
}

class MockTerrainFetcher : public geoforge::terrain::ITileFetcher {
public:
    explicit MockTerrainFetcher(std::vector<std::uint8_t> bytes) : bytes_(std::move(bytes)) {}

    std::optional<std::vector<std::uint8_t>> fetch(
        std::uint32_t, std::uint32_t, std::uint32_t,
        const std::atomic<bool>*) override
    {
        return bytes_;
    }

private:
    std::vector<std::uint8_t> bytes_;
};

class MockImageryFetcher : public geoforge::imagery::IImageryTileFetcher {
public:
    explicit MockImageryFetcher(std::vector<std::uint8_t> bytes) : bytes_(std::move(bytes)) {}

    std::optional<std::vector<std::uint8_t>> fetch(
        std::uint32_t, std::uint32_t, std::uint32_t,
        const std::atomic<bool>*) override
    {
        return bytes_;
    }

private:
    std::vector<std::uint8_t> bytes_;
};

std::vector<std::uint8_t> makeSyntheticImageTile()
{
    GDALAllRegister();
    GDALDriver* mem = GetGDALDriverManager()->GetDriverByName("MEM");
    GDALDriver* gtiff = GetGDALDriverManager()->GetDriverByName("GTiff");
    if (mem == nullptr || gtiff == nullptr)
        return {};

    constexpr int kSize = 256;
    GDALDataset* ds = mem->Create("", kSize, kSize, 3, GDT_Byte, nullptr);
    if (ds == nullptr)
        return {};

    std::vector<std::uint8_t> plane(static_cast<std::size_t>(kSize) * kSize);
    for (int band = 0; band < 3; ++band) {
        for (int y = 0; y < kSize; ++y) {
            for (int x = 0; x < kSize; ++x) {
                plane[static_cast<std::size_t>(y) * kSize + x] =
                    static_cast<std::uint8_t>((x + y + band * 40) & 0xFF);
            }
        }
        ds->GetRasterBand(band + 1)->RasterIO(GF_Write, 0, 0, kSize, kSize,
                                              plane.data(), kSize, kSize, GDT_Byte,
                                              0, 0, nullptr);
    }

    const char* memName = "/vsimem/gf_test_tile.tif";
    GDALDatasetH copy = GDALCreateCopy(gtiff, memName, ds, FALSE, nullptr, nullptr, nullptr);
    GDALClose(ds);
    if (copy == nullptr)
        return {};
    GDALClose(copy);

    std::vector<std::uint8_t> bytes;
    VSILFILE* fp = VSIFOpenL(memName, "rb");
    if (fp != nullptr) {
        VSIFSeekL(fp, 0, SEEK_END);
        const vsi_l_offset size = VSIFTellL(fp);
        VSIFSeekL(fp, 0, SEEK_SET);
        if (size > 0) {
            bytes.resize(static_cast<std::size_t>(size));
            VSIFReadL(bytes.data(), 1, bytes.size(), fp);
        }
        VSIFCloseL(fp);
    }
    VSIUnlink(memName);
    return bytes;
}

NormalizedJob makeJob(JobType type)
{
    NormalizedJob job;
    job.version = 1;
    job.type = type;
    job.crs = "WGS84UTM";
    job.centralMeridian = 117.0;
    job.demLevel = 14;
    job.imageLevel = 16;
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

geoforge::pipeline::PipelineDeps makeTerrainDeps(const std::vector<std::uint8_t>& bytes)
{
    geoforge::pipeline::PipelineDeps deps;
    deps.makeTerrainFetcher = [bytes](const NormalizedJob&, const RuntimeConfig&) {
        return std::unique_ptr<geoforge::terrain::ITileFetcher>(
            std::make_unique<MockTerrainFetcher>(bytes));
    };
    return deps;
}

geoforge::pipeline::PipelineDeps makeImageryDeps(const std::vector<std::uint8_t>& bytes)
{
    geoforge::pipeline::PipelineDeps deps;
    deps.makeImageryFetcher = [bytes](const NormalizedJob&, const RuntimeConfig&) {
        return std::unique_ptr<geoforge::imagery::IImageryTileFetcher>(
            std::make_unique<MockImageryFetcher>(bytes));
    };
    return deps;
}

bool near(double a, double b, double eps)
{
    return std::fabs(a - b) <= eps;
}

int openRasterSize(const fs::path& path, int& width, int& height)
{
    GDALDataset* ds = static_cast<GDALDataset*>(
        GDALOpenEx(path.string().c_str(), GDAL_OF_RASTER | GDAL_OF_READONLY,
                   nullptr, nullptr, nullptr));
    if (ds == nullptr)
        return -1;
    width = ds->GetRasterXSize();
    height = ds->GetRasterYSize();
    GDALClose(ds);
    return 0;
}

} // namespace

int main()
{
#ifdef GEOFORGE_TEST_PROJ_DATA
    CPLSetConfigOption("PROJ_DATA", GEOFORGE_TEST_PROJ_DATA);
    CPLSetConfigOption("PROJ_LIB", GEOFORGE_TEST_PROJ_DATA);
#endif
    GDALAllRegister();

    const std::vector<std::uint8_t> terrainBytes = makeSyntheticTerrainTile();
    const std::vector<std::uint8_t> imageBytes = makeSyntheticImageTile();
    check(!terrainBytes.empty(), "synthetic terrain tile available");
    check(!imageBytes.empty(), "synthetic image tile available");

    const fs::path root = fs::temp_directory_path() / "geoforge_pipeline_extras_test";
    std::error_code ec;
    fs::remove_all(root, ec);
    fs::create_directories(root, ec);
    fs::create_directories(root / "in", ec);
    fs::create_directories(root / "out", ec);
    const RuntimeConfig cfg = makeConfig(root);

    // ---- 1. ExportDnm ----
    {
        NormalizedJob job = makeJob(JobType::ExportDnm);
        job.output = "out/export.dnm";
        JobContext ctx(job, cfg, "job-dnm");
        const auto result = geoforge::pipeline::runJob(ctx, makeTerrainDeps(terrainBytes));
        check(result.code == GEOFORGE_OK, "ExportDnm -> Ok");
        if (result.code != GEOFORGE_OK)
            std::printf("  message: %s\n", result.message.c_str());

        geoforge::dnm::DnmMesh mesh;
        std::string err;
        const bool read = geoforge::dnm::readDnmV1((root / job.output).string(), mesh, err);
        check(read, "ExportDnm artifact reads back");
        if (read) {
            check(!mesh.vertices.empty(), "ExportDnm has vertices");
            check(!mesh.indices.empty() && mesh.indices.size() % 3 == 0,
                  "ExportDnm indices valid");
            check(near(mesh.minLon, 116.999, 1e-6) && near(mesh.maxLon, 117.001, 1e-6),
                  "ExportDnm bbox lon");
            check(near(mesh.minLat, 39.999, 1e-6) && near(mesh.maxLat, 40.001, 1e-6),
                  "ExportDnm bbox lat");
            for (std::uint32_t idx : mesh.indices)
                check(idx < mesh.vertices.size(), "ExportDnm index in range");
        }
    }

    // ---- 2. DownloadBrd（本地 GeoJSON） ----
    {
        const std::string geojson =
            "{\"type\":\"FeatureCollection\",\"features\":["
            "{\"type\":\"Feature\",\"properties\":{\"height\":12.5},"
            "\"geometry\":{\"type\":\"Polygon\",\"coordinates\":[["
            "[116.9995,39.9995],[117.0005,39.9995],[117.0005,40.0005],"
            "[116.9995,40.0005],[116.9995,39.9995]]]}}]}";
        {
            std::ofstream f(root / "in" / "buildings.geojson", std::ios::binary | std::ios::trunc);
            f << geojson;
        }

        NormalizedJob job = makeJob(JobType::DownloadBrd);
        job.featureType = "Building";
        job.input = "in/buildings.geojson";
        job.output = "out/buildings.brd";
        JobContext ctx(job, cfg, "job-brd");
        const auto result = geoforge::pipeline::runJob(ctx, {});
        check(result.code == GEOFORGE_OK, "DownloadBrd -> Ok");
        if (result.code != GEOFORGE_OK)
            std::printf("  message: %s\n", result.message.c_str());

        geoforge::BrdFile brd;
        const bool loaded = brd.load((root / job.output).string());
        check(loaded, "DownloadBrd artifact loads");
        if (loaded) {
            check(brd.regions.size() == 1, "DownloadBrd region count");
            if (!brd.regions.empty()) {
                check(brd.regions[0].type == geoforge::BrdType::Building,
                      "DownloadBrd region type");
                check(near(brd.regions[0].elv, 12.5, 1e-9), "DownloadBrd elevation");
                check(brd.regions[0].pts.size() >= 4, "DownloadBrd polygon points");
            }
        }
    }

    // ---- 3. ExportImage ----
    {
        NormalizedJob job = makeJob(JobType::ExportImage);
        job.imageLevel = 10;
        job.mapSource = "Google";
        job.output = "out/image.tif";
        job.region = {{116.9, 39.9}, {117.1, 39.9}, {117.1, 40.1}, {116.9, 40.1}};
        JobContext ctx(job, cfg, "job-image");
        const auto result = geoforge::pipeline::runJob(ctx, makeImageryDeps(imageBytes));
        check(result.code == GEOFORGE_OK, "ExportImage -> Ok");
        if (result.code != GEOFORGE_OK)
            std::printf("  message: %s\n", result.message.c_str());

        int width = 0;
        int height = 0;
        check(openRasterSize(root / job.output, width, height) == 0,
              "ExportImage artifact opens");
        check(width > 0 && height > 0, "ExportImage artifact has pixels");

        // ---- 4. CutImage ----
        NormalizedJob cut = makeJob(JobType::CutImage);
        cut.input = "out/image.tif";
        cut.output = "out/cut.tif";
        cut.region = {{116.95, 39.95}, {117.05, 39.95}, {117.05, 40.05}, {116.95, 40.05}};
        JobContext cutCtx(cut, cfg, "job-cut");
        const auto cutResult = geoforge::pipeline::runJob(cutCtx, {});
        check(cutResult.code == GEOFORGE_OK, "CutImage -> Ok");
        if (cutResult.code != GEOFORGE_OK)
            std::printf("  message: %s\n", cutResult.message.c_str());

        int cutWidth = 0;
        int cutHeight = 0;
        check(openRasterSize(root / cut.output, cutWidth, cutHeight) == 0,
              "CutImage artifact opens");
        check(cutWidth > 0 && cutHeight > 0, "CutImage artifact has pixels");
    }

    // ---- 5. retry 解析/序列化往返 ----
    {
        // 缺省为 2
        const auto [jobDefault, errDefault] = geoforge::job::parseJobJson(
            "{\"type\":\"ExportMesh\",\"output\":\"o.dnm\","
            "\"region\":[[116.9,39.9],[117.1,39.9],[117.1,40.1]]}");
        check(errDefault.empty(), "retry 缺省作业解析成功");
        check(jobDefault.retry == 2, "retry 缺省为 2");

        // 显式 retry=0（不重试）
        const auto [jobZero, errZero] = geoforge::job::parseJobJson(
            "{\"type\":\"ExportMesh\",\"output\":\"o.dnm\",\"retry\":0,"
            "\"region\":[[116.9,39.9],[117.1,39.9],[117.1,40.1]]}");
        check(errZero.empty(), "retry=0 作业解析成功");
        check(jobZero.retry == 0, "retry=0 解析正确");

        // 序列化 → 再解析往返保持
        NormalizedJob jobRt = makeJob(JobType::ExportMesh);
        jobRt.retry = 4;
        const auto [jobBack, errBack] =
            geoforge::job::parseJobJson(geoforge::job::jobToJsonText(jobRt));
        check(errBack.empty(), "retry 往返再解析成功");
        check(jobBack.retry == 4, "retry 序列化往返保持");
    }

    fs::remove_all(root, ec);

    if (g_failures != 0) {
        std::printf("%d check(s) failed\n", g_failures);
        return 1;
    }
    std::printf("pipeline extras: all checks passed\n");
    return 0;
}
