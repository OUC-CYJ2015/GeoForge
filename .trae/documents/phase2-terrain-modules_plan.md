# GeoForge Phase 2 — Terrain Modules 实施计划

## 背景

Phase 1 已交付纯算法核心：`geoforge_tin`（半边网格 + CDT）和 `geoforge_qmesh`（quantized-mesh 编解码 + WGS84/ECEF 转换）。Phase 2 需要把它们和外部地形瓦片下载、高程采样、TIN→qmesh 输出串起来，形成真正的地形管线。

## 已读前置文件

| 文件 | 关键发现 |
|------|---------|
| `tin/types.h` | `Point {x,y,z,flags}`, `kInvalidIndex=0xFFFFFFFF`, `edge_flags::kConstrained=1<<0` |
| `tin/half_edge_mesh.h` | 顶点/半边/面三个 arena + `vertexAlive_` liveness 数组 + `edgeMap_`，墓碑删除，`splitEdge/flipEdge/removeFace/pruneIsolatedVertices/traceBoundary/validate` 已实现 |
| `qmesh/geo.h` | `quantize/dequantize(u16, min, max)`, `geodeticToEcef`, `ecefToGeodetic`, `computeBoundingSphere`, `computeHorizonOcclusionPoint`, `Vec3` |
| `qmesh/types.h` | `Header` (88 字节，f64×3 + f32×2 + f64×3 + f64×3 + f64×3), `Tile {header, u,v,h,indices, west/south/east/northIndices}` |
| `core/tile/tile_math.h` | `lngToTileX/LatToTileY/TileXToLng/TileYToLat` 两套（mercator + geodetic0） |
| `core/terrain/tin/CMakeLists.txt` | 静态库 + ALIAS，include 用 `BUILD_INTERFACE` |
| `core/terrain/quantized_mesh/CMakeLists.txt` | 同上 |
| `core/CMakeLists.txt` | 目前手动 `add_subdirectory(terrain/tin)` + `add_subdirectory(terrain/quantized_mesh)`，需重构为 `add_subdirectory(terrain)` |
| vcpkg | `httplib.h` 在 `vcpkg_installed/x64-windows/include/httplib.h` |

## 变更清单

### Task 1: tile_fetcher.h / tile_fetcher.cpp

**新建文件：**
- `d:\Code\GeoForge\core\terrain\include\geoforge\terrain\tile_fetcher.h`
- `d:\Code\GeoForge\core\terrain\src\tile_fetcher.cpp`

**关键设计：**
- 接口完全按用户提供模板（`TileCoord`, `ITileFetcher`, `buildCesiumTerrainUrl`, `makeHttpTileFetcher`）
- `HttpTileFetcher` 实现：`httplib::Client`，proxy 通过 `setProxy` 设置
- 超时：connect 5s / read 30s
- 重试：2 次，检查 HTTP 200 OK
- 取消：每步检查 `cancelled` 原子标记
- 文件缓存：`cacheDir` 空 = 跳过缓存；路径规则 `cacheDir/<level>/<x>/<y>.terrain`
- 缓存命中时直接返回；未命中时下载 + 写缓存（atomic rename 到临时文件再 rename）
- 用 `std::filesystem::create_directories`

### Task 2: terrain_sampler.h / terrain_sampler.cpp

**新建文件：**
- `d:\Code\GeoForge\core\terrain\include\geoforge\terrain\terrain_sampler.h`
- `d:\Code\GeoForge\core\terrain\src\terrain_sampler.cpp`

**关键设计：**
- 用户模板接口基本保留，只把 `SampleOptions::gridSpacingMeters` 类型从 double 改为 double（已是），保持简洁
- **注意**：`qmesh::Tile` 头里没有 minLon/maxLon 边界信息。采样时需要调用者补充边界框。简化方案：`sampleFromTiles` 签名加一个 `std::vector<double>` per-tile minLon/maxLon 或统一传一个 tileBounds 参数。但用户模板没给，让我看看 tile header 里有什么…… 实际上 quantized-mesh 的 `u` 范围是瓦片的经度跨度，但 Tile struct 没存 min/max。**简化策略**：让调用者通过 `core/tile/tile_math.h` 的 `tileXToLng/TileYToLat` 计算每个瓦片 bbox，再传给采样器。所以接口改成：

