# Plan: GeoForge Phase 2 — optimizeMesh 接入 CDT 管线 + 取消检查点

## 背景 / 差异修正

阅读代码后发现任务描述与实际 API 有细微差异，需要按真实签名调整集成：

- `optimizeMesh` 实际签名在 `quality_optimize.h`：
  ```cpp
  OptimizeReport optimizeMesh(HalfEdgeMesh& mesh, double targetAngleDeg,
                             double maxEdgeMeters, std::uint32_t maxPasses,
                             std::uint32_t maxSplitPoints,
                             std::vector<std::string>& warnings);
  ```
  返回 `OptimizeReport`（内含 `QualityStats finalQuality`），不接受 `CdtOptions*`。
- `CdtResult` 定义在 `cdt.h`（不是 `types.h`）；但 `OptimizeReport` 定义在 `quality_optimize.h`，而 `cdt.h` 目前没 include 它，所以需要在 `cdt.h` 里 include `quality_optimize.h`（或在 `types.h` 里加也行，但更靠近使用方更干净——本计划按“直接在 cdt.h include”）。
- 任务提到在 `types.h` 给 `CdtOptions` 加 `cancelFlag` 字段，这部分仍然正确。

## 修改清单

### A. `core/terrain/tin/include/geoforge/tin/types.h`
1. 新增 `#include <atomic>`
2. 在 `CdtOptions` 结构末尾加字段：
   ```cpp
   const std::atomic<bool>* cancelFlag = nullptr;
   ```

### B. `core/terrain/tin/include/geoforge/tin/cdt.h`
1. 新增 `#include "geoforge/tin/quality_optimize.h"`（让 `CdtResult` 能持有 `OptimizeReport`）
2. 在 `CdtResult` 结构体末尾加字段：
   ```cpp
   OptimizeReport optimizeReport;
   ```

### C. `core/terrain/tin/src/cdt.cpp`
1. 顶部 include 区加：
   ```cpp
   #include "geoforge/tin/quality_optimize.h"
   ```
   （虽然 cdt.h 已经间接引入，但 cdt.cpp 里实际调用 optimizeMesh，显式 include 更稳）
2. 在约束恢复循环（`for (const Segment& s : segments)`，约 L238）的**每次迭代开始**插入取消检查点：
   ```cpp
   if (options.cancelFlag && options.cancelFlag->load()) {
       result.warnings.emplace_back("作业已取消");
       result.mesh.clear();
       result.constraints = ConstraintReport{};
       result.topology = TopologyStats{};
       result.quality = QualityStats{};
       return result;
   }
   ```
3. 在约束恢复循环结束后、裁剪逻辑之前再加一次取消检查点（长循环结束即返回）。
4. 在 L362 `result.topology = result.mesh.topologyStats();` **之前**插入质量优化块：
   ```cpp
   // ---- 质量优化 ----
   if (options.enableQualityOptimize && result.mesh.faceCount() > 0) {
       result.optimizeReport = optimizeMesh(
           result.mesh,
           options.minAngleDeg,
           options.maxEdgeMeters,
           options.maxOptimizePasses,
           options.maxSplitPoints,
           result.warnings);
       // 注意：optimizeMesh 内部的 warnings 直接追加到传入的 result.warnings
       // 其 finalQuality 也需要同步到 result.quality，保持向后兼容
       result.quality = result.optimizeReport.finalQuality;
   }
   ```
   （这里修正了任务描述里"result.quality = optimizeMesh(...)"的伪代码——真实返回的是 OptimizeReport；`OptimizeReport` 没有自己的 `warnings` 成员，所以不存在"追加"这一步，函数内部已直接写 warnings 到传入 vector）
5. cdt.cpp 里不直接对 optimizeMesh 的内部 pass 循环加取消——那些循环在 quality_optimize.cpp 内部，跨模块侵入改动面大；CDT 层在 optimizeMesh 调用前后的取消检查点已足够覆盖常见"长作业"场景。

## 验证
```powershell
cmake --build --preset vs2022-x64-release --target geoforge_tin geoforge_unit_cdt geoforge_unit_halfedge --config Release
```

通过标准：geoforge_tin 与两个 unit 目标全部编译通过且测试通过（如果有 RUN_TESTS）。

## 非目标（任务 3 明确排除）
`core/terrain/CMakeLists.txt` 无需改动——tin target 在 `core/terrain/tin/` 有独立 CMakeLists。
