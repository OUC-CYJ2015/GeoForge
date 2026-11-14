// geoforge-service：HTTP 后端。
// Phase 2：项目 API（CRUD）、异步作业队列（ExportMesh + 可选 ExportImage）、
// 前端 dist 自动识别、TIN 可视化测试台接口保留。

#include "geoforge/tin/cdt.h"
#include "workspace.h"
#include "api.h"

#include "geoforge/error_codes.h"

#include <httplib.h>
#include <nlohmann/json.hpp>

#ifdef _WIN32
#include <windows.h>
#endif

#include <cstdint>
#include <cstdlib>
#include <exception>
#include <filesystem>
#include <iostream>
#include <string>
#include <vector>

#ifndef GEOFORGE_WEB_ROOT
#define GEOFORGE_WEB_ROOT "frontend/web"
#endif
#ifndef GEOFORGE_PROJECTS_ROOT_DEFAULT
#define GEOFORGE_PROJECTS_ROOT_DEFAULT "workspace/projects"
#endif

namespace fs = std::filesystem;
using nlohmann::json;

namespace {

using geoforge::tin::CdtInput;
using geoforge::tin::CdtOptions;
using geoforge::tin::HalfEdgeMesh;
using geoforge::tin::Point;
using geoforge::tin::Polyline;

struct BadRequest : std::runtime_error { using std::runtime_error::runtime_error; };

Point parsePoint(const json& j) {
    Point p;
    if (j.is_array()) {
        if (j.size() < 2) throw BadRequest("point 数组至少需要 [x, y]");
        p.x = j.at(0).get<double>();
        p.y = j.at(1).get<double>();
        if (j.size() >= 3) p.z = j.at(2).get<double>();
    } else if (j.is_object()) {
        p.x = j.at("x").get<double>();
        p.y = j.at("y").get<double>();
        p.z = j.value("z", 0.0);
    } else throw BadRequest("point 必须是 [x,y(,z)] 数组或 {x,y,z} 对象");
    return p;
}

Polyline parsePolyline(const json& j, std::size_t pointCount, const char* what) {
    Polyline pl;
    pl.indices = j.at("indices").get<std::vector<std::uint32_t>>();
    pl.closed = j.value("closed", false);
    pl.attribute = j.value("attribute", 0u);
    for (std::uint32_t idx : pl.indices)
        if (idx >= pointCount) throw BadRequest(std::string(what) + " 引用了越界点索引 " + std::to_string(idx));
    return pl;
}

json meshToJson(const HalfEdgeMesh& mesh) {
    const auto& vertices = mesh.vertices();
    const auto& halfEdges = mesh.halfEdges();
    std::vector<std::uint32_t> remap(vertices.size(), geoforge::tin::kInvalidIndex);
    json jverts = json::array();
    for (std::uint32_t i = 0; i < vertices.size(); ++i) {
        if (!mesh.isAliveVertex(i)) continue;
        remap[i] = static_cast<std::uint32_t>(jverts.size());
        jverts.push_back({vertices[i].x, vertices[i].y, vertices[i].z});
    }
    json jtris = json::array();
    for (std::uint32_t f : mesh.aliveFaces()) {
        auto fv = mesh.faceVertices(f);
        if (fv.size() == 3) jtris.push_back({remap[fv[0]], remap[fv[1]], remap[fv[2]]});
    }
    json jcedges = json::array();
    for (std::uint32_t h = 0; h < halfEdges.size(); ++h) {
        const auto& he = halfEdges[h];
        if (!mesh.isAliveHalfEdge(h) || !(he.flags & geoforge::tin::edge_flags::kConstrained)) continue;
        if (he.twin != geoforge::tin::kInvalidIndex && h > he.twin) continue;
        std::uint32_t dest = halfEdges[he.twin].origin;
        jcedges.push_back({remap[he.origin], remap[dest]});
    }
    json jloops = json::array();
    for (const auto& loop : mesh.traceBoundary()) {
        json jloop = json::array();
        for (std::uint32_t v : loop) jloop.push_back(remap[v]);
        jloops.push_back(std::move(jloop));
    }
    return {{"vertices", std::move(jverts)},
            {"triangles", std::move(jtris)},
            {"constrainedEdges", std::move(jcedges)},
            {"boundaryLoops", std::move(jloops)}};
}

json triangulate(const json& req) {
    CdtInput input;
    for (const auto& jp : req.at("points")) input.points.push_back(parsePoint(jp));
    const std::size_t n = input.points.size();
    for (const auto& jl : req.value("breaklines", json::array()))
        input.breaklines.push_back(parsePolyline(jl, n, "breakline"));
    for (const auto& jl : req.value("holes", json::array()))
        input.holes.push_back(parsePolyline(jl, n, "hole"));
    if (req.contains("outerLoop") && req["outerLoop"].is_object())
        input.outerLoop = parsePolyline(req["outerLoop"], n, "outerLoop");
    CdtOptions opts;
    if (req.contains("options") && req["options"].is_object()) {
        const json& o = req["options"];
        opts.minSpacingMeters = o.value("minSpacingMeters", opts.minSpacingMeters);
        opts.normalizeCoordinates = o.value("normalizeCoordinates", opts.normalizeCoordinates);
        opts.clipOutsideOuterLoop = o.value("clipOutsideOuterLoop", opts.clipOutsideOuterLoop);
    }
    auto result = geoforge::tin::triangulateConstrained(input, opts);
    json res = meshToJson(result.mesh);
    res["ok"] = true;
    res["topology"] = {{"vertexCount", result.topology.vertexCount},
                       {"edgeCount", result.topology.edgeCount},
                       {"faceCount", result.topology.faceCount},
                       {"boundaryRingCount", result.topology.boundaryRingCount},
                       {"constrainedEdgeCount", result.topology.constrainedEdgeCount},
                       {"eulerCharacteristic", result.topology.eulerCharacteristic}};
    res["quality"] = {{"minAngleDeg", result.quality.minAngleDeg}, {"maxEdgeMeters", result.quality.maxEdgeMeters}};
    res["constraints"] = {{"segmentCount", result.constraints.segmentCount},
                          {"recoveredSegmentCount", result.constraints.recoveredSegmentCount},
                          {"skippedSegmentCount", result.constraints.skippedSegmentCount},
                          {"failedSegmentCount", result.constraints.failedSegmentCount}};
    res["warnings"] = result.warnings;
    res["vertexMap"] = result.vertexMap;
    return res;
}

void sendJson(httplib::Response& res, int status, const json& body) {
    res.status = status;
    res.set_content(body.dump(), "application/json; charset=utf-8");
}

std::string envOr(const char* name, const std::string& fallback = {}) {
    const char* v = std::getenv(name);
    return (v && *v) ? std::string(v) : fallback;
}

bool isLoopbackHost(const std::string& host) {
    return host == "127.0.0.1" || host == "localhost" ||
           host == "::1" || host == "0:0:0:0:0:0:0:1";
}

} // namespace

