# Phase 2 P0-1 显式投影 + P1-1 mesh_to_qmesh 扩展段 + P1-2 取消检查点 实施计划

## 已确认的现状

| 文件 | 现状 |
|------|------|
| `core/projection/crs_transform.h` | CrsTransform 接口完整：`init(CrsType, centralMeridian)` / `forward(lat,lon, &x, &y)` / `inverse(x,y, &lon,&lat)` / `setSearchPath(path)` |
| `core/projection/crs_type.h` | 5 种 CrsType 枚举 + `crsFromString(name) → optional<CrsType>` |
| `core/terrain/quantized_mesh/include/geoforge/qmesh/geo.h` | `geodeticToEcef` / `ecefToGeodetic` / `quantize` / `dequantize` / `computeBoundingSphere`(Ritter) / `computeHorizonOcclusionPoint` 全部已实现 |
| `core/terrain/mesh_to_qmesh.cpp` | 基础段已实现（顶点量化、三角索引、edge rings、header），**已有** bounding sphere 和 horizon occlusion point 调用（用 geo.h helper）。**缺少** `computeVertexNormals` 和扩展段写入 |
| `core/terrain/include/geoforge/terrain/mesh_to_qmesh.h` | 只有 `meshToQMeshTile` 声明，缺少 `computeVertexNormals` |
| `core/terrain/quantized_mesh/src/codec.cpp` | 基础段 encode/decode 完整，扩展段解码跳过，**缺少**扩展段写入 API |
| `core/terrain/CMakeLists.txt` | SOURCES: tile_fetcher.cpp, terrain_sampler.cpp, mesh_to_qmesh.cpp。PRIVATE link: geoforge_tin, geoforge_qmesh, geoforge_core_util, httplib::httplib。**未 link geoforge_core_projection** |
| `core/projection/CMakeLists.txt` | geoforge_core_projection 是 OBJECT library |
| `core/job/include/geoforge/job/job_context.h` | `cancelled() → bool` + `std::atomic<bool> cancelled_` 已就绪 |
| `core/terrain/tin/include/geoforge/tin/types.h` | `Point{x,y,z,flags}` 结构 |
| `core/terrain/tin/include/geoforge/tin/half_edge_mesh.h` | `Vertex{x,y,z,flags,outgoing}` / `isAliveVertex(v)` / `vertices()` / `aliveFaces()` / `faceVertices(face)` / `faceHalfEdges(face)` |
| `core/terrain/quantized_mesh/include/geoforge/qmesh/types.h` | Tile 结构含 header/u/v/h/indices/west/south/east/northIndices。**无扩展段字段**（扩展段在 codec encode 时追加） |

---

## 变更清单

### 1. 新增：Projector 模块（P0-1）

#### 1.1 新建 `core/terrain/include/geoforge/terrain/projector.h`

```cpp
#pragma once
#include "geoforge/projection/crs_transform.h"
#include "geoforge/projection/crs_type.h"
#include "geoforge/tin/types.h"
#include <cstdint>
#include <string>
#include <vector>

namespace geoforge::terrain {

struct ProjectionContext {
    bool enabled = false;
    CrsType crsType = CrsType::WGS84UTM;
    double centralMeridian = 0.0;
    std::string projDbPath;
    geoforge::CrsTransform transform;

    // 从作业参数初始化：crsName = "" 时根据 region 中心经度自动选 UTM 带
    bool init(const std::string& crsName, double centralMeridianOverride,
              const std::vector<std::vector<double>>& region,
              const std::string& projDbPath);
};

// Points (in/out): 原地把 Point.{x,y} 从 (lon,lat) → (meter_x, meter_y)。z 不变。
// 返回失败数量（超出投影有效范围的点）。
std::uint32_t forwardPoints(ProjectionContext& ctx, std::vector<tin::Point>& pts);

// HalfEdgeMesh 顶点原地把 {x,y} 从 meter → (lon,lat)。只修改 alive vertices。
// 返回失败数量。
std::uint32_t inverseMeshVertices(ProjectionContext& ctx, tin::HalfEdgeMesh& mesh);

} // namespace geoforge::terrain
```

#### 1.2 新建 `core/terrain/projector.cpp`

实现要点：

