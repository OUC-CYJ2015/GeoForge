# Phase 2 核心离线闭环实施计划

## Context

Phase 0/1 已完成，Phase 2 目前只有作业解析、`JobContext`、事件 sink、地形下载/采样/投影/mesh→quantized-mesh、CDT/质量优化等模块，CLI 仍是占位管线：六类作业全部返回 `Internal`，`--capabilities` 未实现。用户确认本轮优先做**可离线验证的核心闭环**：

- 管线框架与 `ExportMesh` / `CutMesh` 端到端；
- CLI 真实执行、`--capabilities`、退出码与产物布局；
- LOD 简化接入 `maxErrorMeters`；
- `geoforge_tin_capi`；
- 不访问网络的 E2E 测试。

影像、BRD、DNM 下一轮实现（DNM 采用「自有 DNM v1 + `IDnmWriter`」，BRD 采用「Overpass + 本地 GeoJSON」）。

## 复用与约束

- 复用 `job::parseJobFile/parseJobJson`、`JobContext`、`RuntimeConfig`、`IEventSink`、`ITileFetcher::fetchBatch`、`sampleTileVertices`、`ProjectionContext`、`triangulateConstrained`、`optimizeMesh`、`meshToQMeshTile`、`qmesh::encode/decode`、`tile_math`、`ring`、`ThreadPool`。
- `geoforge_tin` / `geoforge_qmesh` 只依赖标准库；管线与网络/文件路径隔离。
- 所有长阶段检查 `JobContext` 取消标志；失败不写半成品主产物。
- 产物布局维持 `workspace/job-N/{job.json,result.json,events.jsonl}`；`output` / `input` 相对路径以 `RuntimeConfig.workspaceRoot`（空则 CWD）为基准解析。

## 阶段 1：契约小修补

1. `sdk/include/geoforge/error_codes.h`
   - 增加 `static inline const char* geoforge_error_code_name(geoforge_error_code)`，返回 `"Ok"`/`"Argument"`/…，供 CLI、C ABI 共用。
2. `core/job/include/geoforge/job/job_types.h` + `job_types.cpp`
   - 新增 `std::string jobToJsonText(const NormalizedJob&)` 与 `std::string eventToJsonText(const Event&)`，复用已有 `to_json`，避免公共头暴露 nlohmann。
3. `core/job/include/geoforge/job/job_context.h` + `job_context.cpp`
   - 新增 `const std::atomic<bool>* cancelFlag() const`；
   - 新增 `void setEventCallback(std::function<void(const Event&)>)`，在释放锁后回调，用于 CLI 实时写 `events.jsonl` / stdout。
4. `core/terrain/quantized_mesh/src/codec.cpp`
   - `decode` 的扩展段从「跳过」改为「保留」到 `tile.extensions`（仍做长度/越界校验）。
   - 保持 `encode` 现有行为（已写扩展）。
5. 更新 `tests/unit/test_qmesh_codec.cpp`：扩展往返后断言 `extensions` 的 id 与 payload 一致。

## 阶段 2：LOD 简化

新增 `core/terrain/tin/include/geoforge/tin/simplify.h`、`core/terrain/tin/src/simplify.cpp`，加入 `tin/CMakeLists.txt`：

```cpp
struct SimplifyOptions {
    double maxErrorMeters = 0.0;   // 0 = 直接返回
    double minEdgeMeters = 0.0;    // >0 时跳过短边
    std::uint32_t maxCollapses = 200000;
    const std::atomic<bool>* cancelFlag = nullptr;
};
struct SimplifyReport {
    std::uint32_t attempted = 0;
    std::uint32_t collapsed = 0;
    std::uint32_t rejected = 0;
    double maxErrorMeters = 0.0;
    bool cancelled = false;
};
SimplifyReport simplifyMesh(HalfEdgeMesh& mesh, const SimplifyOptions& opts,
                            std::vector<std::string>* warnings = nullptr);
```

算法：
- 收集内部、非约束边（`h < twin` 去重），小根堆按 `(边长, min(端点索引), h)` 排序保证确定性；
- 弹出时惰性校验 `isAliveHalfEdge`；累计误差 = `max(err[a], err[b]) + |z[a]-z[b]| / 2`，仅当 ≤ `maxErrorMeters` 才调用 `collapseEdge`；
- 保护边界/约束边（`collapseEdge` 本身会拒绝，另加显式判断降低无效调用）；
- 每 256 次检查取消；结束 `validate`，失败只告警；
- 必须在投影坐标（米）下、反投影之前调用。

