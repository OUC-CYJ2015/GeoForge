# GeoForge

> 跨平台 GIS 数据处理引擎与后端服务

**项目状态：Phase 0、Phase 1、Phase 2 已完成；Phase 3（服务化）与 Phase 4（前端）已完成首版并可运行，仍在推进。** 仓库已具备可构建的 C++17 工程与测试基线：作业契约、纯算法内核（投影 / 几何 / BRD / DNM / quantized-mesh / 精确谓词 / 半边拓扑 / CDT）、地形模块（瓦片下载、采样、投影、mesh→quantized-mesh、质量优化、LOD 简化、取消检查点）、六类作业端到端执行管线、影像处理（下载 / 拼接 / 重投影 / 裁切）、`geoforge_tin_capi` C ABI 与可真实执行的 CLI 已落地。服务端已提供项目 API、SSE 进度流、启动令牌鉴权、异步作业队列、取消、产物 / 缩略图与离线 quantized-mesh 瓦片服务；前端为 CesiumJS 控制台（项目库、二维圈选、三维沙盘）。Phase 3/4 尚缺远程部署与对象存储、Qt 壳（§14）。与旧项目的基线对比已决策放弃，改为按规范与属性测试验收，详见 §14。

GeoForge 源自 [ZcGisWorker](../ZcGisWorker) 的能力沉淀，目标是把“地形/影像下载、拼接、裁剪、构网、DNM/MESH/BRD 导出”从 Windows 桌面壳中剥离出来，形成可被其他产品集成、也可独立运行的核心引擎。

---

## 1. 项目定位

GeoForge 不只是一个桌面工具，而是一套分层的能力：

| 形态 | 产物 | 典型用途 |
| --- | --- | --- |
| 核心库 | `geoforge_core` / `geoforge_sdk` | 被 Qt、C++ 产品、其他语言通过 C ABI 集成 |
| 独立模块 | `geoforge_tin` / `geoforge_qmesh` | 被第三方项目单独链接，不依赖 GDAL/PROJ 等外部库 |
| 命令行 | `geoforge.exe` | 无界面批处理、自动化调度、CI 验证 |
| 后端服务 | `geoforge-service` | 浏览器前端、多人协同、远程计算 |
| 前端展示 | Web（CesiumJS）/ Qt | 区域圈选、任务配置、结果预览 |
| 扩展 | `IImageryAnalyzer` | 后续地物智能识别、变化检测 |

### 设计目标

- **内核无 UI**：不依赖 CEF、MFC、Qt、Win32 窗口与消息循环。
- **一份业务逻辑**：库、CLI、服务、Web、Qt 共用同一个 `geoforge_core`。
- **可嵌入**：以静态库、动态库、C ABI、CLI 四种方式被集成。
- **模块化**：构网内核 `geoforge_tin` 与 MESH 编解码 `geoforge_qmesh` 只依赖 C++17 标准库，可脱离 GeoForge 单独引用（见 §5.6）。
- **可跨平台**：Windows 优先，Linux/macOS 逐步覆盖；平台差异收敛到适配层。
- **可验证**：以规范、契约与属性测试建立验收基线。
- **可扩展**：AI 识别作为独立服务/接口接入，不污染核心管线。

### 非目标

- 不做安装器、账号体系、计费、自动更新等产品化配套。
- 不把 GDAL、构网、AI 推理等重计算放进浏览器。
- 不让核心库依赖 CEF 或任何具体前端。
- 不追求与旧实现“字节级完全相同”，以几何/语义一致为准。

---

## 2. 能力范围

| 能力 | 说明 | 状态 |
| --- | --- | --- |
| 地形瓦片下载 | Cesium quantized-mesh 等地形源（含 Cesium Ion endpoint / CDN token） | 已实现（HTTP + 文件缓存 + 并发批下载 + 管线接入） |
| 影像瓦片下载 | 天地图、谷歌、高德、ArcGIS、自定义 URL 模板 | 已实现（HTTP + 文件缓存 + 并发批下载 + 管线接入） |
| 影像拼接 | 按区域拼接、裁切、输出 JPEG/GeoTIFF | 已实现（GDAL 解码 / 镶嵌 / 重投影 / 裁切） |
| DNM 导出 | 数模写出、网格切分 | 已实现（自有 DNM v1 + `IDnmWriter`；Eicad 适配器已决策不做，见 §14） |
| MESH 构网 | 三角网重建、地形网格导出（引擎见 §5） | 已实现（`ExportMesh` / `CutMesh` / `ExportDnm` 端到端） |
| 三维地形建模 | 半边拓扑 + 增量/约束 Delaunay、质量优化、LOD 简化 | 已实现（半边 / CDT / 质量优化 / 顶点法线 / 边收缩简化） |
| BRD 导出 | 建筑/水系轮廓读写 | 已实现（BRD v2 读写 + Overpass / 本地 GeoJSON 下载） |
| 区域与量算 | 矩形、多边形、KML/KMZ、JSON 区域 | 区域解析、闭环去重、自交校验与点在环内判定已实现 |
| 坐标与高程 | WGS84/UTM/CGCS2000/北京54/西安80/越南2000，EGM2008 | 投影与大地水准面单元已实现，并接入 `ExportMesh` / `CutMesh` / `ExportDnm` |
| 缓存与网络 | 代理、重试、线程数、任务缓存 | 瓦片文件缓存与并发批下载已实现；影像 / BRD 代理与天地图令牌已接入；作业级 `retry` 指数退避已接入地形 / 影像 / BRD 下载 |
| 任务系统 | 提交、取消、进度、日志、产物 | 作业解析、`JobContext`、事件 sink、CLI 执行已实现；服务端提供项目 API、SSE 进度、令牌鉴权、异步串行队列、取消与产物 / 缩略图 |
| Web 控制台 | CesiumJS 项目库、二维圈选、三维沙盘、缩略图 | 已实现（Phase 4 首版） |
| 地物识别 | 建筑/水体分割、矢量化、人工复核 | 远期 |

---

## 3. 技术栈

### 核心与后端

