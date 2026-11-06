# Phase 2 管线与 CLI 开发计划

## 1. 概要

按 README §14 Phase 2 定义，在 Phase 1 纯算法内核（精确谓词/半边拓扑/增量+约束 Delaunay/qmesh 编解码/抽取层）之上，交付完整作业管线与命令行：

1. **作业管线**（`core/pipeline` + `core/job`）：解析作业 JSON → 调度各模块 → 产物管理 → 事件/进度/取消
2. **高程采样与构网管线**（`geoforge_terrain`）：从 quantized-mesh 瓦片取高程 → 边界加密 → CDT 构网 → 质量优化 → quantized-mesh 完整编码（含扩展段）
3. **CLI**（`cli/`）：`geoforge --job xxx.json`，退出码按 `error_codes.h` 映射
4. **瓦片下载 + 缓存**（`adapters/http_httplib` 内联）
5. **影像拼接/裁切**（GDAL）：迁移自旧项目
6. **Clipper2 接入**：多边形求交/裁切

**不在本 Phase 2 范围内**（延后到后续迭代）：
- DNM 导出（Windows Eicad 适配器）
- DownloadBrd BRD 下载管线
- 全量兼容基线采集（README 明确延后，但可先搭建管线骨架）
- SDK facade + C ABI（`geoforge_sdk` / `geoforge_tin_capi`）
- 服务化 API（现有 service/main.cpp 是测试台，正式 API 属 Phase 3）

## 2. 现状分析

### Phase 1 已交付（直接复用）

| 模块 | 源 | 内容 |
|------|---|------|
| `geoforge_tin` | `core/terrain/tin/` | 精确谓词、半边拓扑、增量 Delaunay、约束 Delaunay（含 segment_recovery）、质量统计、CDT 管线入口 `triangulateConstrained` |
| `geoforge_qmesh` | `core/terrain/quantized_mesh/` | 头（88 字节）+ u/v/h 量化 + zigzag + u16/u32 索引 + 四边缘索引编解码；扩展段仅解码跳过 |
| `geoforge_core` | `core/util` `core/projection` `core/tile` `core/geometry` `core/vector` | CrsTransform、Geoid、china_datum、tile_math、ring、BrdFile、string_utils/file_utils/utf8 |
| `service` | `service/main.cpp` | 简易 HTTP 后端 + TIN 可视化测试台 API（已有，Phase 2 继续演进） |
| `contract` | `docs/job.schema.json` 等 | 6 类作业 schema + error_codes.h + compat.contract 守护 |
| 依赖 | `vcpkg.json` | GDAL 3.7+、PROJ、GeographicLib、Clipper2、httplib、OpenSSL、json、zlib、minizip 已就绪 |

### Phase 2 要填的空白

| 空白 | 位置 | 旧项目参考 |
|------|------|-----------|
| 作业解析 + JobContext | `core/job/` | 无（旧项目靠 CEF UI 直接调用函数） |
| 管线编排（fetch → build → encode → write） | `core/pipeline/` | 无（旧项目无显式管线层） |
| CLI 入口 | `cli/` | 无（旧项目是 CEF 浏览器壳） |
| quantized-mesh 瓦片下载 + 缓存 | `core/terrain/` + `adapters/` | `common.cpp` 中 httplib + 文件缓存逻辑 |
| 高程采样（从瓦片取点） | `core/terrain/quantized_mesh` 扩展 | `QuantizedMesh.cpp::Load()` |
| 边界/断裂线加密 | `geoforge_tin` 或 `geoforge_terrain` | 旧项目隐含在 TinMesher 内 |
| 质量优化（翻转 + 边分裂迭代） | `geoforge_tin` | 旧项目隐含在 TinMesher 内 |
| LOD 简化（collapseEdge + 误差度量） | `geoforge_tin` | 无（旧项目没做） |
| qmesh 扩展段编码（法线/水面掩码） | `geoforge_qmesh` | Cesium quantized-mesh-1.0 规范 |
| 影像下载 + 拼接 + 裁切 | `core/imagery/` | 旧项目 `common.cpp` GDAL Warp/VRT |
| Clipper2 集成 | `core/geometry/` | 旧项目内置 Clipper 1.x，Phase 1 已弃用 |
| Region 校验（自交/面积/点数） | `core/geometry/ring.cpp` 扩展 | 旧项目 Polygon.h |