新增 `tests/unit/test_simplify.cpp`：平地不变、大阈值顶点减少、边界/约束保留、预取消返回 `cancelled`。

## 阶段 3：pipeline 框架与两种作业

### 3.1 公共 API

新增 `core/pipeline/include/geoforge/pipeline/job_result.h`：

```cpp
struct JobResult {
    geoforge_error_code code = GEOFORGE_OK;
    std::string message;
    std::vector<std::string> artifacts;
};
```

新增 `core/pipeline/include/geoforge/pipeline/pipeline.h`：

```cpp
struct PipelineDeps {
    std::function<std::unique_ptr<terrain::ITileFetcher>(
        const job::NormalizedJob&, const job::RuntimeConfig&)> makeTerrainFetcher;
    std::uint32_t cesiumAssetId = 1;
    std::string terrainVersion = "1.0";
};
JobResult runJob(job::JobContext& ctx, const PipelineDeps& deps = {});
```

- 不做 `IJobExecutor`；`runJob` 内按 `JobType` 分发。
- 未实现的四类返回 `Internal`，message 明确「Phase 2.2 待实现」。
- 工厂为空时构造 `makeHttpTileFetcher`，缓存目录取 `RuntimeConfig.cacheDir`，为空则 `ctx.tempDir()/tiles`。
- `terrainSource` 非空且非 `CesiumIon` 时返回 `Provider`。

### 3.2 ExportMesh

实现文件：`core/pipeline/src/pipeline.cpp`（分发/公共工具）、`export_mesh.cpp`、`cut_mesh.cpp`。

步骤与错误映射：
1. **validate**：region ≥3、面积非零、无自交、`minLon < maxLon`、`maxLon-minLon <= 180` → 失败 `Region`；`demLevel 1..23`、`threads 1..64` → `JobSchema`。
2. **enumerate**：用 `lngToTileX0/latToTileY0/tileXToLng0/tileYToLat0` 计算覆盖瓦片；右/下边界避免重复；瓦片数 > 4096 → `Argument`。固定 x 外层、y 内层。
3. **fetch**：`ITileFetcher::fetchBatch` 并行下载；任一失败 → `Tile`；取消 → `Cancelled`。
4. **decode/sample**：`qmesh::decode` 失败 → `Tile`；`TileBounds` 水平取瓦片数学，垂直取 `header.minimumHeight/maximumHeight`（`maxH<=minH` 时 ±1，NaN → `Tile`）；`sampleTileVertices` 聚合。总点数 > 800 万 → `Argument`。
5. **dedupe**：按 1e-7° 量化键去重；保留高程。
6. **project**：`ProjectionContext::init(job.crs, job.centralMeridian, job.region, cfg.projDbPath)`，失败 → `Crs`；`forwardPoints` 失败数 >0 → `Crs`。
7. **boundary**：区域边投影后按 `maxEdgeMeters` 均匀加密；每个边界点 z 取最近采样点（按经纬度网格索引）；`CdtInput.outerLoop` 指向这些点并闭合。
8. **cdt**：`enableQualityOptimize = (minAngleDeg>0 || maxEdgeMeters>0)`，`cancelFlag=ctx.cancelFlag()`，`clipOutsideOuterLoop=true`；无面 → `Data`；`validate` 失败 → `Internal`。
9. **simplify**：`maxErrorMeters>0` 调用 `simplifyMesh`；取消 → `Cancelled`。
10. **inverse**：`inverseMeshVertices` 失败 → `Crs`。
11. **encode**：`meshToQMeshTile(mesh, regionMinLon, regionMaxLon, regionMinLat, regionMaxLat, ...)`；追加自定义 bounds 扩展（见 3.3）；`qmesh::encode` 失败 → `Internal`。
12. **write**：创建父目录、二进制写 `<root>/<output>`；失败 → `Io`；artifact 返回 `job.output` 原字符串。

phase 事件：`validate → enumerate → fetch → decode/sample → project → cdt → simplify → encode → write`。

### 3.3 自定义 bounds 扩展（CutMesh 依赖）

