# GeoForge Phase 2 P0-2: 瓦片流水线并行化 + 轻量 ThreadPool 实施计划

## 背景
当前 `ITileFetcher` 只支持单瓦片串行拉取，`sampleTileVertices` 也是单瓦片串行。Phase 2 需要引入线程池并在 fetch 和 sample 两个环节实现并行化。

## 改动清单

### 1. 创建 ThreadPool 头文件
- **路径**: `core/util/include/geoforge/core/thread_pool.h`
- **说明**: 任务要求 include 路径为 `geoforge/core/thread_pool.h`，且 util 的 include 根是 `core/`，因此需要在 util 下建立 `include/geoforge/core/` 目录结构（与 terrain 的 `include/geoforge/terrain/` 保持一致风格）。
- **内容**: 用户提供的轻量线程池模板类（submit / requestStop / workerLoop / RAII 析构）。

### 2. 创建 ThreadPool 实现
- **路径**: `core/util/thread_pool.cpp`
- **内容**: ThreadPool 构造函数（hardware_concurrency 默认）、析构、workerLoop。
- **注意**: include 路径写 `"geoforge/core/thread_pool.h"` 即可（通过 CMake include dir 找到）。

### 3. 更新 `core/util/CMakeLists.txt`
当前内容：
```cmake
add_library(geoforge_core_util OBJECT
  string_utils.cpp
  utf8.cpp
  file_utils.cpp)
target_include_directories(geoforge_core_util PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/..)
```
**改为**:
```cmake
add_library(geoforge_core_util OBJECT
  string_utils.cpp
  utf8.cpp
  file_utils.cpp
  thread_pool.cpp)
target_include_directories(geoforge_core_util
  PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}/..
    ${CMAKE_CURRENT_SOURCE_DIR}/include)
```
新增 `thread_pool.cpp` 源文件，新增 `include/` 目录作为 PUBLIC include 根（用于 `geoforge/core/thread_pool.h` 的路径解析）。

### 4. 更新 `core/terrain/include/geoforge/terrain/tile_fetcher.h`
新增：
- `#include "geoforge/core/thread_pool.h"`
- `#include <future>`, `#include <string>`（已有）, `#include <atomic>`（已有）, `#include <vector>`（已有）
- 两个结构体：`TileTask { level, x, y }` 和 `TileResult { TileTask task; vector<uint8_t> data; bool ok; string err; }`
- `ITileFetcher` 类新增虚函数 `fetchBatch`，带默认实现（基类给出串行默认实现，HttpTileFetcher 可覆盖）

### 5. 更新 `core/terrain/tile_fetcher.cpp`
在 `ITileFetcher` 的基类默认实现（匿名命名空间外）添加 `fetchBatch` 实现：
```cpp
std::vector<TileResult> ITileFetcher::fetchBatch(
    const std::vector<TileTask>& tiles,
    geoforge::core::ThreadPool& pool,
    const std::atomic<bool>* cancel)
{
    std::vector<std::future<TileResult>> futures;
    futures.reserve(tiles.size());
    for (const auto& t : tiles) {
        futures.push_back(pool.submit([this, t, cancel]() -> TileResult {
            TileResult r;
            r.task = t;
            auto data = fetch(t.level, t.x, t.y, cancel);
            if (data) { r.ok = true; r.data = std::move(*data); }
            else { r.ok = false; r.err = "fetch failed"; }
            return r;
        }));
    }
    std::vector<TileResult> results;
    results.reserve(tiles.size());
    for (auto& f : futures) results.push_back(f.get());
    return results;
}
```

### 6. 更新 `core/terrain/include/geoforge/terrain/terrain_sampler.h`
新增：
- `#include "geoforge/core/thread_pool.h"`
- `#include <future>`（如需）
- 函数声明：
```cpp
std::vector<tin::Point> sampleTilesParallel(
    const std::vector<qmesh::Tile>& tiles,
    const std::vector<TileBounds>& bounds,
    const SamplerOptions& opts,
    geoforge::core::ThreadPool& pool);
```
**注意**: 这里 `SamplerOptions` 在 terrain_sampler.h 已定义，直接引用即可。`qmesh::Tile` 通过已有的 `#include "geoforge/qmesh/types.h"` 获取。`tin::Point` 通过已有的 `#include "geoforge/tin/types.h"` 获取。