### 架构位置

```
geoforge CLI / 服务入口
  → core/job         解析作业 JSON → JobContext
    → core/pipeline  编排 fetch → sample → triangulate → optimize → simplify → encode → write
      → adapters/http_httplib   瓦片下载
      → geoforge_core::tile     瓦片编号
      → geoforge_core::projection    投影
      → geoforge_tin            CDT + 质量优化 + LOD
      → geoforge_qmesh          完整编码（含扩展段）
      → geoforge_core::geometry + Clipper2    裁剪
      → core/imagery + GDAL     影像拼接裁切
```

依赖方向保持单向：`geoforge_terrain` 私有链接 `geoforge_tin` + `geoforge_qmesh` + `geoforge_core`；`core/pipeline` 只依赖 `core/*`；`geoforge_tin` / `geoforge_qmesh` 不反向依赖任何 GIS 外部库。

## 3. 分步实施

### 步骤 1：契约扩展 + 骨架

**契约变更**（README §5.5 已规划）：
- `docs/job.schema.json`：新增可选 `mesh` 对象（Phase 0 预留到构网接入时）
- `docs/job-schema.md`：同步 mesh 字段说明
- `docs/job.schema.json` 的 `additionalProperties` 允许 mesh 子对象
- 保持向后兼容：缺省 mesh 参数时按默认值处理
- `ctest compat.contract` 继续通过

**目录骨架**：
- `core/job/` — 解析 + JobContext
- `core/pipeline/` — 管线编排
- `core/terrain/quantized_mesh/include/geoforge/qmesh/geo.h` 扩展高程采样 API
- `core/terrain/tin/include/geoforge/tin/` 扩展质量优化/LOD 简化 API
- `cli/` — CMakeLists.txt + main.cpp

**新 target**：
- `geoforge_terrain` — STATIC，私有链接 tin/qmesh/core，不单独对外发布
- `geoforge_cli` — EXECUTABLE，链接 pipeline/core/terrain

**不新增 target**：`geoforge_sdk`/`geoforge_tin_capi` 留给 SDK 阶段。

### 步骤 2：作业解析与 JobContext（`core/job`）

```
core/job/
  ├── CMakeLists.txt         # 编入 geoforge_core
  ├── job_types.h            # JobType 枚举、NormalizedJob 结构
  ├── job_parser.h/.cpp     # 解析 JSON → NormalizedJob，填默认值，校验字段
  ├── runtime_config.h      # RuntimeConfig：proj.db/EGM2008 路径、缓存目录、代理
  └── job_context.h/.cpp    # JobContext：持有 NormalizedJob + RuntimeConfig + 工作区路径 + 事件 + 取消标志
```

关键点：
- `job_parser` 校验失败直接映射 `E_JOB_SCHEMA` / `E_REGION` / `E_CRS` / `E_ARGUMENT`
- `RuntimeConfig` 路径全注入（proj.db、EGM2008、缓存目录、工作区根、代理）—— 对应设计约束"资源路径不得硬编码"
- `JobContext` 提供三个接口：`progress(double p, const char* msg)` / `warn(const char* msg)` / `cancelled() -> bool`，管线各阶段只调这三个，不知道 SSE/JSONL/console 的存在

