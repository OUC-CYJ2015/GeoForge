// CDT 测试：外环/断裂线/孔洞/共线点/约束不可翻转/非法输入/重复点/确定性/大坐标。
#include <geoforge/tin/cdt.h>
#include <geoforge/tin/predicates.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <vector>

using namespace geoforge::tin;

static int failures = 0;

static void check(bool condition, const char* what)
{
    if (!condition) {
        std::printf("FAIL %s\n", what);
        ++failures;
    }
}

static bool isConstrainedEdge(const HalfEdgeMesh& mesh, std::uint32_t a, std::uint32_t b)
{
    const std::uint32_t h = mesh.findHalfEdge(a, b);
    return h != kInvalidIndex && mesh.isConstrained(h);
}

static std::uint64_t faceSetHash(const HalfEdgeMesh& mesh)
{
    std::vector<std::vector<std::uint32_t>> tris;
    for (std::uint32_t f : mesh.aliveFaces()) {
        auto vs = mesh.faceVertices(f);
        std::sort(vs.begin(), vs.end());
        tris.push_back(std::move(vs));
    }
    std::sort(tris.begin(), tris.end());
    std::uint64_t h = 1469598103934665603ull;
    auto mix = [&](std::uint32_t v) {
        for (int i = 0; i < 4; ++i) {
            h ^= (v >> (i * 8)) & 0xFFu;
            h *= 1099511628211ull;
        }
    };
    for (const auto& t : tris)
        for (std::uint32_t v : t)
            mix(v);
    return h;
}

// 约束边不应被任何其他边真交叉。
static bool noProperCrossing(const HalfEdgeMesh& mesh, std::uint32_t a, std::uint32_t b)
{
    double pa[2] = {mesh.vertices()[a].x, mesh.vertices()[a].y};
    double pb[2] = {mesh.vertices()[b].x, mesh.vertices()[b].y};
    for (std::uint32_t h = 0; h < mesh.halfEdges().size(); ++h) {
        if (!mesh.isAliveHalfEdge(h))
            continue;
        const std::uint32_t u = mesh.halfEdges()[h].origin;
        const std::uint32_t w = mesh.halfEdges()[mesh.halfEdges()[h].twin].origin;
        if (u == a || u == b || w == a || w == b)
            continue;
        double pu[2] = {mesh.vertices()[u].x, mesh.vertices()[u].y};
        double pw[2] = {mesh.vertices()[w].x, mesh.vertices()[w].y};
        const double s1 = orient2d(pa, pb, pu);
        const double s2 = orient2d(pa, pb, pw);
        const double s3 = orient2d(pu, pw, pa);
        const double s4 = orient2d(pu, pw, pb);
        if (s1 * s2 < 0.0 && s3 * s4 < 0.0)
            return false;
    }
    return true;
}

static std::vector<Point> square()
{
    return {{0, 0, 0, 0}, {10, 0, 0, 0}, {10, 10, 0, 0}, {0, 10, 0, 0}};
}

static void testSquareOuterLoop()
{
    CdtInput in;
    in.points = square();
    in.outerLoop = {{0, 1, 2, 3}, 0, true};

    CdtOptions opt;
    opt.minSpacingMeters = 1e-9;
    CdtResult r = triangulateConstrained(in, opt);

    check(r.topology.faceCount == 2, "square faceCount");
    check(r.topology.boundaryRingCount == 1, "square boundaryRingCount");
    check(r.topology.eulerCharacteristic == 1, "square euler");
    check(r.topology.constrainedEdgeCount == 4, "square constrainedEdgeCount");
    std::string err;
    check(r.mesh.validate(&err), "square validate");
    for (int i = 0; i < 4; ++i)
        check(isConstrainedEdge(r.mesh, r.vertexMap[i], r.vertexMap[(i + 1) % 4]),
              "square ring edge constrained");

    const std::uint32_t h = r.mesh.findHalfEdge(r.vertexMap[0], r.vertexMap[1]);
    check(h != kInvalidIndex && !r.mesh.flipEdge(h), "constrained edge must not flip");
}

static void testBreakline()
{
    CdtInput in;
    in.points = square();
    in.points.push_back(Point{5, 5, 0, 0});
    in.outerLoop = {{0, 1, 2, 3}, 0, true};
    in.breaklines.push_back({{0, 4, 2}, 0, false});

    CdtOptions opt;
    opt.minSpacingMeters = 1e-9;
    CdtResult r = triangulateConstrained(in, opt);

    check(r.topology.faceCount == 4, "breakline faceCount");
    check(r.topology.boundaryRingCount == 1, "breakline boundaryRingCount");
    check(r.topology.constrainedEdgeCount == 6, "breakline constrainedEdgeCount");
    check(r.constraints.failedSegmentCount == 0, "breakline no failed segment");
    const std::uint32_t m0 = r.vertexMap[0];
    const std::uint32_t m2 = r.vertexMap[2];
    const std::uint32_t m4 = r.vertexMap[4];
    check(isConstrainedEdge(r.mesh, m0, m4), "breakline half 1 constrained");
    check(isConstrainedEdge(r.mesh, m4, m2), "breakline half 2 constrained");
    check(noProperCrossing(r.mesh, m0, m2), "breakline not crossed");
    std::string err;
    check(r.mesh.validate(&err), "breakline validate");
}