```cpp
std::vector<geoforge::tin::Point> sampleFromTiles(
    const std::vector<geoforge::qmesh::Tile>& tiles,
    const std::vector<std::array<double,4>>& tileBounds, // [minLon,minLat,maxLon,maxLat] per tile
    double regionMinLon, double regionMinLat,
    double regionMaxLon, double regionMaxLat,
    const SampleOptions& opts);
```

- 实现：对每个 Tile，用 `dequantize(u[i], bound[0], bound[2])` 得经度，`dequantize(v[i], bound[1], bound[3])` 得纬度，`dequantize(h[i], header.minimumHeight, header.maximumHeight)` 得高程 → `Point{lon, lat, h, 0}`
- 格网采样模式本 Phase 只做骨架，gridMode 为 true 时 fallback 为顶点采样 + 间隔抽稀
- 超过 `maxPoints` 时停止并截断
- 在 `.cpp` 里 include `"geoforge/qmesh/geo.h"`（因为 `geoforge_qmesh` PUBLIC 暴露了 include）

### Task 3: mesh_to_qmesh.h / mesh_to_qmesh.cpp

**新建文件：**
- `d:\Code\GeoForge\core\terrain\include\geoforge\terrain\mesh_to_qmesh.h`
- `d:\Code\GeoForge\core\terrain\src\mesh_to_qmesh.cpp`

**meshToQmesh 步骤：**

1. 收集所有活顶点 → 遍历 `halfEdges_` 中 face≠kInvalidIndex 的面得到活 face 列表（直接用 `aliveFaces()`）
2. **边界框**：遍历活顶点找 minLon/maxLon/minLat/maxLat；高程用 header.min/maxHeight
3. **瓦片中心** = WGS84 中心经纬度 → `geodeticToEcef` 得 ECEF 中心
4. **量化顶点**：`u = quantize(v.x, minLon, maxLon)`, `v = quantize(v.y, minLat, maxLat)`, `h = quantize(v.z, hMin, hMax)`
5. **索引缓冲**：遍历每个活 face 的三个顶点索引 → 去重（每个顶点第一次出现时重映射）→ 填 `tile.indices`
6. **边索引环**：遍历活半边，收集 origin 顶点在瓦片 bbox 西/南/东/北边缘附近（用坐标阈值，比如 < minLon+eps）的顶点，去重后分别填 west/south/east/northIndices。简化实现：对每个活半边 `(origin, dest)` 按瓦片 bbox 分类——origin 贴哪条边就归到哪条边的 indices
7. **包围球**：所有活顶点 ECEF → `computeBoundingSphere`
8. **地平线遮挡点**：同上 → `computeHorizonOcclusionPoint`
9. **Header 填充**：centerX/Y/Z（瓦片地理中心 ECEF），min/maxHeight，boundingSphere + horizon occlusion point

**computeVertexNormals：**
- 遍历活 face，对每个面取三个顶点 → 两条边向量叉积 → 面积加权面法线（单位化）
- 顶点法线 = 相邻面法线面积加权平均 → 归一化
- 边界顶点（没有 360° 面环绕）也照算（可能有偏），Phase 2 不做球面/椭球修正

### Task 4: core/imagery/ 骨架

**新建文件：**
- `d:\Code\GeoForge\core\imagery\CMakeLists.txt`
- `d:\Code\GeoForge\core\imagery\tile_fetcher.cpp`（占位）
- `d:\Code\GeoForge\core\imagery\stitch.cpp`（占位）
- `d:\Code\GeoForge\core\imagery\clip.cpp`（占位）

**注意**：用户给的 imagery CMakeLists 模板里 `tile_fetcher.cpp` 和 terrain 模块同名但独立。imagery 版 tile_fetcher 后续可能走 GDAL，先占位。**但 CMakeLists 模板有 GDAL 依赖**——实际项目有没有安装 GDAL？让我先不硬加 GDAL，改为可选的 `find_package(GDAL QUIET)`，找到才 add 到 link。

