# Phase 2: job / pipeline / CLI 实施计划

## 现状核查

- **job_types.h 已存在**：`d:\Code\GeoForge\core\job\job_types.h`，定义了 `JobType`、`MeshParams`、`NormalizedJob`，缺少 `<optional>` include（`stringToJobType` 返回 `std::optional`），但这不是本次修改点。
- **error_codes.h 已存在**：`d:\Code\GeoForge\sdk\include\geoforge\error_codes.h`，定义了 `geoforge_error_code` 枚举 + `geoforge_exit_code()` 函数。CLI 入口需引用此头。
- **根 CMakeLists.txt**：`project(GeoForge VERSION 0.1.0)`，GEOFORGE_BUILD_CLI / GEOFORGE_STANDALONE_ONLY 两个开关已存在。
- **core/CMakeLists.txt**：在 `if(NOT GEOFORGE_STANDALONE_ONLY)` 块内聚合了 util / projection / tile / geometry / vector，并 `add_library(geoforge_core STATIC version.cpp)`。没有 job 子目录。
- **Dependencies.cmake**：`nlohmann_json::nlohmann_json` 目标已被 vcpkg 解析，DLL/STATIC 均 OK。

## 变更清单（全部在 `if(NOT GEOFORGE_STANDALONE_ONLY)` 条件内）

### 新建文件（共 10 个）

| 文件 | 说明 |
|---|---|
| `core/job/job_parser.h` | 解析 JSON → NormalizedJob，声明 parseJobJson / parseJobFile |
| `core/job/job_parser.cpp` | 使用 nlohmann/json 实现，校验 region/crs/mesh 字段，填充默认值，去除闭合重复点 |
| `core/job/runtime_config.h` | RuntimeConfig 结构 + fromEnv() 静态工厂 |
| `core/job/job_context.h` | Event 结构 + JobContext 类 |
| `core/job/job_context.cpp` | 实现 progress/warn/error/emit、workspaceDir/tempDir、RFC3339 时间戳 |
| `core/job/CMakeLists.txt` | 构建 `geoforge_job` STATIC，链接 PUBLIC nlohmann_json::nlohmann_json |
| `core/pipeline/event_sink.h` | IEventSink 接口 + makeJsonlSink / makeStdoutSink 工厂 |
| `core/pipeline/event_sink.cpp` | JSONL / stdout sink 实现，内部 nlohmann::json dump |
| `core/pipeline/CMakeLists.txt` | 构建 `geoforge_pipeline` STATIC，PRIVATE 链接 geoforge_core + geoforge_job |
| `cli/main.cpp` + `cli/CMakeLists.txt` | CLI 入口：解析 --job / --progress-json / --capabilities / --version / --help，占位跑批 |

### 修改文件（共 2 个）

1. **`core/CMakeLists.txt`**：在 `if(NOT GEOFORGE_STANDALONE_ONLY)` 内追加 `add_subdirectory(job)` 和 `add_subdirectory(pipeline)`，并在 geoforge_core 的 PUBLIC 链接列表里加入 `geoforge_job`。（pipeline 不反向被 core 链接；job 本身只依赖 nlohmann_json，独立）
2. **根 `CMakeLists.txt`**：在 `add_subdirectory(core)` 与 service 块之间追加：
   ```cmake
   if(GEOFORGE_BUILD_CLI AND NOT GEOFORGE_STANDALONE_ONLY)
     add_subdirectory(cli)
   endif()
   ```

## 实现要点

### job_parser
- 包含 `<optional>` 以兼容 job_types.h 中 `stringToJobType` 的声明（内部可调用它）。
- crs 允许空字符串；非空时必须在 `{WGS84UTM, CGCS2000, BEIJING1954, XIAN1980, VN2000}` 中。
- region：数组，每个元素为 `[lon, lat]`（两个 double）。点数 <3 → GEOFORGE_E_REGION。最后一点与首点坐标完全一致则去掉。
- mesh.maxErrorMeters / minAngleDeg / maxEdgeMeters / quantizeBits 做合理范围校验：error ∈ [0, 1000]、angle ∈ (0, 60]、edge ∈ (0, 5000]、quantizeBits ∈ [8, 20]。
- threads ∈ [1, 256]，缺省 4；demLevel ∈ [0, 30] 缺省 14；imageLevel ∈ [0, 30] 缺省 16。
- 错误字符串以代码开头，如 "JobSchema: 缺少 region 字段" 或 "Region: 点数不足 3"。

