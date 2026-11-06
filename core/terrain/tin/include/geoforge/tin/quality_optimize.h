// Mesh quality optimization: iterative edge flip (Lawson + Chew criterion) followed by edge split.
#pragma once

#include "geoforge/tin/half_edge_mesh.h"
#include "geoforge/tin/types.h"

#include <cstdint>
#include <string>
#include <vector>

namespace geoforge::tin {

struct OptimizeReport {
    std::uint32_t flipCount = 0;
    std::uint32_t splitCount = 0;
    std::uint32_t passes = 0;
    bool reachedTarget = false;
    QualityStats finalQuality;
};

// Runs quality optimization on the given mesh (in-place). Returns statistics.
// targetAngleDeg: minimum angle target (degrees).
// maxEdgeMeters: if > 0, splits edges longer than this value as well.
// maxPasses: iteration limit; zero-improvement pass breaks early.
// maxSplitPoints: hard cap on total split vertices produced.
// Any topology validate failure is pushed as a warning and the pass continues.
OptimizeReport optimizeMesh(HalfEdgeMesh& mesh, double targetAngleDeg,
                           double maxEdgeMeters, std::uint32_t maxPasses,
                           std::uint32_t maxSplitPoints,
                           std::vector<std::string>& warnings);

} // namespace geoforge::tin
