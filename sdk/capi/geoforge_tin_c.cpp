// GeoForge TIN C ABI 实现：JSON 解析/序列化 + 统一错误码封装。
#include "geoforge_tin_c.h"

#include "geoforge/error_codes.h"
#include "geoforge/tin/cdt.h"
#include "geoforge/tin/simplify.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

using json = nlohmann::json;
namespace tin = geoforge::tin;

namespace {

constexpr const char* kVersion = "0.2.0";

char* duplicateString(const std::string& s)
{
    char* p = static_cast<char*>(std::malloc(s.size() + 1));
    if (p == nullptr)
        return nullptr;
    std::memcpy(p, s.c_str(), s.size() + 1);
    return p;
}

std::string makeReply(geoforge_error_code code, const std::string& message,
                      const json& data)
{
    json reply;
    reply["code"] = geoforge_error_code_name(code);
    reply["message"] = message;
    reply["data"] = data;
    return reply.dump();
}

char* makeErrorReply(geoforge_error_code code, const std::string& message)
{
    return duplicateString(makeReply(code, message, json()));
}

bool parsePoint(const json& j, tin::Point& out, std::string& err)
{
    if (!j.is_object()) {
        err = "points 元素必须是对象 {x,y,z,flags}";
        return false;
    }
    for (const char* key : {"x", "y", "z"}) {
        if (!j.contains(key) || !j[key].is_number()) {
            err = std::string("points 缺少数值字段 ") + key;
            return false;
        }
    }
    out.x = j["x"].get<double>();
    out.y = j["y"].get<double>();
    out.z = j["z"].get<double>();
    if (!std::isfinite(out.x) || !std::isfinite(out.y) || !std::isfinite(out.z)) {
        err = "points 坐标必须是有限值";
        return false;
    }
    out.flags = j.value("flags", 0u);
    return true;
}

bool parsePolyline(const json& j, tin::Polyline& out, std::string& err,
                   const char* label)
{
    if (!j.is_object() || !j.contains("indices") || !j["indices"].is_array()) {
        err = std::string(label) + " 必须是 {indices:[...]}";
        return false;
    }
    out.indices.clear();
    for (const auto& item : j["indices"]) {
        if (!item.is_number_unsigned() && !item.is_number_integer()) {
            err = std::string(label) + ".indices 必须是整数";
            return false;
        }
        const long long v = item.get<long long>();
        if (v < 0) {
            err = std::string(label) + ".indices 不能为负";
            return false;
        }
        out.indices.push_back(static_cast<std::uint32_t>(v));
    }
    out.attribute = j.value("attribute", 0u);
    out.closed = j.value("closed", false);
    return true;
}

bool parsePolylineArray(const json& j, std::vector<tin::Polyline>& out,
                        std::string& err, const char* label)
{
    if (j.is_null())
        return true;
    if (!j.is_array()) {
        err = std::string(label) + " 必须是数组";
        return false;
    }
    out.clear();
    for (const auto& item : j) {
        tin::Polyline line;
        if (!parsePolyline(item, line, err, label))
            return false;
        out.push_back(std::move(line));
    }
    return true;
}

tin::QualityStats computeQuality(const tin::HalfEdgeMesh& mesh)
{
    tin::QualityStats stats;
    const auto& vs = mesh.vertices();
    double maxEdge = 0.0;
    double minAngle = 180.0;
    bool hasAngle = false;

    for (std::uint32_t f = 0; f < mesh.faces().size(); ++f) {
        if (!mesh.isAliveFace(f))
            continue;
        const std::vector<std::uint32_t> tri = mesh.faceVertices(f);
        if (tri.size() != 3)
            continue;

        const double dx0 = vs[tri[1]].x - vs[tri[0]].x;
        const double dy0 = vs[tri[1]].y - vs[tri[0]].y;
        const double dx1 = vs[tri[2]].x - vs[tri[1]].x;
        const double dy1 = vs[tri[2]].y - vs[tri[1]].y;
        const double dx2 = vs[tri[0]].x - vs[tri[2]].x;
        const double dy2 = vs[tri[0]].y - vs[tri[2]].y;

        const double l0 = std::hypot(dx0, dy0);
        const double l1 = std::hypot(dx1, dy1);
        const double l2 = std::hypot(dx2, dy2);
        maxEdge = std::max({maxEdge, l0, l1, l2});

        // 用余弦定理求三个内角。
        const double edges[3] = {l0, l1, l2};
        const double opp[3] = {l2, l0, l1};
        const double adj1[3] = {l0, l1, l2};
        const double adj2[3] = {l1, l2, l0};
        for (int i = 0; i < 3; ++i) {
            if (adj1[i] <= 0.0 || adj2[i] <= 0.0)
                continue;
            double cosv = (adj1[i] * adj1[i] + adj2[i] * adj2[i] - opp[i] * opp[i]) /
                          (2.0 * adj1[i] * adj2[i]);
            cosv = std::max(-1.0, std::min(1.0, cosv));
            const double angle = std::acos(cosv) * 180.0 / 3.14159265358979323846;
            minAngle = std::min(minAngle, angle);
            hasAngle = true;
        }
        (void)edges;
    }

    stats.maxEdgeMeters = maxEdge;
    stats.minAngleDeg = hasAngle ? minAngle : 0.0;
    return stats;
}

json topologyToJson(const tin::TopologyStats& stats)
{
    return json{{"vertexCount", stats.vertexCount},
                {"halfEdgeCount", stats.halfEdgeCount},
                {"edgeCount", stats.edgeCount},
                {"faceCount", stats.faceCount},
                {"boundaryRingCount", stats.boundaryRingCount},
                {"constrainedEdgeCount", stats.constrainedEdgeCount},
                {"eulerCharacteristic", stats.eulerCharacteristic}};
}

json qualityToJson(const tin::QualityStats& stats)
{
    return json{{"minAngleDeg", stats.minAngleDeg}, {"maxEdgeMeters", stats.maxEdgeMeters}};
}

json meshToJson(const tin::HalfEdgeMesh& mesh)
{
    std::vector<std::uint32_t> remap(mesh.vertices().size(), tin::kInvalidIndex);
    json vertices = json::array();
    std::uint32_t next = 0;
    for (std::uint32_t v = 0; v < mesh.vertices().size(); ++v) {
        if (!mesh.isAliveVertex(v))
            continue;
        remap[v] = next++;
        const auto& vv = mesh.vertices()[v];
        vertices.push_back(
            json{{"x", vv.x}, {"y", vv.y}, {"z", vv.z}, {"flags", vv.flags}});
    }

    json indices = json::array();
    for (std::uint32_t f = 0; f < mesh.faces().size(); ++f) {
        if (!mesh.isAliveFace(f))
            continue;
        const std::vector<std::uint32_t> tri = mesh.faceVertices(f);
        if (tri.size() != 3)
            continue;
        indices.push_back(remap[tri[0]]);
        indices.push_back(remap[tri[1]]);
        indices.push_back(remap[tri[2]]);
    }

    return json{{"vertices", std::move(vertices)}, {"indices", std::move(indices)}};
}

bool buildMesh(const json& vertices, const json& indices, tin::HalfEdgeMesh& mesh,
               std::string& err)
{
    if (!vertices.is_array() || !indices.is_array()) {
        err = "vertices/indices 必须是数组";
        return false;
    }
    for (const auto& item : vertices) {
        tin::Point p;
        if (!parsePoint(item, p, err))
            return false;
        mesh.addVertex(p.x, p.y, p.z, p.flags);
    }
    if (indices.size() % 3 != 0) {
        err = "indices 长度必须是 3 的倍数";
        return false;
    }
    const std::uint32_t count = static_cast<std::uint32_t>(vertices.size());
    std::vector<std::array<std::uint32_t, 3>> triangles;
    triangles.reserve(indices.size() / 3);
    for (std::size_t i = 0; i + 2 < indices.size(); i += 3) {
        std::array<std::uint32_t, 3> tri{};
        for (int k = 0; k < 3; ++k) {
            const auto& item = indices[i + static_cast<std::size_t>(k)];
            if (!item.is_number_unsigned() && !item.is_number_integer()) {
                err = "indices 必须是整数";
                return false;
            }
            const long long v = item.get<long long>();
            if (v < 0 || v >= static_cast<long long>(count)) {
                err = "indices 越界";
                return false;
            }
            tri[static_cast<std::size_t>(k)] = static_cast<std::uint32_t>(v);
        }
        triangles.push_back(tri);
    }
    const std::vector<std::uint32_t> faces = mesh.addFaces(triangles);
    for (std::size_t i = 0; i < faces.size(); ++i) {
        if (faces[i] == tin::kInvalidIndex) {
            err = "indices 存在非流形或退化三角形";
            return false;
        }
    }
    // 简化依赖边界顶点标记，构建后按边界环补标。
    for (const auto& loop : mesh.traceBoundary()) {
        for (std::uint32_t v : loop)
            mesh.vertices()[v].flags |= tin::vertex_flags::kBoundary;
    }
    return true;
}

char* replyFromJson(const json& data)
{
    return duplicateString(makeReply(GEOFORGE_OK, "", data));
}

} // namespace