### runtime_config
- `fromEnv()` 读取 `GEOFORGE_PROJ_DB` / `GEOFORGE_EGM2008` / `GEOFORGE_CACHE` / `GEOFORGE_WORKSPACE` / `HTTP_PROXY`。terraServiceToken 读 `GEOFORGE_TERRA_TOKEN`；都为空。
- 全部为空字符串表示"自动/不启用"。

### job_context
- RFC3339 时间戳：`std::time_t t = std::time(nullptr); std::tm tm = *std::gmtime(&t); char buf[32]; std::strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%SZ", &tm);`
- `workspaceDir()` 返回 `config_.workspaceRoot + "/" + jobId_`（空时用 `./workspace/<jobId_>` 兜底）；`tempDir()` 在其下加 `/_temp`。
- 内部 `emit()` 负责 seq 自增、ts 填充、mutex 保护、push_back。

### pipeline/event_sink
- `writeEvent` 把 Event 结构转 json 并 `dump(-1)` 单行写入 + `\n`。
- `makeJsonlSink` 内部 `std::ofstream`（binary 或 text 均可）。析构时 close。
- `makeStdoutSink` 直接 `std::cout`，close 空实现。
- 输出字段按 event.schema.json：seq/ts/level/phase/progress/message。

### cli/main.cpp（0.2.0 占位）
- 版本 "GeoForge 0.2.0"。
- 解析参数：`--version` 打印版本并 exit 0；`--help` 打印帮助并 exit 0；`--capabilities` 打印 JSON 占位并 exit 0；`--job PATH` 必须，否则 exit 1。
- `parseJobFile` 失败 → result.json 写 error + 对应 code，exit code 由 `geoforge_exit_code` 映射。
- 创建 `workspaceDir()/normalized_job.json`（nlohmann dump）。
- 创建 result.json：成功 `{"code":"Ok","message":"Pipeline placeholder — not yet implemented"}`，警告写到 events 里（warn level）。
- 所有错误退出码用 `geoforge_exit_code(GEOFORGE_E_*)`。
- `--progress-json` 开启 stdout sink，否则只写 workspace 内 events.jsonl。

## 不做 / 暂不处理

- 不写单元测试（tests/unit 后续任务）。
- 不实现真实管线（fetch/sample/build/clipper），CLI 只报占位 warning。
- 不做 network / file IO（解析器只读 JSON 文本，JobContext 只回调 progress，真实 IO 在 service / adapter 层）。
- `geoforge_core_job` 命名：我将把 job CMake 变量命名为 `geoforge_job` 并在 geoforge_core 的 PUBLIC 里 `geoforge_job`（用户提示里写了 "geoforge_core_job"，但现有模块都叫 `geoforge_core_util` / `geoforge_core_projection`，这里保持一致风格 → `geoforge_core_job` + `add_library(geoforge::core::job ALIAS geoforge_core_job)` 会让依赖链最清晰，且 `core/CMakeLists.txt` 加 `geoforge_core_job` 到 PUBLIC 链接）。

## 执行顺序

1. 创建 `core/job/` 所有文件（job_parser.h/.cpp, runtime_config.h, job_context.h/.cpp, CMakeLists.txt）
2. 创建 `core/pipeline/` 所有文件（event_sink.h/.cpp, CMakeLists.txt）
3. 修改 `core/CMakeLists.txt`
4. 创建 `cli/main.cpp` + `cli/CMakeLists.txt`
5. 修改根 `CMakeLists.txt`
6. （可选）CMake 配置 + `cmake --build` 验证
