# 三维地形构网引擎（geoforge_tin / geoforge_qmesh）

> 纯 C++17 实现的 TIN 构网引擎，替换 Windows-only 的 `EiTinMesher8.dll`。本文描述实现细节；使用方式见 README §5。

## 1. 半边拓扑（half-edge）

地形 TIN 是平面域上的 2-manifold（2.5D：平面拓扑 + 高程属性）。`HalfEdgeMesh` 用索引数组（arena）存储，32 位索引，无指针跳转，便于序列化与复制。

### 不变式

每次拓扑操作后校验：

- `twin(twin(e)) == e`，`next(prev(e)) == e == prev(next(e))`；
- 绕面环与绕点环均为闭合环，边界点仅有一个边界半边；
- 欧拉特征：闭合网格 `V - E + F = 2`；带单外边界的开网格 `V - E + F = 1`；每增加一个孔洞再 `-1`（见 `TopologyStats::eulerCharacteristic`）；
- 约束边（`edge_flags::kConstrained`）禁止翻转，边界半边禁止收缩。

### 核心操作

| 操作 | 用途 |
| --- | --- |
| `insertVertex` | 增量插入，把所在面一分为三 |
| `flipEdge` | Lawson 合法化；仅对凸四边形且非约束边生效 |
| `splitEdge` | 约束边加密、断裂线插入 |
| `collapseEdge` | 网格简化（含链接条件检查与缝合修复） |
| `traceBoundary` | 提取区域外轮廓与孔洞环 |

## 2. 精确谓词与数值策略

- 自适应精确谓词 `orient2d` / `incircle`：先用浮点近似，误差界不可判定时升级为精确展开算术；
- 坐标归一化：`TriangulateOptions::normalizeCoordinates`（默认开）把点集平移到包围盒中心再构网，输出时平回，抑制大坐标相减的精度损失；
- 近重合点按 `minSpacingMeters`（默认 1mm）snap 合并，`CdtResult::vertexMap` 记录输入点到网格顶点的映射（被合并点指向保留点，被裁掉点为 `kInvalidIndex`）；
- 共圆 / 共线歧义由符号扰动消除，保证同一输入在同一版本下拓扑完全一致（确定性）。

## 3. CDT 流程（`triangulateConstrained`）

输入 `CdtInput`：点集 + `breaklines`（断裂线折线）+ `holes`（闭合孔洞环）+ `outerLoop`（外边界，空则保留凸包）。

```
校验输入（自交 / 零长段 / 索引越界）
  → snap 合并近重合点
  → 超级三角形初始三角化
  → 增量插入（Bowyer-Watson 空腔重连 + Lawson 翻转）
  → 约束恢复：断裂线 / 孔洞环 / 外环逐段恢复（剔除冲突边 + 空腔重三角化，非翻转行走），恢复后的边打 kConstrained 标记
  → 裁剪：clipOutsideOuterLoop 时裁掉外环域外三角形；孔洞环内部三角形挖除保持空腔
  → 可选质量优化（enableQualityOptimize）：迭代边翻转 + 边分裂，受 minAngleDeg / maxEdgeMeters / maxOptimizePasses / maxSplitPoints 约束
  → 统计：TopologyStats / QualityStats / ConstraintReport / OptimizeReport + warnings
```

- 约束恢复失败的段计入 `ConstraintReport::failedSegmentCount`；`stopOnFirstFailure=true` 时立即返回空网格；
- 退化 / 重复的约束段（snap 后零长）计入 `skippedSegmentCount`，不算错误；
- `cancelFlag` 在各阶段检查，取消时提前退出。

## 4. LOD 简化（`simplifyMesh`）

- 按高程误差预算 `maxErrorMeters` 塌缩内部短边（最短优先）；
- 保护边界顶点与约束边端点；`minEdgeMeters` 跳过过短边避免无效塌缩；
- 确定性排序：边长 → 较小端点索引 → 半边索引；
- 每次塌缩做链接条件检查，塌缩后缝合修复并做拓扑校验；
- 结果在 `SimplifyReport`（attempted / collapsed / rejected / 实际最大误差 / cancelled）。

## 5. quantized-mesh 编解码（geoforge_qmesh）

`geoforge_qmesh` 是纯格式层（无投影 / 基准变换），布局遵循 Cesium quantized-mesh-1.0：

- 88 字节头：瓦片中心 ECEF、最小 / 最大高程、包围球（ECEF）、地平线遮挡点；
- 顶点：`u / v / h` 量化到 `0..32767`（15bit），zigzag + delta 变长编码；
- 三角形索引（高位 watermark 编码）+ 西 / 南 / 东 / 北四边边界索引；
- 扩展段：`u8 extensionId + u32 length + payload`。

`encode` 前置校验：`u/v/h` 等长、索引数为 3 的倍数、三角形与边界索引均 `< vertexCount`。

## 6. mesh → quantized-mesh（geoforge_terrain）

`meshToQMeshTile` 把 `HalfEdgeMesh`（顶点为 lon/lat/h）转为 `qmesh::Tile`：

1. 以 `minLon..maxLon / minLat..maxLat` 为量化域，高程范围取自网格极值；
2. `computeVertexNormals`：面积加权面法线累加得顶点法线；
3. 写出两条扩展：
   - `extensionId = 1`：Cesium 顶点法线扩展（实现为每存活顶点 3 字节，见 `mesh_to_qmesh.cpp`）；
   - `extensionId = 0x47`：GeoForge 自定义经纬度边界扩展，32 字节小端 `f64 minLon, maxLon, minLat, maxLat`，供 `CutMesh` 反量化输入瓦片；缺失或长度不符时 `CutMesh` 返回 `Data` 错误；
4. 四边边界索引由边界顶点投影到量化网格得到；
5. 支持 `cancel` 检查点，取消时返回 `false` 且 `err = "cancelled"`。

## 7. 性能基准

`tests/benchmark/bench_cdt.cpp`：100×100 = 1 万点合成网格（内部点 ±0.3m 确定性抖动，边界点精确落在外环）+ 外环约束，测量 `triangulateConstrained` 耗时与进程峰值内存（Windows `GetProcessMemoryInfo`）。测试目标 `bench.cdt`，标签 `LABELS=benchmark`，300 秒上限仅用于防止 CI 挂死，不作为性能回归门槛。

实测（2026-11-06，Release）：1 万点 + 396 边界点 → 19,602 面，耗时约 130 s，峰值内存 23 MB。当前瓶颈在增量插入的点定位（无空间索引，超线性增长：4 万点 > 8 分钟、25 万点 > 10 分钟），更大规模的基准待引入点定位索引后再恢复。
