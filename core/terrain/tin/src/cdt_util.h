// Internal CDT geometry helpers: exact orientation based ring containment and segment intersection.
#pragma once

#include "geoforge/tin/types.h"

#include <cstdint>
#include <vector>

namespace geoforge::tin::detail {

// p lies on segment [a,b] (inclusive) using exact orientation.
bool pointOnSegment(const Point& p, const Point& a, const Point& b);

// Even-odd rule; points on the ring count as inside. Ring indices must be valid and size>=3.
bool pointInRing(const Point& p, const std::vector<Point>& points,
                 const std::vector<std::uint32_t>& ring);

// 0 = disjoint, 1 = proper crossing, 2 = touching/shared endpoint/collinear overlap.
int segmentIntersectionKind(const Point& a, const Point& b, const Point& c, const Point& d);

// Two constraint segments conflict unless they are disjoint or share exactly one endpoint without overlapping.
bool segmentsConflict(const Point& a, const Point& b, const Point& c, const Point& d);

bool ringSelfIntersects(const std::vector<Point>& points,
                        const std::vector<std::uint32_t>& ring);

} // namespace geoforge::tin::detail
