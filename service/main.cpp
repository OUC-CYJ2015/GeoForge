// geoforge-service：HTTP 后端。当前承载 TIN 可视化测试台接口——构网在服务端执行，
// 浏览器只负责交互布点与结果展示（README §1 非目标：重计算不放进浏览器）。
#include "geoforge/tin/cdt.h"

#include <httplib.h>
#include <nlohmann/json.hpp>

#ifdef _WIN32
#include <windows.h>
#endif

#include <cstdint>
#include <exception>
#include <iostream>
#include <string>
#include <vector>

#ifndef GEOFORGE_WEB_ROOT
#define GEOFORGE_WEB_ROOT "frontend/web"
#endif

namespace {

using nlohmann::json;
using geoforge::tin::CdtInput;
using geoforge::tin::CdtOptions;
using geoforge::tin::HalfEdgeMesh;
using geoforge::tin::Point;
using geoforge::tin::Polyline;

// 输入校验失败 -> HTTP 400。
struct BadRequest : std::runtime_error {
    using std::runtime_error::runtime_error;
};

Point parsePoint(const json& j)
{
    Point p;
    if (j.is_array()) {
        if (j.size() < 2)
            throw BadRequest("point 数组至少需要 [x, y]");
        p.x = j.at(0).get<double>();
        p.y = j.at(1).get<double>();
        if (j.size() >= 3)
            p.z = j.at(2).get<double>();
    } else if (j.is_object()) {
        p.x = j.at("x").get<double>();
        p.y = j.at("y").get<double>();
        p.z = j.value("z", 0.0);
    } else {
        throw BadRequest("point 必须是 [x,y(,z)] 数组或 {x,y,z} 对象");
    }
    return p;
}

Polyline parsePolyline(const json& j, std::size_t pointCount, const char* what)
{
    Polyline pl;
    pl.indices = j.at("indices").get<std::vector<std::uint32_t>>();
    pl.closed = j.value("closed", false);
    pl.attribute = j.value("attribute", 0u);
    for (std::uint32_t idx : pl.indices) {
        if (idx >= pointCount)
            throw BadRequest(std::string(what) + " 引用了越界点索引 " + std::to_string(idx));
    }
    return pl;
}

// 把半边网格序列化为紧凑 JSON：剔除墓碑顶点并重映射索引。
json meshToJson(const HalfEdgeMesh& mesh)
{
    const auto& vertices = mesh.vertices();
    const auto& halfEdges = mesh.halfEdges();

    std::vector<std::uint32_t> remap(vertices.size(), geoforge::tin::kInvalidIndex);
    json jverts = json::array();
    for (std::uint32_t i = 0; i < vertices.size(); ++i) {
        if (!mesh.isAliveVertex(i))
            continue;
        remap[i] = static_cast<std::uint32_t>(jverts.size());
        jverts.push_back({vertices[i].x, vertices[i].y, vertices[i].z});
    }

    json jtris = json::array();
    for (std::uint32_t f : mesh.aliveFaces()) {
        const auto fv = mesh.faceVertices(f);
        if (fv.size() == 3)
            jtris.push_back({remap[fv[0]], remap[fv[1]], remap[fv[2]]});
    }

    // 无向约束边去重：只保留 h < twin 的一侧。
    json jcedges = json::array();
    for (std::uint32_t h = 0; h < halfEdges.size(); ++h) {
        const auto& he = halfEdges[h];
        if (!mesh.isAliveHalfEdge(h) || !(he.flags & geoforge::tin::edge_flags::kConstrained))
            continue;
        if (he.twin != geoforge::tin::kInvalidIndex && h > he.twin)
            continue;
        const std::uint32_t dest = halfEdges[he.twin].origin;
        jcedges.push_back({remap[he.origin], remap[dest]});
    }

    json jloops = json::array();
    for (const auto& loop : mesh.traceBoundary()) {
        json jloop = json::array();
        for (std::uint32_t v : loop)
            jloop.push_back(remap[v]);
        jloops.push_back(std::move(jloop));
    }

    return {{"vertices", std::move(jverts)},
            {"triangles", std::move(jtris)},
            {"constrainedEdges", std::move(jcedges)},
            {"boundaryLoops", std::move(jloops)}};
}

json triangulate(const json& req)
{
    CdtInput input;
    for (const auto& jp : req.at("points"))
        input.points.push_back(parsePoint(jp));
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
        opts.stopOnFirstFailure = o.value("stopOnFirstFailure", opts.stopOnFirstFailure);
    }