**init()**:
- 从 region 计算几何中心经度：遍历所有 ring 的所有点，取 (min+max)/2 的经度
- `crsFromString(crsName)` → 如果返回 nullopt，当 crsName 为空时默认 WGS84UTM，否则返回 false
- `centralMeridianOverride != 0.0` 时用 override，否则：
  - UTM 系列：`zone = floor(centerLon / 6.0) + 31`，`centralMeridian = zone * 6.0 - 183.0`
  - CGCS2000/XIAN1980 高斯投影：同样 6° 带（可扩展 3° 带）
- `transform.setSearchPath(projDbPath)` → `transform.init(crsType, centralMeridian)`

**forwardPoints()**:
- 遍历 pts，每个调 `ctx.transform.forward(p.x, p.y, mx, my)`
- 成功：`p.x = mx; p.y = my;`（z 不变）
- 失败：count++，原地 leave 坐标不变
- 返回失败数

**inverseMeshVertices()**:
- 遍历 `mesh.vertices()`，检查 `mesh.isAliveVertex(i)`
- 对 alive 顶点调 `ctx.transform.inverse(v.x, v.y, lon, lat)`
- 成功：`v.x = lon; v.y = lat;`
- 失败：count++
- 返回失败数

#### 1.3 修改 `core/terrain/CMakeLists.txt`

- SOURCES 加 `projector.cpp`
- PRIVATE link 加 `geoforge_core_projection`

---

### 2. 扩展：mesh_to_qmesh（P1-1）

#### 2.1 修改 `core/terrain/include/geoforge/terrain/mesh_to_qmesh.h`

新增声明：
```cpp
#include <array>
// ... namespace 内

// 计算顶点法线：面法线面积加权平均 + 归一化。返回长度 = alive vertex count。
// ECEF 坐标下的法线（与 Cesium ext_vertex_normals 期望匹配）。
std::vector<std::array<double, 3>> computeVertexNormals(const tin::HalfEdgeMesh& mesh);

// 扩展 meshToQMeshTile 签名：增加 includeNormals + cancel 支持
bool meshToQMeshTile(const tin::HalfEdgeMesh& mesh,
                     double minLon, double maxLon,
                     double minLat, double maxLat,
                     qmesh::Tile& outTile,
                     bool includeNormals = true,
                     const std::atomic<bool>* cancel = nullptr,
                     std::string* err = nullptr);
```

#### 2.2 修改 `core/terrain/mesh_to_qmesh.cpp`

**新增 computeVertexNormals()**:
```cpp
std::vector<std::array<double, 3>> computeVertexNormals(const tin::HalfEdgeMesh& mesh) {
    // 1. 建立 alive vertex map（与 meshToQMeshTile 共用逻辑，可抽成匿名 namespace 公共函数）
    // 2. 初始化累加器 accumulated[aliveCount] = {0,0,0}
    // 3. 遍历 alive faces:
    //    a. faceVertices(face) 得到 3 个 oldIdx
    //    b. geodeticToEcef(verts[idx].x, verts[idx].y, verts[idx].z) 得到 ECEF 坐标
    //    c. normal = cross(b - a, c - a)，area = |normal|，normal 单位化
    //    d. 对 3 个顶点的 newIdx 累加：accumulated[newIdx] += area * normal_unit
    // 4. 对每个 alive vertex: 归一化 accumulated → result
    // 5. 返回 result
}
```

**meshToQMeshTile 增加扩展段写入**:

在当前函数末尾（return true 前），当 `includeNormals == true` 时：
```cpp
    // ext_vertex_normals 扩展段
    if (includeNormals) {
        auto normals = computeVertexNormals(mesh);
        // normals.size() 应等于 vertexCount
        // 写入 codec.cpp 需要的扩展段数据——有两种方案：
        // 方案 A：在 qmesh::Tile 结构里加 extensionData 字段
        // 方案 B：mesh_to_qmesh.cpp 直接按 quantized-mesh 格式写扩展段到 bytes
        // 
        // 采用方案 B 更干净——但需要 codec encode 支持追加
        // 或者：在 mesh_to_qmesh 里算好 normals 后写到一个新字段，codec 识别并追加
    }
```

**决策：扩展段写入路径**

