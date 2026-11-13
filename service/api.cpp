// api.cpp —— /api/v1/capabilities /projects /projects/{id} /cancel /delete /thumbnail /artifacts
#include "api.h"

#include "geoforge/error_codes.h"

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <string>
#include <vector>

#include <nlohmann/json.hpp>

namespace fs = std::filesystem;
using nlohmann::json;

namespace geoforge::service {

namespace {

bool isValidProjectId(const std::string& s) {
    if (s.empty() || s.size() > 64) return false;
    if (s.front() == '-' || s.back() == '-') return false;
    for (char c : s) {
        if (!(c >= 'a' && c <= 'z') && !(c >= '0' && c <= '9') && c != '_' && c != '-') return false;
    }
    if (s.find("..") != std::string::npos) return false;
    return true;
}

void sendJson(httplib::Response& res, int status, const json& body) {
    res.status = status;
    res.set_content(body.dump(), "application/json; charset=utf-8");
}
void sendErr(httplib::Response& res, int status, const std::string& code, const std::string& msg) {
    sendJson(res, status, {{"ok", false}, {"error", {{"code", code}, {"message", msg}}}});
}

std::string readFile(const fs::path& p) {
    std::ifstream f(p, std::ios::binary);
    if (!f) return {};
    std::ostringstream oss;
    oss << f.rdbuf();
    return oss.str();
}

const char* contentTypeOf(const std::string& ext) {
    if (ext == ".jpg" || ext == ".jpeg") return "image/jpeg";
    if (ext == ".png") return "image/png";
    if (ext == ".html") return "text/html; charset=utf-8";
    if (ext == ".json") return "application/json; charset=utf-8";
    return "application/octet-stream";
}

// 最简 base64 解码
std::vector<unsigned char> base64Decode(const std::string& in) {
    static const int kVal[256] = {
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,62,-1,-1,-1,63,
        52,53,54,55,56,57,58,59,60,61,-1,-1,-1,-1,-1,-1,
        -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9,10,11,12,13,14,
        15,16,17,18,19,20,21,22,23,24,25,-1,-1,-1,-1,-1,
        -1,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,
        41,42,43,44,45,46,47,48,49,50,51,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    };
    std::vector<unsigned char> out;
    out.reserve(in.size() * 3 / 4);
    int acc = 0, bits = 0;
    for (unsigned char c : in) {
        if (std::isspace(c)) continue;
        if (c == '=') { if (bits >= 8) { bits -= 8; out.push_back((acc >> bits) & 0xFF); } continue; }
        int v = kVal[c];
        if (v < 0) continue;
        acc = (acc << 6) | v; bits += 6;
        if (bits >= 8) { bits -= 8; out.push_back((acc >> bits) & 0xFF); }
    }
    return out;
}

} // namespace

void registerProjectRoutes(httplib::Server& svr,
                           ProjectStore& store,
                           JobRunner& runner,
                           const std::string& projectsRoot) {

    svr.Get("/api/v1/capabilities", [](const httplib::Request&, httplib::Response& res) {
        json cap;
        cap["version"] = "0.1.0";
        cap["terrainDemLevelRange"] = json::array({1, 23});
        cap["imageLevelRange"] = json::array({1, 22});
        cap["imagerySources"] = json::array({"ArcGIS", "OSM", "天地图（注）"});
        cap["maxTiles"] = 4096;
        sendJson(res, 200, {{"ok", true}, {"capabilities", cap}});
    });

    svr.Get("/api/v1/projects", [&store](const httplib::Request&, httplib::Response& res) {
        auto list = store.listAll();
        json arr = json::array();
        for (const auto& p : list) arr.push_back(p.toJson());
        sendJson(res, 200, {{"ok", true}, {"projects", arr}});
    });

    svr.Post("/api/v1/projects", [&store, &runner](const httplib::Request& req, httplib::Response& res) {
        json body;
        try { body = json::parse(req.body); }
        catch (const std::exception& e) { sendErr(res, 400, "BAD_JSON", std::string("JSON 解析失败: ") + e.what()); return; }

        if (!body.contains("region") || !body["region"].is_array()) { sendErr(res, 400, "INVALID_REGION", "缺失 region 字段"); return; }
        std::size_t nPts = 0;
        for (const auto& pt : body["region"]) {
            if (!pt.is_array() || pt.size() < 2 || !pt[0].is_number() || !pt[1].is_number()) {
                sendErr(res, 400, "INVALID_REGION", "region 点格式错误（应为 [lng, lat] 数组）"); return;
            }
            ++nPts;
        }
        if (nPts < 3) { sendErr(res, 400, "INVALID_REGION", "region 点数不足 3"); return; }
        if (nPts > 500) { sendErr(res, 400, "INVALID_REGION", "region 点数过多（上限 500）"); return; }

        std::string name = body.value("name", std::string{});
        auto trim = [](std::string& s) {
            while (!s.empty() && std::isspace(static_cast<unsigned char>(s.front()))) s.erase(s.begin());
            while (!s.empty() && std::isspace(static_cast<unsigned char>(s.back()))) s.pop_back();
        };
        trim(name);
        if (name.empty()) name = "未命名项目";
        if (name.size() > 40) { sendErr(res, 400, "INVALID_NAME", "项目名称过长（上限 40）"); return; }

        json params = body.contains("params") && body["params"].is_object() ? body["params"] : json::object();

        auto meta = store.create(name, body["region"], params);
        sendJson(res, 201, {{"ok", true}, {"project", meta.toJson()}});

        runner.enqueue(meta.id);
    });

    svr.Get(R"(/api/v1/projects/([^/]+))", [&store](const httplib::Request& req, httplib::Response& res) {
        std::string id = req.matches[1].str();
        if (!isValidProjectId(id)) { sendErr(res, 404, "NOT_FOUND", "项目不存在"); return; }
        auto meta = store.get(id);
        if (meta.id.empty()) { sendErr(res, 404, "NOT_FOUND", "项目不存在"); return; }
        json out = meta.toJson();
        out["terrainUrl"] = "/api/v1/projects/" + id + "/tiles/";
        out["imageryUrl"] = "/api/v1/projects/" + id + "/artifacts/imagery.jpg";
        out["terrainMeshUrl"] = "/api/v1/projects/" + id + "/artifacts/terrain.mesh";
        // events 尾部（最多 50 条）
        std::error_code ec;
        auto evPath = fs::path(store.root()) / id / "events.jsonl";
        if (fs::exists(evPath, ec)) {
            std::ifstream f(evPath);
            std::vector<json> events;
            std::string line;
            while (std::getline(f, line)) {
                if (line.empty()) continue;
                try { events.push_back(json::parse(line)); } catch (...) {}
            }
            if (events.size() > 50) events.erase(events.begin(), events.begin() + events.size() - 50);
            out["events"] = events;
        } else {
            out["events"] = json::array();
        }
        sendJson(res, 200, {{"ok", true}, {"project", out}});
    });

    svr.Post(R"(/api/v1/projects/([^/]+)/cancel)", [&runner](const httplib::Request& req, httplib::Response& res) {
        std::string id = req.matches[1].str();
        if (!isValidProjectId(id)) { sendErr(res, 404, "NOT_FOUND", "项目不存在"); return; }
        runner.cancel(id);
        sendJson(res, 200, {{"ok", true}});
    });

    svr.Delete(R"(/api/v1/projects/([^/]+))", [&store, &runner](const httplib::Request& req, httplib::Response& res) {
        std::string id = req.matches[1].str();
        if (!isValidProjectId(id)) { sendErr(res, 404, "NOT_FOUND", "项目不存在"); return; }
        auto running = runner.runningIds();
        if (std::find(running.begin(), running.end(), id) != running.end()) {
            sendErr(res, 409, "PROJECT_RUNNING", "项目正在运行，无法删除"); return;
        }
        if (!store.remove(id)) { sendErr(res, 404, "NOT_FOUND", "项目不存在或仍在运行中"); return; }
        sendJson(res, 200, {{"ok", true}});
    });

    svr.Put(R"(/api/v1/projects/([^/]+)/thumbnail)", [&store, &projectsRoot](const httplib::Request& req, httplib::Response& res) {
        std::string id = req.matches[1].str();
        if (!isValidProjectId(id)) { sendErr(res, 404, "NOT_FOUND", "项目不存在"); return; }
        if (store.get(id).id.empty()) { sendErr(res, 404, "NOT_FOUND", "项目不存在"); return; }

        std::string body = req.body;
        auto ds = body.find("base64,");
        std::string b64 = (ds != std::string::npos) ? body.substr(ds + 7) : body;
        if (b64.size() > 3 * 1024 * 1024) { sendErr(res, 413, "PAYLOAD_TOO_LARGE", "缩略图过大（上限 2MB）"); return; }

        auto raw = base64Decode(b64);
        auto dir = fs::path(projectsRoot) / id;
        std::error_code ec;
        fs::create_directories(dir, ec);
        auto thumbPath = dir / "thumbnail.jpg";
        {
            std::ofstream out(thumbPath, std::ios::binary | std::ios::trunc);
            out.write(reinterpret_cast<const char*>(raw.data()), static_cast<std::streamsize>(raw.size()));
        }
        store.setThumbnailUrl(id, "/api/v1/projects/" + id + "/thumbnail.jpg");
        sendJson(res, 200, {{"ok", true}});
    });

    svr.Get(R"(/api/v1/projects/([^/]+)/artifacts/([^/]+))", [&projectsRoot](const httplib::Request& req, httplib::Response& res) {
        std::string id = req.matches[1].str();
        std::string file = req.matches[2].str();
        if (!isValidProjectId(id) || file.find("..") != std::string::npos || file.find('/') != std::string::npos || file.find('\\') != std::string::npos) {
            res.status = 400; return;
        }
        fs::path p = fs::path(projectsRoot) / id / "artifacts" / file;
        if (!fs::exists(p)) { res.status = 404; return; }
        res.set_content(readFile(p), contentTypeOf(p.extension().string()));
    });

    svr.Get(R"(/api/v1/projects/([^/]+)/thumbnail.jpg)", [&projectsRoot](const httplib::Request& req, httplib::Response& res) {
        std::string id = req.matches[1].str();
        if (!isValidProjectId(id)) { res.status = 404; return; }
        fs::path p = fs::path(projectsRoot) / id / "thumbnail.jpg";
        if (!fs::exists(p)) { res.status = 404; return; }
        res.set_content(readFile(p), "image/jpeg");
    });

    // ---- 离线瓦片服务（CesiumTerrainProvider 接入） ----
    // 瓦片缓存路径：{projectsRoot}/{id}/temp/{assetId}/{level}/{x}/{y}.terrain
    constexpr std::uint32_t kTerrainAssetId = 1;

    svr.Get(R"(/api/v1/projects/([^/]+)/tiles/layer.json)",
        [&projectsRoot, kTerrainAssetId](const httplib::Request& req, httplib::Response& res) {
            std::string id = req.matches[1].str();
            if (!isValidProjectId(id)) { res.status = 404; return; }

            // 扫描瓦片缓存，按层级汇总实际存在的范围。
            // 缓存里的 y 为北起算；layer.json 的 available 要求 TMS（南起算），需翻转。
            json available = json::array();
            std::uint32_t maxLevel = 0;
            const fs::path root = fs::path(projectsRoot) / id / "temp" /
                                  std::to_string(kTerrainAssetId);
            if (fs::exists(root)) {
                for (const auto& lv : fs::directory_iterator(root)) {
                    if (!lv.is_directory()) continue;
                    std::uint32_t level = 0;
                    try { level = static_cast<std::uint32_t>(std::stoul(lv.path().filename().string())); }
                    catch (...) { continue; }
                    std::uint32_t minX = 0xFFFFFFFFu, maxX = 0, minY = 0xFFFFFFFFu, maxY = 0;
                    bool any = false;
                    for (const auto& xd : fs::directory_iterator(lv.path())) {
                        if (!xd.is_directory()) continue;
                        std::uint32_t x = 0;
                        try { x = static_cast<std::uint32_t>(std::stoul(xd.path().filename().string())); }
                        catch (...) { continue; }
                        for (const auto& f : fs::directory_iterator(xd.path())) {
                            if (!f.is_regular_file() || f.path().extension() != ".terrain") continue;
                            std::uint32_t y = 0;
                            try { y = static_cast<std::uint32_t>(std::stoul(f.path().stem().string())); }
                            catch (...) { continue; }
                            minX = std::min(minX, x); maxX = std::max(maxX, x);
                            minY = std::min(minY, y); maxY = std::max(maxY, y);
                            any = true;
                        }
                    }
                    if (!any) continue;
                    while (available.size() <= level) available.push_back(json::array());
                    const std::uint32_t yTiles = 1u << level;
                    available[level].push_back({
                        {"startX", minX}, {"endX", maxX},
                        {"startY", yTiles - 1u - maxY}, {"endY", yTiles - 1u - minY},
                    });
                    maxLevel = std::max(maxLevel, level);
                }
            }

            json layer = {
                {"tilejson", "2.0.0"},
                {"format", "quantized-mesh-1.0"},
                {"version", "1.0"},
                {"scheme", "tms"},
                {"tiles", {"{z}/{x}/{y}.terrain"}},
                {"minzoom", 0},
                {"maxzoom", maxLevel},
                {"extensions", {"quantized-mesh-1.0"}},
                {"bounds", {-180.0, -90.0, 180.0, 90.0}},
            };
            if (!available.empty()) layer["available"] = available;
            res.status = 200;
            res.set_content(layer.dump(), "application/json; charset=utf-8");
        });

    svr.Get(R"(/api/v1/projects/([^/]+)/tiles/(\d+)/(\d+)/(\d+)\.terrain)",
        [&projectsRoot, kTerrainAssetId](const httplib::Request& req, httplib::Response& res) {
            std::string id = req.matches[1].str();
            if (!isValidProjectId(id)) { res.status = 404; return; }
            std::uint32_t level = std::stoul(req.matches[2].str());
            std::uint32_t x     = std::stoul(req.matches[3].str());
            std::uint32_t y     = std::stoul(req.matches[4].str());
            // 请求为 TMS（南起算）y，缓存路径用的是北起算 y
            const std::uint32_t yNorth =
                (level < 32) ? (((1u << level) - 1u) - y) : y;
            fs::path p = fs::path(projectsRoot) / id / "temp"
                       / std::to_string(kTerrainAssetId) / std::to_string(level)
                       / std::to_string(x) / (std::to_string(yNorth) + ".terrain");
            if (!fs::exists(p)) { res.status = 404; return; }
            res.set_content(readFile(p), "application/vnd.quantized-mesh");
        });
}

} // namespace geoforge::service