- 常量 `constexpr std::uint8_t kGeoBoundsExtension = 0x47;`
- payload 固定 32 字节小端 f64：`minLon, maxLon, minLat, maxLat`。
- ExportMesh 写入 `qmesh::Tile::extensions`；CutMesh 解码后查找该扩展。
- 取舍：内嵌扩展优于 sidecar —— 单文件产物、随文件移动、Cesium 忽略未知扩展；旧 `.mesh` 无扩展时明确报 `Data`。

### 3.4 CutMesh

1. 校验 `input` 非空 → 否则 `JobSchema`；解析路径、读文件失败 → `Io`。
2. `qmesh::decode` 失败 → `Data`；缺 0x47 或长度 ≠32 → `Data`。
3. 用扩展 bounds + `header.minimumHeight/maximumHeight` 构造 `TileBounds`，`sampleTileVertices` 反量化。
4. 后续 project → boundary → cdt（outerLoop=job.region）→ simplify → inverse → encode，复用 ExportMesh 的公共步骤。
5. 输出 bounds 用 `job.region` 的 bbox。
6. 文档注明：CutMesh 会重新构网，不保留输入三角形连接。

### 3.5 公共工具

- `resolvePath(root, p)`：绝对路径原样，相对路径 `root / p`，`root` 空用 `current_path()`。
- `writeQMesh(path, tile)`、`readQMesh(path)`、`set/getBoundsExtension`。
- `nearestZ` 网格索引（避免 O(N×M)）。
- 取消检查点：枚举后、每批下载后、每瓦片解码后、采样/投影/构网/简化/编码后、写盘前。

## 阶段 4：C ABI

新增 `sdk/capi/geoforge_tin_c.h`、`sdk/capi/geoforge_tin_c.cpp`、`sdk/capi/CMakeLists.txt`、`sdk/CMakeLists.txt`；根 `CMakeLists.txt` 在非 `STANDALONE_ONLY` 时 `add_subdirectory(sdk)`。

```c
const char* geoforge_tin_version(void);
char* geoforge_tin_triangulate(const char* request_json);
char* geoforge_tin_simplify(const char* request_json);
void  geoforge_tin_free_string(char* s);
```

- 返回统一 JSON：`{"code":"Ok","message":"","data":{...}}`；空指针/坏 JSON → `Argument`，异常 → `Internal`。
- triangulate 输入 `{points, breaklines, holes, outerLoop, options}`，输出 `{vertices, indices, topology, quality, constraints, warnings}`。
- simplify 输入 `{vertices, indices, options}`，输出同结构 + `simplify`。
- target `geoforge_tin_capi` 链接 `geoforge_tin` + `nlohmann_json`；仅在 `TARGET geoforge_tin AND TARGET nlohmann_json::nlohmann_json` 时注册。
- 新增 `tests/unit/test_tin_capi.cpp`：成功往返、坏 JSON、空指针、`free_string`。

## 阶段 5：CLI 重写

重写 `cli/main.cpp`：

- 参数：`--job PATH`、`--progress-json`、`--capabilities`、`--job-id ID`、`--version`、`--help`。
- `--capabilities` 输出 JSON：
  - `version`、`implementedJobTypes:["ExportMesh","CutMesh"]`、`plannedJobTypes:[...]`；
  - `crs` 五值、`levels:{dem:[1,23],image:[1,22]}`；
  - `mesh:{maxErrorMeters,minAngleDeg,maxEdgeMeters,keepBreaklines:false,quantizeBits:{fixed:15}}`；
  - `providers:{terrain:{CesiumIon:"http"},imagery:"unavailable",brd:"unavailable",dnm:"unavailable"}`。
- jobId：`--job-id` 已存在 → `Argument`；否则扫描 `workspaceRoot` 下 `job-<n>` 取最大 +1，循环 `create_directory` 防冲突。
- 创建 `workspaceDir/temp`；写规范化 `job.json`（`jobToJsonText`）。
- 创建 `events.jsonl` sink，`--progress-json` 时叠加 stdout sink；`ctx.setEventCallback` 实时写。
- 调 `pipeline::runJob`；成功/失败都写 `result.json`（`{code,message,artifacts}`，失败 `artifacts:[]`）。
- 解析失败：在 CWD 写 `result.json`（`JobSchema`），返回退出码 1。
- 所有异常 `catch(...)` → `Internal`；退出码统一 `geoforge_exit_code`。
- 默认 HTTP fetcher 的令牌/代理限制在消息与 README 中标注。