查看 codec.cpp encode()——它写基础段，不接受扩展段。最干净的改法：
- **在 `qmesh::Tile` 加可选扩展数据字段**（`std::vector<std::vector<std::uint8_t>> extensions`）
- **在 `qmesh::codec.h` 新增扩展段写入 API**，或在 encode 里追加

但这样改会影响 qmesh 模块。让我考虑一个更局部的方案：

**最终方案**：
1. `qmesh::Tile` 增加字段 `std::vector<std::vector<std::uint8_t>> extensions`（每个扩展段 = u8 id + u32 len + data）
2. `qmesh::codec.cpp encode()` 在基础段写完后，遍历 extensions 追加写
3. `mesh_to_qmesh.cpp` 计算 normals，编码为 Cesium 格式（segmentId=1, vertexCount*3 字节 u8），push 到 `outTile.extensions`

**法线编码细节**：
```cpp
// Cesium ext_vertex_normals 格式：
//   u8  extensionId = 1
//   u32 length = vertexCount * 3
//   每个顶点 3 字节: u8 nx, u8 ny, u8 nz
//   原始法线 ∈ [-1, 1] → 量化到 [0, 255]: uint8((clamp(n, -1, 1) + 1.0) * 0.5 * 255.0)
```

#### 2.3 修改 `core/terrain/quantized_mesh/include/geoforge/qmesh/types.h`

Tile 结构增加：
```cpp
struct Extension {
    std::uint8_t id;
    std::vector<std::uint8_t> data;  // 不含 id 和 length（id + length 由 codec 写）
};

struct Tile {
    Header header;
    std::vector<std::uint16_t> u;
    std::vector<std::uint16_t> v;
    std::vector<std::uint16_t> h;
    std::vector<std::uint32_t> indices;
    std::vector<std::uint32_t> westIndices;
    std::vector<std::uint32_t> southIndices;
    std::vector<std::uint32_t> eastIndices;
    std::vector<std::uint32_t> northIndices;
    std::vector<Extension> extensions;  // 新增
};
```

#### 2.4 修改 `core/terrain/quantized_mesh/src/codec.cpp`

encode() 末尾追加：
```cpp
    for (const auto& ext : tile.extensions) {
        w.u8(ext.id);
        w.u32(static_cast<std::uint32_t>(ext.data.size()));
        for (auto b : ext.data) w.u8(b);
    }
    return true;
```

decode() 不变——已经跳过扩展段。

---

### 3. 取消检查点（P1-2）

在 mesh_to_qmesh 的长循环中加 cancel 检查：

- `buildVertexMap` 遍历：每 1000 个检查一次
- 顶点量化循环：每 1000 个检查
- 三角索引构建：每 1000 个检查
- ECEF 坐标收集：每 1000 个检查
- computeVertexNormals 面循环：每 1000 个检查

所有检查用 `if (cancel && *cancel) { if (err) *err = "cancelled"; return false; }`

init() 里不设 cancel（cancel 只在 meshToQMeshTile 的循环里检查）。

Projector 的 forwardPoints/inverseMeshVertices 是简单的逐点遍历，点数通常 < 100K，暂时不加 cancel（如果 pipeline 层需要可后续扩展）。

---

### 4. CMakeLists.txt 汇总变更

**`core/terrain/CMakeLists.txt`**：
```cmake
add_library(geoforge_terrain STATIC
  tile_fetcher.cpp
  terrain_sampler.cpp
  mesh_to_qmesh.cpp
  projector.cpp)     # 新增

target_link_libraries(geoforge_terrain
  PRIVATE
    geoforge_tin
    geoforge_qmesh
    geoforge_core_util
    geoforge_core_projection    # 新增（OBJECT library 自动转成 STATIC 的对象文件）
    httplib::httplib)
```

---

## 验证步骤

```powershell
cd D:\Code\GeoForge
cmake -S . -B build -G "Visual Studio 17 2022" -A x64 -DCMAKE_BUILD_TYPE=Release
cmake --build build --target geoforge_terrain --config Release
```

预期：build 通过无错误无警告。

---

## 不涉及的模块

- geoforge_tin（HalfEdgeMesh 只读，不修改）
- geoforge_core_projection（CrsTransform 接口不变）
- CdtOptions / triangulateConstrained（P1-2 取消不在本次修改）
- ExportMesh pipeline（后续串联调用 projector + mesh_to_qmesh）
