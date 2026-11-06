# Phase 1 纯算法内核 开发计划

## 1. 概要

按 README §14 Phase 1 定义，交付 GeoForge 的纯算法内核：

1. **抽取层**（移植自 `D:\Code\ZcGisWorker`，去 UI/全局状态）：投影、瓦片编号、几何环、quantized-mesh 编解码、BRD、字符串/文件工具、EGM2008 高程、火星/百度坐标转换。
2. **构网底座**（全新编写，无旧代码可移植）：自适应精确谓词 + 半边拓扑 + 增量 Delaunay（Bowyer-Watson + Lawson，**不含约束恢复/孔洞/裁剪**，留 Phase 2）。
3. **独立 target**：`geoforge_tin` / `geoforge_qmesh`（仅依赖 C++17 标准库），可被外部项目 `add_subdirectory` 或 `find_package` 引用；`geoforge_core` 聚合其余模块。
4. **单测**：沿用现有手写 `main() + check()` 模式，新增 8 个测试，全部注册 CTest。

已确认的决策（来自澄清）：

* 构网深度 = **底座 + 增量 Delaunay（无约束）**；约束边恢复、孔洞、裁剪、断裂线、质量优化、LOD 简化全部留 Phase 2。

* 覆盖范围 = **完整 Phase 1**（README §14 Phase 1 全部五条）。

## 2. 现状分析

### 已有（Phase 0 交付）

* 契约：`docs/job.schema.json` / `result.schema.json` / `event.schema.json` / `job-schema.md`，`compat.contract` 守护。

* 错误码：`sdk/include/geoforge/error_codes.h` + `tests/unit/test_error_codes.cpp`（`unit.error_codes`）。

* 兼容测试框架：`tests/compat/`（Python），fixtures 齐备，基线采集 0/4（延后为 Phase 2 前置，不阻塞）。

* 依赖链：`vcpkg.json` + `cmake/Dependencies.cmake` + `CMakePresets.json`（三平台预设 + CGAL 可选预设），GDAL/PROJ/GeographicLib/Clipper2/httplib/OpenSSL/json/zlib/minizip 已装于 `vcpkg_installed/`。

* 根 `CMakeLists.txt`：选项齐备但**缺** **`GEOFORGE_STANDALONE_ONLY`**（README §7 已承诺）；尚无 `add_subdirectory(core)`。

### 空白（Phase 1 要填）

* `core/`、`cli/`、`service/`、`adapters/`、`sdk/cpp`、`sdk/capi` 目录全空，无任何 C++ 源文件。

### 移植源头（已逐一核对）

