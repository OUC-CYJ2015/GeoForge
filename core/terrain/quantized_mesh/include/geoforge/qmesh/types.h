// quantized-mesh-1.0 tile data structures (pure format layer, no projection/datum transforms).
#pragma once

#include <cstdint>
#include <vector>

namespace geoforge::qmesh {

// Tile header, 88 bytes total (f64x3 + f32x2 + f64x4 + f64x3, little-endian).
struct Header {
    double centerX = 0.0;                 // tile center ECEF coordinate
    double centerY = 0.0;
    double centerZ = 0.0;
    float minimumHeight = 0.0f;           // minimum/maximum height (meters) over the covered area
    float maximumHeight = 0.0f;
    double boundingSphereCenterX = 0.0;   // bounding sphere (ECEF)
    double boundingSphereCenterY = 0.0;
    double boundingSphereCenterZ = 0.0;
    double boundingSphereRadius = 0.0;
    double horizonOcclusionPointX = 0.0;  // horizon occlusion point (ECEF)
    double horizonOcclusionPointY = 0.0;
    double horizonOcclusionPointZ = 0.0;
};

struct Extension {
    std::uint8_t extensionId;
    std::vector<std::uint8_t> data;
};

struct Tile {
    Header header;
    std::vector<std::uint16_t> u;  // quantized coordinates, 0..32767
    std::vector<std::uint16_t> v;
    std::vector<std::uint16_t> h;
    std::vector<std::uint32_t> indices;  // triangle indices, in groups of 3
    std::vector<std::uint16_t> westIndices;   // quantized-mesh 1.0: u16 count + u16 elements
    std::vector<std::uint16_t> southIndices;
    std::vector<std::uint16_t> eastIndices;
    std::vector<std::uint16_t> northIndices;
    std::vector<Extension> extensions;
};

}  // namespace geoforge::qmesh