**imagery CMakeLists 修订版：**
```cmake
# geoforge_imagery：影像下载 + 拼接 + 裁切（GDAL）。Phase 2 先建骨架。
if(NOT GEOFORGE_STANDALONE_ONLY)
  find_package(GDAL QUIET)
  add_library(geoforge_imagery STATIC
    tile_fetcher.cpp
    stitch.cpp
    clip.cpp)
  add_library(geoforge::imagery ALIAS geoforge_imagery)
  target_include_directories(geoforge_imagery PUBLIC ${CMAKE_SOURCE_DIR})
  target_link_libraries(geoforge_imagery PRIVATE geoforge_core)
  if(GDAL_FOUND)
    target_link_libraries(geoforge_imagery PRIVATE GDAL::GDAL)
    target_compile_definitions(geoforge_imagery PRIVATE GEOFORGE_HAVE_GDAL=1)
  endif()
endif()
```

imagery 下没有独立的 `include/` 子目录，头文件 Phase 2 后半段再加，骨架阶段只需要 `.cpp` stub。

### Task 5: CMakeLists 串联

**新建：** `d:\Code\GeoForge\core\terrain\CMakeLists.txt`

内容：
```cmake
# geoforge_terrain：高程采样 + mesh→qmesh 转换。
add_subdirectory(tin)
add_subdirectory(quantized_mesh)

if(NOT GEOFORGE_STANDALONE_ONLY)
  find_package(httplib CONFIG QUIET)
  add_library(geoforge_terrain STATIC
      src/tile_fetcher.cpp
      src/terrain_sampler.cpp
      src/mesh_to_qmesh.cpp)
  add_library(geoforge::terrain ALIAS geoforge_terrain)
  target_include_directories(geoforge_terrain
    PUBLIC
      $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
      $<INSTALL_INTERFACE:include>)
  target_link_libraries(geoforge_terrain PRIVATE
      geoforge_tin
      geoforge_qmesh
      geoforge_core)
  if(httplib_FOUND)
    target_link_libraries(geoforge_terrain PRIVATE httplib::httplib)
  else()
    # vcpkg 单头文件：手动 define CPPHTTPLIB_OPENSSL_SUPPORT
    target_include_directories(geoforge_terrain PRIVATE
      ${CMAKE_SOURCE_DIR}/../vcpkg_installed/x64-windows/include)
    target_compile_definitions(geoforge_terrain PRIVATE CPPHTTPLIB_OPENSSL_SUPPORT)
    target_link_libraries(geoforge_terrain PRIVATE OpenSSL::SSL OpenSSL::Crypto)
  endif()
endif()
```

**修改：** `d:\Code\GeoForge\core\CMakeLists.txt`

把前两行：
```cmake
add_subdirectory(terrain/tin)
add_subdirectory(terrain/quantized_mesh)
```
替换为：
```cmake
add_subdirectory(terrain)
add_subdirectory(imagery)
```

### Task 6: collapseEdge

**修改：** `tin/include/geoforge/tin/half_edge_mesh.h`

在 `flipEdge` 声明后、`traceBoundary` 前加：
```cpp
    // Collapses an edge: removes both its endpoints a,b → merges faces. The surviving vertex
    // is placed at the edge midpoint (a+b)/2. Edge (a,b) must be interior (both adjacent faces
    // alive) and non-constrained; boundary edges / constrained edges / non-manifold (a,b 只属于一个面)
    // return false without modification. Also checks the local quadrilateral is convex, so the two
    // merged faces can be stitched back as a new (c, d, m) triangle... actually no — we just delete
    // both faces, remove all incident half-edges, tombstone a and b, leave m with the original
    // neighborhood. 调用方负责在必要时重新三角化该区域。
    bool collapseEdge(std::uint32_t halfEdge, double maxErrorMeters);
```

**新建：** `d:\Code\GeoForge\core\terrain\tin\src\half_edge_mesh_simplify.cpp`

