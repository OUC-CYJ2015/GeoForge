// Mesh simplification (LOD): collapse short interior edges under a height-error budget.
#pragma once

#include "geoforge/tin/half_edge_mesh.h"

#include <atomic>
#include <cstdint>
#include <string>
#include <vector>

namespace geoforge::tin {

struct SimplifyOptions {
    // 0 = 直接返回，不做简化。
    double maxErrorMeters = 0.0;
    // >0 时跳过长度小于该值的边，避免无效塌缩。
    double minEdgeMeters = 0.0;
    std::uint32_t maxCollapses = 200000;
    const std::atomic<bool>* cancelFlag = nullptr;
};

struct SimplifyReport {
    std::uint32_t attempted = 0;
    std::uint32_t collapsed = 0;
    std::uint32_t rejected = 0;
    double maxErrorMeters = 0.0;
    bool cancelled = false;
};

// Collapses interior edges (shortest first) whose accumulated height error stays within
// `maxErrorMeters`. Boundary and constrained edges/vertices are preserved. Deterministic
// ordering: edge length, then smaller endpoint index, then half-edge index.
SimplifyReport simplifyMesh(HalfEdgeMesh& mesh, const SimplifyOptions& opts,
                            std::vector<std::string>* warnings = nullptr);

} // namespace geoforge::tin