| 类别 | 选型 | 状态 | 用途 |
| --- | --- | --- | --- |
| 语言 | C++17 | 采用 | 内核与适配层 |
| 构建 | CMake ≥ 3.21 + CMake Presets | 采用 | 跨平台构建、多 target |
| 编译器 | MSVC / Clang / GCC | 采用 | Windows 优先，逐步覆盖 Linux/macOS |
| 栅格与矢量 | GDAL 3.7+ | 已接入（影像解码 / 拼接 / 重投影 / 裁切） | 影像读取、拼接、裁剪；矢量化未接入 |
| 投影 | PROJ | 采用 | 坐标系转换、UTM/地方坐标系 |
| 高程 | GeographicLib + EGM2008 | 采用 | 大地高 → 正常高 |
| 几何 | Clipper2 | 依赖就绪，未接入 | 多边形求交、裁切、网格切分 |
| 构网 | 内置 CDT（半边拓扑 + 增量 Delaunay），CGAL 仅作对照 | 已实现 | 替代 Windows-only TinMesher |
| 网络 | cpp-httplib + OpenSSL 3 | 采用 | HTTPS 瓦片下载、服务端 HTTP |
| JSON | nlohmann/json | 采用 | 作业描述、配置、事件 |
| 压缩 | zlib / minizip / zipper | 依赖就绪，未接入 | 资源包、缓存压缩 |
| 并发 | 线程池 + 任务队列 | 部分实现 | 多任务、限流、取消（ThreadPool 与瓦片批下载已落地） |
| 日志 | 结构化日志接口 | 部分实现 | CLI/服务/宿主统一（事件 sink 已落地） |

### 前端与扩展

| 类别 | 选型 | 状态 | 用途 |
| --- | --- | --- | --- |
| Web 三维 | CesiumJS | 已接入（1.127） | 地球、图层、区域绘制、三维沙盘 |
| Web UI | 轻量组件 + 原生 JS（Vite） | 已实现 | 项目库、圈选、进度与三维沙盘 |
| 桌面壳 | Qt 6 + QtWebEngine（可选） | 规划（Phase 4 后续） | 复用 Cesium 页面，替换 CEF |
| 旧平台适配 | Eicad DnmFileIO / TinMesher | 已决策不做 | DNM 走自有 v1 格式；MESH 走内置 CDT |
| AI 推理 | ONNX Runtime / TensorRT | 远期 | 分割、检测、矢量化 |

> CEF 不再是内核依赖。桌面端如需展示 Web 页面，可由 QtWebEngine 或独立浏览器承载。

---

## 4. 目标架构

> 下图为目标分层；当前已落地的模块与目录见 §6，阶段完成情况见 §14。

```
┌──────────────────────────── 前端层 ────────────────────────────┐
│  Web（CesiumJS）        Qt（QML/Widgets 或 QtWebEngine）         │
└───────────────┬───────────────────────────────┬────────────────┘
                │ HTTP / SSE / C ABI            │ 直接链接 SDK
┌───────────────▼───────────────┐   ┌───────────▼────────────────┐
│ geoforge-service              │   │ geoforge_sdk               │
│ 作业队列 / 进度 / 产物 / 鉴权  │   │ C++ Facade / C ABI(JSON)   │
└───────────────┬───────────────┘   └───────────┬────────────────┘
                └───────────────┬───────────────┘
                     ┌──────────▼──────────────┐
                     │ geoforge_core           │
                     │ 投影 / 瓦片 / 几何       │
                     │ 地形 / 影像 / 矢量       │
                     │ 管线 / JobContext / 缓存 │
                     └──────────┬──────────────┘
                     ┌──────────▼──────────────┐
                     │ adapters                │
                     │ httplib / CGAL          │
                     │ 文件系统 / 日志 / 数据源 │
                     └─────────────────────────┘
```

核心原则：

- `core` 只依赖标准库与 GIS 基础库，不依赖任何 UI。
- 构网与 MESH 编解码是独立模块：`geoforge_tin` / `geoforge_qmesh` 不被 `core` 反向依赖，可单独提供给外部项目（§5.6）。
- 平台能力通过接口注入：`ITileFetcher`、`ITinMesher`、`IDnmWriter`、`IProgressSink`、`IImageryAnalyzer`。
- 宿主负责把进度回调切换到自己的 UI 线程，核心不直接操作窗口。

---

## 5. 三维地形建模引擎

> 目标：用纯 C++17 实现可移植的 TIN 构网引擎，替换 Windows-only 的 `EiTinMesher8.dll`，为 DNM 网格、MESH（quantized-mesh）与预览模型提供统一的几何来源。
>
> **实现状态（Phase 2）**：半边拓扑、精确谓词、增量 / 约束 Delaunay、段恢复、质量优化、LOD 简化、quantized-mesh 编解码（含扩展段）、mesh→quantized-mesh（含顶点法线）、TIN C ABI 与 DNM 网格写出均已实现；构网与编解码有单元测试覆盖。孔洞 / 断裂线端到端管线已实现（边界加密 → CDT 约束 → 域外裁剪）。

### 5.1 设计目标

- **跨平台**：不依赖 Windows DLL、MFC/COM，Windows/Linux/macOS 共用一份实现。
- **模块化**：构网内核与 MESH 编解码拆为 `geoforge_tin` / `geoforge_qmesh` 独立 target，第三方可只链接所需模块。
- **鲁棒**：精确谓词 + 局部坐标归一化，退化输入不崩溃、不产生自交三角形。
- **确定性**：固定插入顺序、无共享状态，同一输入在同一版本下拓扑完全一致。
- **可裁剪**：支持任意多边形区域、孔洞、断裂线（水系、道路、陡坎）。
- **可替换**：构网能力经 `ITinMesher` 注入，内置实现为主，CGAL 只作对照适配器。
- **可取消**：构网与编码阶段检查取消标志，取消后不留下半成品产物。

### 5.2 数据模型：半边（half-edge）

