# Phase 2 地形模块深化计划（P0+P1 实施）

## 0. 概要与动机

Phase 2 骨架已交付（core/job + pipeline + terrain + cli），构建通过，8 个单测全绿。但 Research 审查暴露 **3 个 P0 级硬伤** + **3 个 P1 级缺口**：

| # | 优先级 | 缺口 | 维度 |
|---|--------|------|------|
| 1 | P0 | 构网前没有显式投影（CDT 直接吃经纬度 → 全国尺度几何畸变） | 高精度 |
| 2 | P0 | 瓦片下载/解码/采样全串行 | 性能 |
| 3 | P0 | 质量优化只有只读统计，写入型迭代完全缺失 | 鲁棒性 |
| 4 | P1 | mesh_to_qmesh 缺扩展段（法线/水面掩码） | 高精度 |
| 5 | P1 | 取消只在下载层，构网/编码长循环无检查点 | 鲁棒性 |
| 6 | P1 | collapseEdge 悬空引用修复 + 单测 | 鲁棒性 |

本计划一次性补全上述 P0 + P1 项。Delaunay 并行化（P2）和裁剪边界精确化（P3）延后，见 §8。

---

## 1. P0-1：构网前显式投影（高精度硬伤）

### 现状
- `CrsTransform`（[core/projection/crs_transform.h](file:///d:/Code/GeoForge/core/projection/crs_transform.h)）接口完整：`forward(lon, lat) → (x, y)`（米）、`inverse(x, y) → (lon, lat)`、`init(CrsType, centralMeridian)`、`setSearchPath(proj.db)`
- `CrsType`（5 种：WGS84UTM/CGCS2000/BEIJING1954/XIAN1980/VN2000）已就绪
- 目前 **构网管线没有调用 CrsTransform**：`triangulateConstrained()` 直接接收 `Point{x=lon, y=lat}`

### 修复方案

**1.1 投影上下文结构**（新增到 `geoforge::terrain`）

```cpp
// d:\Code\GeoForge\core\terrain\include\geoforge\terrain\projector.h
struct ProjectionContext {
    bool enabled = false;            // true 表示已初始化投影
    CrsType crsType = CrsType::WGS84UTM;
    double centralMeridian = 0.0;
    double regionCenterLon = 0.0;
    std::string projDbPath;          // 空则 PROJ 自找
    geoforge::CrsTransform transform;
    // 初始化：从 NormalizedJob 提取 crs/centralMeridian，推导 regionCenterLon
    bool init(const std::string& crsName, double centralMeridianOverride,
              const std::vector<std::vector<double>>& region,
              const std::string& projDbPath);
};
```

init 逻辑：
- `crsFromString(crsName)` → CrsType；空字符串时根据 region 中心经度选 WGS84UTM 带号或 CGCS2000 6°/3° 带
- `centralMeridianOverride == 0.0` → 从 region 几何中心推导
- `transform.setSearchPath(projDbPath)` → `transform.init(crsType, centralMeridian)`

**1.2 CDT 管线串联投影**（修改 `triangulateConstrained()` 调用侧，不改 tin 核心）

在 ExportMesh 管线中：
```
经纬度 Points → [投影] → 米坐标 Points → triangulateConstrained() → HalfEdgeMesh{米}
→ [逆投影] → HalfEdgeMesh{经纬度} → mesh_to_qmesh → qmesh::Tile
```

投影函数：

```cpp
// projector.h
void forwardPoints(ProjectionContext& ctx, std::vector<tin::Point>& pts);
void inverseMeshVertices(ProjectionContext& ctx, tin::HalfEdgeMesh& mesh);
// Polyline 索引同步（breaklines/holes 引用 forward 后的 pts）
```

`forwardPoints`：遍历 Point，每个调 `ctx.transform.forward(p.x, p.y, x, y)` → 写回 p.x=x, p.y=y（z 不变）。失败（点超出投影有效范围）时返回 false + 收集 warnings。

`inverseMeshVertices`：遍历 alive vertices，每个调 `ctx.transform.inverse(v.x, v.y, lon, lat)` → 写回。

**1.3 CdtOptions 扩展**（让 tin 知道投影后的吸附单位是米）

```cpp
// tin/types.h — TriangulateOptions 新增
struct TriangulateOptions {
    double minSpacingMeters = 1e-3;  // 投影后 1mm 吸附
    bool normalizeCoordinates = true;
    // 新增：坐标单位提示（用于日志/诊断）
    enum class CoordUnit { Degrees, Meters };
    CoordUnit inputUnit = CoordUnit::Degrees; // ExportMesh 管线设为 Meters
};
```

### 验证
- 单元测试：构造一个矩形 region（116.0°E–116.001°E, 39.0°N–39.001°N）→ WGS84UTM Zone 50N → forward + inverse 往返误差 < 1e-9 度
- 集成测试：同一份 Region + DEM，用投影 vs 不用投影，边长差 > 10%（投影前度的差不是米）
- triangulateConstrained 接收米坐标时，minAngleDeg/maxEdgeMeters 统计结果有物理意义

---

## 2. P0-2：瓦片流水线并行化

### 现状
- `ITileFetcher`（[tile_fetcher.h](file:///d:/Code/GeoForge/core/terrain/include/geoforge/terrain/tile_fetcher.h)）单 tile `fetch(level, x, y)` 串行
- `terrain_sampler::sampleTileVertices` 单 tile 遍历
- 无 ThreadPool（core/ 下没有现成实现）

### 修复方案

**2.1 轻量 ThreadPool**（新建 `core/util/thread_pool.h`）

不引入外部依赖，std::thread + std::mutex + std::condition_variable + task queue。接口：

```cpp
class ThreadPool {
public:
    explicit ThreadPool(std::size_t numThreads = std::thread::hardware_concurrency());
    ~ThreadPool();
    // 提交任务，返回 std::future<T>
    template<typename F, typename... Args>
    auto submit(F&& f, Args&&... args) -> std::future<decltype(f(args...))>;
    // 等待所有已提交任务完成
    void waitAll();
    // 取消（原子标志 + 正在执行的任务检查）
    void requestStop();
    bool stopped() const;
private: ... };
```

target：编入 `geoforge_core_util`（STATIC，PRIVATE link 无外部依赖）。

**2.2 ITileFetcher 批量接口**

```cpp
// 新增到 ITileFetcher
struct TileTask { std::uint32_t level, x, y; };
struct TileResult { TileTask task; std::vector<std::uint8_t> data; bool ok; std::string err; };

virtual std::vector<TileResult> fetchBatch(
    const std::vector<TileTask>& tiles,
    ThreadPool& pool,
    const std::atomic<bool>* cancel = nullptr);
```

实现：`ThreadPool::submit` 每个 TileTask 独立 fetch。等所有 future ready 后按 TileTask 原始顺序排序返回（解序方便后续组装）。

**2.3 采样并行化**

`sampleTileVertices` 本身已经"单 tile 纯遍历"，改成：

```cpp
std::vector<tin::Point> sampleTilesParallel(
    const std::vector<qmesh::Tile>& tiles,
    const std::vector<TileBounds>& bounds,
    const SampleOptions& opts,
    ThreadPool& pool);
```

按 tile 分块并行；每块返回 `vector<Point>`；主线程 `std::merge` 或直接 `std::copy` 拼起来（tiles 之间无依赖，顺序无所谓）。

### 验证
- 单测：给定 64 个 fake Tile → 串行 vs 并行输出点数一致 + 坐标逐点 match
- 性能对比：用 Cesium CWT level 12 的 64 tile，记录 wall time 提升
- 取消：并行下载中 cancel → 正在执行的 fetch 尽快返回，已完成的 tile 不丢失

---

## 3. P0-3：写入型质量优化器

### 现状
- `computeQualityStats`（只读余弦定理统计）在 [quality.cpp](file:///d:/Code/GeoForge/core/terrain/tin/src/quality.cpp)
- HalfEdgeMesh 已有 `flipEdge`、`splitEdge`、`findHalfEdge`、`faceHalfEdges`
- segment_recovery 的 `legalize()` 已实现**局部** Lawson 合法化（可参考其结构）

### 修复方案

**3.1 CdtOptions 扩展质量参数**

```cpp
// tin/types.h — CdtOptions 新增（Phase 2 计划已规划）
struct CdtOptions : TriangulateOptions {
    bool clipOutsideOuterLoop = true;
    bool stopOnFirstFailure = false;
    
    // 新增：质量优化
    bool enableQualityOptimize = false;     // 默认关闭（CDT 管线显式开启）
    double minAngleDeg = 15.0;              // 目标最小角
    double maxEdgeMeters = 0.0;             // 0=不限制
    std::uint32_t maxOptimizePasses = 10;   // 迭代上限
    std::uint32_t maxSplitPoints = 100000; // split 防护
};
```

**3.2 optimizeMesh 实现**（新建 `quality_optimize.cpp`）

算法（Lawson + Chew 混合策略）：

```
optimizeMesh(mesh, options):
    for pass in [0..maxOptimizePasses):
        changed = false
        // Pass 1: flip 小角对边（Lawson 合法化 + Chew 非约束边翻转）
        for each alive face f:
            for each non-constrained edge h of f:
                if flipWouldImproveAngle(h, minAngleDeg):
                    flipEdge(h); changed = true; break  // 每面最多翻一次
        if not changed: break
        
        // Pass 2: splitEdge 仍然不够的边（插入中点）
        splitQueue = collectBadEdges(mesh, minAngleDeg, maxEdgeMeters)
        newSplits = 0
        for h in splitQueue:
            if newSplits >= maxSplitPoints: break
            splitEdge(h, 0.5); newSplits++
        
        // 边界环重连、约束标志保留
        relinkBoundary()
    
    // 最终统计
    return computeQualityStats(mesh)
```

`flipWouldImproveAngle` 判定：
- 翻转对面后，两个新面的最小角 **都** ≥ 当前面的最小角（Lawson criterion）
- 翻转后**不能**产生新的约束边跨越（segment_recovery 的约束保持）
- 用 orient2d 检查翻转目标四边形是凸的（非凸四边形不能 flip）

失败不静默降级：每轮结束对比 qualityStats，最后一轮仍有小角时写 warnings。

### 验证
- 单测：构造一个故意病态的 mesh（钝角三角形 + 极小锐角三角形，角度分布已知）→ optimizeMesh → minAngleDeg 显著提升
- 单测：optimize 前后 mesh.validate() 通过
- 单测：约束边不被 flip，`edge_flags::kConstrained` 保持
- 集成：ExportMesh 管线 enableQualityOptimize → result.quality.minAngleDeg 达到目标

---

## 4. P1-1：mesh_to_qmesh 扩展段编码

### 现状
- `quantized_mesh/codec.cpp` 基础段编码（头 + u/v/h + zigzag + indices + edge indices）已实现
- qmesh::geo.h 有 `quantize/dequantize/geodeticToEcef/horizonOcclusionPoint`
- mesh_to_qmesh 当前用简化 min/max 量化 + 简单 edge rings + 没有扩展段

### 修复方案

**4.1 computeVertexNormals**（mesh_to_qmesh 模块已有函数声明）

```
对每个 alive face f:
    取三个顶点 v0,v1,v2 的 ECEF 坐标
    normal = cross(v1 - v0, v2 - v0)
    area = |normal|
    normal /= area  (单位化)
    把 area*normal 累加到三个顶点的 normal（面积加权）
最后每个顶点 normal /= |accumulated|（归一化）
→ 返回 {nx,ny,nz} 数组，长度 = alive vertex count
```

注意：法线方向是**面法线**（垂直于三角形），与顶点在 ECEF 表面的局部法线（沿椭球径向）有差别。Cesium quantized-mesh-1.0 的 ext_vertex_normals 期望的是 **面法线在顶点插值后的结果**。Phase 2 先实现"直接面积加权面法线"，够光照使用。

**4.2 ext_vertex_normals 编码**（扩展段 ID = 1）

```
扩展段写入:
    segmentId = 1 (u16)
    segmentLength = vertexCount * 3 (u32，每个顶点 3 字节)
    for each vertex:
        // ECEF normal 在 -1..+1，量化到 0..255 u8
        u8 nx_q = uint8_t((nx + 1.0) * 0.5 * 255.0)
        u8 ny_q = uint8_t((ny + 1.0) * 0.5 * 255.0)  
        u8 nz_q = uint8_t((nz + 1.0) * 0.5 * 255.0)
        write(nx_q, ny_q, nz_q)
```

扩展段拼接到基础段之后，codec encode 时检测 options.includeNormals 就追加写。

**4.3 bounding sphere + horizon occlusion 修复**

当前 mesh_to_qmesh 的简化版 → 用 geo.h 的完整 helper 重写：

```
center = vertexCount 加权平均 ECEF（或第一个顶点作为初始中心）
R = Ritter: 取距 center 最远的顶点为直径端点 A-B
    再遍历所有顶点 → 用 A-B 为直径建球
    如果有顶点在球外，扩球
horizonPoint = computeHorizonOcclusionPoint(...) (geo.h 已有)
```

### 验证
- 单测：已知 3D box 顶点 → bounding sphere 包含所有点
- 单测：法线编码 → decode（round trip）→ 误差 < 1/255
- CesiumJS 实际加载：mesh 有光照

---

## 5. P1-2：取消检查点

### 方案
在以下长循环中加 `if (cancelFlag && *cancelFlag) return kCancelled;`：

| 位置 | 修改方式 |
|------|---------|
| `triangulateConstrained()` 约束恢复循环 | `for each segment` 前检查 |
| `optimizeMesh()` 迭代 | 每 pass 检查 |
| `mesh_to_qmesh()` 遍历 alive vertices | 每 1000 个检查 |
| `ThreadPool` 任务执行前 | 每个 submit 的函数开头检查 |

JobContext 持有 `std::atomic<bool>`，传到各阶段。

### 验证
- 手动构造大 region（1M+ 点）+ Ctrl+C → 退出码 4，events.jsonl 完整，工作区清理

---

## 6. P1-3：collapseEdge 修复

### 现状（Research 审查指出）
- 保守版：只处理 origin==a/b 的半边重路由 → 但**其他邻居顶点的 outgoing 引用可能指向被修改的半边**
- 没有专门单测

### 修复
```
在 collapseEdge 重路由循环后，追加:
    for each alive vertex v:
        if v.outgoing is valid but points to a half-edge whose origin was just changed to v (or a/killed):
            find new outgoing (任何以 v 为 origin 的活着半边)
            v.outgoing = new index or kInvalidIndex
```

### 单测
新建 `tests/unit/test_collapse.cpp`：
- 构造简单四边形（4顶点2面）→ collapse 一个对角线 → mesh.validate() 通过 + 欧拉不变
- 构造带约束边的 mesh → collapse 非约束边 → 约束边保持
- 构造带边界顶点的 mesh → collapseEdge 跳过（返回 kInvalidIndex）

---

## 7. 新增/修改文件清单

### 新增

| 路径 | 类型 | 说明 |
|------|------|------|
| `core/util/thread_pool.h` + `.cpp` | 新增 | 轻量线程池（std::thread 实现） |
| `core/terrain/include/geoforge/terrain/projector.h` | 新增 | ProjectionContext + forwardPoints + inverseMeshVertices |
| `core/terrain/projector.cpp` | 新增 | 投影逻辑实现 |
| `core/terrain/quality_optimize.h` | 新增 | optimizeMesh 声明 |
| `core/terrain/quality_optimize.cpp` | 新增 | 写入型质量优化实现 |
| `tests/unit/test_collapse.cpp` | 新增 | collapseEdge 专门单测 |

### 修改

| 路径 | 变更 |
|------|------|
| `tin/include/geoforge/tin/types.h` | TriangulateOptions::CoordUnit 枚举 + CdtOptions 质量参数 |
| `tin/quality.cpp` | 可能拆成只读 computeQualityStats（保留）+ 写入 optimizeMesh（新文件） |
| `tin/half_edge_mesh.cpp` | collapseEdge 修复（邻居 outgoing 修正） |
| `quantized_mesh/codec.cpp` | encode 增加 ext_vertex_normals 扩展段写选项 |
| `terrain/mesh_to_qmesh.cpp` | computeVertexNormals + bounding sphere + horizon occlusion + 扩展段 |
| `terrain/tile_fetcher.h/.cpp` | ITileFetcher.fetchBatch 批量接口实现（用 ThreadPool） |
| `terrain/terrain_sampler.h/.cpp` | sampleTilesParallel 并行版本 |
| `core/CMakeLists.txt` | 新增 projector.cpp / quality_optimize.cpp 到 geoforge_terrain |
| `core/util/CMakeLists.txt`（若存在） | 新增 thread_pool.cpp 到 geoforge_core_util |

### target 依赖变化
- `geoforge_core_util`：PRIVATE thread_pool（无外部依赖）
- `geoforge_terrain`：PRIVATE 新增 geoforge_core_projection（已有 link 关系）+ ThreadPool（内部实现）
- STANDALONE_ONLY 模式：不影响（projection/tin/qmesh 不依赖 ThreadPool）

---

## 8. 明确延后（P2/P3，本计划不做）

| 项 | 延后理由 |
|----|---------|
| Delaunay 并行化 | Bowyer-Watson 增量法天生串行。先跑 benchmark 确认 100 万点 ≤ 5s 是否可达，再决定是否上分治 Delaunay（复杂度高） |
| 裁剪边界精确化 | Phase 2 用 centroid 简化（可接受）。精确裁剪需要 splitEdge + 边界多边形裁剪（Clipper2），放 P3 |
| 全局取消检查点（所有 Pipeline） | P1-2 已覆盖构网 + 编码 + 下载层；服务化 API 层的完整取消走 Phase 3 |
| qmesh ext_water_mask / ext_metadata | Phase 2 只做 ext_vertex_normals（光照必需）；水面掩码等 DNM 管线接入时再补 |
| collapseEdge 通用化（非流形 / 带约束 / 边界顶点） | 保守版够 LOD baseline 使用，通用化放 P3 |

---

## 9. 验证计划

| 验证项 | 方法 | 通过标准 |
|--------|------|---------|
| 投影往返 | UTM Zone 50N forward + inverse | 误差 < 1e-9 度 |
| 投影后构网边长有意义 | 同 region 度 vs 米，边长差 > 10% | 数值正确 |
| 瓦片下载并行 vs 串行 | 64 tile，wall time | 并行加速 ≥ 3x（典型网络吞吐） |
| 质量优化效果 | 已知病态 mesh，minAngleDeg 目标 15° | optimize 后 minAngleDeg ≥ 目标（或接近） |
| 约束保留 | optimize 后 constrained edges 不变 | setConstrained 标记保持，边仍存在 |
| collapseEdge 拓扑不变 | 欧拉恒等式 + validate() | 通过 |
| 法线 round-trip | 量化 encode → decode → 误差 < 1/255 | |
| CESIUM 加载 | mesh 有光照 | 可视化确认 |
| STANDALONE_ONLY 兼容 | `cmake -DGEOFORGE_STANDALONE_ONLY=ON` | tin/qmesh + 单元测试不受影响 |
| 取消功能 | Ctrl+C 大作业 | exit code 4；events.jsonl 完整 |

---

## 10. 风险与处理

| 风险 | 处理 |
|------|------|
| PROJ forward 抛异常 / 投影失败 | 失败的点记录到 warnings，降级到局部平面（region 中心为原点，deg→meter 用 cos(lat) 近似），不崩溃 |
| ThreadPool 析构等待卡住 | requestStop() + waitAll() + 强制 detach 兜底 |
| optimizeMesh 迭代发散（flip-split-flip 无限循环） | maxOptimizePasses + maxSplitPoints 硬上限；达到上限后停止并告警 |
| collapseEdge 修复漏边 | 写完后立即 mesh.validate()；验证失败 → 返回 kInvalidIndex 并 warning，不提交 |
| 并行下载 TLS 证书失败 | 降级为串行 fetch；重试 2 次后再失败 → 该 tile 标记 failed |
