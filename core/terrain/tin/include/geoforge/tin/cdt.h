// Constrained Delaunay triangulation: breaklines, custom outer loop and interior holes.
// Pipeline: validate input -> incremental Delaunay -> recover constraint segments -> clip -> statistics.
#pragma once

#include "geoforge/tin/half_edge_mesh.h"
#include "geoforge/tin/quality_optimize.h"
#include "geoforge/tin/types.h"

#include <cstdint>
#include <string>
#include <vector>

namespace geoforge::tin {

struct CdtResult {
    HalfEdgeMesh mesh;
    TopologyStats topology;
    QualityStats quality;
    ConstraintReport constraints;
    OptimizeReport optimizeReport;
    std::vector<std::string> warnings;
    // vertexMap[i] = mesh vertex index of input point i; merged points map to the retained vertex,
    // points clipped away map to kInvalidIndex.
    std::vector<std::uint32_t> vertexMap;
};

// Triangulates a planar straight-line graph. Constraint segments are recovered by cavity retriangulation
// (not flip walking); outer/hole rings are inserted as constraints and then used to clip faces.
CdtResult triangulateConstrained(const CdtInput& input, const CdtOptions& options = CdtOptions{});

} // namespace geoforge::tin
