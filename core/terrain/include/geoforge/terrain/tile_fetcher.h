// Cesium terrain tile downloader abstraction.
#pragma once

#include <atomic>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace geoforge::terrain {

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
};

// Builds the Cesium ion terrain URL:
//   https://api.cesium.com/v1/assets/{assetId}/terrain/{level}/{x}/{y}.terrain?v={version}
std::string buildCesiumTerrainUrl(std::uint32_t assetId, std::uint32_t level,
                                  std::uint32_t x, std::uint32_t y,
                                  const std::string& version = "1.0");

// Creates an HTTP-backed fetcher that caches tiles as individual files under `cacheDir`.
// Tiles already present on disk skip the HTTP round-trip entirely.
std::unique_ptr<ITileFetcher> makeHttpTileFetcher(std::uint32_t assetId,
                                                  const std::string& cacheDir,
                                                  const std::string& version = "1.0");

}  // namespace geoforge::terrain
