// pipeline 内部共享工具：区域校验、瓦片枚举、量化边界扩展、公共构网步骤。
#pragma once

#include "geoforge/pipeline/pipeline.h"

#include "geometry/ring.h"
#include "geoforge/qmesh/types.h"
#include "geoforge/terrain/projector.h"
#include "geoforge/terrain/terrain_sampler.h"
#include "geoforge/tin/types.h"

#include <atomic>
#include <cstdint>
#include <string>
#include <vector>

namespace geoforge::pipeline::detail {

constexpr std::uint32_t kMaxTiles = 4096;
constexpr std::size_t kMaxPoints = 8000000;
constexpr std::uint8_t kGeoBoundsExtension = 0x47;

struct RegionInfo {
    std::vector<Vec2> ring; // 已闭合、逆时针、经纬度
    double minLon = 0.0;
    double minLat = 0.0;
    double maxLon = 0.0;
    double maxLat = 0.0;
};

geoforge_error_code validateRegion(const job::NormalizedJob& job, RegionInfo& out,
                                   std::string& msg);

struct TileCoord {
    std::uint32_t level = 0;
    std::uint32_t x = 0;
    std::uint32_t y = 0;
};

geoforge_error_code enumerateTiles(const RegionInfo& region, std::uint32_t level,
                                   std::vector<TileCoord>& out, std::string& msg);

bool tileBounds(std::uint32_t level, std::uint32_t x, std::uint32_t y,
                const qmesh::Tile& tile, terrain::TileBounds& out, std::string& msg);

std::string resolvePath(const job::RuntimeConfig& cfg, const std::string& path);

// 经纬度去重键（1e-7° 网格）。
std::uint64_t lonLatKey(double lon, double lat);

// 把经纬度外环投影并按 maxEdgeMeters 加密，追加到 points，outerLoop 指向这些点。
// 边界点高程取最近采样点。
geoforge_error_code projectAndDensifyBoundary(
    terrain::ProjectionContext& pctx, const std::vector<Vec2>& ring,
    const std::vector<tin::Point>& samples, double maxEdgeMeters,
    std::vector<tin::Point>& points, tin::Polyline& outerLoop,
    const std::atomic<bool>* cancel, std::string& msg);

// 校验孔洞环与断裂线（WGS84 经纬度）：孔洞至少 3 个唯一点、不自交、面积非零、
// 顶点全部落在 region 内；断裂线至少 2 个唯一点、不自交。
// 输出去重/闭合处理后的孔洞环与去重后的断裂线。
geoforge_error_code validateHolesAndBreaklines(
    const job::NormalizedJob& job, const RegionInfo& region,
    std::vector<std::vector<Vec2>>& holesOut,
    std::vector<std::vector<Vec2>>& breaklinesOut, std::string& msg);

// 把经纬度孔洞环/断裂线投影并按 maxEdgeMeters 加密，追加到 points，
// outPolylines 指向这些点；折线点高程取最近采样点。
// closed=true 用于孔洞环（末点重复首点），false 用于断裂线（追加终点）。
geoforge_error_code projectAndDensifyPolylines(
    terrain::ProjectionContext& pctx, const std::vector<std::vector<Vec2>>& lines,
    const std::vector<tin::Point>& samples, double maxEdgeMeters, bool closed,
    std::vector<tin::Point>& points, std::vector<tin::Polyline>& outPolylines,
    const std::atomic<bool>* cancel, std::string& msg);

// 共享地形构网流程：校验 → 枚举/下载瓦片 → 采样 → 投影 → 约束三角化 → LOD。
// 成功后 mesh 顶点为投影坐标（米），region 为 WGS84 环与 bbox。
geoforge_error_code buildTerrainMesh(job::JobContext& ctx, const PipelineDeps& deps,
                                     terrain::ProjectionContext& projection,
                                     RegionInfo& region,
                                     tin::HalfEdgeMesh& mesh,
                                     std::string& msg);

// CDT + 质量优化 + LOD 简化（均在投影坐标下）。
// holes/breaklines 为加密后的约束折线（投影坐标，索引指向 points），可为空。
geoforge_error_code triangulateAndSimplify(job::JobContext& ctx,
                                           std::vector<tin::Point> points,
                                           tin::Polyline outerLoop,
                                           std::vector<tin::Polyline> holes,
                                           std::vector<tin::Polyline> breaklines,
                                           const job::MeshParams& params,
                                           tin::HalfEdgeMesh& mesh,
                                           std::string& msg);

// 反投影 + mesh→qmesh + 写 bounds 扩展 + encode。
geoforge_error_code inverseAndEncode(job::JobContext& ctx, tin::HalfEdgeMesh& mesh,
                                     terrain::ProjectionContext& pctx,
                                     const RegionInfo& region,
                                     std::vector<std::uint8_t>& bytes,
                                     std::string& msg);

bool readQMeshFile(const std::string& path, std::vector<std::uint8_t>& bytes,
                   std::string& msg);
bool writeQMeshFile(const std::string& path, const std::vector<std::uint8_t>& bytes,
                    std::string& msg);

void appendBoundsExtension(qmesh::Tile& tile, const RegionInfo& region);
bool readBoundsExtension(const qmesh::Tile& tile, double& minLon, double& maxLon,
                         double& minLat, double& maxLat);

JobResult runExportMesh(job::JobContext& ctx, const PipelineDeps& deps);
JobResult runCutMesh(job::JobContext& ctx, const PipelineDeps& deps);
JobResult runExportDnm(job::JobContext& ctx, const PipelineDeps& deps);
JobResult runDownloadBrd(job::JobContext& ctx, const PipelineDeps& deps);
JobResult runExportImage(job::JobContext& ctx, const PipelineDeps& deps);
JobResult runCutImage(job::JobContext& ctx, const PipelineDeps& deps);

} // namespace geoforge::pipeline::detail