地形 TIN 是平面域上的 2-manifold（2.5D：平面拓扑 + 高程属性）。半边结构提供 O(1) 邻接与局部拓扑修改，适合增量插入、边翻转、约束边恢复与裁剪。

| 实体 | 关键字段 | 说明 |
| --- | --- | --- |
| `Vertex` | `x/y`（局部投影坐标）、`z`、`flags` | 高程、边界点/约束点标记 |
| `HalfEdge` | `origin`、`twin`、`next`、`prev`、`face`、`constrained` | 每条有向边一个；边界半边的 `face` 为无效值 |
| `Face` | `halfEdge`、`normal`、`area` | 三角形面；外部面不进入结构 |

每次拓扑操作后校验的不变式：

- `twin(twin(e)) == e`，`next(prev(e)) == e == prev(next(e))`；
- 绕面环与绕点环均为闭合环，边界点仅有一个边界半边；
- 欧拉特征：闭合网格 `V - E + F = 2`；带单外边界的开网格 `V - E + F = 1`；每增加一个孔洞再 `-1`；
- 约束边禁止翻转，边界半边禁止收缩。

核心操作：

| 操作 | 用途 |
| --- | --- |
| `insertVertex` | 增量插入，把所在面一分为三 |
| `flipEdge` | Lawson 合法化；仅对凸四边形且非约束边生效 |
| `splitEdge` | 约束边加密、断裂线插入 |
| `collapseEdge` | 网格简化与冗余点去除 |
| `traceBoundary` | 提取区域外轮廓与孔洞环，用于裁剪与闭合校核 |

存储使用索引数组（arena）与 32 位索引，避免指针跳转与内存碎片，便于序列化、复制和并行预处理。

### 5.3 Delaunay 构网

**先在投影平面构网，再赋高程**：按作业的 `crs` / `centralMeridian` 把区域投影到以区域中心为原点的局部平面（单位米），抑制大坐标相减的精度损失；高程由地形瓦片/DEM 双线性采样后写回顶点。

流程：

1. **采样**：按目标格网间距从 quantized-mesh / GeoTIFF 取高程点；
2. **边界与断裂线**：区域外环、孔洞环、水系/道路中心线按 `maxEdgeMeters` 加密为约束边；
3. **初始三角化**：超级三角形包住全部点；
4. **增量插入**：Bowyer-Watson 空腔重连 + Lawson 局部翻转；
5. **约束恢复**：按线段做边恢复（剔除冲突边、空腔重三角化），约束边打标后不再翻转；
6. **裁剪与孔洞**：按边界环裁掉域外三角形，孔洞保持空腔；
7. **属性与优化**：写入高程、计算法线与面积，按需做质量优化与简化。

鲁棒性策略：

- 自适应精确谓词（`orient2d`、`incircle`），近似值不可判定时升级为精确计算；
- 坐标归一化到局部原点，并设毫米级最小间距；
- 共圆/共线点用符号扰动消除歧义，近重合点做 snap rounding 并记录合并日志。

**CGAL 的定位**：仅用于测试对照与可选适配器（`adapters/mesher_cgal`），验证 Delaunay 合法性；默认构建不引入 CGAL（体量大、许可需确认）。`Delaunator` 只适合无约束快速三角化，约束与孔洞场景仍走内置 CDT。

### 5.4 构网管线

```
区域 / 孔洞 / 断裂线
  → 瓦片调度与高程采样
  → 边界加密
  → 增量 CDT（半边）
  → 拓扑与质量校验（欧拉特征、最小角、面积、自交）
  → LOD 简化（边收缩 + 高程误差度量）
  → quantized-mesh 编码（量化、zigzag、包围球/遮挡点）
  → 产物：.mesh / DNM 网格 / OBJ·glTF 预览
```

> 当前实现覆盖“采样 → 构网 → 质量优化 → LOD 简化 → quantized-mesh / DNM v1 编码”，`maxErrorMeters` 已接入 LOD 简化；`ExportDnm` 与 `ExportMesh` 共用同一套采样与构网流程，仅编码器不同；OBJ·glTF 预览尚未接入。简化会保护边界顶点与约束边端点，并在收缩后进行拓扑校验。

质量参数：`minAngleDeg`（默认 15°）、`maxEdgeMeters`、`maxErrorMeters`（相对源高程的最大允许偏差）。不满足时先加密边界，再做翻转与边分裂；仍不满足则记录告警，不静默降级。

### 5.5 对外契约

作业层复用现有 `ExportMesh` / `CutMesh` / `ExportDnm`，追加可选 `mesh` 参数（向后兼容，缺省值即当前行为）。该字段已收录于 `docs/job.schema.json`，字段说明见 `docs/job-schema.md` §4.1：

```json
{
  "type": "ExportMesh",
  "output": "workspace/job-001/output.mesh",
  "region": [[116.10, 39.90], [116.50, 39.90], [116.50, 40.20], [116.10, 40.20]],
  "demLevel": 14,
  "mesh": {
    "maxErrorMeters": 0.5,
    "minAngleDeg": 15,
    "maxEdgeMeters": 30,
    "keepBreaklines": true,
    "quantizeBits": 15
  }
}
```

SDK 层通过 `ITinMesher` 注入，返回 `MeshResult`：

| 字段 | 含义 |
| --- | --- |
| `vertices` | 局部投影坐标 + 经纬度 + 高程 |
| `indices` | 三角形索引 |
| `topology` | 顶点/边/面计数、欧拉特征、边界环数、约束边数 |
| `quality` | 最小角、最大边长、最大高程误差 |

当前实现直接编入 `geoforge_tin`；`mesher_cgal`（对照）仍为可选规划，`mesher_eicad` 已随 Eicad 适配取消。

独立引用时不经过作业层，直接调用 `geoforge::tin` / `geoforge::qmesh` 的 API；非 C++ 宿主通过 `geoforge_tin_capi` 的 JSON 字符串接口调用（`geoforge_tin_version` / `geoforge_tin_triangulate` / `geoforge_tin_simplify` / `geoforge_tin_free_string`），输入输出契约见 §5.6 与 [geoforge_tin_c.h](sdk/capi/geoforge_tin_c.h)。

