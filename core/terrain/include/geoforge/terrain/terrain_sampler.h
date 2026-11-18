// Quantized-mesh vertex dequantization: turn a decoded Tile back into geodetic points.
#pragma once

#include "geoforge/qmesh/types.h"
#include "geoforge/tin/types.h"

#include <cstdint>
#include <string>
#include <vector>

namespace geoforge::terrain {

// Quantization domain of a tile — the range that u/v/h were quantized against.
struct TileBounds {
    double minLon = 0.0;
    double maxLon = 0.0;
    double minLat = 0.0;
    double maxLat = 0.0;
    double minH = 0.0;
    double maxH = 0.0;
};

// Sampling knobs.
struct SamplerOptions {
    std::uint32_t maxPoints = 0;  // 0 = no cap
    std::string* err = nullptr;
};

// Dequantizes every vertex in `tile` into geodetic (lon=x, lat=y, h=z) Points.
// When `maxPoints` is non-zero the output is truncated to the first N vertices.
std::vector<tin::Point> sampleTileVertices(const qmesh::Tile& tile,
                                           const TileBounds& bounds,
                                           const SamplerOptions& opts = {});

}  // namespace geoforge::terrain