## 阶段 6：离线测试

新增 `tests/unit/test_pipeline_mesh.cpp`：

- `MockTileFetcher`：任意 `(level,x,y)` 返回同一份合成 qmesh bytes；用 `qmesh::encode` 构造 3×3 顶点、8 三角形、header 高度 100/200、四条边环。
- `RuntimeConfig.workspaceRoot` 指向临时目录，`projDbPath` 用 `GEOFORGE_TEST_PROJ_DATA`。
- `PipelineDeps.makeTerrainFetcher` 注入 Mock。
- 用例：
  1. ExportMesh 极小 region（约 0.002°×0.002°）→ `Ok`，产物存在，decode 后 0x47 bounds ≈ region bbox，顶点/索引非空且合法；
  2. CutMesh 子 region → `Ok`，输出 bounds ≈ 子区 bbox，顶点数 >0；
  3. 预取消 → `Cancelled`；
  4. Mock 返回 `nullopt` → `Tile`；
  5. 自交 region → `Region`；
  6. `ExportImage` → `Internal`（未实现路径）。
- CMake：`geoforge_unit_pipeline` 链接 `geoforge_pipeline geoforge_qmesh geoforge_terrain geoforge_core`，定义 `GEOFORGE_TEST_PROJ_DATA`。
- 新增 `test_simplify.cpp`、`test_tin_capi.cpp` 并注册 `unit.pipeline` / `unit.simplify` / `unit.capi`。
- `cli/CMakeLists.txt` 增加 `cli.capabilities` 测试：`geoforge --capabilities` 退出码 0。

## 阶段 7：文档同步

- `README.md`：
  - 顶部状态与 §2 能力表：ExportMesh/CutMesh 端到端可用，LOD 接入，C ABI 可用；
  - §5.4 / §5.6：LOD 与 `geoforge_tin_capi` 状态；
  - §8：六类作业状态（两类完成，四类待 Phase 2.2）；
  - §9：CLI 真实执行与 `--capabilities`、jobId 规则；
  - §12：新增 `unit.pipeline` / `unit.simplify` / `unit.capi` / `cli.capabilities`；
  - §14：更新 Phase 2 已完成/未完成清单。
- `docs/job-schema.md`：
  - §4.1：`maxErrorMeters` 已接入 LOD；`quantizeBits` 固定 15；`keepBreaklines` 未接入；
  - §7：明确 `output`/`input` 相对 `workspaceRoot` 解析；CutMesh 依赖 0x47 bounds 扩展，旧 `.mesh` 返回 `Data`。
- `docs/dependencies.md` 不变（本轮不新增依赖）。

## 验收命令

```powershell
cmake --preset vs2022-x64
cmake --build --preset vs2022-x64-release
ctest --test-dir build/vs2022-x64 -C Release --output-on-failure
build/vs2022-x64/cli/Release/geoforge.exe --capabilities
build/vs2022-x64/cli/Release/geoforge.exe --version
```

独立模块回归：

```powershell
cmake -S . -B build/standalone -DGEOFORGE_STANDALONE_ONLY=ON
cmake --build build/standalone --config Release
ctest --test-dir build/standalone -C Release --output-on-failure
```

## 风险与规避

| 风险 | 规避 |
| --- | --- |
| 大区域瓦片/顶点爆炸 | 瓦片数 >4096、点数 >800 万直接 `Argument`；质量优化 `maxSplitPoints` 限制 |
| PROJ 数据路径缺失 | 测试注入 `GEOFORGE_TEST_PROJ_DATA`；运行失败映射 `Crs`，消息提示 `GEOFORGE_PROJ_DB` |
| 边界点高程误差 | 最近采样点 z + 文档标注；后续可换反距离加权 |
| 0x47 扩展与旧 `.mesh` 不兼容 | 缺扩展时明确 `Data`；文档给迁移说明 |
| 真实 Cesium 下载需 token/代理 | 本轮离线测试用 Mock；README 标注 `TERRA_SERVICE_TOKEN`/代理限制 |
| 质量优化后拓扑校验失败 | 只告警不中断，最终 `validate` 失败才 `Internal` |
| CMake 链接顺序/可见性 | pipeline 显式 PUBLIC `geoforge_terrain`/`geoforge_job`，PRIVATE `geoforge_tin`/`geoforge_qmesh`/`geoforge_core`；测试只依赖 PUBLIC 头 |