### 5.6 模块与 target 划分

构网引擎不是 `geoforge_core` 的内部细节，而是拆成可独立引用的 CMake target：

| 目标 | 内容 | 依赖 | 公共头 | 状态 |
| --- | --- | --- | --- | --- |
| `geoforge_tin` | 精确谓词、半边拓扑、增量/约束 Delaunay、质量优化、简化 | C++17 标准库 | `include/geoforge/tin/` | 已实现（简化已接入管线） |
| `geoforge_qmesh` | quantized-mesh 编解码（量化、zigzag、包围球、遮挡点、顶点法线扩展） | C++17 标准库 | `include/geoforge/qmesh/` | 已实现 |
| `geoforge_terrain` | 瓦片下载、高程采样、投影、mesh→quantized-mesh | 上述两者 + `core/tile`、`core/projection`（私有） | 不单独对外 | 已实现 |
| `geoforge_pipeline` | 作业执行管线：区域校验、瓦片枚举、采样、构网、编码、产物写出 | `geoforge_core` / `geoforge_job` / `geoforge_terrain` / `geoforge_tin` / `geoforge_qmesh` / `geoforge_imagery` / `geoforge_dnm` | `core/pipeline/include/geoforge/pipeline/` | 已实现（六类作业端到端） |
| `geoforge_tin_capi` | `geoforge_tin` 的 C ABI（JSON 字符串进出） | `geoforge_tin`、nlohmann-json | `sdk/capi/geoforge_tin_c.h` | 已实现 |
| `geoforge_core` | 集成全部模块 | 私有链接以上目标 | `sdk/include/geoforge/` | 框架已实现（error_codes） |

依赖方向单向：`core → 独立模块`，不允许反向。`geoforge_tin` / `geoforge_qmesh` 内不得出现 `JobContext`、文件路径、网络、GDAL/PROJ 类型；高程来源的 `IElevationSource` 抽象仍为规划项，当前由 `geoforge_terrain` 的 `TerrainSampler` 直接提供。

对外引用方式：

| 场景 | 做法 |
| --- | --- |
| 源码内嵌 | `add_subdirectory(third_party/GeoForge)`，`target_link_libraries(app PRIVATE geoforge::tin)` |
| 安装后引用 | `find_package(geoforge COMPONENTS tin REQUIRED)`，链接 `geoforge::tin` |
| 非 C++ 宿主 | 链接 `geoforge_tin_capi`，以数组/JSON 传参与取回结果 |
| 只构建独立模块 | `cmake -DGEOFORGE_STANDALONE_ONLY=ON`，跳过 GDAL/PROJ 等外部依赖 |

接口边界只含两类数据：输入（局部坐标点集、约束边索引对、孔洞环、质量参数）与输出（顶点数组、索引数组、拓扑统计、质量统计）。

构网适配器（`adapters/mesher_cgal`）实现同一 `ITinMesher` 接口，由宿主选择，不编入独立模块。

### 5.7 测试与验收

- **谓词**：与高精度参考随机对照，确保符号一致；
- **拓扑**：随机点集 + 随机多边形区域，校验半边不变式与欧拉特征；
- **Delaunay 性质**：空外接圆检查、最大最小角统计，与 CGAL 结果比对；
- **兼容**：旧项目 MESH 基线对比已决策放弃，改为按 quantized-mesh 规范与编解码往返验收；
- **确定性**：同输入重复运行，拓扑哈希一致；
- **性能基线（`bench.cdt` 实测，2026-11-06）**：1 万点 + 外环约束构网耗时约 130 s、峰值内存 23 MB。耗时距“100 万顶点 ≤ 5 s”的目标差距大，瓶颈在增量插入的点定位（尚无空间索引，超线性增长：4 万点 > 8 分钟）；内存已满足 ≤ 200 MB。引入点定位索引属后续优化项。
- **当前覆盖**：谓词、半边不变式、Delaunay 空外接圆、约束恢复、质量优化、qmesh 编解码均有单元测试；旧项目 MESH 基线对比已决策放弃。

### 5.8 风险与对策

| 风险 | 对策 |
| --- | --- |
| 浮点退化导致翻转失败或死循环 | 精确谓词 + 符号扰动 + 操作次数上限与降级路径 |
| 与旧 TinMesher 的边界/孔洞行为差异 | 以规范与属性测试覆盖含孔洞与断裂线的区域，按语义验收 |
| CGAL 许可与构建体积 | 仅测试与可选适配器，默认构建不引入 |
| 大区域内存与 LOD 接缝 | 分块构网 + 共享边界约束点；瓦片边缘加密与裙边 |
| quantized-mesh 规范细节 | 以 CesiumJS 实际加载为准，编解码双向单测 |

---

## 6. 目录结构