单测：
- `unit.job_parser` —— fixtures/jobs/*.json 全部通过；fixtures/jobs/invalid/*.json 全部报错；默认值填充正确
- `unit.job_types` —— 枚举字符串 ↔ JobType 往返

### 步骤 3：瓦片下载 + 缓存（内联 adapters/http_httplib）

```
core/terrain/tile_fetcher.h/.cpp
```

- `ITileFetcher` 接口（README §4 规划）：`fetch(url) -> bytes` + `cache()` / `cancel()`
- 内置 httplib 实现（link `httplib::httplib`）：超时、重试、代理
- 文件缓存：`{cacheDir}/{source}/{level}/{x}/{y}.{ext}`
- 支持取消：长下载检查 JobContext.cancelled()
- 错误分层：网络层（超时/TLS/4xx）→ E_NETWORK/E_PROVIDER；解码层（坏数据）→ E_TILE

瓦片 URL 模板（内置，不配外部 JSON）：
- Cesium quantized-mesh: `https://assets.cesium.com/{ionAssetId}/tiles/{z}/{x}/{y}.terrain?v={version}`
- Cesium World Terrain (v1): `https://assets.ion.cesium.com/1/{z}/{x}/{y}.terrain`
- 后续可扩展 ArcGIS、Custom

### 步骤 4：高程采样与瓦片聚合（`core/terrain/geoforge_terrain`）

从 quantized-mesh 瓦片获取高程点：

1. **瓦片覆盖计算**：`tile_math::tilesOverBBox(regionBBox, level) -> {TileCoord[]}`
2. **瓦片下载 + 解码**：批量 fetcher + `qmesh::decode`
3. **瓦片瓦片坐标 → 经纬度**：`tile_math::tileCoordToBBox` + qmesh header 的 center
4. **高程采样**：两种模式
   - **顶点采样**：直接用 qmesh 的 u/v/h 反量化 → 经纬度 + 高程（密集，快速）
   - **格网重采样**：按目标格网间距双线性插值（均匀，适合规则网格）
5. **边界裁剪**：Clipper2 裁剪点集到 region 内部 + 边界上

输出：`{Point[lon, lat, z]}` 用于后续 CDT 构网。

### 步骤 5：quantized-mesh 扩展段编码（`geoforge_qmesh`）

Phase 1 只编码基础段（头 + 顶点 + 索引 + 四边缘）。Phase 2 补充：

| 扩展段 | 目的 | 规范 |
|--------|------|------|
| 顶点法线 | 光照 | Cesium ext_vertex_normals 扩展 |
| 水面掩码 | 水体高亮 | Cesium ext_water_mask 扩展（可选） |
| metadata | 瓦片元数据 | Cesium ext_metadata 扩展 |

编码前需对 mesh 的每个三角形面计算法线向量 → 加权平均到顶点 → 量化到 [0, 255] u8×3。

### 步骤 6：质量优化迭代（扩展 `geoforge_tin`）

Phase 1 已有 `quality.cpp::computeQualityStats`（只读），Phase 2 增加写入型迭代：

```c++
void optimizeMesh(HalfEdgeMesh& mesh, const CdtInput& input, const CdtOptions& options);
```

算法（按 README §5.4）：
1. 遍历所有面，用 law of cosines 算角
2. 最小角 < minAngleDeg → 尝试翻转对边（已约束的跳过）
3. 翻转后新面仍不满足 → 在约束边或边界边插入新点（`splitEdge`，Phase 1 已实现！）
4. 重复直到全部满足 或 达到迭代上限（保护死循环）
5. 记录告警（不静默降级）

LOD 简化边收缩（`collapseEdge`）：Phase 1 `HalfEdgeMesh` 类尚未实现，需要新增（README §5.2 Phase 1 明确延后的操作）。

### 步骤 7：完整 ExportMesh 管线（`core/pipeline`）

```
ExportMeshPipeline {
    JobContext& ctx;
    ITileFetcher& fetcher;

    execute() -> Result {
        // phase: fetch
        tiles = tile_math::tilesOverBBox(ctx.regionBBox(), ctx.job.demLevel)
        ctx.progress(0.1, "开始下载地形瓦片")
        qmeshes = fetchAndDecode(tiles)

        // phase: sample
        ctx.progress(0.3, "采样高程点")
        points = sampleElevation(qmeshes, region, tileLevel)

        // phase: build
        ctx.progress(0.5, "构建三角网")
        cdtInput = buildCdtInput(points, /* breaklines=边界加密 */, /* holes= */)
        cdtResult = triangulateConstrained(cdtInput, cdtOptions)

        // phase: optimize
        ctx.progress(0.7, "质量优化")
        optimizeMesh(cdtResult.mesh, cdtInput, cdtOptions)

        // phase: simplify（可选，mesh.maxErrorMeters > 0 时）
        ctx.progress(0.8, "LOD 简化")
        simplify(cdtResult.mesh, cdtOptions.maxErrorMeters)

        // phase: encode
        ctx.progress(0.9, "编码 quantized-mesh")
        tile = meshToQmesh(cdtResult.mesh, /* 含扩展段 */)
        encode(tile, bytes)

        // phase: write
        ctx.progress(1.0, "写出产物")
        writeFile(ctx.outputPath(), bytes)

        return Ok({ctx.outputPath()})
    }
}
```

### 步骤 8：CLI 入口（`cli/geoforge`）

```c++
int main(int argc, char** argv) {
    // 解析 --job / --progress-json / --capabilities / --version / --help
    // 读取 job.json → JobParser.parse → NormalizedJob
    // 构造 RuntimeConfig（环境变量 + 默认值）
    // 构造工作区（创建目录、写规范化 job.json）
    // 选择 pipeline（按 NormalizedJob.type）
    // 执行 → 写 result.json → 输出 events.jsonl（或 --progress-json）
    // 按 error_codes.h 映射退出码
}
```

退出码严格按 `geoforge_exit_code()`：
- 0 成功
- 1 参数/job.schema/region/crs 错误
- 2 provider/network
- 3 tile/data
- 4 cancelled
- 5 io/dependency/internal

### 步骤 9：影像拼接/裁切（`core/imagery`）

```
core/imagery/
  ├── CMakeLists.txt         # 编入 geoforge_core，PRIVATE link GDAL
  ├── tile_fetcher.cpp       # 天地图/Google/高德影像下载
  ├── stitch.cpp             # GDAL Warp + VRT 拼接
  └── clip.cpp               # Clipper2 + GDAL warp 裁切到 region
