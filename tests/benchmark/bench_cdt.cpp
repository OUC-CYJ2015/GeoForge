// CDT 性能基准：100x100 = 1 万点合成网格（带确定性抖动）+ 外环约束，
// 测量 triangulateConstrained 耗时与进程峰值内存。
// 注：构网点定位尚未引入空间索引，复杂度为超线性：4 万点实测超过 7 分钟、
// 25 万点超过 10 分钟、100 万点超过 20 分钟仍未完成，均超出 CTest 合理时长，
// 故规模定为 1 万点；时间上限仅用于防止 CI 挂死，不作为性能回归门槛。
#include <geoforge/tin/cdt.h>

#include <chrono>
#include <cstdint>
#include <cstdio>
#include <vector>

#ifdef _WIN32
#include <windows.h>
#include <psapi.h>
#endif

using namespace geoforge::tin;

namespace {

constexpr std::uint32_t kGrid = 100; // 100x100 = 10,000 点
constexpr double kCell = 1.0;         // 1m 网格间距

// 确定性伪随机（xorshift64），避免依赖 <random> 的实现差异。
std::uint64_t g_rng = 0x9E3779B97F4A7C15ull;
double nextRand()
{
    std::uint64_t x = g_rng;
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    g_rng = x;
    return static_cast<double>(x >> 11) * (1.0 / 9007199254740992.0);
}

std::size_t peakMemoryBytes()
{
#ifdef _WIN32
    PROCESS_MEMORY_COUNTERS_EX pmc{};
    if (GetProcessMemoryInfo(GetCurrentProcess(),
                             reinterpret_cast<PROCESS_MEMORY_COUNTERS*>(&pmc),
                             sizeof(pmc)))
        return static_cast<std::size_t>(pmc.PeakWorkingSetSize);
#endif
    return 0;
}

} // namespace

int main()
{
    CdtInput in;
    in.points.reserve(static_cast<std::size_t>(kGrid) * kGrid);
    for (std::uint32_t r = 0; r < kGrid; ++r) {
        for (std::uint32_t c = 0; c < kGrid; ++c) {
            Point p;
            // 内部点加抖动，边界点精确落在环上。
            const bool onBorder =
                (r == 0 || c == 0 || r == kGrid - 1 || c == kGrid - 1);
            const double jx = onBorder ? 0.0 : (nextRand() - 0.5) * 0.6;
            const double jy = onBorder ? 0.0 : (nextRand() - 0.5) * 0.6;
            p.x = c * kCell + jx;
            p.y = r * kCell + jy;
            p.z = nextRand() * 100.0;
            in.points.push_back(p);
        }
    }

    // 外环：底边 → 右边 → 顶边 → 左边（角点不重复）。
    auto idx = [](std::uint32_t r, std::uint32_t c) { return r * kGrid + c; };
    for (std::uint32_t c = 0; c < kGrid; ++c)
        in.outerLoop.indices.push_back(idx(0, c));
    for (std::uint32_t r = 1; r < kGrid; ++r)
        in.outerLoop.indices.push_back(idx(r, kGrid - 1));
    for (std::uint32_t c = kGrid - 2;; --c) {
        in.outerLoop.indices.push_back(idx(kGrid - 1, c));
        if (c == 0)
            break;
    }
    for (std::uint32_t r = kGrid - 2; r >= 1; --r)
        in.outerLoop.indices.push_back(idx(r, 0));
    in.outerLoop.closed = true;

    std::printf("bench_cdt: %zu points, %zu boundary vertices\n", in.points.size(),
                in.outerLoop.indices.size());

    const auto t0 = std::chrono::steady_clock::now();
    CdtResult r = triangulateConstrained(in, CdtOptions{});
    const auto t1 = std::chrono::steady_clock::now();
    const double seconds = std::chrono::duration<double>(t1 - t0).count();
    const std::size_t peakMB = peakMemoryBytes() / (1024 * 1024);

    std::printf("bench_cdt: faces=%u vertices=%u constrainedEdges=%u\n",
                r.topology.faceCount, r.topology.vertexCount,
                r.topology.constrainedEdgeCount);
    std::printf("bench_cdt: time=%.2fs peakMemory=%zuMB\n", seconds, peakMB);

    if (r.topology.faceCount == 0) {
        std::printf("FAIL bench_cdt: no faces\n");
        return 1;
    }
    // 宽松上限：仅防止 CI 挂死，不是性能门槛。
    if (seconds > 300.0) {
        std::printf("FAIL bench_cdt: too slow (%.2fs > 300s)\n", seconds);
        return 1;
    }
    std::printf("bench_cdt: OK\n");
    return 0;
}