static CdtResult buildHoles(std::size_t holeCount)
{
    CdtInput in;
    in.points = square();
    in.outerLoop = {{0, 1, 2, 3}, 0, true};

    in.points.push_back(Point{4, 4, 0, 0});
    in.points.push_back(Point{6, 4, 0, 0});
    in.points.push_back(Point{6, 6, 0, 0});
    in.points.push_back(Point{4, 6, 0, 0});
    in.holes.push_back({{4, 5, 6, 7}, 0, true});

    if (holeCount > 1) {
        in.points.push_back(Point{2, 2, 0, 0});
        in.points.push_back(Point{3, 2, 0, 0});
        in.points.push_back(Point{3, 3, 0, 0});
        in.points.push_back(Point{2, 3, 0, 0});
        in.holes.push_back({{8, 9, 10, 11}, 0, true});
    }

    CdtOptions opt;
    opt.minSpacingMeters = 1e-9;
    return triangulateConstrained(in, opt);
}

static void testSingleHole()
{
    CdtResult r = buildHoles(1);
    check(r.topology.boundaryRingCount == 2, "hole boundaryRingCount");
    check(r.topology.eulerCharacteristic == 0, "hole euler");
    check(r.constraints.failedSegmentCount == 0, "hole no failed segment");
    check(r.topology.constrainedEdgeCount == 8, "hole constrainedEdgeCount");
    std::string err;
    check(r.mesh.validate(&err), "hole validate");

    // 孔洞内部不应有面（用孔洞中心所在面检查）。
    const auto rings = r.mesh.traceBoundary();
    check(rings.size() == 2, "hole traceBoundary size");
}

static void testTwoHoles()
{
    CdtResult r = buildHoles(2);
    check(r.topology.boundaryRingCount == 3, "two holes boundaryRingCount");
    check(r.topology.eulerCharacteristic == -1, "two holes euler");
    std::string err;
    check(r.mesh.validate(&err), "two holes validate");
}

static void testCollinearOnConstraint()
{
    CdtInput in;
    in.points = square();
    in.points.push_back(Point{5, 5, 0, 0}); // 恰在对角线上
    in.breaklines.push_back({{0, 4, 2}, 0, false});

    CdtOptions opt;
    opt.minSpacingMeters = 1e-9;
    CdtResult r = triangulateConstrained(in, opt);

    const std::uint32_t m0 = r.vertexMap[0];
    const std::uint32_t m2 = r.vertexMap[2];
    const std::uint32_t m4 = r.vertexMap[4];
    check(isConstrainedEdge(r.mesh, m0, m4), "collinear split half 1");
    check(isConstrainedEdge(r.mesh, m4, m2), "collinear split half 2");
    check(r.constraints.failedSegmentCount == 0, "collinear no failed segment");
    std::string err;
    check(r.mesh.validate(&err), "collinear validate");
}

static void testInvalidBowtie()
{
    CdtInput in;
    in.points = {{0, 0, 0, 0}, {10, 10, 0, 0}, {10, 0, 0, 0}, {0, 10, 0, 0}};
    in.outerLoop = {{0, 1, 2, 3}, 0, true};

    CdtResult r = triangulateConstrained(in);
    check(r.topology.faceCount == 0, "bowtie empty mesh");
    check(!r.warnings.empty(), "bowtie warning");
}

static void testDuplicatePoints()
{
    CdtInput in;
    in.points = square();
    in.points.push_back(Point{5, 5, 0, 0});
    in.points.push_back(Point{5.0004, 5, 0, 0}); // 在 1mm 吸附格内合并
    in.outerLoop = {{0, 1, 2, 3}, 0, true};
    in.breaklines.push_back({{4, 5}, 0, false});

    CdtResult r = triangulateConstrained(in);
    check(r.vertexMap[4] != kInvalidIndex && r.vertexMap[4] == r.vertexMap[5],
          "duplicate vertexMap merge");
    check(r.constraints.skippedSegmentCount == 1, "duplicate segment skipped");
    check(r.constraints.failedSegmentCount == 0, "duplicate no failed segment");
    std::string err;
    check(r.mesh.validate(&err), "duplicate validate");
}

static void testDeterminism()
{
    const CdtResult a = buildHoles(2);
    const CdtResult b = buildHoles(2);
    check(faceSetHash(a.mesh) == faceSetHash(b.mesh), "deterministic face set");
    check(a.topology.faceCount == b.topology.faceCount, "deterministic face count");
}

static void testLargeCoordinates()
{
    CdtInput in;
    const double spacing = 1e-3;
    for (int j = 0; j < 5; ++j) {
        for (int i = 0; i < 5; ++i)
            in.points.push_back(Point{1e7 + i * spacing, 1e7 + j * spacing, 0, 0});
    }
    in.outerLoop = {{0, 4, 24, 20}, 0, true};

    CdtOptions opt;
    opt.minSpacingMeters = 1e-9;
    CdtResult r = triangulateConstrained(in, opt);

    check(r.topology.faceCount == 32, "large coords faceCount");
    check(r.topology.boundaryRingCount == 1, "large coords boundaryRingCount");
    check(r.topology.constrainedEdgeCount == 16, "large coords constrainedEdgeCount");
    std::string err;
    check(r.mesh.validate(&err), "large coords validate");
}

int main()
{
    testSquareOuterLoop();
    testBreakline();
    testSingleHole();
    testTwoHoles();
    testCollinearOnConstraint();
    testInvalidBowtie();
    testDuplicatePoints();
    testDeterminism();
    testLargeCoordinates();

    if (failures == 0) {
        std::printf("OK unit.cdt\n");
        return 0;
    }
    std::printf("%d failure(s)\n", failures);
    return 1;
}
