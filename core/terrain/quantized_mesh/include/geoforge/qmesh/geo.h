// Geometry/geodesy utilities for quantized-mesh: zigzag, quantization, WGS84 <-> ECEF, bounding sphere, horizon occlusion point.
#pragma once

#include <cstdint>
#include <vector>

namespace geoforge::qmesh {

// Basic zigzag varint encoding operations (used by quantized-mesh vertex delta encoding).
std::uint32_t zigzagEncode(std::int32_t v);
std::int32_t zigzagDecode(std::uint32_t v);

// Linear quantization to 0..32767 (clamped, then rounded).
std::uint16_t quantize(double value, double minV, double maxV);
double dequantize(std::uint16_t q, double minV, double maxV);

struct Vec3 {
    double x = 0.0;
    double y = 0.0;
    double z = 0.0;
};

// Converts WGS84 geodetic coordinates (degrees, meters) to ECEF (closed form).
Vec3 geodeticToEcef(double lonDeg, double latDeg, double heightMeters);
// Converts ECEF to geodetic coordinates (Bowring initial estimate + iteration, converging to 1e-12 radians).
void ecefToGeodetic(double x, double y, double z, double& lonDeg, double& latDeg, double& heightMeters);

struct BoundingSphere {
    Vec3 center;
    double radius = 0.0;
};

// Ritter expansion bounding sphere seeded from the farthest point pair.
BoundingSphere computeBoundingSphere(const std::vector<Vec3>& ecefPoints);

// Cesium HorizonOcclusionPoint: in ellipsoid-scaled space (divided by WGS84 semi-axes a,a,b),
// take the bounding sphere (c,r); the occlusion point lies along direction c at |c|^2/sqrt(|c|^2-r^2),
// then unscale back to ECEF; when r >= |c| returns c itself (after unscaling). An empty ecefPoints
// degenerates to using the given sphere.
Vec3 computeHorizonOcclusionPoint(const std::vector<Vec3>& ecefPoints, const BoundingSphere& sphere);

}  // namespace geoforge::qmesh
