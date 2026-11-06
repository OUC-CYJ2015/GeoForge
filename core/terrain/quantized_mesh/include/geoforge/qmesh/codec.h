// quantized-mesh-1.0 binary encode/decode (explicit little-endian, bounds-checked throughout).
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

#include "geoforge/qmesh/types.h"

namespace geoforge::qmesh {

// Decodes in-memory quantized-mesh data. On failure fills err and returns false.
bool decode(const std::uint8_t* data, std::size_t size, Tile& out, std::string& err);
bool decode(const std::vector<std::uint8_t>& data, Tile& out, std::string& err);

// Encodes to a quantized-mesh byte stream (extension sections are written when present). Validates before encoding:
// u/v/h have equal length, index count is a multiple of 3, triangle and edge indices reference < vertexCount.
bool encode(const Tile& tile, std::vector<std::uint8_t>& out, std::string& err);

}  // namespace geoforge::qmesh