### 7. 更新 `core/terrain/terrain_sampler.cpp`
新增 `sampleTilesParallel` 实现：
```cpp
std::vector<tin::Point> sampleTilesParallel(
    const std::vector<qmesh::Tile>& tiles,
    const std::vector<TileBounds>& bounds,
    const SamplerOptions& opts,
    geoforge::core::ThreadPool& pool)
{
    const std::size_t n = tiles.size();
    if (n == 0) return {};
    
    // 分块：按线程数均匀切分
    const std::size_t numThreads = std::max<std::size_t>(1, pool.threadCount());
    const std::size_t chunkSize = (n + numThreads - 1) / numThreads;
    
    std::vector<std::future<std::vector<tin::Point>>> futures;
    futures.reserve(numThreads);
    
    for (std::size_t i = 0; i < numThreads; ++i) {
        const std::size_t start = i * chunkSize;
        if (start >= n) break;
        const std::size_t end = std::min(start + chunkSize, n);
        futures.push_back(pool.submit([&tiles, &bounds, &opts, start, end]() {
            std::vector<tin::Point> local;
            for (std::size_t j = start; j < end; ++j) {
                auto pts = sampleTileVertices(tiles[j], bounds[j], opts);
                local.insert(local.end(), pts.begin(), pts.end());
            }
            return local;
        }));
    }
    
    // 主线程拼接结果
    std::vector<tin::Point> all;
    for (auto& f : futures) {
        auto chunk = f.get();
        all.insert(all.end(), chunk.begin(), chunk.end());
    }
    return all;
}
```
**注意**: task 内部通过引用捕获 `tiles` 和 `bounds`，它们必须在所有线程执行期间保持有效（调用者保证）。

### 8. 更新 `core/terrain/CMakeLists.txt`
当前 link 部分：
```cmake
target_link_libraries(geoforge_terrain
  PRIVATE
    geoforge_tin
    geoforge_qmesh
    httplib::httplib)
```
**改为**:
```cmake
target_link_libraries(geoforge_terrain
  PRIVATE
    geoforge_core_util
    geoforge_tin
    geoforge_qmesh
    httplib::httplib)
```
新增 `geoforge_core_util` 依赖，使 terrain 目标能正确链接 ThreadPool 对象库并获得其 include 路径。

### 9. 编译验证
只构建 `geoforge_core_util` 和 `geoforge_terrain` 两个目标：
```powershell
cmake -S . -B build -G "Visual Studio 17 2022" -A x64
cmake --build build --target geoforge_core_util geoforge_terrain --config Release
```
（具体 preset 取决于 CMakePresets.json 配置）。

## 风险与注意事项
1. **include 路径**: ThreadPool 头文件放在 `core/util/include/geoforge/core/` 下并更新 util CMakeLists 的 PUBLIC include，这样所有 link 了 `geoforge_core_util` 的目标（包括 geoforge_terrain）都能通过 `#include "geoforge/core/thread_pool.h"` 引用。
2. **生命周期**: `sampleTilesParallel` 的 lambda 通过引用捕获 `tiles`/`bounds`，调用者必须保证它们在 pool.submit 期间存活（正常使用场景没问题）。
3. **Cancel 传播**: `fetchBatch` 将 cancel 指针透传给每个 `fetch` 调用，HttpTileFetcher 的 fetch 已支持取消检查。
4. **结果顺序**: `fetchBatch` 通过 futures 按提交顺序 `push_back`，保证结果顺序与输入一致。
5. **CMake 模式**: `geoforge_core_util` 是 OBJECT 库，PUBLIC include 会传播给 link 它的目标。