```
GeoForge/
├─ CMakeLists.txt
├─ CMakePresets.json
├─ vcpkg.json              # 外部第三方依赖清单（manifest 模式）
├─ run.ps1                 # 一键构建并启动服务（加载 .env）
├─ .env.example            # 运行时环境变量样例（Cesium Ion token 等）
├─ cmake/
│  ├─ Dependencies.cmake    # 依赖查找、版本下限与聚合报错
│  └─ Packaging.cmake
├─ core/
│  ├─ projection/           # CRS 类型、PROJ 转换、中国基准、EGM2008
│  ├─ geometry/             # 环工具、点在环内判定
│  ├─ tile/                 # 瓦片编号 / 范围 / 精度计算
│  ├─ util/                 # 字符串、文件、UTF-8、线程池
│  ├─ terrain/
│  │  ├─ tin/               # target: geoforge_tin（独立可引用）
│  │  │  ├─ include/geoforge/tin/
│  │  │  └─ src/            # 谓词、半边、Delaunay、CDT、段恢复、质量优化
│  │  ├─ quantized_mesh/    # target: geoforge_qmesh（独立可引用）
│  │  │  ├─ include/geoforge/qmesh/
│  │  │  └─ src/            # 编解码、包围球、地理工具
│  │  ├─ tile_fetcher.*     # 地形瓦片下载 + 文件缓存 + 并发批下载
│  │  ├─ terrain_sampler.*  # 解码后高程采样 + 并行采样
│  │  ├─ projector.*        # 区域投影 / 反投影
│  │  └─ mesh_to_qmesh.*    # 网格 → quantized-mesh
│  ├─ imagery/              # 影像瓦片下载 / 拼接 / 裁切（GDAL）
│  ├─ vector/               # BRD 建筑 / 水系轮廓读写
│  ├─ dnm/                  # DNM v1 数字导航模型读写
│  ├─ job/                  # 作业类型、解析、运行时配置、JobContext
│  └─ pipeline/             # 作业执行管线（六类作业）
├─ sdk/
│  ├─ include/geoforge/     # error_codes.h
│  └─ capi/                 # geoforge_tin_capi（C ABI）
├─ cli/                     # 命令行程序 geoforge
├─ service/                 # HTTP 后端：项目 API / 作业队列 / 离线瓦片服务
├─ frontend/
│  └─ web/                  # CesiumJS 控制台（Vite；src/views: home / region / sandbox）
├─ tests/
│  ├─ unit/                 # 16 个单元测试
│  ├─ compat/               # 契约 / 基线 / 指标对比（4 个）
│  ├─ benchmark/            # 性能基准（bench.cdt，LABELS=benchmark）
│  └─ tin_oracle/           # 旧 DLL 对照夹具（默认跳过）
├─ fixtures/
│  ├─ baseline/             # 基线清单（已弃用：决策放弃采集，保留存档）
│  ├─ jobs/                 # 作业样例与契约测试输入
│  └─ results/              # 离线指标样例
├─ docs/
└─ adapters/                # 规划：CGAL 构网对照适配器
```

---

## 7. 构建

### 环境要求

- CMake ≥ 3.21
- Visual Studio 2019/2022（Windows），或 Clang/GCC（Linux/macOS）
- vcpkg（manifest 模式），并设置 `VCPKG_ROOT` 环境变量
- GDAL、PROJ、GeographicLib、Clipper2、OpenSSL、zlib、cpp-httplib、nlohmann/json 由 vcpkg 安装，详见 `docs/dependencies.md`
- 可选：Node.js 18+ 与 npm（构建 CesiumJS 前端）、Qt 6

### 构建命令

推荐使用 `CMakePresets.json`：

```bash
cmake --preset vs2022-x64
cmake --build --preset vs2022-x64-release
ctest --test-dir build/vs2022-x64 -C Release --output-on-failure
```

只构建独立构网模块（不解析 GDAL/PROJ 等外部依赖）：

```bash
cmake -S . -B build/standalone -DGEOFORGE_STANDALONE_ONLY=ON
cmake --build build/standalone --config Release
ctest --test-dir build/standalone -C Release --output-on-failure
```

当前验证结果（2026-11-06）：`vs2022-x64` Release 全量 CTest 23/23 通过（含 `bench.cdt` 性能基准）；`GEOFORGE_STANDALONE_ONLY` 13/13 通过。

### 前端与本地服务

服务端默认托管 `frontend/web/dist`，先构建前端：

```bash
cd frontend/web
npm install
npm run build
```

前端回归（Vite dev server + 测试内 mock `/api`，不依赖后端与瓦片网络）：

```bash
cd frontend/web
npm run test:e2e
```

> 需要 Node 20+；建议首次执行 `npx playwright install chromium`（未安装时自动复用本机 Chrome，也可用 `PLAYWRIGHT_CHANNEL` 指定 chrome/msedge）。

再启动后端（Windows 下也可直接运行根目录 `run.ps1`，其默认端口为 8090）：

```bash
geoforge-service --workspace workspace --port 8080
```

浏览器访问 `http://127.0.0.1:8080`。三维沙盘加载离线地形依赖 Cesium Ion token：复制 `.env.example` 为 `.env` 并填写 `TERRA_SERVICE_TOKEN`，`run.ps1` 会自动加载；未配置时瓦片下载返回 401，沙盘降级为占位块。

如需启用 API 鉴权，在 `.env` 设置 `GEOFGE_SERVICE_TOKEN`（或启动时传 `--token`）。设置后除健康检查外的 `/api/*` 都需要令牌：

- 请求头：`Authorization: Bearer <token>` 或 `X-GeoForge-Token: <token>`；
- 浏览器 / EventSource：首次访问 `http://127.0.0.1:8080/?token=<token>`，前端会保存并自动携带；
- 监听非 `127.0.0.1` 地址时必须设置令牌，否则服务拒绝启动。

多工作区隔离与配额配置见 §10（`GEOFGE_WORKSPACES`）。

### 构建选项

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `GEOFORGE_BUILD_CLI` | ON | 构建命令行程序 |
| `GEOFORGE_BUILD_SERVICE` | ON | 构建 HTTP 后端 |
| `GEOFORGE_BUILD_TESTS` | ON | 单元测试与 CTest |
| `GEOFORGE_WITH_EICAD` | OFF | Eicad 适配开关（已决策不做，保留占位，默认关闭） |
| `GEOFORGE_WITH_CGAL` | OFF | 启用 CGAL 构网对照实现（见 §5.3） |
| `GEOFORGE_STANDALONE_ONLY` | OFF | 只构建 `geoforge_tin` / `geoforge_qmesh`，不解析外部依赖 |
| `GEOFORGE_BUILD_WEB` | OFF | 预留：前端资源打包（当前由 `npm run build` 完成） |
| `GEOFORGE_BUILD_QT` | OFF | 构建 Qt 壳 |

---

## 8. 作业契约

所有入口（库、CLI、服务）共用同一份作业描述：

```json
{
  "type": "ExportDnm",
  "output": "workspace/job-001/output.dnm",
  "region": [
    [116.10, 39.90],
    [116.50, 39.90],
    [116.50, 40.20],
    [116.10, 40.20]
  ],
  "crs": "CGCS2000",
  "centralMeridian": 117,
  "demLevel": 15,
  "imageLevel": 17,
  "threads": 4,
  "useCache": true
}
```