```

ExportImage 管线：`tilesOverBBox` → fetch → `gdalbuildvrt` 或 VRT 虚拟拼接 → `gdalwarp` 裁切 + 重采样 → 写 JPEG/GeoTIFF。

### 步骤 10：兼容测试基线采集脚本（搭建）

README Phase 0 基线采集延后到 Phase 2 前置。虽然真正采集需要能访问旧项目的天地图/谷歌代理，但先搭建脚本框架：
- `tests/compat/tools/capture_baseline.ps1` 已存在（Phase 0 交付）
- 增加 ExportMesh 基线采集：用旧 TinMesher 生成 mesh → 保存顶点数/三角形数/包围盒/面积
- 增加 ExportMesh 对比：geoforge CLI 生成 → 与旧基线做语义对比

## 4. 文件与模块变更清单

### 新增目录/文件

| 路径 | 类型 | 说明 |
|------|------|------|
| `core/job/job_types.h` | 新增 | JobType 枚举 + NormalizedJob |
| `core/job/job_parser.h/.cpp` | 新增 | JSON → NormalizedJob + 默认值填充 |
| `core/job/runtime_config.h` | 新增 | 资源路径注入 |
| `core/job/job_context.h/.cpp` | 新增 | 管线运行时上下文 |
| `core/pipeline/export_mesh.h/.cpp` | 新增 | ExportMesh 管线 |
| `core/pipeline/export_image.h/.cpp` | 新增 | ExportImage 管线 |
| `core/pipeline/job_runner.h/.cpp` | 新增 | 按 type 选择 pipeline + 事件记录 |
| `core/pipeline/event_sink.h` | 新增 | IEventSink 接口（JSONL / SSE / console） |
| `core/terrain/tile_fetcher.h/.cpp` | 新增 | ITileFetcher + httplib 实现 + 文件缓存 |
| `core/terrain/terrain_sampler.h/.cpp` | 新增 | 从 qmesh 瓦片采样高程点 |
| `core/terrain/mesh_to_qmesh.h/.cpp` | 新增 | HalfEdgeMesh → qmesh Tile 转换 |
| `core/imagery/tile_fetcher.cpp` | 新增 | 影像瓦片下载 |
| `core/imagery/stitch.cpp` | 新增 | VRT 拼接 |
| `core/imagery/clip.cpp` | 新增 | GDAL 裁切 |
| `cli/main.cpp` | 新增 | CLI 入口 |
| `cli/CMakeLists.txt` | 新增 | |
| `tests/unit/test_job_parser.cpp` | 新增 | |
| `tests/unit/test_job_context.cpp` | 新增 | |
| `tests/unit/test_tile_fetcher.cpp` | 新增 | mock fetcher |
| `tests/unit/test_terrain_sampler.cpp` | 新增 | |
| `tests/unit/test_mesh_to_qmesh.cpp` | 新增 | |
| `tests/unit/test_quality_opt.cpp` | 新增 | |
| `tests/unit/test_lod_simplify.cpp` | 新增 | |
| `tests/unit/test_qmesh_extensions.cpp` | 新增 | |

### 修改现有文件

| 路径 | 变更 |
|------|------|
| `docs/job.schema.json` | 新增可选 `mesh` 对象（含 maxErrorMeters/minAngleDeg/maxEdgeMeters/keepBreaklines/quantizeBits） |
| `docs/job-schema.md` | 同步 mesh 字段说明；§4 表格 ExportMesh 新增条件字段 |
| `core/terrain/tin/include/geoforge/tin/types.h` | CdtOptions 新增 quality params + simplify params |
| `core/terrain/tin/include/geoforge/tin/cdt.h` | 返回结构新增 mesh 参数、新增 optimizeMesh / simplify 声明 |
| `core/terrain/tin/src/quality.cpp` | 新增质量优化迭代（写入型） |
| `core/terrain/tin/include/geoforge/tin/half_edge_mesh.h` | 新增 collapseEdge 声明（Phase 1 延后） |
| `core/terrain/tin/src/half_edge_mesh.cpp` | 实现 collapseEdge |
| `core/terrain/quantized_mesh/include/geoforge/qmesh/codec.h` | encode 新增扩展段写选项 |
| `core/terrain/quantized_mesh/src/codec.cpp` | 实现法线/水面/metadata 编码 |
| `core/terrain/quantized_mesh/include/geoforge/qmesh/geo.h` | 新增顶点法线计算 |
| `core/CMakeLists.txt` | 新增 `add_subdirectory(job)` / `add_subdirectory(pipeline)` / `add_subdirectory(terrain)` / `add_subdirectory(imagery)` |
| `CMakeLists.txt` | 新增 `add_subdirectory(cli)` |
| `core/geometry/ring.cpp` | 新增 Clipper2 集成（多边形裁剪） |
| `tests/unit/CMakeLists.txt` | 新增 8 个测试注册 |

### 新增 target

| target | 类型 | 依赖 | 说明 |
|--------|------|------|------|
| `geoforge_job` | STATIC | 无外部依赖 | job 模块（编入 geoforge_core） |
| `geoforge_pipeline` | STATIC | PRIVATE: geoforge_core, geoforge_terrain | 管线编排 |
| `geoforge_terrain` | STATIC | PRIVATE: geoforge_core, geoforge_tin, geoforge_qmesh | 高程采样 + mesh→qmesh 转换 |
| `geoforge_imagery` | STATIC | PRIVATE: geoforge_core, GDAL::GDAL | 影像下载拼接裁切 |
| `geoforge_cli` | EXECUTABLE | geoforge_pipeline, geoforge_core, geoforge_tin, geoforge_qmesh, geoforge_terrain, geoforge_imagery | `geoforge` 命令行 |

### 不改动

- `phase1-pure-algorithm-core.md` / `phase1-cdt-kernel-with-tinmesher-baseline.md`：历史记录
- `core/terrain/tin/delaunay.cpp` / `cdt.cpp`：Phase 1 已完成，仅扩展 API
- `core/terrain/quantized_mesh/codec.cpp` Phase 1 核心编码：扩展段追加而非改写
- service/main.cpp：保留测试台，正式 API 留 Phase 3

## 5. 依赖与考虑

1. **Clipper2 版本**：vcpkg.json 声明的 Clipper2，API 名 `Clipper2Lib`，命名空间 `Clipper2`；Phase 1 已安装但未链接，Phase 2 正式 link 进 `geoforge_core`（PRIVATE）
2. **GDAL 版本**：vcpkg GDAL 3.7+，`#include <gdal.h>` + `target_link_libraries(... PRIVATE GDAL::GDAL)`；imagery 模块不对外 GDAL 类型
3. **httplib 实现**：cpp-httplib 0.16+ 已在 vcpkg，`httplib::Client` 支持超时 + 取消标志检查；瓦片下载并发用 `ThreadPool`（旧项目已有 SafeQueue + ThreadPool，可参考迁移或手动 impl）
4. **取消机制**：JobContext 持有 `std::atomic<bool> cancelled`，管线各阶段长循环检查；取消后清理 temp/ 中间产物（或保留供调试）
5. **事件序列**：events.jsonl 单调递增 seq（从 0 开始），每个事件含 `ts: RFC 3339 UTC` + `level` + `phase` + `message` + `progress`；`--progress-json` 输出到 stdout 而非文件
6. **工作区结构**：严格按 README §8 产物布局，取消写出 cancelled result；绝对 output 路径裁剪到工作区内
7. **契约守护**：`compat.contract` 测试不可破，新增 mesh 字段后同步更新 fixtures + schema
8. **并发策略**：瓦片下载阶段用 thread pool（线程数从 NormalizedJob.threads），解码顺序可乱序但最终组装按 tile 坐标排序
9. **STANDALONE_ONLY 模式**：CLI 构建也受此开关控制；STANDALONE_ONLY=ON 时跳过 GDAL/PROJ/httplib/cli，只构建 tin/qmesh + 其测试
10. **Windows-only 依赖**：DNM/Eicad 适配器留 adapters/ 未来处理，Phase 2 不引入

