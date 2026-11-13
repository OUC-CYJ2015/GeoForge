// Cesium terrain tile downloader abstraction.
#pragma once

#include "geoforge/core/thread_pool.h"

#include <atomic>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace geoforge::terrain {

// Result of a single tile fetch inside a batch.
struct TileResult {
    std::uint32_t level = 0;
    std::uint32_t x = 0;
    std::uint32_t y = 0;
    std::optional<std::vector<std::uint8_t>> data;
};

// Tile fetcher interface — decouples download logic from pipeline.
class ITileFetcher {
public:
    virtual ~ITileFetcher() = default;

    // Downloads the raw bytes of the quantized-mesh tile at (level, x, y).
    // Returns std::nullopt on failure (network error / 404 / cancellation).
    // When `cancel` is non-null and set to true mid-download, returns nullopt promptly.
    virtual std::optional<std::vector<std::uint8_t>> fetch(
        std::uint32_t level, std::uint32_t x, std::uint32_t y,
        const std::atomic<bool>* cancel = nullptr) = 0;

    // Parallel batch fetch: every request in `requests` is dispatched to `pool`.
    // Results are returned in the same order as `requests`.
    // `requests` entries are (level, x, y) triples.
    std::vector<TileResult> fetchBatch(
        core::ThreadPool& pool,
        const std::vector<std::tuple<std::uint32_t, std::uint32_t, std::uint32_t>>& requests,
        const std::atomic<bool>* cancel = nullptr);
};

// Builds the Cesium ion terrain URL:
//   https://api.cesium.com/v1/assets/{assetId}/terrain/{level}/{x}/{y}.terrain?v={version}
std::string buildCesiumTerrainUrl(std::uint32_t assetId, std::uint32_t level,
                                  std::uint32_t x, std::uint32_t y,
                                  const std::string& version = "1.0",
                                  const std::string& token = "");

// Creates an HTTP-backed fetcher that caches tiles as individual files under `cacheDir`.
// Tiles already present on disk skip the HTTP round-trip entirely.
// `retry` 为失败后的重试次数（0 = 不重试，内部钳制到 5）；仅网络错误或 429/5xx 会重试。
// `token` 为 Cesium Ion access token（可选，空 = 不带）。
std::unique_ptr<ITileFetcher> makeHttpTileFetcher(std::uint32_t assetId,
                                                  const std::string& cacheDir,
                                                  const std::string& version = "1.0",
                                                  std::uint32_t retry = 0,
                                                  const std::string& token = "");

}  // namespace geoforge::terrain
