// Incremental Delaunay triangulation: exact predicates + super-triangle wrapper + Bowyer-Watson cavity retriangulation.
#pragma once

#include "geoforge/tin/half_edge_mesh.h"
#include "geoforge/tin/types.h"

#include <cstdint>
#include <string>
#include <vector>

namespace geoforge::tin {

struct TriangulateResult {
    HalfEdgeMesh mesh;
    TopologyStats topology;
    QualityStats quality;
    std::vector<std::string> warnings;
    // vertexMap[i] = mesh vertex index of input point i;
    // merged points map to the retained vertex; only kInvalidIndex when the input is completely unusable.
    std::vector<std::uint32_t> vertexMap;
};

TriangulateResult triangulate(const std::vector<Point>& points,
                              const TriangulateOptions& options = TriangulateOptions{});

// Quality statistics (quality.cpp): iterates live faces, computing minimum angle and maximum edge length via the
// law of cosines.
QualityStats computeQualityStats(const HalfEdgeMesh& mesh);

} // namespace geoforge::tin