int main(int argc, char** argv) {
#ifdef _WIN32
    SetConsoleOutputCP(CP_UTF8);
#endif

    std::string host = "127.0.0.1";
    int port = 8080;
    std::string webRoot = GEOFORGE_WEB_ROOT;
    std::string projectsRoot = GEOFORGE_PROJECTS_ROOT_DEFAULT;
    std::string authToken = envOr("GEOFGE_SERVICE_TOKEN");

    for (int i = 1; i < argc; ++i) {
        const std::string arg = argv[i];
        auto next = [&](const std::string& name) -> std::string {
            if (i + 1 >= argc) {
                std::cerr << "参数 " << name << " 缺少值\n";
                std::exit(2);
            }
            return argv[++i];
        };
        if (arg == "--port") port = std::atoi(next("--port").c_str());
        else if (arg == "--host") host = next("--host");
        else if (arg == "--web-root") webRoot = next("--web-root");
        else if (arg == "--workspace") projectsRoot = next("--workspace");
        else if (arg == "--token") authToken = next("--token");
        else {
            std::cerr << "用法: geoforge-service [--host 127.0.0.1] [--port 8080]\n"
                      << "                       [--web-root PATH] [--workspace PATH]\n"
                      << "                       [--token TOKEN]\n";
            return 2;
        }
    }

    // 工作区：默认工作区根为 --workspace；GEOFGE_WORKSPACES 可配置多工作区与配额。
    auto workspaces = geoforge::service::WorkspaceRegistry::create(projectsRoot, authToken);

    // 访问令牌：监听非本机地址时必须启用鉴权；本机未设置时保留便捷开发模式。
    if (!workspaces.authEnabled() && !isLoopbackHost(host)) {
        std::cerr << "[geo] 拒绝启动：监听 " << host << " 时必须提供访问令牌。\n"
                  << "      请使用 --token <token> 或设置 GEOFGE_SERVICE_TOKEN / GEOFGE_WORKSPACES。\n";
        return 2;
    }

    // 项目根目录
    std::error_code ec;
    fs::create_directories(projectsRoot, ec);
    workspaces.startAll();

    // 前端静态目录：dist 优先
    std::string serveRoot = webRoot;
    auto distIndex = fs::path(webRoot) / "dist" / "index.html";
    if (fs::exists(distIndex, ec)) {
        serveRoot = (fs::path(webRoot) / "dist").string();
        std::cout << "[geo] 检测到前端 dist，托管: " << serveRoot << '\n';
    } else {
        std::cout << "[geo] 未检测到前端 dist，直接托管: " << webRoot
                  << "  （如需最新前端请先 cd frontend/web && npm run build）\n";
    }

    // 工作区已在上方启动：扫描项目并启动各自队列

    httplib::Server svr;

    // 健康检查
    svr.Get("/api/health", [](const httplib::Request&, httplib::Response& res) {
        sendJson(res, 200, {{"ok", true}, {"service", "geoforge-service"}, {"version", "0.2.0"}});
    });
    svr.Get("/api/v1/health", [](const httplib::Request&, httplib::Response& res) {
        sendJson(res, 200, {{"ok", true}, {"service", "geoforge-service"}, {"version", "0.2.0"}});
    });

    // /api/* 访问令牌校验（健康检查除外）
    geoforge::service::registerAuthGuard(svr, workspaces);

    // TIN 测试台接口（保留）
    svr.Post("/api/tin/triangulate", [](const httplib::Request& req, httplib::Response& res) {
        json body;
        try { body = json::parse(req.body); }
        catch (const std::exception& e) { sendJson(res, 400, {{"ok", false}, {"error", std::string("JSON 解析失败: ") + e.what()}}); return; }
        try { sendJson(res, 200, triangulate(body)); }
        catch (const BadRequest& e) { sendJson(res, 400, {{"ok", false}, {"error", e.what()}}); }
        catch (const std::exception& e) { sendJson(res, 500, {{"ok", false}, {"error", std::string("构网内部错误: ") + e.what()}}); }
    });

    // Phase 2：项目 API
    geoforge::service::registerProjectRoutes(svr, workspaces);

    // 静态托管
    if (!svr.set_mount_point("/", serveRoot)) {
        std::cerr << "静态目录不可用: " << serveRoot << "\n";
        workspaces.stopAll();
        return 1;
    }

    std::cout << "geoforge-service 已启动: http://" << host << ':' << port
              << "  (静态目录: " << serveRoot << ")\n";
    if (!workspaces.authEnabled()) {
        std::cout << "[geo] 鉴权：未启用（仅本机开发模式，单工作区）\n";
    } else {
        std::cout << "[geo] 鉴权：已启用（" << workspaces.size()
                  << " 个工作区；Bearer / X-GeoForge-Token / ?token=）\n";
    }

    bool ok = svr.listen(host, port);
    workspaces.stopAll();
    return ok ? 0 : 1;
}