    const auto result = geoforge::tin::triangulateConstrained(input, opts);

    json res = meshToJson(result.mesh);
    res["ok"] = true;
    res["topology"] = {{"vertexCount", result.topology.vertexCount},
                       {"edgeCount", result.topology.edgeCount},
                       {"faceCount", result.topology.faceCount},
                       {"boundaryRingCount", result.topology.boundaryRingCount},
                       {"constrainedEdgeCount", result.topology.constrainedEdgeCount},
                       {"eulerCharacteristic", result.topology.eulerCharacteristic}};
    res["quality"] = {{"minAngleDeg", result.quality.minAngleDeg},
                      {"maxEdgeMeters", result.quality.maxEdgeMeters}};
    res["constraints"] = {{"segmentCount", result.constraints.segmentCount},
                          {"recoveredSegmentCount", result.constraints.recoveredSegmentCount},
                          {"skippedSegmentCount", result.constraints.skippedSegmentCount},
                          {"failedSegmentCount", result.constraints.failedSegmentCount}};
    res["warnings"] = result.warnings;
    res["vertexMap"] = result.vertexMap;
    return res;
}

void sendJson(httplib::Response& res, int status, const json& body)
{
    res.status = status;
    res.set_content(body.dump(), "application/json; charset=utf-8");
}

} // namespace

int main(int argc, char** argv)
{
#ifdef _WIN32
    SetConsoleOutputCP(CP_UTF8);
#endif

    std::string host = "127.0.0.1";
    int port = 8080;
    std::string webRoot = GEOFORGE_WEB_ROOT;

    for (int i = 1; i < argc; ++i) {
        const std::string arg = argv[i];
        if (arg == "--port" && i + 1 < argc)
            port = std::atoi(argv[++i]);
        else if (arg == "--host" && i + 1 < argc)
            host = argv[++i];
        else if (arg == "--web-root" && i + 1 < argc)
            webRoot = argv[++i];
        else {
            std::cerr << "用法: geoforge-service [--host 127.0.0.1] [--port 8080] [--web-root PATH]\n";
            return 2;
        }
    }

    httplib::Server svr;

    svr.Get("/api/health", [](const httplib::Request&, httplib::Response& res) {
        sendJson(res, 200, {{"ok", true}, {"service", "geoforge-service"}, {"version", "0.1.0"}});
    });

    svr.Post("/api/tin/triangulate", [](const httplib::Request& req, httplib::Response& res) {
        json body;
        try {
            body = json::parse(req.body);
        } catch (const std::exception& e) {
            sendJson(res, 400, {{"ok", false}, {"error", std::string("JSON 解析失败: ") + e.what()}});
            return;
        }
        try {
            sendJson(res, 200, triangulate(body));
        } catch (const BadRequest& e) {
            sendJson(res, 400, {{"ok", false}, {"error", e.what()}});
        } catch (const std::exception& e) {
            sendJson(res, 500, {{"ok", false}, {"error", std::string("构网内部错误: ") + e.what()}});
        }
    });

    if (!svr.set_mount_point("/", webRoot)) {
        std::cerr << "静态目录不可用: " << webRoot << "\n";
        return 1;
    }

    std::cout << "geoforge-service 已启动: http://" << host << ':' << port
              << "  (静态目录: " << webRoot << ")\n";
    return svr.listen(host, port) ? 0 : 1;
}