作业类型：

| 类型 | 说明 |
| --- | --- |
| `ExportDnm` | 下载地形/影像并输出 DNM |
| `ExportMesh` | 下载地形瓦片并导出 MESH |
| `ExportImage` | 下载并拼接影像 |
| `DownloadBrd` | 下载建筑/水系矢量 |
| `CutMesh` | MESH 网格切分 |
| `CutImage` | 影像裁切 |

> 当前状态：六类作业均已实现并可端到端执行。`ExportMesh` / `CutMesh` 输出 quantized-mesh；`ExportDnm` 输出自有 DNM v1；`ExportImage` / `CutImage` 输出 GeoTIFF 或 JPEG；`DownloadBrd` 支持 Overpass 与本地 GeoJSON。`mesh` 参数见 §5.5。

统一返回：

```json
{
  "code": "Ok",
  "message": "",
  "artifacts": ["workspace/job-001/output.dnm"]
}
```

错误使用稳定错误码，不通过弹窗或退出进程表达。

---

## 9. 命令行

```bash
geoforge --job job.json
geoforge --job job.json --progress-json
geoforge --capabilities
```

> 当前状态：`geoforge` 支持 `--job`、`--job-id`、`--progress-json`、`--capabilities`、`--version`、`--help`，并真实执行作业。成功或失败都会在作业目录写出 `job.json`、`result.json` 与 `events.jsonl`；`--capabilities` 输出已实现 / 规划中的能力与参数范围。

| 退出码 | 含义 |
| --- | --- |
| 0 | 成功 |
| 1 | 参数 / 作业契约 / 区域 / 坐标系错误 |
| 2 | 数据源 / 网络错误 |
| 3 | 瓦片 / 数据错误 |
| 4 | 已取消 |
| 5 | IO / 依赖 / 内部错误 |

---

## 10. HTTP 接口