| 模块       | 旧文件                                                                    | 形态                                                                                                                                                                                              | 耦合点（需剥离）                                                                               |
| -------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 投影       | `ZcGisWorker/Proj4Wrapper‌.cpp/.h`                                     | `CProj4Wrapper`：WKT1 模板 + `$FE`/`$CM` 替换（假东 500000 固定；UTM k=0.9996，CGCS2000/BJ54/XIAN80 高斯 k=1.0，VN2000 TM k=0.9999），`proj_normalize_for_visualization`，geocent 用 `+proj=latlong/+proj=geocent` | `GetModuleFileName` 定 proj.db 路径（改为注入）；strTool 字符串替换（改 std）                            |
| 瓦片编号     | `common.cpp` 中 `LngToTileX/LatToTileY/TileXToLng/TileYToLat` 及 `*0` 变体 | global-mercator 与 global-geodetic 两套                                                                                                                                                            | 纯函数，无耦合                                                                                |
| 坐标纠偏     | `common.cpp` 中 `gcj02_To_Bd09` 等 4 个                                   | GCJ-02/BD-09 互转                                                                                                                                                                                 | 纯函数，无耦合                                                                                |
| qmesh    | `QuantizedMesh.cpp/.h`                                                 | 头（center ECEF double×3、min/maxH float、包围球、遮挡点）+ u/v/h u16 zigzag 增量 + 索引（>65535 用 u32）+ 四边缘索引                                                                                                   | `Load()` 里揉了投影变换与 EGM2008（剥离，geo 计算改闭式）；`ExportDnmMesh` 依赖 Eicad 类型（不移植）               |
| BRD      | `BRDFile.cpp/.h`                                                       | `"RBD"` + int32 version + `size_t` 区域数 + 每区域（v2 含 int32 type、double elv、`size_t` 点数、double x/y）                                                                                                 | **`sizeof(size_t)`** **平台相关**：旧 x64 文件计数为 8 字节，新实现必须定死 uint64 小端；错误串走多语言模块（改 UTF-8 直出） |
| 几何环      | `Polygon.h`、`common.cpp`                                               | `GePoint`/`PointArray`、shoelace 面积等                                                                                                                                                             | Clipper 1.x 已内置旧副本（弃用，Phase 1 不接入 Clipper2）                                            |
| 工具       | `strTool.cpp/.h`、`common.cpp` 文件读写                                     | split/replace/format、UTF 转换、readFile/writeFile/traversalFile                                                                                                                                    | windows.h/tchar.h、wstring 体系（改为无 locale 手写 UTF-8↔UTF-16 + std::filesystem）             |
| 高程       | `common.cpp` 中 EGM2008 用法                                              | `GeographicLib::Geoid` 加载 `egm2008-1.pgm` 查高程异常                                                                                                                                                 | 路径硬编码（改为注入）                                                                            |
| Delaunay | 无（旧项目用闭源 `EiTinMesher8.dll`）                                           | —                                                                                                                                                                                               | **全新编写**，参照 README §5 设计                                                               |

## 3. 目标结构与 target

```
core/
├─ CMakeLists.txt                 # 编排 add_subdirectory + geoforge_core 聚合
├─ util/
│  ├─ CMakeLists.txt
│  ├─ string_utils.h/.cpp         # split / replaceAll / format / trim
│  ├─ utf8.h/.cpp                 # UTF-8↔UTF-16（手写，无 locale/平台依赖）
│  └─ file_utils.h/.cpp           # readFile / writeFile / traversalFile（std::filesystem）
├─ projection/
│  ├─ CMakeLists.txt
│  ├─ crs_type.h/.cpp             # CrsType 枚举 + 契约名/旧名（blue）映射
│  ├─ crs_transform.h/.cpp        # CrsTransform：移植 CProj4Wrapper
│  ├─ geoid.h/.cpp                # EGM2008 高程异常（路径注入）
│  └─ china_datum.h/.cpp          # GCJ-02 / BD-09 / WGS84 互转
├─ tile/
│  ├─ CMakeLists.txt
│  └─ tile_math.h/.cpp            # mercator + geodetic 瓦片编号与经纬度互算
├─ geometry/
│  ├─ CMakeLists.txt
│  ├─ ring.h/.cpp                 # shoelace 面积、点在环内、环自交、闭合/去重（编入 geoforge_core）
│  ├─ predicates/
│  │  └─ exact_predicates.cpp     # Shewchuk 展开算术 orient2d/incircle（编入 geoforge_tin）
│  └─ halfedge/
│     └─ half_edge_mesh.cpp       # arena 半边网格实现（编入 geoforge_tin）
├─ terrain/
│  ├─ tin/
│  │  ├─ CMakeLists.txt           # target geoforge_tin（STATIC，仅标准库）
│  │  ├─ include/geoforge/tin/
│  │  │  ├─ types.h               # Point2 / Options / TopologyStats / QualityStats / Result
│  │  │  ├─ predicates.h
│  │  │  ├─ half_edge_mesh.h
│  │  │  └─ delaunay.h
│  │  └─ src/
│  │     ├─ delaunay.cpp          # 超级三角形 + Bowyer-Watson + Lawson
│  │     └─ quality.cpp           # 最小角 / 最大边长统计
│  └─ quantized_mesh/
│     ├─ CMakeLists.txt           # target geoforge_qmesh（STATIC，仅标准库）
│     ├─ include/geoforge/qmesh/
│     │  ├─ types.h               # Header / Tile / 四边缘索引
│     │  ├─ codec.h               # decode / encode
│     │  └─ geo.h                 # 量化、zigzag、ECEF↔大地坐标、包围球、遮挡点
│     └─ src/
│        ├─ codec.cpp
│        └─ geo.cpp
└─ vector/
   ├─ CMakeLists.txt
   └─ brd.h/.cpp                  # BrdFile：RBD 格式读写（uint64 计数定死）
```

