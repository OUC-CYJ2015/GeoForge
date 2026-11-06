// geoforge_tin C ABI：成功往返、坏 JSON、空指针、free_string、简化。
#include "geoforge_tin_c.h"

#include <cstdio>
#include <cstring>
#include <nlohmann/json.hpp>

using json = nlohmann::json;

static int g_failures = 0;

static void check(bool cond, const char* msg)
{
    if (!cond) {
        std::printf("FAIL: %s\n", msg);
        ++g_failures;
    }
}

int main()
{
    check(std::strcmp(geoforge_tin_version(), "0.2.0") == 0, "version string");

    // 空指针。
    {
        char* out = geoforge_tin_triangulate(nullptr);
        check(out != nullptr, "null request returns a reply");
        if (out != nullptr) {
            const json j = json::parse(out, nullptr, false);
            check(!j.is_discarded() && j["code"] == "Argument", "null request -> Argument");
            geoforge_tin_free_string(out);
        }
    }

    // 坏 JSON。
    {
        char* out = geoforge_tin_triangulate("{not json");
        check(out != nullptr, "bad json returns a reply");
        if (out != nullptr) {
            const json j = json::parse(out, nullptr, false);
            check(!j.is_discarded() && j["code"] == "Argument", "bad json -> Argument");
            geoforge_tin_free_string(out);
        }
    }

    // 缺少 points。
    {
        char* out = geoforge_tin_triangulate("{}");
        check(out != nullptr, "missing points returns a reply");
        if (out != nullptr) {
            const json j = json::parse(out, nullptr, false);
            check(!j.is_discarded() && j["code"] == "Argument", "missing points -> Argument");
            geoforge_tin_free_string(out);
        }
    }

    // 正方形外环三角化。
    json request;
    request["points"] = json::array();
    const double coords[4][2] = {{0.0, 0.0}, {10.0, 0.0}, {10.0, 10.0}, {0.0, 10.0}};
    for (const auto& c : coords)
        request["points"].push_back({{"x", c[0]}, {"y", c[1]}, {"z", 0.0}});
    request["outerLoop"] = {{"indices", {0, 1, 2, 3}}, {"closed", true}};
    request["options"] = {{"minAngleDeg", 0.0}};

    char* out = geoforge_tin_triangulate(request.dump().c_str());
    check(out != nullptr, "triangulate returns a reply");
    json data;
    if (out != nullptr) {
        const json j = json::parse(out, nullptr, false);
        check(!j.is_discarded(), "triangulate reply is valid json");
        check(j["code"] == "Ok", "triangulate -> Ok");
        if (j.contains("data") && j["data"].is_object()) {
            data = j["data"];
            check(data["vertices"].is_array() && data["vertices"].size() >= 4,
                  "triangulate has vertices");
            check(data["indices"].is_array() && data["indices"].size() >= 6,
                  "triangulate has indices");
            check(data["indices"].size() % 3 == 0, "indices multiple of 3");
        }
        geoforge_tin_free_string(out);
    }

    // 简化：把三角化结果原样传回，使用大误差阈值应减少顶点。
    if (data.is_object() && data["vertices"].is_array()) {
        json simplifyRequest;
        simplifyRequest["vertices"] = data["vertices"];
        simplifyRequest["indices"] = data["indices"];
        simplifyRequest["options"] = {{"maxErrorMeters", 1000.0}};

        char* simplified = geoforge_tin_simplify(simplifyRequest.dump().c_str());
        check(simplified != nullptr, "simplify returns a reply");
        if (simplified != nullptr) {
            const json j = json::parse(simplified, nullptr, false);
            check(!j.is_discarded() && j["code"] == "Ok", "simplify -> Ok");
            if (j.contains("data") && j["data"].is_object()) {
                check(j["data"]["simplify"]["attempted"].get<int>() >= 0,
                      "simplify report present");
                check(j["data"]["vertices"].is_array(), "simplify has vertices");
            }
            geoforge_tin_free_string(simplified);
        }
    }

    // 简化：坏 indices。
    {
        json bad;
        bad["vertices"] = json::array({{{"x", 0.0}, {"y", 0.0}, {"z", 0.0}},
                                       {{"x", 1.0}, {"y", 0.0}, {"z", 0.0}},
                                       {{"x", 0.0}, {"y", 1.0}, {"z", 0.0}}});
        bad["indices"] = {0, 1, 9};
        char* reply = geoforge_tin_simplify(bad.dump().c_str());
        check(reply != nullptr, "bad indices returns a reply");
        if (reply != nullptr) {
            const json j = json::parse(reply, nullptr, false);
            check(!j.is_discarded() && j["code"] == "Argument", "bad indices -> Argument");
            geoforge_tin_free_string(reply);
        }
    }

    // free_string(nullptr) 安全。
    geoforge_tin_free_string(nullptr);

    if (g_failures != 0) {
        std::printf("%d check(s) failed\n", g_failures);
        return 1;
    }
    std::printf("tin_capi: all checks passed\n");
    return 0;
}
