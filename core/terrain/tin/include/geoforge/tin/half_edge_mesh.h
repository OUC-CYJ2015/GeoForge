// Half-edge mesh: arena arrays + uint32 indices, explicit boundary half-edges forming closed loops, tombstone deletion.
// Invariants (checked by validate):
//  - Each undirected edge is exactly one pair of twin half-edges; for live half-edges twin/next/prev are mutually
//    inverse and their targets are alive;
//  - Interior half-edges close around a face in three edges (triangle, ccw); boundary half-edges have invalid face
//    and link head-to-tail into loops;
//  - Each boundary vertex has exactly one outgoing boundary half-edge; for an open mesh with B boundary rings the
//    Euler characteristic is V-E+F = 2-B (single outer ring degenerates to 1).
#pragma once

#include "geoforge/tin/types.h"

#include <array>
#include <cstdint>
#include <string>
#include <unordered_map>
#include <vector>

namespace geoforge::tin {

class HalfEdgeMesh {
public:
    struct Vertex {
        double x = 0;
        double y = 0;
        double z = 0;
        std::uint32_t flags = 0;
        std::uint32_t outgoing = kInvalidIndex; // any live half-edge with this vertex as origin
    };

    struct HalfEdge {
        std::uint32_t origin = kInvalidIndex;   // kInvalidIndex marks a tombstone (dead)
        std::uint32_t twin = kInvalidIndex;
        std::uint32_t next = kInvalidIndex;
        std::uint32_t prev = kInvalidIndex;
        std::uint32_t face = kInvalidIndex;     // kInvalidIndex marks a boundary half-edge
        std::uint32_t flags = 0;                // edge_flags::*
    };

    struct Face {
        std::uint32_t halfEdge = kInvalidIndex; // kInvalidIndex marks a tombstone (dead)
    };

    void clear();

    std::uint32_t addVertex(double x, double y, double z = 0.0, std::uint32_t flags = 0);
    // Tombstones the vertex; only performed when no live half-edge references it, otherwise returns false.
    bool removeVertex(std::uint32_t vertex);

    // Adds a triangle face in ccw order; automatically creates half-edges and stitches twins:
    // if the opposite side already has an interior half-edge, connect to it (the placeholder boundary half-edge is
    // tombstoned); if the opposite side is an open boundary, reuse that boundary half-edge;
    // otherwise create new boundary half-edges. On detecting non-manifold input (same-direction interior half-edge
    // already exists / dead vertex / invalid index) nothing is modified and kInvalidIndex is returned.
    std::uint32_t addFace(std::uint32_t v0, std::uint32_t v1, std::uint32_t v2);

    // Batch variants: identical semantics, but the boundary loop is relinked once after the whole batch.
    // Returns face indices in input order (kInvalidIndex for rejected triangles).
    std::vector<std::uint32_t> addFaces(const std::vector<std::array<std::uint32_t, 3>>& triangles);
    void removeFaces(const std::vector<std::uint32_t>& faces);

    // Tombstones the face and its 3 interior half-edges; the opposite interior half-edges become boundary half-edges
    // (spliced into the boundary loop), and edges whose opposite side was already a boundary half-edge vanish entirely.
    void removeFace(std::uint32_t face);

    // Returns the live half-edge from origin to dest, or kInvalidIndex.
    std::uint32_t findHalfEdge(std::uint32_t origin, std::uint32_t dest) const;

    // Marks both half-edges of an undirected edge constrained (or clears the flag).
    void setConstrained(std::uint32_t halfEdge, bool on = true);
    bool isConstrained(std::uint32_t halfEdge) const;

    // Splits an edge at parameter t in (0,1) measured along the directed half-edge (coordinates are lerped, z
    // included). Interior edges split both adjacent faces (2 -> 4); boundary edges split the single adjacent face.
    // New edges inherit the constrained flag; a new vertex on a boundary edge gets vertex_flags::kBoundary.
    // Returns the new vertex index, or kInvalidIndex on invalid input.
    std::uint32_t splitEdge(std::uint32_t halfEdge, double t, std::uint32_t vertexFlags = 0);