extern "C" const char* geoforge_tin_version(void)
{
    return kVersion;
}

extern "C" void geoforge_tin_free_string(char* s)
{
    std::free(s);
}

extern "C" char* geoforge_tin_triangulate(const char* request_json)
{
    if (request_json == nullptr)
        return makeErrorReply(GEOFORGE_E_ARGUMENT, "request_json 不能为空");

    try {
        const json request = json::parse(request_json);
        if (!request.is_object() || !request.contains("points") ||
            !request["points"].is_array())
            return makeErrorReply(GEOFORGE_E_ARGUMENT, "请求必须是含 points 数组的对象");

        tin::CdtInput input;
        std::string err;
        for (const auto& item : request["points"]) {
            tin::Point p;
            if (!parsePoint(item, p, err))
                return makeErrorReply(GEOFORGE_E_ARGUMENT, err);
            input.points.push_back(p);
        }
        if (input.points.size() < 3)
            return makeErrorReply(GEOFORGE_E_ARGUMENT, "points 至少需要 3 个");

        if (request.contains("breaklines") &&
            !parsePolylineArray(request["breaklines"], input.breaklines, err, "breaklines"))
            return makeErrorReply(GEOFORGE_E_ARGUMENT, err);
        if (request.contains("holes") &&
            !parsePolylineArray(request["holes"], input.holes, err, "holes"))
            return makeErrorReply(GEOFORGE_E_ARGUMENT, err);
        if (request.contains("outerLoop") && !request["outerLoop"].is_null()) {
            if (!parsePolyline(request["outerLoop"], input.outerLoop, err, "outerLoop"))
                return makeErrorReply(GEOFORGE_E_ARGUMENT, err);
        }

        tin::CdtOptions options;
        if (request.contains("options") && request["options"].is_object()) {
            const json& opt = request["options"];
            options.minSpacingMeters = opt.value("minSpacingMeters", options.minSpacingMeters);
            options.normalizeCoordinates =
                opt.value("normalizeCoordinates", options.normalizeCoordinates);
            options.clipOutsideOuterLoop =
                opt.value("clipOutsideOuterLoop", options.clipOutsideOuterLoop);
            options.stopOnFirstFailure =
                opt.value("stopOnFirstFailure", options.stopOnFirstFailure);
            options.enableQualityOptimize =
                opt.value("enableQualityOptimize", options.enableQualityOptimize);
            options.minAngleDeg = opt.value("minAngleDeg", options.minAngleDeg);
            options.maxEdgeMeters = opt.value("maxEdgeMeters", options.maxEdgeMeters);
            options.maxOptimizePasses =
                opt.value("maxOptimizePasses", options.maxOptimizePasses);
            options.maxSplitPoints = opt.value("maxSplitPoints", options.maxSplitPoints);
        }

        tin::CdtResult result = tin::triangulateConstrained(input, options);

        json data = meshToJson(result.mesh);
        data["topology"] = topologyToJson(result.topology);
        data["quality"] = qualityToJson(result.quality);
        data["constraints"] = json{{"segmentCount", result.constraints.segmentCount},
                                   {"recoveredSegmentCount",
                                    result.constraints.recoveredSegmentCount},
                                   {"skippedSegmentCount",
                                    result.constraints.skippedSegmentCount},
                                   {"failedSegmentCount",
                                    result.constraints.failedSegmentCount}};
        data["warnings"] = result.warnings;
        return replyFromJson(data);
    } catch (const json::exception& e) {
        return makeErrorReply(GEOFORGE_E_ARGUMENT, std::string("JSON 解析失败: ") + e.what());
    } catch (const std::exception& e) {
        return makeErrorReply(GEOFORGE_E_INTERNAL, e.what());
    } catch (...) {
        return makeErrorReply(GEOFORGE_E_INTERNAL, "未知异常");
    }
}