## 6. 验证

| 验证项 | 命令 | 通过标准 |
|--------|------|---------|
| 契约回归 | `ctest -R compat.contract` | 现有 fixture + 新增 mesh fixture 全部通过 |
| 全量单元测试 | `ctest --preset vs2022-x64-release` | 含新增的 job_parser、tile_fetcher、terrain_sampler、quality_opt、qmesh_extensions 等 8 个新测试 |
| ExportMesh 端到端（mock 瓦片） | CLI 用 fixtures 内预置的 qmesh 瓦片跑 ExportMesh | 产物 .mesh 文件可被 CesiumJS 加载；result.json 退出码 0 |
| ExportImage 端到端（mock 瓦片） | CLI 用预置影像瓦片跑 ExportImage | 拼接裁切产物文件可打开 |
| CLI 退出码 | `geoforge --job invalid.json` | 退出码 1 / stdout/stderr 符合 result.schema |
| 取消功能 | 下载大区域 Ctrl+C | 退出码 4；result.json code=Cancelled；events.jsonl 完整 |
| STANDALONE_ONLY | `cmake -DGEOFORGE_STANDALONE_ONLY=ON` | 跳过 cli/pipeline/imagery/tile_fetcher/tin_oracle，只构建 tin/qmesh + 单测 |
| 兼容测试基线采集（脚本） | `tests/compat/tools/capture_baseline.ps1` | 脚本可执行，能识别 job 类型并调用旧项目 |

