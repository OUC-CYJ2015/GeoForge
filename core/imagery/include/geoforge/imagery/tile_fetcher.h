// 影像瓦片下载抽象：URL 模板 + 文件缓存 + 并发批取。
#pragma once

#include "geoforge/core/thread_pool.h"

#include <atomic>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <tuple>
#include <vector>

namespace geoforge::imagery {

struct ImageryTileResult {
    std::uint32_t level = 0;
    std::uint32_t x = 0;
    std::uint32_t y = 0;
    std::optional<std::vector<std::uint8_t>> data;
};

class IImageryTileFetcher {
public:
    virtual ~IImageryTileFetcher() = default;

    // 下载 (level, x, y) 瓦片原始字节；失败或取消返回 nullopt。
    virtual std::optional<std::vector<std::uint8_t>> fetch(
        std::uint32_t level, std::uint32_t x, std::uint32_t y,
        const std::atomic<bool>* cancel = nullptr) = 0;

    // 并发批取，结果顺序与 requests 一致。
    std::vector<ImageryTileResult> fetchBatch(
        core::ThreadPool& pool,
        const std::vector<std::tuple<std::uint32_t, std::uint32_t, std::uint32_t>>& requests,
        const std::atomic<bool>* cancel = nullptr);
};

// 受支持的影像源：Tianditu / Google / Gaode / ArcGIS，或 http(s) URL 模板。
bool isSupportedMapSource(const std::string& source);

// 构造瓦片 URL；不支持的源返回空字符串。
// Custom（URL 模板）支持 {z}/{x}/{y}/{token} 占位符。
std::string buildImageryUrl(const std::string& source, std::uint32_t level,
                            std::uint32_t x, std::uint32_t y,
                            const std::string& token);

// HTTP 下载器；cacheDir 为空表示不使用缓存。
// retry 为失败后的重试次数（0 = 不重试，内部钳制到 5）；仅网络错误或 429/5xx 会重试。
std::unique_ptr<IImageryTileFetcher> makeHttpImageryFetcher(
    const std::string& source, const std::string& cacheDir,
    const std::string& token, std::uint32_t retry = 0);

} // namespace geoforge::imagery
