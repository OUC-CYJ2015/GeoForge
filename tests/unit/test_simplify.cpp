// LOD 简化：平地塌缩、边界/约束保护、取消、拓扑校验。
#include "geoforge/tin/simplify.h"

#include <atomic>
#include <cstdio>
#include <vector>

using namespace geoforge::tin;

static int g_failures = 0;

static void check(bool cond, const char* msg)
{
    if (!cond) {
        std::printf("FAIL: %s\n", msg);
        ++g_failures;
    }
}

static HalfEdgeMesh makeGrid(int n)
{
    HalfEdgeMesh mesh;
    std::vector<std::vector<std::uint32_t>> ids(
        static_cast<std::size_t>(n), std::vector<std::uint32_t>(static_cast<std::size_t>(n)));
    for (int y = 0; y < n; ++y) {
        for (int x = 0; x < n; ++x) {
            const std::uint32_t flags =
                (x == 0 || y == 0 || x == n - 1 || y == n - 1) ? vertex_flags::kBoundary : 0u;
            ids[static_cast<std::size_t>(y)][static_cast<std::size_t>(x)] =
                mesh.addVertex(static_cast<double>(x), static_cast<double>(y), 0.0, flags);
        }
    }
    for (int y = 0; y + 1 < n; ++y) {
        for (int x = 0; x + 1 < n; ++x) {
            const std::uint32_t v00 = ids[static_cast<std::size_t>(y)][static_cast<std::size_t>(x)];
            const std::uint32_t v10 = ids[static_cast<std::size_t>(y)][static_cast<std::size_t>(x + 1)];
            const std::uint32_t v11 = ids[static_cast<std::size_t>(y + 1)][static_cast<std::size_t>(x + 1)];
            const std::uint32_t v01 = ids[static_cast<std::size_t>(y + 1)][static_cast<std::size_t>(x)];
            mesh.addFace(v00, v10, v11);
            mesh.addFace(v00, v11, v01);
        }
    }
    return mesh;
}

int main()
{
    // 0 阈值：完全不改动。
    {
        HalfEdgeMesh mesh = makeGrid(4);
        const std::uint32_t v0 = mesh.vertexCount();
        const std::uint32_t f0 = mesh.faceCount();
        SimplifyReport r = simplifyMesh(mesh, SimplifyOptions{});
        check(r.collapsed == 0 && r.attempted == 0, "zero error leaves mesh untouched");
        check(mesh.vertexCount() == v0 && mesh.faceCount() == f0, "zero error counts unchanged");
    }

    // 大阈值：内部顶点/面减少，边界顶点保留，拓扑仍合法。
    {
        HalfEdgeMesh mesh = makeGrid(4);
        const std::uint32_t v0 = mesh.vertexCount();
        const std::uint32_t f0 = mesh.faceCount();
        std::vector<std::uint32_t> boundaryVertices;
        for (std::uint32_t v = 0; v < v0; ++v) {
            if ((mesh.vertices()[v].flags & vertex_flags::kBoundary) != 0u)
                boundaryVertices.push_back(v);
        }

        std::vector<std::string> warnings;
        SimplifyOptions opts;
        opts.maxErrorMeters = 10.0;
        SimplifyReport r = simplifyMesh(mesh, opts, &warnings);
        check(r.collapsed > 0, "large error collapses at least one edge");
        check(mesh.vertexCount() < v0, "vertex count decreases");
        check(mesh.faceCount() < f0, "face count decreases");
        check(warnings.empty(), "topology stays valid");
        if (!warnings.empty())
            std::printf("  warning: %s\n", warnings.front().c_str());
        std::string err;
        check(mesh.validate(&err), "simplified mesh validates");
        if (!err.empty())
            std::printf("  validate: %s\n", err.c_str());
        for (std::uint32_t v : boundaryVertices)
            check(mesh.isAliveVertex(v), "boundary vertex preserved");
    }

    // 约束边不塌缩。
    {
        HalfEdgeMesh mesh = makeGrid(4);
        // 4x4 网格内部顶点索引 5 与 6 之间。
        const std::uint32_t h = mesh.findHalfEdge(5, 6);
        check(h != kInvalidIndex, "interior edge exists");
        if (h != kInvalidIndex)
            mesh.setConstrained(h, true);

        SimplifyOptions opts;
        opts.maxErrorMeters = 10.0;
        simplifyMesh(mesh, opts);
        if (h != kInvalidIndex) {
            check(mesh.isAliveVertex(5) && mesh.isAliveVertex(6), "constrained edge endpoints preserved");
        }
        std::string err;
        check(mesh.validate(&err), "constrained simplification validates");
    }

    // 预取消：立即返回 cancelled，且不改动网格。
    {
        HalfEdgeMesh mesh = makeGrid(4);
        const std::uint32_t v0 = mesh.vertexCount();
        const std::uint32_t f0 = mesh.faceCount();
        std::atomic<bool> cancel{true};
        SimplifyOptions opts;
        opts.maxErrorMeters = 10.0;
        opts.cancelFlag = &cancel;
        SimplifyReport r = simplifyMesh(mesh, opts);
        check(r.cancelled, "pre-cancelled simplify reports cancelled");
        check(r.collapsed == 0, "pre-cancelled simplify does not collapse");
        check(mesh.vertexCount() == v0 && mesh.faceCount() == f0, "pre-cancelled mesh unchanged");
    }

    if (g_failures != 0) {
        std::printf("%d check(s) failed\n", g_failures);
        return 1;
    }
    std::printf("simplify: all checks passed\n");
    return 0;
}
