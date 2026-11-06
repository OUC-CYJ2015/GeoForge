// Adaptive-precision geometric predicates (Shewchuk 1997): filtered fast path with exact-expansion fallback.
// Only the sign of the return value is meaningful: positive/negative/zero means greater/less/equal to zero.
#pragma once

namespace geoforge::tin {

// All arguments are double[2] (x,y).
// >0 iff a,b,c are strictly counter-clockwise; <0 clockwise; ==0 collinear.
double orient2d(const double* pa, const double* pb, const double* pc);

// Requires a,b,c counter-clockwise: >0 iff d lies strictly inside the circumcircle of triangle abc;
// ==0 the four points are cocircular; <0 outside. Sign flips when abc is clockwise.
double incircle(const double* pa, const double* pb, const double* pc, const double* pd);

} // namespace geoforge::tin