实现：
1. 前置检查：`isAliveHalfEdge(h)`, `h.face != kInvalidIndex`, `twin.face != kInvalidIndex`, 两边都非 constrained
2. 收集顶点：a = h.origin, b = twin.origin, c = h.prev.origin（f1 的第三个顶点）, d = twin.prev.origin（f2 的第三个顶点）。a≠b≠c≠d≠a
3. 误差检查：`maxErrorMeters` 与 a、b 到中点 m 的距离对比（简单球面近似，Phase 2 先不严格）
4. 中点 m：`a,b` 的几何平均，z 取 max
5. **拓扑修改（就地，不调用 removeFace）**：
   - 找到所有 origin==a 或 origin==b 的活半边 → 收集到 `rewireList`
   - 找到所有 prev/next 指向 a 或 b 的活半边（face 索引不变，只需 origin）
   - 直接把 a 和 b 的顶点数据改成 m（坐标+z），保持索引不变——这样所有 rewire 工作都省了！
   - 然后 tombstone 原来的 a,b 两个顶点…… 不对，这样所有引用都坏了
   
   **实际简化做法：**
   - 不真的 tombstone 两个顶点，而是把 `a` 保留，把所有 b→x 的半边改成 a→x，删除 a,b 之间的两条半边，然后 tombstone b
   - 这样 `vertices_[a]` 坐标被改成 midpoint，所有原来指向 b 的半边 origin 改成 a
   
   **具体步骤：**
   1. 校验 b 的所有邻接顶点都能被正确传递到 a 的相邻面（避免非流形）
   2. 遍历所有活半边：origin==b 的 → origin=a；然后 a 可能重复 → 用 edgeMap_ 检查是否已存在 a→dest 的半边
   3. 删除 h 和 twin（原来的 a→b 和 b→a）
   4. edgeMap_ 中把所有 (b, dest) 键改成 (a, dest)，去重时 kill 重复半边
   5. tombstone b：`vertexAlive_[b] = 0`, `vertices_[b].outgoing = kInvalidIndex`
   6. 更新 `vertices_[a]` 坐标到中点
   7. `pruneIsolatedVertices()` 确保无孤儿
   8. `relinkBoundary()` 重建边界环（如果 collapse 触及边界）
   9. 简单 validate 检查

6. 更新 `tin/CMakeLists.txt` 加入新源文件：
```cmake
add_library(geoforge_tin STATIC
  src/exact_predicates.cpp
  src/half_edge_mesh.cpp
  src/half_edge_mesh_simplify.cpp   # 新增
  src/delaunay.cpp
  src/quality.cpp
  src/cdt_util.cpp
  src/segment_recovery.cpp
  src/cdt.cpp)
```

## 执行顺序

1. **Task 6**（collapseEdge 最简单且是已有模块的扩展，先完成验证 half_edge_mesh 拓扑稳固）
2. **Task 3**（mesh_to_qmesh 最核心，依赖 qmesh::geo.h 全部 helpers）
3. **Task 2**（terrain_sampler 依赖 qmesh dequantize）
4. **Task 1**（tile_fetcher 独立，纯 httplib + filesystem）
5. **Task 4**（imagery 骨架最空，放最后）
6. **Task 5**（CMakeLists 串联，最后一起改）

## 风险

| 风险 | 缓解 |
|------|------|
| `httplib` 在 vcpkg 中没有导出 `httplib::httplib` target | 降级为手动 include + OpenSSL link（单头文件不需要 target） |
| `qmesh::Tile` 缺少 minLon/maxLon 存储，采样时不知道瓦片 bbox | `SampleOptions` 签名加 `tileBounds` 参数 |
| `collapseEdge` 重写后 mesh 变非流形 | 实现末尾调 `validate()`，失败时日志 + 保留状态 |
| imagery CMakeLists 模板引用 GDAL::GDAL 但项目可能没装 GDAL | `find_package(GDAL QUIET)` + 条件 link |
| core/CMakeLists.txt 改 `add_subdirectory(terrain)` 后可能影响现有 build preset | 先只改这一行，保持 `terrain/tin` 和 `terrain/quantized_mesh` 在 terrain/CMakeLists 里 add_subdirectory |

## 不在本次计划内

- imagery 真正的 GDAL 拼接/裁切实现（Phase 2 后半段）
- tile_fetcher 的真正 Cesium ION OAuth 支持（token 传入即可，URL 模板已在）
- terrain_sampler 的格网采样重采样（Phase 2 后半段）
- collapseEdge 的完整 QEM（Quadric Error Metric）简化（先用几何距离 + 凸多边形校验）
- 任何测试代码（用户未要求）