## 7. 风险与处理

| 风险 | 处理 |
|------|------|
| quantized-mesh 扩展段规范细节与 CesiumJS 不完全一致 | 用 Phase 1 已有的 u16/u32 索引测试扩展同一结构，新增扩展段用小端逐字序写并手写单测；最终端到端用 CesiumJS 实际加载验证 |
| Clipper2 API 变化（从 Clipper 1.x 升级） | Phase 1 已在 vcpkg.json 固定版本，先读官方文档并写最小 POC；不做的话多边形裁剪暂用 Phase 1 ring.cpp 的 O(n²) 点在环内替代 |
| LOD 简化 collapseEdge 的拓扑不变式维护复杂 | 先实现基础版（只 collapse 非约束边，只考虑高程误差）；先单测覆盖拓扑不变式再接入管线；迭代上限保护死循环 |
| 瓦片下载并发 + 取消竞态 | 用 `std::atomic<bool>` 取消检查点在请求发起前 + 响应处理后双重检查；httplib Client 本身是线程安全的 |
| 旧项目代理访问天地图/谷歌受限 | 基线采集脚本先做 ExportMesh（Cesium 地形源不需要天地图代理）；影像 ExportImage 的基线采集暂标记为延后 |
| GDAL Warp/VRT 参数差异导致拼接结果不一致 | 先用最小 POC 验证 VRT 拼接 → warp 裁切 → JPEG 写出流程；不要在 Phase 2 追求 100% 与旧项目像素一致 |
| Phase 2 范围膨胀 | 严格执行 Phase 2 边界：DNM/BRD/SDK facade/服务化 API 延后；如果发现 ExportMesh 管线体量过大，可在内部继续拆子阶段 |

## 8. 明确不做（Phase 2 边界）

- DNM 导出（Windows Eicad 适配器）
- DownloadBrd BRD 下载管线
- SDK facade + C ABI（`geoforge_sdk` / `geoforge_tin_capi`）
- 服务化完整 API（SSE 事件推送、队列、取消端点、产物管理）
- Qt 壳 / Web 前端 CesiumJS 集成
- 全量兼容基线采集（先搭脚本框架 + Cesium 地形的 ExportMesh 基线）
- 大区域分块构网 + 瓦片边缘加密（Phase 2 只支持区域内统一构网）
- 多线程构网（瓦片下载用线程池，构网本身单线程）
- AI 识别（Phase 5 远期）