| target           | 类型     | 依赖                               | 公共头                                   | 别名                |
| ---------------- | ------ | -------------------------------- | ------------------------------------- | ----------------- |
| `geoforge_tin`   | STATIC | 仅 C++17 标准库                      | `core/terrain/tin/include`            | `geoforge::tin`   |
| `geoforge_qmesh` | STATIC | 仅 C++17 标准库                      | `core/terrain/quantized_mesh/include` | `geoforge::qmesh` |
| `geoforge_core`  | STATIC | PRIVATE：PROJ::proj、GeographicLib | 暂不发布（随 SDK 阶段再入 `sdk/include`）        | `geoforge::core`  |

依赖方向单向：`geoforge_core` 不依赖 tin/qmesh；tin/qmesh 不出现 PROJ/GDAL/文件路径/JobContext。qmesh 的 ECEF↔大地坐标用内置 WGS84 常量的闭式公式，不依赖 PROJ（保证 stdlib-only）。

## 4. 分步实施

### 步骤 1：CMake 骨架

* 根 `CMakeLists.txt`：新增 `option(GEOFORGE_STANDALONE_ONLY ... OFF)`；ON 时跳过 `cmake/Dependencies.cmake` 且只构建 tin/qmesh 与其测试；OFF 时 `add_subdirectory(core)`。

* `cmake/Dependencies.cmake`：包一层 `if(NOT GEOFORGE_STANDALONE_ONLY)`。

* 建各模块 `CMakeLists.txt` 与空壳源文件，保证 configure+build 通过。

### 步骤 2：抽取层（移植）

* `core/util`：split/replaceAll/format/trim；手写 UTF-8↔UTF-16（不依赖 locale）；readFile/writeFile/traversalFile。**不移植** UrlEncode/Base64/RandomStr/includeChinese（网络/UI 时代产物，Phase 2 按需补）。

* `core/projection/crs_transform`：忠实移植 WKT1 模板与 `$FE`/`$CM` 替换逻辑、假东 500000、各 CRS 比例因子、`proj_normalize_for_visualization`、geocent 双向转换、错误取自 `proj_context_errno_string`；proj.db 搜索路径改为构造参数注入（不再取模块路径）。`crsFromString` 返回 `std::optional<CrsType>`（接受契约名与旧名 `blue`，未知返回 nullopt，由作业层映射 `E_CRS`——改掉旧版静默回退 WGS84UTM）。

* `core/projection/geoid`：`GeographicLib::Geoid` 薄封装，数据文件路径注入，缺失时报错（对应 `E_DEPENDENCY`）。

* `core/projection/china_datum`、`core/tile/tile_math`：纯函数直搬，去 `GePoint` 改用 `struct {double x,y;}`。

* 单测 `unit.projection`：已知点验证（如 lon=116,lat=40 → UTM 带 50N 近似值；CGCS2000 cenL=117 高斯投影）；往返误差 < 1e-6 m；`blue`→BEIJING1954。测试用 proj.db 路径由 CMake 以 `GEOFORGE_TEST_PROJ_DATA="${VCPKG_INSTALLED_DIR}/${VCPKG_TARGET_TRIPLET}/share/proj"` 编译定义注入。

* 单测 `unit.util`、`unit.tile`（瓦片编号已知值与往返）。

### 步骤 3：geoforge\_qmesh

* `geo.h`：quantize/dequantize（0–32767）、zigzag 编解码、WGS84 闭式 ECEF↔大地坐标、包围球（Ritter 近似）、地平线遮挡点（椭球缩放法，照 Cesium 算法）。

