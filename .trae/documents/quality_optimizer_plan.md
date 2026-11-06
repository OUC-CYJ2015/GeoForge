# GeoForge Phase 2 — P0-3 写入型质量优化器 + P1-3 collapseEdge 修复 + 编译验证

## 背景理解

已读取的关键文件：

- `core/terrain/tin/include/geoforge/tin/types.h` — Point, CdtOptions, QualityStats, Polyline, edge_flags::kConstrained
- `core/terrain/tin/include/geoforge/tin/half_edge_mesh.h` — flipEdge, splitEdge, faceHalfEdges, faceVertices, aliveFaces, validate, isConstrained, isAliveHalfEdge/Vertex/Face
- `core/terrain/tin/src/quality.cpp` — computeQualityStats（保留不动，复用其余弦定理求角逻辑）
- `core/terrain/tin/src/segment_recovery.cpp:166-205` — legalize() 的 Lawson 结构（orient2d 凸性 + incircle 外接圆）
- `core/terrain/tin/include/geoforge/tin/predicates.h` — orient2d, incircle 签名
- `core/terrain/tin/src/half_edge_mesh.cpp:919-995` — collapseEdge 当前实现
- `core/terrain/tin/CMakeLists.txt` — 当前 SOURCES 列表

## 实施步骤

### 步骤 1：扩展 CdtOptions（types.h L71-76）

在 `stopOnFirstFailure` 字段之后插入 5 个新字段：

```cpp
    bool enableQualityOptimize = false;
    double minAngleDeg = 15.0;
    double maxEdgeMeters = 0.0;  // 0 = 不限制边长
    std::uint32_t maxOptimizePasses = 10;
    std::uint32_t maxSplitPoints = 100000;
```

### 步骤 2：创建 quality_optimize.h

路径：`core/terrain/tin/include/geoforge/tin/quality_optimize.h`

内容：OptimizeReport 结构体 + optimizeMesh 函数声明。

### 步骤 3：创建 quality_optimize.cpp

路径：`core/terrain/tin/src/quality_optimize.cpp`

依赖头：`geoforge/tin/half_edge_mesh.h`, `geoforge/tin/types.h`, `geoforge/tin/predicates.h`, `geoforge/tin/delaunay.h`（复用 computeQualityStats）。

核心结构：
- **辅助函数** `faceMinAngle(mesh, face)` — 复用 quality.cpp 的余弦定理逻辑
- **辅助函数** `flipWouldImprove(mesh, h, minAngleDeg, worstAngleAfter)` — 检查：
  1. orient2d 翻转后四边形是凸的
  2. incircle Lawson criterion（对面点不在新外接圆内）
  3. Chew 准则：翻转后两个新面最小角 ≥ 翻转前原面最小角
- **主函数** `optimizeMesh`：
  - Pass 1（flip）：遍历 alive face 的非约束边，逐面最多翻一次
  - Pass 2（split）：收集仍违反 minAngleDeg 或 maxEdgeMeters 的非约束边，在中点 splitEdge，计数保护
  - 每 pass 后 mesh.validate(&err)，失败则记录 warning
  - 迭代上限：maxOptimizePasses；某轮零改进则 break
  - 返回 computeQualityStats(mesh)

### 步骤 4：修复 collapseEdge 悬空 outgoing 引用（half_edge_mesh.cpp L993-995 之间）

在 `relinkBoundary()` 调用之前（或之后都可以，但 relinkBoundary 本身不处理 vertex.outgoing），遍历所有 alive vertices，修正指向已墓碑化半边或 origin 不再是自身的 outgoing 引用。

插入位置：L993 `relinkBoundary();` 之前或 L994 `return v;` 之前。

### 步骤 5：更新 CMakeLists.txt

在 SOURCES 列表（L3-10）的 `src/segment_recovery.cpp` 之后添加 `src/quality_optimize.cpp`。

### 步骤 6：编译验证

cmake configure + build geoforge_tin，确保零 warning/error。

## 关键设计决策

1. **flipWouldImprove 的几何判定顺序**：先快速 reject orient2d 非凸 → incircle 不满足 → 最后余弦定理精确比较角度，性能优先。
2. **splitEdge 在中点**：t=0.5 简单稳定，不需要自适应参数。
3. **拓扑失败不回滚**（保持当前设计）：optimizeMesh 是 CDT 管线的后处理，如果 validate 失败就打 warning 并继续，因为回滚实现复杂且罕见。
4. **边分裂顺序**：用 vector 收集后顺序处理，splitEdge 会改变索引，所以收集后逐个 split 是安全的（每个 split 返回新 vertex，后续分裂不受影响）。

## 文件变更清单

| 文件 | 操作 | 行数估计 |
|------|------|---------|
| `core/terrain/tin/include/geoforge/tin/types.h` | 编辑 | +6 |
| `core/terrain/tin/include/geoforge/tin/quality_optimize.h` | 新建 | ~20 |
| `core/terrain/tin/src/quality_optimize.cpp` | 新建 | ~200 |
| `core/terrain/tin/src/half_edge_mesh.cpp` | 编辑 | +20 |
| `core/terrain/tin/CMakeLists.txt` | 编辑 | +1 |

## 风险

- splitEdge 返回后，后续要 split 的边可能已经被墓碑化或分裂后的半边不再是原来的 edge 对 — 需要用 isAliveHalfEdge 过滤
- flipEdge 有失败返回值，optimizeMesh 中每个 flip 必须检查返回
- collapseEdge 修复可能遍历所有 vertices 产生 O(V·H) 最坏情况，但这是罕见路径
