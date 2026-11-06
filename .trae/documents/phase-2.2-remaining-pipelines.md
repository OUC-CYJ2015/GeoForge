# Phase 2.2 剩余管线实现计划

## Context

Phase 2 的离线闭环（`ExportMesh` / `CutMesh`，20/20 ctest 通过）已完成。`runJob` 仍把 `ExportDnm`、`ExportImage`、`DownloadBrd`、`CutImage` 统一返回 `E_INTERNAL`「Phase 2.2」，CLI `--capabilities` 也把它们标为 planned。本计划补齐这四类作业，使其进入已实现能力清单，并保持现有测试全部通过。

已确认的技术选型（沿用上一轮结论）：
- DNM：自有 `DNM v1` 二进制格式 + `IDnmWriter` 接口，不依赖 Eicad。
- BRD：Overpass HTTP + 本地 GeoJSON 两种来源，复用现有 `BrdFile::save`。
- 影像：GDAL 解码 / 镶嵌 / 重投影 / 裁切，输出 GeoTIFF 或 JPEG。

## 现状与可复用点

- 管线分发：[pipeline.cpp](file:///d:/Code/GeoForge/core/pipeline/src/pipeline.cpp#L547-L573)。
- 地形采样→构网流程集中在 [export_mesh.cpp](file:///d:/Code/GeoForge/core/pipeline/src/export_mesh.cpp)，DNM 可直接复用其中的「瓦片下载 → 采样 → 投影 → 边界加密 → CDT/LOD」链路。
- 网格遍历 API：`tin::HalfEdgeMesh::vertices()` / `isAliveVertex()` / `aliveFaces()` / `faceVertices()`（见 [half_edge_mesh.h](file:///d:/Code/GeoForge/core/terrain/tin/include/geoforge/tin/half_edge_mesh.h)）。
- BRD 读写已可用：[brd.h](file:///d:/Code/GeoForge/core/vector/brd.h)、[brd.cpp](file:///d:/Code/GeoForge/core/vector/brd.cpp)。
- 瓦片数学：[tile_math.h](file:///d:/Code/GeoForge/core/tile/tile_math.h)（Mercator 与 geodetic 两套）。
- HTTP 参考实现：[tile_fetcher.cpp](file:///d:/Code/GeoForge/core/terrain/tile_fetcher.cpp)（httplib + 文件缓存 + 线程池批取）。
- 坐标枚举：[crs_type.h](file:///d:/Code/GeoForge/core/projection/crs_type.h)。
- 依赖：GDAL、httplib、nlohmann_json 均已在 `vcpkg_installed` 且被 CMake 找到；构建目录为 `build/ninja-x64-windows`。

## 实施步骤

### 1. 抽取共享地形构网流程

新增 `core/pipeline/src/terrain_mesh_build.cpp`，在 [pipeline_internal.h](file:///d:/Code/GeoForge/core/pipeline/src/pipeline_internal.h) 声明：

```cpp
geoforge_error_code buildTerrainMesh(
    job::JobContext& ctx, const PipelineDeps& deps,
    terrain::ProjectionContext& projection, RegionInfo& region,
    tin::HalfEdgeMesh& mesh, std::string& msg);
```

- 把 `runExportMesh` 中「校验 demLevel/threads/terrainSource → validateRegion → enumerate → fetch → decode/sample → project → projectAndDensifyBoundary → triangulateAndSimplify」整段**原样迁移**，进度区间保持 0.02→0.72 不变。
- `runExportMesh` 只保留 `output` 校验、`inverseAndEncode` 与写文件。
- 目标：不改变 ExportMesh 行为，现有 `unit.pipeline` 继续通过。

### 2. DNM 模块与管线

新增 `core/dnm/`：
- `include/geoforge/dnm/dnm.h`
  - `DnmVertex{double x,y; float z;}`（投影坐标，米）
  - `DnmMesh{uint32_t crsId; double centralMeridian; double minLon,maxLon,minLat,maxLat; vector<DnmVertex>; vector<uint32_t> indices;}`
  - `class IDnmWriter { virtual bool write(const DnmMesh&, const std::string& path, std::string& err) const = 0; }`
  - `class DnmV1Writer final : public IDnmWriter`
  - `bool readDnmV1(const std::string& path, DnmMesh& out, std::string& err)`（测试与后续 CutDNM 使用）
- 二进制布局（小端）：8 字节 magic `GFDNM1\0\0`、u32 version=1、u32 crsId、f64 centralMeridian、f64 minLon/maxLon/minLat/maxLat、u32 vertexCount、u32 triangleCount、每顶点 f64 x/f64 y/f32 z、每三角形 3×u32。
- `dnm.cpp` 实现写/读；读取时校验 magic、version、计数上限与索引范围。
- `core/dnm/CMakeLists.txt`：`OBJECT` 库 `geoforge_core_dnm`，include 根为 `core/`（与 vector 一致），并在 `core/CMakeLists.txt` 中聚合进 `geoforge_core`。

新增 `core/pipeline/src/export_dnm.cpp`：
- 校验 `output`、`crs` 非空、`demLevel 1..23`、`imageLevel 1..22`。
- 调 `buildTerrainMesh` 得到投影坐标网格。
- 遍历存活顶点/面生成 `DnmMesh`；`centralMeridian` 取 `job.centralMeridian`，为 0 时用 `job.regionCenterLon()`；`crsId` 用 `CrsType` 枚举序号。
- `DnmV1Writer` 写 `resolvePath(config, job.output)`，产物 `[job.output]`。
- 取消检查 → `E_CANCELLED`；写失败 → `E_IO`。

### 3. DownloadBrd 管线

新增 `core/pipeline/src/download_brd.cpp`：
- 校验 `output`、`featureType ∈ {Building, Water}`，区域用 `validateRegion` 取 bbox。
- `input` 非空：读取本地 GeoJSON（相对工作区解析）。
  - 支持 `FeatureCollection` / `Feature` / `Polygon` / `MultiPolygon`。
  - 属性 `height` / `elv` / `level` → `BrdRegion.elv`（Building 缺省 0）。
- `input` 为空：Overpass POST `https://overpass-api.de/api/interpreter`，Building 查 `way/relation["building"]`，Water 查 `["natural"="water"]` 与 `["waterway"="riverbank"]`，`out geom;`；用 `httplib`（超时 30s、`cfg.proxy`）。
- 两种来源统一转 `std::vector<BrdRegion>`，按区域 bbox 过滤（任一点落入 bbox）。
- `BrdFile{version=2}.save(...)`；错误映射：无网络响应→`E_NETWORK`，非 200→`E_PROVIDER`，JSON/几何非法→`E_DATA`，写失败→`E_IO`。

### 4. 影像模块与 ExportImage / CutImage

改造 `core/imagery`（当前三个 stub）：
- `include/geoforge/imagery/tile_fetcher.h`
  - `ImageryTileResult`、`IImageryTileFetcher`（`fetch` + `fetchBatch`，模式对齐 `terrain::ITileFetcher`）。
  - `bool isSupportedMapSource(const std::string&)`；`std::string buildImageryUrl(source, level, x, y, token)`；`makeHttpImageryFetcher(source, cacheDir, token)`。
  - 支持 `Tianditu`（tk=token）、`Google`、`Gaode`、`ArcGIS`；`Custom` 仅接受以 `http` 开头的 URL 模板（含 `{z}/{x}/{y}`）。
- `include/geoforge/imagery/raster.h`
  - `GeoRaster{int width,height,channels; vector<uint8_t> pixels; double minX,minY,maxX,maxY;}`（EPSG:3857）。
  - `stitchTiles(tiles, level, GeoRaster&, err)`。
  - `ClipRequest{minLon,minLat,maxLon,maxLat; vector<Vec2> ring; bool cutline; bool jpeg;}`。
  - `warpMosaicToRegion(const GeoRaster&, const ClipRequest&, outPath, err)`。
  - `warpFileToRegion(inputPath, const ClipRequest&, outPath, err)`。
- `tile_fetcher.cpp`：照搬 terrain 的 URL 拆分/缓存/并发批取，缓存路径 `{cacheDir}/imagery/{source}/{z}/{x}/{y}.img`。
- `stitch.cpp`：GDAL `/vsimem` 逐瓦片解码为 RGBA，按瓦片行列拼成 Mercator 镶嵌，计算 3857 地理变换。
- `clip.cpp`：`GDALWarp` 3857→4326，输出范围取区域 bbox；`Clipping` 用 WKT 外环 + `CUTLINE_ALL_TOUCHED`/`CROP_TO_CUTLINE`；JPEG 不做 cutline（矩形裁剪）。TIF 带 alpha，JPEG 质量 90；写失败统一回 `err`（`CPLGetLastErrorMsg`）。
- `core/imagery/CMakeLists.txt`：PUBLIC include、`geoforge_core`；PRIVATE `GDAL::GDAL`、`httplib::httplib`。

`PipelineDeps`（[pipeline.h](file:///d:/Code/GeoForge/core/pipeline/include/geoforge/pipeline/pipeline.h)）增加：
```cpp
std::function<std::unique_ptr<imagery::IImageryTileFetcher>(
    const job::NormalizedJob&, const job::RuntimeConfig&)> makeImageryFetcher;
```

新增 `core/pipeline/src/export_image.cpp`：
- 校验 `output`、`imageLevel 1..22`、`threads 1..64`、`mapSource` 受支持（空默认 `Tianditu`）。
- 用 Mercator 瓦片数学枚举 bbox（纬度夹到 ±85.05112878），复用 `kMaxTiles` 上限。
- fetcher 优先 `deps.makeImageryFetcher`，否则 `makeHttpImageryFetcher(mapSource, cacheDir, cfg.terraServiceToken)`；`useCache=false` 时缓存目录为空。
- 批量下载 → `stitchTiles` → `warpMosaicToRegion`；扩展名 `.jpg/.jpeg` 走 JPEG，其余走 GeoTIFF。
- 错误映射：下载失败 `E_TILE`、解码/裁剪 `E_DATA`、写盘 `E_IO`、未支持源 `E_PROVIDER`。

新增 `core/pipeline/src/cut_image.cpp`：
- 校验 `input` / `output` / 区域；`input` 不存在 → `E_IO`。
- 调 `warpFileToRegion`，按目标扩展名选格式，产物 `[job.output]`。

`pipeline.cpp` 分发四类作业到新执行器。

### 5. CMake / 测试 / CLI / 文档

- `core/CMakeLists.txt`：新增 `add_subdirectory(dnm)`；把 `add_subdirectory(imagery)` 移到 `geoforge_core` 定义之后（使 imagery 可链接 core）。
- `core/pipeline/CMakeLists.txt`：加入 5 个新源文件；PRIVATE 链接 `geoforge_imagery`、`httplib::httplib`、`nlohmann_json::nlohmann_json`。
- 新增测试：
  - `tests/unit/test_dnm.cpp`：DNM v1 写读往返、截断/坏 magic/越界索引拒绝。
  - `tests/unit/test_pipeline_extras.cpp`：
    - ExportDnm：Mock 地形瓦片（复用 `test_pipeline_mesh.cpp` 的合成瓦片构造）→ 产物可被 `readDnmV1` 解析，顶点/三角形数与 bbox 合理。
    - DownloadBrd：临时 GeoJSON 作 `input`，输出 `.brd` 由 `BrdFile::load` 读回，区域数与类型正确。
    - ExportImage：用 GDAL 在 `/vsimem` 生成合成瓦片字节，Mock imagery fetcher → 输出文件存在且可被 GDAL 打开、尺寸>0。
    - CutImage：对上一步产物再裁剪，验证输出存在。
  - 修改 `test_pipeline_mesh.cpp` 第 6 例：由「ExportImage→Internal」改为「未知 mapSource→E_PROVIDER」。
  - `tests/unit/CMakeLists.txt` 注册 `unit.dnm`、`unit.pipeline_extras`（链接 GDAL，带 PROJ 数据宏）。
- `cli/main.cpp` `printCapabilities()`：`implementedJobTypes` 改为全部 6 类，`plannedJobTypes` 置空；`providers` 改为 `imagery: http`、`brd: http+geojson`、`dnm: v1`。
- 文档同步：`README.md` §2 能力表、§5.4 说明、§12 测试、§14 Phase 2；`docs/job-schema.md` §4 补 DNM 产物格式与 BRD 本地输入约定。

## 验证

1. 构建（跳过被本机占用的 service target）：
   `cmake --build build/ninja-x64-windows --target geoforge_pipeline geoforge_cli geoforge_unit_dnm geoforge_unit_pipeline geoforge_unit_pipeline_extras`
2. 全量测试：`ctest --test-dir build/ninja-x64-windows --output-on-failure`，要求 20 + 2 个新用例全部通过。
3. 回归：确认 `unit.pipeline` 中 ExportMesh / CutMesh / 取消 / 瓦片失败 / 自交区域结果不变。
4. 单独校验 standalone 构建不受影响（`cmake --build build/standalone`）。
5. 手工冒烟（可选）：CLI `--capabilities` 输出 6 类 implemented；用 `fixtures/jobs/download-brd-small.json` 配合本地 GeoJSON 跑一次离线下载。