* `codec.h`：`decode(bytes, Tile&, err)` / `encode(Tile&, bytes, err)`；索引位宽按 vertexCount>65536 切换 u32/u16；解码头/顶点/索引/四边缘；遇到扩展段按规范跳过（扩展编码留 Phase 2）。

* 单测 `unit.qmesh`：合成 Tile 往返一致；zigzag/量化已知向量；u32 索引路径；截断/坏头报错。

### 步骤 4：BRD + 几何环

* `core/vector/brd`：`BrdFile { version, regions[{type, elv, pts}], error }`；读写全部按**显式小端 uint64 计数 + int32 版本/type + double**（与旧 x64 产物字节兼容，消除 size\_t 平台相关）；v1 文件无 type 字段按 eBuilding 读。错误串直出 UTF-8。

* `core/geometry/ring`：shoelace 面积、点在环内（射线法）、环自交（O(n²) 段交，区域校验量级足够）、首尾闭合与连续重复点清理——支撑 `E_REGION` 判定与后续边界加密。

* 单测 `unit.brd`（往返 + v1/v2 + 截断报错）、`unit.ring`。

### 步骤 5：精确谓词（geoforge\_tin）

* `exact_predicates.cpp`：实现 Shewchuk 自适应展开算术（two-sum/two-product、expansion 运算），`orient2d`/`incircle` 两级：滤波快速判定 → 不可判定时升级精确展开。返回 double，符号唯一有效。

* 单测 `unit.predicates`：随机点与 `long double` 高精度参考符号一致；构造近退化对抗用例（共线 ε 扰动、共圆）符号正确；确定性（同输入同符号）。

### 步骤 6：半边拓扑（geoforge\_tin）

* arena 存储 `std::vector<Vertex/HalfEdge/Face>` + uint32 索引，`kInvalid = UINT32_MAX`；边界半边 `face = kInvalid`。

* 字段按 README §5.2：Vertex{x,y,z,flags,outgoing}；HalfEdge{origin,twin,next,prev,face,flags}；Face{halfEdge}。normal/area 不缓存，由 quality 遍历时现算。

* 操作：`insertVertexInFace`（一分为三）、`flipEdge`（仅凸四边形且非约束边）、`traceBoundary`（外环+孔洞环）、`validate()`（twin/next/prev 互逆、绕面/绕点环闭合、欧拉特征：开网格 V−E+F=1、边界点唯一边界半边）。

* **Phase 1 不做** `splitEdge`/`collapseEdge`（随 Phase 2 约束恢复与简化一起落地）。

* 单测 `unit.halfedge`：随机插入+随机翻转后 `validate()` 全过；欧拉特征正确；开网格边界环唯一且闭合。

### 步骤 7：增量 Delaunay（geoforge\_tin）

* `triangulate(points, options) -> {mesh, topology, quality, warnings}`：

  1. 局部原点归一化（bbox 中心），毫米级最小间距 snap，近重合点合并并记入 warnings；
  2. 超级三角形包住全部点；
  3. 按输入顺序增量插入：自上一面可见性行走定位 → Bowyer-Watson 空腔收集（incircle>0 的面）→ 空腔边界重连；
  4. **退化仲裁**：incircle==0 时按顶点索引字典序做符号扰动（索引小者视为在圆内），保证确定性与不死循环；
  5. 移除超级三角形顶点及关联面，露出边界半边；
  6. 统计 TopologyStats（V/E/F、欧拉、边界环数、约束边数=0）与 QualityStats（minAngleDeg、maxEdgeMeters）。

* 单测 `unit.delaunay`：随机点集空外接圆性质（对所有面用精确谓词复检）；确定性（重复运行拓扑 FNV-1a 哈希一致）；退化输入（全共线、重复点、单点/两点）不崩溃且告警；与半边不变式联动验证。

### 步骤 8：Packaging 与独立构建验收

* `cmake/Packaging.cmake`：最小 install/export——`install(TARGETS geoforge_tin geoforge_qmesh EXPORT geoforgeTargets ...)`，命名空间 `geoforge::`，生成 `geoforgeConfig.cmake`（支持 `find_package(geoforge COMPONENTS tin qmesh)`）。仅这两个组件，core 打包留待 SDK 阶段。