    // Collapses an interior edge into its midpoint. Both adjacent faces and the edge itself are removed; the
    // two endpoints are merged into a new vertex placed at (a+b)/2, and all incident edges of a and b are
    // re-routed to the new vertex. Returns the new midpoint vertex, or kInvalidIndex when the edge is
    // constrained / boundary / non-manifold / not interior (does not have two live adjacent faces).
    std::uint32_t collapseEdge(std::uint32_t halfEdge);

    // Tombstones live vertices that have no outgoing half-edge (e.g. points clipped away); returns the count.
    std::uint32_t pruneIsolatedVertices();

    // Inserts a vertex inside a face: splits one face into three. Returns one of the new faces; returns kInvalidIndex
    // on invalid input.
    std::uint32_t insertVertexInFace(std::uint32_t face, std::uint32_t vertex);

    // Flips an interior edge (swaps the diagonal of the shared quadrilateral). Returns false without modification
    // for boundary half-edges / dead edges / constrained flags / target diagonal already exists / non-convex
    // quadrilateral (orient2d test).
    bool flipEdge(std::uint32_t halfEdge);

    // Boundary vertex id loops (outer loop + hole loops), deterministic order:
    // new loops are discovered in ascending half-edge index order; within a loop, traversal starts at the origin of
    // that half-edge and follows next.
    std::vector<std::vector<std::uint32_t>> traceBoundary() const;

    // Checks the topology invariants; on failure writes the first error description into err.
    bool validate(std::string* err = nullptr) const;

    const std::vector<Vertex>& vertices() const { return vertices_; }
    const std::vector<HalfEdge>& halfEdges() const { return halfEdges_; }
    const std::vector<Face>& faces() const { return faces_; }
    // Non-const access: for scenarios such as setting constraint flags (marking constrained edges in tests).
    std::vector<Vertex>& vertices() { return vertices_; }
    std::vector<HalfEdge>& halfEdges() { return halfEdges_; }

    bool isAliveVertex(std::uint32_t v) const;
    bool isAliveHalfEdge(std::uint32_t h) const;
    bool isAliveFace(std::uint32_t f) const;

    std::uint32_t vertexCount() const;       // number of live vertices
    std::uint32_t halfEdgeCount() const;     // number of live half-edges
    std::uint32_t edgeCount() const;         // live half-edge count / 2
    std::uint32_t faceCount() const;         // number of live faces
    std::uint32_t boundaryRingCount() const;
    TopologyStats topologyStats() const;

    // The three vertices of a live face (ccw); returns empty for a dead/invalid face.
    std::vector<std::uint32_t> faceVertices(std::uint32_t face) const;
    // The three half-edges of a live face (same order as faceVertices: h_i goes from v_i to v_{i+1}).
    std::vector<std::uint32_t> faceHalfEdges(std::uint32_t face) const;
    std::vector<std::uint32_t> aliveFaces() const;

private:
    std::vector<Vertex> vertices_;
    std::vector<HalfEdge> halfEdges_;
    std::vector<Face> faces_;
    std::vector<char> vertexAlive_; // vertices have no tombstone field; tracked in a separate liveness array
    // (origin << 32) | dest(= twin.origin) -> live half-edge index; maintained on insertion/removal.
    std::unordered_map<std::uint64_t, std::uint32_t> edgeMap_;

    static std::uint64_t edgeKey(std::uint32_t origin, std::uint32_t dest)
    {
        return (static_cast<std::uint64_t>(origin) << 32) | dest;
    }

    std::uint32_t addFaceInternal(std::uint32_t v0, std::uint32_t v1, std::uint32_t v2, bool deferRelink);
    void removeFaceInternal(std::uint32_t face, bool deferRelink);

    std::uint32_t newHalfEdge();
    void killHalfEdge(std::uint32_t h);
    // Rebuilds the boundary loop next/prev links from scratch (only touches boundary half-edges; interior half-edge
    // links are unaffected). Finds the next boundary half-edge by rotating around vertices based on interior
    // connectivity; the local modification cost is negligible.
    void relinkBoundary();
};

} // namespace geoforge::tin
