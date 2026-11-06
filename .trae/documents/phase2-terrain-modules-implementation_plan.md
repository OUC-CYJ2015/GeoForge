# Phase 2 terrain 模块创建 & collapseEdge 扩展 实施计划

## 背景
用户明确要求"立即实施"本 Phase 2 模块创建工作，不希望先做 Research 再出计划。所有信息由用户直接给出，仅在 `qmesh/geo.h` 和 half_edge_mesh.cpp 末行实现处需要确认现有函数名。

## 已收集到的事实

| 文件 | 关键信息 |
|---|---|
| `core/terrain/tin/include/geoforge/tin/half_edge_mesh.h` | `splitEdge` 在 L77，`traceBoundary` 在 L94，插入 collapseEdge 位置确定 |
| `core/terrain/tin/src/half_edge_mesh.cpp` | 现有实现到 L917，所有内部不变式（墓碑、relinkBoundary、edgeMap_维护、twin 互逆）都需遵守 |
| `core/terrain/tin/CMakeLists.txt` | 已正确包含 half_edge_mesh.cpp，无需改动 |
| `core/terrain/quantized_mesh/include/geoforge/qmesh/geo.h` | 反量化：`dequantize(std::uint16_t q, double minV, double maxV)`；ECEF：`geodeticToEcef(lon,lat,h)`；horizon occlusion：`computeHorizonOcclusionPoint(ecefPoints, sphere)`；bounding sphere：`computeBoundingSphere(ecefPoints)`；Vec3 结构体有 `{x,y,z}` |
| `core/terrain/quantized_mesh/include/geoforge/qmesh/types.h` | `Tile` 含 `Header + u/v/h 量化数组 + indices + 四方向 edge rings` |
| `core/CMakeLists.txt` | `terrain/tin` 和 `terrain/quantized_mesh` 在 `if(NOT GEOFORGE_STANDALONE_ONLY)` 外直接 add_subdirectory，terrain 聚合模块需放在该块内；imagery 也放块内 |
| `cmake/Dependencies.cmake` | httplib target 名是 `httplib::httplib`，GDAL 是 `GDAL::GDAL`，都在 STANDALONE_ONLY 外解析 |

## 任务分解（按执行顺序）

### A. 扩展 half_edge_mesh.h / half_edge_mesh.cpp — collapseEdge

**编辑** `core/terrain/tin/include/geoforge/tin/half_edge_mesh.h`
- 在 `splitEdge` 声明（L77）之后、`traceBoundary` 之前（L94）插入 collapseEdge 声明

**编辑** `core/terrain/tin/src/half_edge_mesh.cpp`
- 在文件末尾（`} // namespace geoforge::tin` 前）追加 collapseEdge 实现

collapseEdge 逻辑要点：
1. 参数校验：半边上活着、非约束、非边界、twin 活着、且两个面都是活的内部面（收缩后恰好移除 2 个面 = 4 个三角形相邻）
2. 找到两邻面 f1、f2 和两顶点 a、b，以及公共边外的两顶点 c1、c2
3. 新顶点 v = (a+b)/2
4. 把 a、b 所有关联边改为指向 v（除了已要移除的那 4 条 face 的半边）
5. 墓碑化 a、b、f1、f2 以及 4 条被移除的三角形的所有半边
6. edgeMap_ 中涉及 a↔b、a↔c1、a↔c2、b↔c1、b↔c2 的条目更新或删除
7. relinkBoundary()
8. 修正所有涉及顶点 a/b 的 outgoing

简化稳妥策略：用 removeFaceInternal + 坐标改动 + 墓碑顶点 组合实现，但正确的拓扑比用户给的描述复杂——先做"不修改返回 false"的保守版本：只在边恰好关联 2 个面（内部边）且两顶点都非边界点时才收缩，否则 false。

### B. 创建 core/terrain/CMakeLists.txt（聚合模块）

用户给的内容原样：
```cmake
if(NOT GEOFORGE_STANDALONE_ONLY)
  add_library(geoforge_terrain STATIC tile_fetcher.cpp terrain_sampler.cpp mesh_to_qmesh.cpp)
  add_library(geoforge::terrain ALIAS geoforge_terrain)
  target_include_directories(geoforge_terrain PUBLIC ${CMAKE_SOURCE_DIR})
  target_link_libraries(geoforge_terrain PRIVATE geoforge_tin geoforge_qmesh geoforge_core httplib::httplib)
endif()
```

