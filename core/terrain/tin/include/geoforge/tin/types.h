// geoforge_tin public types: indices, flags, options and statistics.
#pragma once

#include <atomic>
#include <cstdint>
#include <string>
#include <vector>

namespace geoforge::tin {

// Invalid index (shared by half-edge/vertex/face), equivalent to "null".
constexpr std::uint32_t kInvalidIndex = 0xFFFFFFFFu;

namespace vertex_flags {
// The vertex lies on the mesh boundary ring.
constexpr std::uint32_t kBoundary = 1u << 0;
} // namespace vertex_flags

namespace edge_flags {
// Constrained edge (flipping not allowed); produced by breaklines and outer/hole rings.
constexpr std::uint32_t kConstrained = 1u << 0;
} // namespace edge_flags

// Input point: z and flags are carried through to the mesh vertex.
struct Point {
    double x = 0;
    double y = 0;
    double z = 0;
    std::uint32_t flags = 0;
};

struct TriangulateOptions {
    // Points closer than this value are treated as duplicates and merged (snapped to a grid of this resolution).
    double minSpacingMeters = 1e-3;
    // Translate to the bbox center before triangulation to reduce coordinate magnitude and improve predicate
    // numeric quality; output vertices are translated back.
    bool normalizeCoordinates = true;
};

struct TopologyStats {
    std::uint32_t vertexCount = 0;
    std::uint32_t halfEdgeCount = 0;
    std::uint32_t edgeCount = 0;
    std::uint32_t faceCount = 0;
    std::uint32_t boundaryRingCount = 0;
    std::uint32_t constrainedEdgeCount = 0;
    int eulerCharacteristic = 0;
};

struct QualityStats {
    double minAngleDeg = 0.0;
    double maxEdgeMeters = 0.0;
};

// A polyline of indices into CdtInput::points. Consecutive pairs are constraint segments; closed adds last->first.
struct Polyline {
    std::vector<std::uint32_t> indices;
    std::uint32_t attribute = 0;
    bool closed = false;
};

struct CdtInput {
    std::vector<Point> points;
    // Breaklines / feature lines / contour polylines (constraint segments).
    std::vector<Polyline> breaklines;
    // Interior holes: each closed ring is recovered as constraints, then faces inside it are clipped away.
    std::vector<Polyline> holes;
    // Custom outer boundary; empty indices means "no clipping" (keep the convex hull).
    Polyline outerLoop;
};

struct CdtOptions : TriangulateOptions {
    // Only effective when outerLoop is non-empty.
    bool clipOutsideOuterLoop = true;
    // true: return an empty mesh as soon as any constraint segment fails to recover.
    bool stopOnFirstFailure = false;
    // Quality optimization (run after constraint recovery): iterative edge flip + edge split.
    bool enableQualityOptimize = false;
    double minAngleDeg = 15.0;
    double maxEdgeMeters = 0.0; // 0 = no cap
    std::uint32_t maxOptimizePasses = 10;
    std::uint32_t maxSplitPoints = 100000;
    // External cancellation flag; when set to true, long-running stages exit early.
    const std::atomic<bool>* cancelFlag = nullptr;
};

struct ConstraintReport {
    std::uint32_t segmentCount = 0;
    std::uint32_t recoveredSegmentCount = 0;
    std::uint32_t skippedSegmentCount = 0; // degenerate/duplicate after snapping, not an error
    std::uint32_t failedSegmentCount = 0;
};

} // namespace geoforge::tin
