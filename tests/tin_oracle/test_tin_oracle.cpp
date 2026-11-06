// TinMesher（旧 EICAD 引擎 DLL）运行时对照夹具。
//
// 目的：把旧引擎"经过验证的功能集与鲁棒性知识"变成可执行的测试基准。同一组输入分别交给
// GeoForge CDT 与部署中的 EiTinMesher8.dll，比较 V/E/F/B、包围盒、三角形总面积与最小角。
//
// 约束：
//  - 仅在 Windows 且 GEOFORGE_LEGACY_TIN_INCLUDE / GEOFORGE_LEGACY_TIN_DLL 均存在时构建；
//  - 通过 LoadLibraryW + GetProcAddress("TinMesher") 动态调用，避免链接期依赖；
//  - verifyVersion() 失败视为 ABI 不匹配，整组 SKIP（不判失败），并打印旧引擎错误串。

#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

#include "ITinMesher.h"

#include <geoforge/tin/cdt.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <string>
#include <vector>

using namespace geoforge::tin;
using tinmesher::ITinMesh;
using tinmesher::ITinMesher;

static int failures = 0;
static int comparedCases = 0;
static int skippedCases = 0;

// 旧引擎内部在部分环境下会触发访问违例（实测 4.00/5.51 多份构建一致，与输入无关），
// 这里用 SEH 把 buildTin 的崩溃隔离成"跳过"，避免整个测试进程退出。
static bool safeBuildTin(ITinMesh* tin, int mode)
{
    __try {
        return tin->buildTin(mode);
    } __except (EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

static LONG WINAPI crashFilter(EXCEPTION_POINTERS* ep)
{
    const EXCEPTION_RECORD* er = ep->ExceptionRecord;
    MEMORY_BASIC_INFORMATION mbi{};
    wchar_t path[MAX_PATH] = L"?";
    if (VirtualQuery(er->ExceptionAddress, &mbi, sizeof(mbi)) != 0)
        GetModuleFileNameW(static_cast<HMODULE>(mbi.AllocationBase), path, MAX_PATH);
    std::printf("CRASH code=0x%08lX addr=%p module=%ls\n", er->ExceptionCode,
                er->ExceptionAddress, path);
    return EXCEPTION_CONTINUE_SEARCH;
}

static void check(bool ok, const std::string& what)
{
    if (!ok) {
        std::printf("FAIL %s\n", what.c_str());
        ++failures;
    }
}

static std::string narrow(const wchar_t* w)
{
    if (!w || !*w)
        return {};
    const int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, nullptr, 0, nullptr, nullptr);
    if (n <= 1)
        return {};
    std::string s(static_cast<std::size_t>(n - 1), '\0');
    WideCharToMultiByte(CP_UTF8, 0, w, -1, s.data(), n, nullptr, nullptr);
    return s;
}

// 拓扑与几何摘要：两侧用同一口径计算，便于逐项对照。
struct Summary {
    int V = 0;
    int E = 0;
    int F = 0;
    int B = 0;
    double area = 0.0;
    double minAngleDeg = 0.0;
    double minx = 0.0, miny = 0.0, maxx = 0.0, maxy = 0.0;
};

static double minAngleOfTriangle(const double* p0, const double* p1, const double* p2)
{
    const double dx[3] = {p1[0] - p0[0], p2[0] - p1[0], p0[0] - p2[0]};
    const double dy[3] = {p1[1] - p0[1], p2[1] - p1[1], p0[1] - p2[1]};
    double len2[3];
    for (int i = 0; i < 3; ++i)
        len2[i] = dx[i] * dx[i] + dy[i] * dy[i];
    double best = 180.0;
    for (int i = 0; i < 3; ++i) {
        const int j = (i + 1) % 3;
        // 顶点 i 处的内角：邻边为 (i->j) 与 (i->i-1)，即 len2[i] 与 len2[(i+2)%3]。
        const double a = std::sqrt(len2[i]);
        const double b = std::sqrt(len2[(i + 2) % 3]);
        const double c = std::sqrt(len2[j]);
        if (a <= 0.0 || b <= 0.0)
            continue;
        double cosv = (a * a + b * b - c * c) / (2.0 * a * b);
        cosv = std::max(-1.0, std::min(1.0, cosv));
        best = std::min(best, std::acos(cosv) * 180.0 / 3.14159265358979323846);
    }
    return best;
}

static bool readLegacy(ITinMesh* tin, Summary& s)
{
    if (!tin || !tin->hasTin())
        return false;
    s.V = tin->numPoints();
    s.E = tin->numEdges();
    s.F = tin->numFaces();
    s.B = 2 - (s.V - s.E + s.F);

    std::vector<double> coords(static_cast<std::size_t>(s.V) * 3, 0.0);
    for (int i = 0; i < s.V; ++i)
        tin->xyzCoords(i, &coords[static_cast<std::size_t>(i) * 3]);

    if (s.V > 0) {
        s.minx = s.maxx = coords[0];
        s.miny = s.maxy = coords[1];
    }
    for (int i = 0; i < s.V; ++i) {
        const double x = coords[static_cast<std::size_t>(i) * 3];
        const double y = coords[static_cast<std::size_t>(i) * 3 + 1];
        s.minx = std::min(s.minx, x);
        s.maxx = std::max(s.maxx, x);
        s.miny = std::min(s.miny, y);
        s.maxy = std::max(s.maxy, y);
    }

    s.minAngleDeg = s.F > 0 ? 180.0 : 0.0;
    const int* faces = s.F > 0 ? tin->faceList() : nullptr;
    for (int f = 0; f < s.F && faces; ++f) {
        const double* p[3];
        for (int k = 0; k < 3; ++k)
            p[k] = &coords[static_cast<std::size_t>(faces[f * 3 + k]) * 3];
        s.area += std::fabs((p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) -
                            (p[2][0] - p[0][0]) * (p[1][1] - p[0][1])) * 0.5;
        s.minAngleDeg = std::min(s.minAngleDeg, minAngleOfTriangle(p[0], p[1], p[2]));
    }
    if (s.F == 0)
        s.minAngleDeg = 0.0;
    return true;
}

static Summary summarizeOurs(const CdtResult& r)
{
    Summary s;
    s.V = static_cast<int>(r.topology.vertexCount);
    s.E = static_cast<int>(r.topology.edgeCount);
    s.F = static_cast<int>(r.topology.faceCount);
    s.B = static_cast<int>(r.topology.boundaryRingCount);

    bool first = true;
    for (std::uint32_t f : r.mesh.aliveFaces()) {
        const std::vector<std::uint32_t> vs = r.mesh.faceVertices(f);
        if (vs.size() != 3)
            continue;
        double p[3][3];
        for (int k = 0; k < 3; ++k) {
            const HalfEdgeMesh::Vertex& v = r.mesh.vertices()[vs[k]];
            p[k][0] = v.x;
            p[k][1] = v.y;
            p[k][2] = v.z;
            if (first) {
                s.minx = s.maxx = v.x;
                s.miny = s.maxy = v.y;
                first = false;
            } else {
                s.minx = std::min(s.minx, v.x);
                s.maxx = std::max(s.maxx, v.x);
                s.miny = std::min(s.miny, v.y);
                s.maxy = std::max(s.maxy, v.y);
            }
        }
        s.area += std::fabs((p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) -
                            (p[2][0] - p[0][0]) * (p[1][1] - p[0][1])) * 0.5;
        s.minAngleDeg = std::min(s.minAngleDeg, minAngleOfTriangle(p[0], p[1], p[2]));
    }
    if (s.F == 0)
        s.minAngleDeg = 0.0;
    return s;
}

static bool almostEqual(double a, double b, double relEps, double absEps)
{
    return std::fabs(a - b) <= std::max(absEps, relEps * std::max(std::fabs(a), std::fabs(b)));
}

static void compare(const char* name, const Summary& legacy, const Summary& ours)
{
    const std::string tag(name);
    const int before = failures;
    check(legacy.V == ours.V, tag + " V: legacy=" + std::to_string(legacy.V) +
                                  " ours=" + std::to_string(ours.V));
    check(legacy.E == ours.E, tag + " E: legacy=" + std::to_string(legacy.E) +
                                  " ours=" + std::to_string(ours.E));
    check(legacy.F == ours.F, tag + " F: legacy=" + std::to_string(legacy.F) +
                                  " ours=" + std::to_string(ours.F));
    check(legacy.B == ours.B, tag + " B: legacy=" + std::to_string(legacy.B) +
                                  " ours=" + std::to_string(ours.B));
    check(almostEqual(legacy.area, ours.area, 1e-9, 1e-9),
          tag + " 面积: legacy=" + std::to_string(legacy.area) +
              " ours=" + std::to_string(ours.area));
    check(almostEqual(legacy.minx, ours.minx, 1e-12, 1e-9) &&
              almostEqual(legacy.maxx, ours.maxx, 1e-12, 1e-9) &&
              almostEqual(legacy.miny, ours.miny, 1e-12, 1e-9) &&
              almostEqual(legacy.maxy, ours.maxy, 1e-12, 1e-9),
          tag + " 包围盒不一致");
    check(std::fabs(legacy.minAngleDeg - ours.minAngleDeg) <= 1e-6,
          tag + " 最小角: legacy=" + std::to_string(legacy.minAngleDeg) +
              " ours=" + std::to_string(ours.minAngleDeg));
    if (failures == before)
        std::printf("OK %s: V=%d E=%d F=%d B=%d area=%.6f minAngle=%.6f\n", name, ours.V,
                    ours.E, ours.F, ours.B, ours.area, ours.minAngleDeg);
}

static std::vector<double> ringCoords(const CdtInput& in, const geoforge::tin::Polyline& p)
{
    std::vector<double> out;
    out.reserve(p.indices.size() * 3);
    for (std::uint32_t idx : p.indices) {
        out.push_back(in.points[idx].x);
        out.push_back(in.points[idx].y);
        out.push_back(in.points[idx].z);
    }
    return out;
}

static void runCase(const char* name, ITinMesher* mesher, const CdtInput& in,
                    const CdtOptions& opt)
{
    ITinMesh* tin = mesher->createTinMesh();
    if (!tin) {
        check(false, std::string(name) + " createTinMesh 失败");
        ++skippedCases;
        return;
    }

    std::vector<double> pts;
    pts.reserve(in.points.size() * 3);
    for (const Point& p : in.points) {
        pts.push_back(p.x);
        pts.push_back(p.y);
        pts.push_back(p.z);
    }
    tin->addDiscretePoints(pts.data(), static_cast<int>(in.points.size()));

    if (!in.outerLoop.indices.empty()) {
        const std::vector<double> ring = ringCoords(in, in.outerLoop);
        tin->setOutterLoop(ring.data(), static_cast<int>(in.outerLoop.indices.size()), 0,
                           ITinMesh::kOutterMost);
    }
    for (const geoforge::tin::Polyline& h : in.holes) {
        const std::vector<double> ring = ringCoords(in, h);
        tin->addHole(ring.data(), static_cast<int>(h.indices.size()), 0);
    }
    for (const geoforge::tin::Polyline& brk : in.breaklines) {
        const std::vector<double> buf = ringCoords(in, brk);
        tin->addFeatureLine(buf.data(), static_cast<int>(brk.indices.size()), 0);
    }

    // 只请求实际写入过的数据类别，避免旧引擎进入未使用子系统。
    int mode = ITinMesh::kDPoints;
    if (!in.outerLoop.indices.empty())
        mode |= ITinMesh::kOutterLoop;
    if (!in.holes.empty())
        mode |= ITinMesh::kHoles;
    if (!in.breaklines.empty())
        mode |= ITinMesh::kFeatureLines;

    if (!safeBuildTin(tin, mode)) {
        std::printf("SKIP %s: 旧引擎 buildTin 失败或内部异常（该部署 DLL 无法在独立进程中使用）: %s\n",
                    name, narrow(mesher->errorString()).c_str());
        ++skippedCases;
        tin->unref();
        return;
    }

    Summary legacy;
    if (!readLegacy(tin, legacy)) {
        std::printf("SKIP %s: 旧引擎未产出 TIN: %s\n", name,
                    narrow(mesher->errorString()).c_str());
        ++skippedCases;
        tin->unref();
        return;
    }

    const CdtResult ours = triangulateConstrained(in, opt);
    compare(name, legacy, summarizeOurs(ours));
    ++comparedCases;
    tin->unref();
}

int main()
{
    std::setvbuf(stdout, nullptr, _IONBF, 0);
    SetUnhandledExceptionFilter(crashFilter);
    // 允许用环境变量临时切换到另一份部署 DLL（便于排查不同构建）。
    const wchar_t* dllPath = GEOFORGE_LEGACY_TIN_DLL;
    wchar_t envPath[MAX_PATH];
    if (GetEnvironmentVariableW(L"GEOFORGE_TIN_ORACLE_DLL", envPath, MAX_PATH) > 0)
        dllPath = envPath;
    HMODULE mod = LoadLibraryW(dllPath);
    if (!mod) {
        std::printf("SKIP tin.oracle: 无法加载 %ls (GetLastError=%lu)\n", dllPath,
                    GetLastError());
        return 0;
    }
    using TinMesherFn = ITinMesher*(__cdecl*)();
    auto fn = reinterpret_cast<TinMesherFn>(GetProcAddress(mod, "TinMesher"));
    if (!fn) {
        std::printf("SKIP tin.oracle: 未找到导出符号 TinMesher\n");
        FreeLibrary(mod);
        return 0;
    }
    ITinMesher* mesher = fn();
    if (!mesher) {
        std::printf("SKIP tin.oracle: TinMesher() 返回空\n");
        FreeLibrary(mod);
        return 0;
    }
    if (!mesher->verifyVersion()) {
        std::printf("SKIP tin.oracle: 头文件与 DLL 版本不匹配 (dll=%ls): %s\n",
                    mesher->dllVersion() ? mesher->dllVersion() : L"",
                    narrow(mesher->errorString()).c_str());
        FreeLibrary(mod);
        return 0;
    }
    std::printf("tin.oracle: 旧引擎版本 %ls\n",
                mesher->dllVersion() ? mesher->dllVersion() : L"");

    CdtOptions opt;

    // 1) 正方形外环：仅恢复 4 条边界约束。
    {
        CdtInput in;
        in.points = {{0, 0, 0, 0}, {10, 0, 0, 0}, {10, 10, 0, 0}, {0, 10, 0, 0}};
        in.outerLoop = {{0, 1, 2, 3}, 0, true};
        runCase("正方形外环", mesher, in, opt);
    }

    // 2) 中心点 + 对角断裂线。
    {
        CdtInput in;
        in.points = {{0, 0, 0, 0}, {10, 0, 0, 0}, {10, 10, 0, 0}, {0, 10, 0, 0},
                     {5, 5, 0, 0}};
        in.outerLoop = {{0, 1, 2, 3}, 0, true};
        in.breaklines.push_back({{0, 4, 2}, 0, false});
        runCase("中心点+断裂线", mesher, in, opt);
    }

    // 3) 外环 + 内部孔洞。
    {
        CdtInput in;
        in.points = {{0, 0, 0, 0}, {10, 0, 0, 0}, {10, 10, 0, 0}, {0, 10, 0, 0},
                     {4, 4, 0, 0}, {6, 4, 0, 0}, {6, 6, 0, 0}, {4, 6, 0, 0}};
        in.outerLoop = {{0, 1, 2, 3}, 0, true};
        in.holes.push_back({{4, 5, 6, 7}, 0, true});
        runCase("外环+孔洞", mesher, in, opt);
    }

    // 4) 大坐标 5x5 规则网格（1e7 附近，毫米间距）+ 外环。
    {
        CdtInput in;
        const double spacing = 1e-3;
        for (int j = 0; j < 5; ++j)
            for (int i = 0; i < 5; ++i)
                in.points.push_back(Point{1e7 + i * spacing, 1e7 + j * spacing, 0, 0});
        in.outerLoop = {{0, 4, 24, 20}, 0, true};
        CdtOptions large;
        large.minSpacingMeters = 1e-9;
        runCase("大坐标 5x5 网格", mesher, in, large);
    }

    FreeLibrary(mod);

    if (failures != 0) {
        std::printf("tin.oracle: %d 项不一致\n", failures);
        return 1;
    }
    if (comparedCases > 0) {
        std::printf("tin.oracle: 与旧 TinMesher 的 %d 组对照全部一致\n", comparedCases);
    } else {
        std::printf("tin.oracle: 旧引擎不可用，%d 组全部跳过（夹具已完整执行到 buildTin）\n",
                    skippedCases);
    }
    return 0;
}
