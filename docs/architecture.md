# GeoForge 架构设计

> 本文描述已落地的分层、模块划分与依赖规则。目标愿景见 README §4；本文以当前代码为准。

## 1. 分层

```
┌──────────────────────────── 前端层（规划） ───────────────────────────┐
│  Web（CesiumJS）                Qt（QML/Widgets 或 QtWebEngine）       │
└───────────────┬──────────────────────────────────┬───────────────────┘
                │ HTTP / SSE / C ABI               │ 直接链接 SDK
┌───────────────▼───────────────┐      ┌───────────▼───────────────────┐
│ geoforge-service（测试台）     │      │ geoforge SDK                   │
│ TIN 构网 HTTP 测试服务         │      │ geoforge_core / geoforge_tin_capi │
└───────────────┬───────────────┘      └───────────┬───────────────────┘
                └───────────────┬──────────────────┘
                     ┌──────────▼───────────────┐
                     │ geoforge_pipeline        │  六类作业端到端管线
                     │ geoforge_job             │  契约解析 / JobContext / RuntimeConfig
                     └──────────┬───────────────┘
        ┌───────────────┬───────┴────────┬──────────────┬─────────────┐
        ▼               ▼                ▼              ▼             ▼
  geoforge_terrain  geoforge_imagery  geoforge_dnm  geoforge_vector  core/projection
  瓦片/采样/投影转换   影像下载/拼接     DNM v1 读写    BRD v2 读写     PROJ/EGM2008
        └───────┬───────────┘
                ▼
   geoforge_tin / geoforge_qmesh   ← 独立模块，只依赖 C++17 标准库
```

## 2. CMake target 一览

| Target | 类型 | 内容 | 外部依赖 |
| --- | --- | --- | --- |
| `geoforge_tin` | STATIC | 精确谓词、半边拓扑、增量 / 约束 Delaunay、质量优化、LOD 简化 | 仅标准库 |
| `geoforge_qmesh` | STATIC | quantized-mesh 编解码（量化、zigzag、包围球、遮挡点、扩展段） | 仅标准库 |
| `geoforge_core_util` | OBJECT | 线程池、字符串 / 文件工具 | 仅标准库 |
| `geoforge_core_projection` | OBJECT | CRS、PROJ 转换、中国基准、EGM2008 | PROJ、GeographicLib |
| `geoforge_core_tile` | OBJECT | 瓦片编号（XYZ / TMS 换算） | 仅标准库 |
| `geoforge_core_geometry` | OBJECT | 环解析、闭环去重、自交校验、点在环内 | 仅标准库 |
| `geoforge_core_vector` | OBJECT | BRD v2 读写 | 仅标准库 |
| `geoforge_core_dnm` | OBJECT | DNM v1 读写、`IDnmWriter` | 仅标准库 |
| `geoforge_terrain` | STATIC | 地形瓦片下载（HTTP + 缓存）、高程采样、投影、mesh→quantized-mesh | `tin` / `qmesh` / httplib / OpenSSL |
| `geoforge_imagery` | STATIC | 影像瓦片下载、GDAL 拼接 / 重投影 / 裁切 | GDAL / httplib / OpenSSL |
| `geoforge_job` | STATIC | 作业契约解析（NormalizedJob）、`JobContext`、`RuntimeConfig` | nlohmann-json |
| `geoforge_pipeline` | STATIC | 六类作业端到端管线、事件 sink、取消检查点 | 以上全部 |
| `geoforge_core` | STATIC | 聚合门面（error_codes、version） | 私有链接以上 |
| `geoforge_tin_capi` | SHARED | `geoforge_tin` 的 C ABI（JSON 字符串进出） | `tin`、nlohmann-json |
| `geoforge` | EXE | CLI：`--capabilities`、作业执行、结果写出 | `pipeline` |
| `geoforge-service` | EXE | TIN 构网 HTTP 测试台（作业 API 属 Phase 3） | httplib |

## 3. 依赖方向规则

- 单向：`core / pipeline → terrain / imagery / job → tin / qmesh`，**不允许反向**。
- `geoforge_tin` / `geoforge_qmesh` 内不得出现：`JobContext`、文件路径、网络、GDAL / PROJ 类型。输入输出只含内存数据结构（`CdtInput` / `HalfEdgeMesh` / `qmesh::Tile`）。
- OBJECT 库（`core_*`）不进安装包；对外只暴露 `geoforge_tin` / `geoforge_qmesh` / `geoforge_tin_capi` 的公共头。
- 公共头文件不得暴露 GDAL、PROJ、Qt 类型；对外用 `std::` 类型或 C ABI（README §13）。
- `GEOFORGE_STANDALONE_ONLY=ON` 时只构建 `tin` / `qmesh`（含其测试与 `bench.cdt`），不解析任何外部依赖。

## 4. 注入接口

平台与宿主能力一律通过接口注入，核心不直接依赖具体实现：

| 接口 | 定义位置 | 注入点 | 当前实现 |
| --- | --- | --- | --- |
| `ITileFetcher`（地形） | `core/terrain/include/geoforge/terrain/tile_fetcher.h` | `ExportMesh` / `CutMesh` / `ExportDnm` 管线 | `HttpTileFetcher`（Cesium ion，httplib + 文件缓存 + 重试） |
| `IImageryFetcher`（影像） | `core/imagery/include/geoforge/imagery/tile_fetcher.h` | `ExportImage` / `CutImage` 管线 | `HttpImageryFetcher`（天地图 / 谷歌 / 高德 / ArcGIS / 自定义模板） |
| `IDnmWriter` | `core/dnm/include/geoforge/dnm/dnm.h` | `ExportDnm` 管线 | `DnmV1Writer`；Eicad 适配器已决策不做，接口作为扩展点保留 |
| 事件 sink | `core/pipeline/include/geoforge/pipeline/event_sink.h` | `JobContext` | CLI 写 `events.jsonl`；服务 / GUI 宿主可替换 |
| `IProgressSink` | 规划 | — | 当前由事件 sink 兼任 |
| `ITinMesher` | 规划（adapter） | — | 当前直接链接 `geoforge_tin`；CGAL 对照适配器为可选项，Eicad 适配已取消 |
| `IImageryAnalyzer` | 远期（AI） | — | — |

运行时资源（`proj.db`、EGM2008、缓存目录、代理、令牌）由 `RuntimeConfig` 注入，禁止硬编码（README §13）。

## 5. 横切模型

- **错误码**：统一 `geoforge::ErrorCode`（`sdk/include/geoforge/error_codes.h`），CLI / 服务 / 库共用；契约校验失败返回 `InvalidArgument`，格式问题返回 `Data`，取消返回 `Cancelled`。
- **取消**：`JobContext` 持有 `std::atomic<bool>`；瓦片批下载、采样、构网（`CdtOptions::cancelFlag`）、简化（`SimplifyOptions::cancelFlag`）、quantized-mesh 转换均设检查点，重试退避按 50ms 分片 sleep 以便及时响应。
- **进度 / 日志**：结构化事件经 sink 回调，核心不写控制台、不弹窗。
- **重试**：作业级 `retry` 字段（默认 2，0 = 不重试，实现内钳到 ≤5）；仅网络错误与 HTTP 429 / 5xx 重试，退避 200ms 起逐次翻倍（上限 3.2s）。