> Phase 3 首版已实现项目级 API（提交即入队，执行 `ExportMesh` + 可选 `ExportImage`），并托管前端与离线 quantized-mesh 瓦片。进度通过 SSE 推送，断线可用 `Last-Event-ID` 续传；前端在 EventSource 不可用时退回轮询。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health`、`/api/v1/health` | 健康检查（公开） |
| `GET` | `/api/v1/capabilities` | 能力、层级范围、影像源 |
| `GET` | `/api/v1/projects` | 项目列表 |
| `POST` | `/api/v1/projects` | 创建项目并自动入队 |
| `GET` | `/api/v1/projects/{id}` | 状态、进度、事件尾部（最多 50 条）与产物 URL |
| `GET` | `/api/v1/projects/{id}/events` | SSE 进度流：`snapshot` / `progress` / `done` |
| `DELETE` | `/api/v1/projects/{id}` | 删除项目（运行中返回 409） |
| `POST` | `/api/v1/projects/{id}/cancel` | 取消排队或运行中的项目 |
| `PUT` | `/api/v1/projects/{id}/thumbnail` | 上传缩略图（base64） |
| `GET` | `/api/v1/projects/{id}/thumbnail.jpg` | 读取缩略图 |
| `GET` | `/api/v1/projects/{id}/artifacts/{file}` | 下载产物（`terrain.mesh` / `imagery.jpg`） |
| `GET` | `/api/v1/projects/{id}/tiles/layer.json` | 离线地形 `layer.json`（按缓存生成 available） |
| `GET` | `/api/v1/projects/{id}/tiles/{z}/{x}/{y}.terrain` | 离线 quantized-mesh 瓦片（TMS） |
| `POST` | `/api/tin/triangulate` | TIN 构网测试台 |

鉴权：设置 `GEOFGE_SERVICE_TOKEN` 或启动参数 `--token` 后，除健康检查外的 `/api/*` 均需令牌（`Authorization: Bearer`、`X-GeoForge-Token` 或 `?token=`）。未设置令牌时仅允许监听本机回环地址。

工作区隔离与配额：通过环境变量 `GEOFGE_WORKSPACES`（JSON 数组）可启动多工作区。每个工作区拥有独立项目根目录（默认 `workspace/<id>`）与独立作业队列，令牌只能看到自己工作区的项目，跨工作区访问一律返回 404。

```json
[
  {"id": "alpha", "token": "token-alpha", "maxProjects": 20, "maxQueuedJobs": 4, "maxDiskMb": 2048},
  {"id": "beta", "token": "token-beta", "root": "D:/geoforge/beta", "maxProjects": 10, "maxQueuedJobs": 2, "maxDiskMb": 1024}
]
```

未配置时等价于单个 `default` 工作区（根目录为 `--workspace`，令牌取自 `GEOFGE_SERVICE_TOKEN` / `--token`）。`id` 仅允许 `a-z0-9_-`；额度为 0 表示不限制。

创建项目时按所属工作区配额校验，超限返回 `429` 与稳定错误码：

| 错误码 | 含义 |
| --- | --- |
| `QUOTA_PROJECTS_EXCEEDED` | 项目数达到 `maxProjects` |
| `QUOTA_QUEUE_EXCEEDED` | 排队 + 运行中任务数达到 `maxQueuedJobs` |
| `QUOTA_DISK_EXCEEDED` | 工作区磁盘占用达到 `maxDiskMb` |

当前工作区与用量可通过 `GET /api/v1/capabilities` 的 `capabilities.workspace` 读取（`id` / `quota` / `usage`）。

规划中（Phase 3 后续）：对象存储、远程部署、多并发 worker 与队列持久化。本地模式默认只监听 `127.0.0.1`。

---

## 11. 与 ZcGisWorker 的关系

GeoForge 源自 [ZcGisWorker](../ZcGisWorker)，但**不作为运行时依赖**；旧项目仅作历史参考，基线对比已决策放弃（§14）。

迁移原则：

1. 旧项目打 tag `legacy-baseline`，保持可构建、可运行。
2. 基线数据采集已决策放弃（运行环境受限、旧程序需人工操作），验收以规范、契约与属性测试为准。
3. 新项目按“纯算法 → 管线 → 平台适配 → 外壳”的顺序迁移。
4. 验收口径：作业契约、格式规范（quantized-mesh / DNM / BRD）、几何属性（空外接圆、欧拉特征、确定性）。
5. Phase 2 完成后旧项目归档，不再双份维护。

详细的迁移说明见 [docs/migration.md](docs/migration.md)。

---

## 12. 测试与验收

| 层级 | 内容 | 状态 |
| --- | --- | --- |
| 单元测试 | 错误码、工具、投影、瓦片编号、环、BRD 往返、DNM 往返、quantized-mesh、精确谓词、半边不变量、Delaunay、CDT、LOD 简化、孔洞 / 断裂线管线、重试契约、TIN C ABI | 已实现（16 个，另有 `cli.capabilities`） |
| 构网属性测试 | 空外接圆、约束恢复、质量优化、qmesh 编解码、简化拓扑校验 | 已实现 |
| 集成测试 | 小区域离线端到端：合成瓦片 → `ExportMesh` → 解码校验 → `CutMesh` 子区域；`ExportDnm` / `DownloadBrd`（本地 GeoJSON）/ `ExportImage` / `CutImage`，含取消 / 瓦片失败 / 非法区域 | 已实现（`unit.pipeline`、`unit.pipeline_extras`，不访问网络） |
| 兼容测试 | 作业契约、基线清单结构、指标容差 / 回归 | 框架已实现（4 个）；旧项目基线采集已决策放弃，按规范验收 |
| 服务测试 | 项目 CRUD、SSE、鉴权、队列执行、取消、产物 / 瓦片下载 | 未实现（项目 API 与队列尚无自动化测试） |
| 前端回归 | 区域绘制、任务配置、结果预览 | 未实现（Cesium 控制台尚无自动化回归） |

测试数据放在 `fixtures/`，大文件不入库，记录来源与哈希。

---

## 13. 设计约束

- 核心库不得包含 `HWND`、`CefRefPtr`、`QWidget`、`AfxMessageBox`、`MessageBoxA`。
- 禁止全局任务状态；每次作业使用独立 `JobContext`。
- 进度、日志、取消通过接口回调，不通过进程消息或 UI 事件。
- 资源路径（`proj.db`、EGM2008、缓存目录）必须由 `RuntimeConfig` 注入。
- 数据源地址、令牌、代理配置不得硬编码。
- 公共头文件不得暴露 GDAL、PROJ、CEF、Qt 类型；对外用 `std::` 类型或 C ABI。
- 跨 DLL 边界优先使用 C ABI + JSON，避免 STL ABI 兼容问题。
- 所有长任务支持取消，并在关键阶段检查取消标志。

---

## 14. 路线图

### Phase 0：契约与基线（已完成）

- 固化作业 JSON、错误码、产物布局 —— 完成，由 `compat.contract` 与 `unit.error_codes` 守护；
- 建立兼容测试框架 —— 完成，由 `compat.metrics.tolerance`、`compat.metrics.regression`、`compat.baseline` 守护；
- 采集旧项目基线数据 —— **已决策放弃**（见下），验收改为按规范与属性测试。

> 决策记录（Phase 2 收尾定稿）：基线采集受运行环境限制（天地图经系统代理返回 418、谷歌必须走代理、旧程序 `--mode` 仅预填界面需人工点击），投入产出比低，正式放弃。兼容验收以作业契约、格式规范与几何属性测试为准；`fixtures/baseline/` 清单保留存档（已标记弃用），`tests/tin_oracle/` 对照夹具保持默认跳过。

### Phase 1：纯算法内核（已完成）

- 抽取投影、几何、quantized-mesh、BRD、字符串/文件工具 —— 完成；
- 实现自适应精确谓词与半边拓扑（`core/terrain/tin`），作为构网底座 —— 完成；
- 以独立 target `geoforge_tin` / `geoforge_qmesh` 交付构网与 MESH 编解码（§5.6），可直接被外部项目链接 —— 完成；
- 建立 `geoforge_core` 与单元测试 —— 完成，11 个独立模块测试通过；
- 去除全局状态与 UI 依赖 —— 完成。

### Phase 2：管线与 CLI（已完成）

已完成：

- 作业契约扩展 `mesh` 参数，六类作业解析、`RuntimeConfig`、`JobContext`、事件 sink；
- 地形瓦片下载（HTTP + 文件缓存 + 并发批下载）、高程采样（含并行）、区域投影、mesh→quantized-mesh（含顶点法线扩展）；
- 增量 / 约束 Delaunay、段恢复、质量优化、取消检查点、`collapseEdge`（含链接条件与缝合修复）；
- LOD 简化 `simplifyMesh`，接入 `maxErrorMeters`，保护边界顶点与约束边端点；
- `geoforge_pipeline`：区域校验、瓦片枚举、采样、构网、简化、反投影编码与产物写出；
- `ExportMesh` / `CutMesh` 端到端执行（quantized-mesh 内置 `0x47` 经纬度边界扩展，供 CutMesh 反量化）；
- `geoforge_tin_capi`：JSON 字符串进出的 C ABI（版本 / 三角化 / 简化 / 释放）；
- `geoforge` CLI 真实执行、`--capabilities`、作业目录 / 事件 / 结果写出；
- `ExportDnm`（DNM v1）、`DownloadBrd`（Overpass / 本地 GeoJSON）、`ExportImage` / `CutImage`（GDAL 下载 / 拼接 / 重投影 / 裁切）；
- 孔洞 / 断裂线端到端管线：作业契约 `holes` / `breaklines`，边界加密 → CDT 约束 → 域外裁剪，含取消检查点；
- 下载重试：作业级 `retry` 参数，地形 / 影像 / BRD 下载指数退避（网络错误与 429 / 5xx 可重试，其余 4xx 直接失败）；
- 性能基准：`bench.cdt` 1 万点约束构网基准（耗时与峰值内存，`LABELS=benchmark`；实测数据见 §5.7）；
- 离线端到端集成测试、DNM 往返测试与 TIN C ABI 测试。

> 范围决策：**Eicad DNM 适配器取消**，不进入 Phase 2 交付范围。DNM 统一使用自有 v1 格式（`IDnmWriter` 作为扩展点保留）；`GEOFORGE_WITH_EICAD` 选项保持默认关闭且无对应实现。原计划中的“孔洞 / 断裂线端到端管线”已完成，Phase 2 无未完成项。

### Phase 3：服务化（进行中，首版已可运行）

已完成：

- 项目 API：创建 / 列表 / 详情 / 删除 / 取消 / 缩略图 / 产物下载；
- 异步串行作业队列 `JobRunner`：提交即入队，运行中可取消；
- 项目状态、阶段、进度与 `events.jsonl` 事件尾部查询；
- SSE 进度流：`snapshot` / `progress` / `done`，支持 `Last-Event-ID`（或 `?since=`）断线续传；
- 启动令牌鉴权：`GEOFGE_SERVICE_TOKEN` / `--token`，支持 Bearer、`X-GeoForge-Token` 与 `?token=`，非回环地址强制要求；
- 工作区隔离与配额：`GEOFGE_WORKSPACES` 配置令牌 → 工作区，各工作区独立项目根与队列；项目数 / 排队任务 / 磁盘占用超限返回 `429`（`QUOTA_*`）；
- 离线 quantized-mesh 瓦片服务：按缓存生成 `layer.json` 与 `{z}/{x}/{y}.terrain`，供 Cesium 直接加载；
- 静态托管前端 `dist`，本地模式默认监听 `127.0.0.1`。

待完成：

- 对象存储与远程部署；
- 多并发 worker 与队列持久化。

> 当前队列为单串行 worker；`ExportImage` 失败只告警、不阻塞项目。

### Phase 4：前端（进行中，首版已可运行）

已完成：

- CesiumJS 1.127 控制台（Vite 构建，`frontend/web`）：
  - 项目库：列表 / 搜索 / 状态 / 进度 / 缩略图 / 删除；
  - 二维圈选：矩形、多边形、KML 导入，面积 / 周长 / bbox 与环校验；
  - 下载参数（地形 / 影像层级、影像源、线程、构网参数）与 SSE 实时进度（EventSource 不可用时退回轮询）；
  - 三维沙盘：加载项目离线 quantized-mesh 地形、光照、网格、截图与自动缩略图；
  - 底图 OSM / ArcGIS 在线影像，未配置 Ion token 时降级为占位块；
  - 前端自动化回归：Playwright E2E（项目库列表 / 搜索 / 删除、KML 圈选与区域校验、参数与瓦片估算、提交与取消进度、沙盘工具面板），`npm run test:e2e`。

待完成：

- Qt 端（QtWebEngine 复用页面）；
- 旧 CEF 壳替换。

### Phase 5：AI 扩展（未开始）

- 定义 `IImageryAnalyzer` 接口；
- 独立推理服务（ONNX Runtime/TensorRT）；
- 识别结果矢量化、置信度标注、人工复核；
- 与 BRD/GeoJSON 输出衔接。

---

## 15. 平台与依赖说明

- **Windows**：当前主要开发与验证平台；Eicad 的 DNM/MESH 适配器已决策不做（§14），不再作为交付项。
- **Linux/macOS**：内置 TIN 引擎（§5）已支持构网与 MESH 编码；地形瓦片下载与采样已实现；影像下载 / 拼接 / 裁切（GDAL）、BRD 下载（Overpass / 本地 GeoJSON）与 DNM v1 写出均通过跨平台管线实现，不依赖 Eicad。
- **Eicad**：闭源、Windows-only，不接入（DNM 适配器已取消）。若未来引入，必须隔离在 `adapters/`，不得进入 `core`。
- **CEF**：仅属于旧桌面壳，不在 GeoForge 核心依赖中。
- **Cesium 依赖锁定**：`package.json` 用 `overrides` 固定 `@cesium/widgets@11.0.0` 与 `@zip.js/zip.js@2.7.73`。widgets 11.1 会引入 engine 16，与 `cesium@1.127` 的 engine 15 混用导致 `DeveloperError`；zip.js 新版移除了 Cesium 引用的 `lib/zip-no-worker.js`。
- **外部依赖**：统一由 `vcpkg.json`（manifest 模式）声明，`cmake/Dependencies.cmake` 负责查找与版本校验；不提供系统中已装库的隐式回退，详见 `docs/dependencies.md`。
- **内部库**：Eicad/DNM 等 Windows-only 组件不进入依赖清单，也不计划接入（Eicad DNM 适配器已取消）。
- **AI**：模型、推理运行时与 GPU 依赖作为独立服务管理，不进入核心库。

---

## 16. 命名规范

| 对象 | 名称 |
| --- | --- |
| 仓库 | `GeoForge` |
| C++ 命名空间 | `geoforge` |
| 核心库 | `geoforge_core` |
| 独立模块 | `geoforge_tin` / `geoforge_qmesh` |
| SDK | `geoforge_sdk` / `geoforge_tin_capi` |
| 命令行 | `geoforge` / `geoforge.exe` |
| 后端服务 | `geoforge-service` |
| CMake 包 | `geoforge::core` / `geoforge::tin` / `geoforge::qmesh` / `geoforge::terrain` |

---

## 17. 文档

已提供：

- [docs/job-schema.md](docs/job-schema.md)：作业 JSON Schema 与 `mesh` 参数
- [docs/architecture.md](docs/architecture.md)：分层与接口设计
- [docs/terrain-engine.md](docs/terrain-engine.md)：半边拓扑、Delaunay 构网与 MESH 编码细节
- [docs/data-formats.md](docs/data-formats.md)：DNM/MESH/BRD 格式说明
- [docs/migration.md](docs/migration.md)：从 ZcGisWorker 迁移（基线采集已决策放弃，见 §14）
- [docs/dependencies.md](docs/dependencies.md)：第三方依赖与版本策略

待补：

- `docs/deployment.md`：本地服务与远程部署（Phase 3）
