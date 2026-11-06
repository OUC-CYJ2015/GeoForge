// Internal constrained-segment recovery via cavity retriangulation.
#pragma once

#include "geoforge/tin/half_edge_mesh.h"

#include <cstdint>
#include <string>
#include <vector>

namespace geoforge::tin::detail {

// Ensures the edge (a,b) exists in the mesh and marks it constrained.
// Returns false (without corrupting the mesh) when the segment cannot be recovered.
bool recoverSegment(HalfEdgeMesh& mesh, std::uint32_t a, std::uint32_t b,
                    std::vector<std::string>& warnings);

} // namespace geoforge::tin::detail