### C. 创建 terrain/tile_fetcher.h + tile_fetcher.cpp

- 头文件：用户给的原样代码
- 实现：`buildCesiumTerrainUrl` 按 level/x/y 拼接 `https://api.cesium.com/v1/assets/{id}/terrain/{level}/{x}/{y}.terrain?v=...`
- `makeHttpTileFetcher` 返回一个内部类，用 cpp-httplib 下载，`std::filesystem` 做缓存，`setCancelFlag` 让 fetch 过程中周期性检查

### D. 创建 terrain/terrain_sampler.h + terrain_sampler.cpp

- 头文件：用户给的原样代码（使用 `qmesh::Tile`、`tin::Point`、`dequantize`）
- 实现：对每个 tile 的每个顶点，`dequantize(u, tileBounds[minLon,maxLon])` 还原 lon，v 还原 lat，h 还原 height，过滤到 region bbox，检查 maxPoints

### E. 创建 terrain/mesh_to_qmesh.h + mesh_to_qmesh.cpp

- 头文件：用户给的原样代码
- 实现步骤：
  1. 遍历 aliveVertices（vertexAlive_==1 的所有顶点），收集 {lon=x, lat=y, h=z}
  2. 计算 bbox + minH/maxH
  3. tile center 用 bbox 中心的 ECEF（`geodeticToEcef(centerLon, centerLat, centerH)`）
  4. 量化 u = quantize(lon, minLon, maxLon)，v = quantize(lat, minLat, maxLat)，h = quantize(h, minH, maxH) —— 用 `quantize(double, min, max)` 函数
  5. zigzag 编码顶点差值（Cesium quantized-mesh 规范：每个顶点存与前一个的 delta 再 zigzag）
  6. 从 aliveFaces 收集三角形顶点索引 → indices
  7. 构建四个 edge rings：west = v==min 的顶点索引，east = v==max，south = u==min，north = u==max
  8. ECEF 转换所有顶点 → `computeBoundingSphere` → Ritter 算法
  9. `computeHorizonOcclusionPoint`
  10. 填 Header，返回

  **注意**：zigzag 是 delta 编码后的操作。`qmesh::geo.h` 有 `zigzagEncode(std::int32_t v)` 和 `zigzagDecode`。
  **注意**：如果 mesh 没有顶点或面，返回 false，err 写错误信息。

### F. 创建 core/imagery/CMakeLists.txt + 3 个 stub cpp

- CMakeLists 按用户给的（GDAL QUIET find_package）
- 3 个 stub：tile_fetcher.cpp、stitch.cpp、clip.cpp，各含 `namespace geoforge::imagery { /* TODO: ... */ }`

### G. 修改 core/CMakeLists.txt

在 `if(NOT GEOFORGE_STANDALONE_ONLY)` 块内 `add_subdirectory(vector)` 之后追加：
```cmake
  add_subdirectory(terrain)
  add_subdirectory(imagery)
```

### H. tin/CMakeLists.txt 检查

已确认 L3-10 包含所有 .cpp，无需改动。

## 不做的事情
- 不创建 tests
- 不修改 vcpkg.json（httplib/GDAL 已存在）
- 不修改根 CMakeLists.txt
- 不做额外的文档

## 执行顺序
所有文件创建和修改可以串行执行（Edit/Write 不冲突），CMakeLists.txt 改动放在最后，因为它们引用的模块路径必须先存在。collapseEdge 头文件声明必须先于实现，但都是同一模块。

**推荐顺序**：
1. Edit half_edge_mesh.h（插 collapseEdge 声明）
2. Edit half_edge_mesh.cpp（追加 collapseEdge 实现）
3. Write core/terrain/CMakeLists.txt
4. Write tile_fetcher.h
5. Write tile_fetcher.cpp
6. Write terrain_sampler.h
7. Write terrain_sampler.cpp
8. Write mesh_to_qmesh.h
9. Write mesh_to_qmesh.cpp
10. Write core/imagery/CMakeLists.txt
11. Write 3 个 imagery stub cpp
12. Edit core/CMakeLists.txt（追加 terrain/imagery add_subdirectory）