extern "C" char* geoforge_tin_simplify(const char* request_json)
{
    if (request_json == nullptr)
        return makeErrorReply(GEOFORGE_E_ARGUMENT, "request_json 不能为空");

    try {
        const json request = json::parse(request_json);
        if (!request.is_object() || !request.contains("vertices") ||
            !request.contains("indices"))
            return makeErrorReply(GEOFORGE_E_ARGUMENT,
                                  "请求必须是含 vertices/indices 的对象");

        tin::HalfEdgeMesh mesh;
        std::string err;
        if (!buildMesh(request["vertices"], request["indices"], mesh, err))
            return makeErrorReply(GEOFORGE_E_ARGUMENT, err);

        tin::SimplifyOptions options;
        if (request.contains("options") && request["options"].is_object()) {
            const json& opt = request["options"];
            options.maxErrorMeters = opt.value("maxErrorMeters", options.maxErrorMeters);
            options.minEdgeMeters = opt.value("minEdgeMeters", options.minEdgeMeters);
            options.maxCollapses = opt.value("maxCollapses", options.maxCollapses);
        }

        std::vector<std::string> warnings;
        const tin::SimplifyReport report = tin::simplifyMesh(mesh, options, &warnings);

        json data = meshToJson(mesh);
        data["topology"] = topologyToJson(mesh.topologyStats());
        data["quality"] = qualityToJson(computeQuality(mesh));
        data["simplify"] = json{{"attempted", report.attempted},
                                {"collapsed", report.collapsed},
                                {"rejected", report.rejected},
                                {"maxErrorMeters", report.maxErrorMeters},
                                {"cancelled", report.cancelled}};
        data["warnings"] = warnings;
        return replyFromJson(data);
    } catch (const json::exception& e) {
        return makeErrorReply(GEOFORGE_E_ARGUMENT, std::string("JSON 解析失败: ") + e.what());
    } catch (const std::exception& e) {
        return makeErrorReply(GEOFORGE_E_INTERNAL, e.what());
    } catch (...) {
        return makeErrorReply(GEOFORGE_E_INTERNAL, "未知异常");
    }
}