* 独立构建验证：不带 vcpkg 工具链执行 `cmake -S . -B build/standalone -DGEOFORGE_STANDALONE_ONLY=ON` → 仅构建 tin/qmesh + 其单测并全过。

* 全量回归：`ctest --preset vs2022-x64-release` 新旧测试全绿（含既有 `unit.error_codes`、`compat.*`）。

## 5. 假设与决策

1. **测试框架**：沿用现有手写 `main()+check()` 模式，不引入 GoogleTest（vcpkg.json 无此依赖，保持依赖面不扩大）。
2. **core 头文件暂不发布**：Phase 1 只有 tin/qmesh 有对外公共头（README §5.6「唯一对外头文件」）；core 头留在仓内供测试直引，`sdk/include/geoforge/` 的伞头随 SDK facade（Phase 2+）落地。
3. **Clipper2 不进 Phase 1**：环自交/面积手摇即可，Clipper2 的多边形求交/裁切属 Phase 2 管线（依赖照常由 Dependencies.cmake 校验，只是不链接）。
4. **BRD 兼容性**：旧文件计数为 x64 `size_t`=8 字节；新实现读写均显式 uint64 小端，与既有 x64 `.brd` 产物字节兼容，32 位平台不再能读旧文件（旧项目本就只发 x64）。
5. **CRS 解析不再静默回退**：旧版未知字符串静默当 WGS84UTM，新版返回 nullopt，由作业层报 `E_CRS`（符合契约 `Crs` 错误码语义）。
6. **quantized-mesh 扩展段**（顶点法线/水面掩码/metadata）Phase 1 仅解码跳过，编码不支持。
7. **不改动契约与 README**：`mesh` 参数入 `job.schema.json` 的时机是构网接入作业层时（Phase 2），本计划不动 schema、不动 README。
8. **Eicad/CGAL 适配器**：不在 Phase 1 范围内（`adapters/mesher_*` 维持空目录）。
9. 命名：命名空间 `geoforge` / `geoforge::tin` / `geoforge::qmesh`；文件 snake\_case；错误处理为 bool+错误串或 Result 结构，不跨模块抛异常。
10. `Proj4Wrapper‌.cpp/.h` 旧文件名含零宽字符，移植时统一改为 `crs_transform.*`，不留历史包袱。

## 6. 验证

| 验证项       | 命令                                                                                                                     | 通过标准                                                 |
| --------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| 全量构建+测试   | `cmake --preset vs2022-x64` → `cmake --build --preset vs2022-x64-release` → `ctest --preset vs2022-x64-release`        | 既有 5 个测试 + 新增 8 个测试全部通过                              |
| 独立模块构建    | `cmake -S . -B build/standalone -DGEOFORGE_STANDALONE_ONLY=ON`（无 vcpkg 工具链）→ 构建 + ctest                                | 仅产出 tin/qmesh 与其测试，不解析 GDAL/PROJ，全部通过                |
| 外部引用      | `cmake --install build/standalone --prefix out/install` 后用最小 consumer 工程 `find_package(geoforge COMPONENTS tin qmesh)` | consumer 链接 `geoforge::tin`/`geoforge::qmesh` 编译运行通过 |
| Ninja 预设  | `cmake --preset ninja-x64-windows` → 构建 + ctest                                                                        | 与 VS 预设一致通过                                          |
| 跨平台冒烟（可选） | ninja-x64-linux / ninja-x64-osx 预设                                                                                     | 有环境时验证                                               |

## 7. 明确不做（Phase 1 边界）

* 约束边恢复、孔洞、裁剪、断裂线；`splitEdge`/`collapseEdge`；质量优化迭代；LOD 简化。

* `geoforge_terrain`（高程采样/构网管线）、作业管线、`geoforge` CLI、服务、SDK facade、`geoforge_tin_capi`。

* DNM 读写、影像下载拼接、Clipper2 接入、AI 接口。

* 契约/schema/README 文档更新。

