// api.cpp —— /api/v1/capabilities /projects /projects/{id} /cancel /delete /thumbnail /artifacts
#include "api.h"

#include "geoforge/error_codes.h"

#include <algorithm>
#include <cctype>
#include <charconv>
#include <cmath>
#include <chrono>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

#include <nlohmann/json.hpp>
#ifdef GEOFORGE_DESIGN_GDAL
#include <gdal_priv.h>
#include <gdal_utils.h>
#include <gdalwarper.h>
#include <ogrsf_frmts.h>
#include <cpl_vsi.h>
#endif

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

// 按请求令牌解析工作区；令牌无效时直接返回 401。
WorkspaceRuntime* workspaceOf(WorkspaceRegistry& registry,
                              const httplib::Request& req,
                              httplib::Response& res) {
    auto* rt = registry.runtimeFor(req);
    if (!rt) sendErr(res, 401, "UNAUTHORIZED", "缺少或无效的访问令牌");
    return rt;
}

std::string readFile(const fs::path& p) {
    std::ifstream f(p, std::ios::binary);
    if (!f) return {};
    std::ostringstream oss;
    oss << f.rdbuf();
    return oss.str();
}

#ifdef GEOFORGE_DESIGN_GDAL
void collectDesignGeometry(const OGRGeometry& geometry, const json& info, json& entities, bool includePoints = false) {
    const auto type = wkbFlatten(geometry.getGeometryType());
    if (entities.size() >= 20000) return;
    if (type == wkbPolygon) {
        const auto* polygon = geometry.toPolygon();
        if (const auto* ring = polygon->getExteriorRing()) collectDesignGeometry(*ring, info, entities, includePoints);
        for (int i = 0; i < polygon->getNumInteriorRings(); ++i) {
            collectDesignGeometry(*polygon->getInteriorRing(i), info, entities, includePoints);
        }
    } else if (type == wkbPoint && includePoints && !geometry.IsEmpty()) {
        const auto* point = geometry.toPoint();
        auto entity = info;
        entity["points"] = json::array({{point->getX(), point->getY(), point->getZ()}});
        entity["hasZ"] = point->Is3D() != 0;
        entities.push_back(std::move(entity));
    } else if (type == wkbLineString || type == wkbLinearRing) {
        const auto* line = geometry.toLineString();
        if (line->getNumPoints() > 10000 || entities.size() >= 20000) return;
        auto entity = info;
        entity["points"] = json::array();
        for (int i = 0; i < line->getNumPoints(); ++i) {
            entity["points"].push_back({line->getX(i), line->getY(i), line->getZ(i)});
        }
        entity["hasZ"] = line->Is3D() != 0;
        entities.push_back(std::move(entity));
    } else if (OGR_GT_IsSubClassOf(type, wkbGeometryCollection)) {
        for (const auto* part : *geometry.toGeometryCollection()) collectDesignGeometry(*part, info, entities, includePoints);
    }
}
#endif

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

// ---------- SSE ----------
struct SseState {
    std::string id;
    std::string eventsPath;
    std::uint64_t offset = 0;
    std::uint64_t lastSeq = 0;
    std::uint64_t fallbackSeq = 0;
    bool resume = false;
    bool hello = false;
    bool done = false;
    bool terminal = false;
    std::string pending;
    std::chrono::steady_clock::time_point lastPing{};
    std::chrono::steady_clock::time_point terminalSince{};
};

bool writeSse(httplib::DataSink& sink, const std::string& text) {
    return sink.write(text.data(), text.size());
}

json statusSnapshot(const ProjectMeta& m) {
    json j = {
        {"id", m.id},
        {"status", statusToString(m.status)},
        {"phase", m.phase},
        {"progress", m.progress},
        {"message", m.message},
        {"updatedAt", m.updatedAtIso},
    };
    if (!m.errorCode.empty()) {
        j["error"] = {{"code", m.errorCode}, {"message", m.errorMessage}};
    }
    return j;
}

// 从 events.jsonl 的当前偏移读出完整行，转成 SSE progress 事件。
bool pumpEvents(SseState& st, httplib::DataSink& sink) {
    std::ifstream f(st.eventsPath, std::ios::binary);
    if (f) {
        f.seekg(0, std::ios::end);
        const std::streamoff end = f.tellg();
        if (end > static_cast<std::streamoff>(st.offset)) {
            f.seekg(static_cast<std::streamoff>(st.offset));
            std::string chunk((std::istreambuf_iterator<char>(f)),
                              std::istreambuf_iterator<char>());
            st.offset += chunk.size();
            st.pending += chunk;
        }
    }

    std::size_t pos = 0;
    while ((pos = st.pending.find('\n')) != std::string::npos) {
        std::string line = st.pending.substr(0, pos);
        st.pending.erase(0, pos + 1);
        if (!line.empty() && line.back() == '\r') line.pop_back();
        if (line.empty()) continue;

        std::uint64_t seq = st.fallbackSeq++;
        try {
            const json j = json::parse(line);
            if (j.contains("seq") && j["seq"].is_number_unsigned()) {
                seq = j["seq"].get<std::uint64_t>();
            }
        } catch (...) { continue; }

        if (st.resume && seq <= st.lastSeq) continue;
        st.lastSeq = seq;

        std::string frame = "id: " + std::to_string(seq) +
                            "\nevent: progress\ndata: " + line + "\n\n";
        if (!writeSse(sink, frame)) return false;
    }
    return true;
}

} // namespace

void registerProjectRoutes(httplib::Server& svr, WorkspaceRegistry& registry) {
    const auto designMutex = std::make_shared<std::mutex>();
    const auto designRoute = R"(/api/v1/solar-designs/([a-z0-9_-]{1,64}))";
    svr.Get("/api/v1/solar-designs", [&registry, designMutex](const httplib::Request& req, httplib::Response& res) {
        auto* rt = workspaceOf(registry, req, res);
        if (!rt) return;
        std::lock_guard<std::mutex> guard(*designMutex);
        auto list = json::array();
        const auto folder = fs::path(rt->store().root()) / ".solar-designs";
        std::error_code ec;
        for (fs::directory_iterator it(folder, ec), end; !ec && it != end; it.increment(ec)) {
            const auto path = it->path();
            if (path.extension() != ".json" || !isValidProjectId(path.stem().string())) continue;
            const auto saved = json::parse(readFile(path), nullptr, false);
            if (!saved.is_object() || !saved.contains("revision") || !saved.contains("design") || !saved["design"].is_object()) continue;
            const auto& design = saved["design"];
            list.push_back({{"id", path.stem().string()}, {"revision", saved["revision"]},
                {"name", design.contains("name") && design["name"].is_string() ? design["name"] : json(path.stem().string())},
                {"projectId", design.contains("projectId") && design["projectId"].is_string() ? design["projectId"] : json(path.stem().string())}});
        }
        res.set_header("Cache-Control", "no-store");
        sendJson(res, 200, {{"designs", std::move(list)}});
    });
    svr.Get(designRoute, [&registry, designMutex](const httplib::Request& req, httplib::Response& res) {
        auto* rt = workspaceOf(registry, req, res);
        if (!rt) return;
        std::lock_guard<std::mutex> guard(*designMutex);
        const auto path = fs::path(rt->store().root()) / ".solar-designs" / (req.matches[1].str() + ".json");
        const auto saved = readFile(path);
        if (saved.empty()) { sendErr(res, 404, "NOT_FOUND", "尚未保存底图设计"); return; }
        res.set_header("Cache-Control", "no-store");
        res.set_content(saved, "application/json; charset=utf-8");
    });
    svr.Get(R"(/api/v1/solar-designs/([a-z0-9_-]{1,64})/features)", [&registry, designMutex](const httplib::Request& req, httplib::Response& res) {
        auto* rt = workspaceOf(registry, req, res);
        if (!rt) return;
        std::lock_guard<std::mutex> guard(*designMutex);
        const auto path = fs::path(rt->store().root()) / ".solar-designs" / (req.matches[1].str() + ".json");
        const auto saved = json::parse(readFile(path), nullptr, false);
        if (!saved.is_object() || !saved.contains("design") || !saved["design"].is_object() ||
            !saved["design"].contains("publishedFeatures") || !saved["design"]["publishedFeatures"].is_object()) {
            sendErr(res, 404, "NOT_FOUND", "设计尚未发布场地要素"); return;
        }
        res.set_header("Cache-Control", "no-store");
        res.set_content(saved["design"]["publishedFeatures"].dump(), "application/geo+json");
    });
    svr.Put(designRoute, [&registry, designMutex](const httplib::Request& req, httplib::Response& res) {
        auto* rt = workspaceOf(registry, req, res);
        if (!rt) return;
        if (req.body.size() > 20 * 1024 * 1024) { sendErr(res, 413, "TOO_LARGE", "方案超过 20 MB"); return; }
        auto draft = json::parse(req.body, nullptr, false);
        if (!draft.is_object() || !draft.contains("revision") || !draft["revision"].is_number_unsigned() ||
            !draft.contains("design") || !draft["design"].is_object()) {
            sendErr(res, 400, "BAD_DESIGN", "方案格式无效"); return;
        }
        std::lock_guard<std::mutex> guard(*designMutex);
        try {
            const auto folder = fs::path(rt->store().root()) / ".solar-designs";
            const auto path = folder / (req.matches[1].str() + ".json");
            const auto temp = folder / (req.matches[1].str() + ".tmp");
            const auto existing = readFile(path);
            const auto revision = existing.empty() ? uint64_t{0} : json::parse(existing).at("revision").get<uint64_t>();
            if (draft["revision"].get<uint64_t>() != revision) {
                sendErr(res, 409, "REVISION_CONFLICT", "方案已在其他会话更新，请重新打开"); return;
            }
            draft["revision"] = revision + 1;
            fs::create_directories(folder);
            {
                std::ofstream out(temp, std::ios::binary | std::ios::trunc);
                out << draft.dump();
                out.close();
                if (!out) { sendErr(res, 500, "WRITE_FAILED", "写入方案失败"); return; }
            }
            fs::rename(temp, path);
            sendJson(res, 200, {{"ok", true}, {"revision", revision + 1}});
        } catch (const std::exception&) {
            sendErr(res, 500, "SAVE_FAILED", "保存方案失败");
        }
    });
    svr.Get(R"(/api/v1/solar-designs/([a-z0-9_-]{1,64})/sources/([0-9]{1,5}))",
            [&registry, designMutex](const httplib::Request& req, httplib::Response& res) {
        auto* rt = workspaceOf(registry, req, res);
        if (!rt) return;
        std::lock_guard<std::mutex> guard(*designMutex);
        const auto path = fs::path(rt->store().root()) / ".solar-designs" / (req.matches[1].str() + ".json");
        const auto saved = json::parse(readFile(path), nullptr, false);
        const auto index = static_cast<size_t>(std::stoul(req.matches[2].str()));
        if (saved.is_object() && saved.contains("design") && saved["design"].is_object() &&
            saved["design"].contains("sources") && saved["design"]["sources"].is_array()) {
            const auto& sources = saved["design"]["sources"];
            if (index < sources.size() && sources[index].is_object() && sources[index].contains("data") && sources[index]["data"].is_string()) {
                const auto encoded = sources[index]["data"].get<std::string>();
                const auto marker = encoded.find(";base64,");
                if (marker != std::string::npos) {
                    const auto bytes = base64Decode(encoded.substr(marker + 8));
                    res.set_header("X-Content-Type-Options", "nosniff");
                    res.set_header("Content-Disposition", "attachment");
                    res.set_header("Cache-Control", "no-store");
                    res.set_content(std::string(bytes.begin(), bytes.end()), "application/octet-stream");
                    return;
                }
            }
        }
        sendErr(res, 404, "NOT_FOUND", "源文件不存在");
    });
    svr.Post("/api/v1/solar-designs/project-points", [&registry](const httplib::Request& req, httplib::Response& res) {
        if (!workspaceOf(registry, req, res)) return;
#ifdef GEOFORGE_DESIGN_GDAL
        auto input = json::parse(req.body, nullptr, false);
        if (!input.is_object() || !input.contains("epsg") || !input["epsg"].is_number_integer() ||
            !input.contains("points") || !input["points"].is_array() || input["points"].size() > 100000 ||
            input["epsg"] < 1 || input["epsg"] > 999999) {
            sendErr(res, 400, "BAD_POINTS", "坐标转换输入无效"); return;
        }
        OGRSpatialReference source, target;
        if (source.importFromEPSG(input["epsg"].get<int>()) != OGRERR_NONE || target.importFromEPSG(4326) != OGRERR_NONE) {
            sendErr(res, 400, "BAD_CRS", "无法读取指定 EPSG"); return;
        }
        source.SetAxisMappingStrategy(OAMS_TRADITIONAL_GIS_ORDER);
        target.SetAxisMappingStrategy(OAMS_TRADITIONAL_GIS_ORDER);
        std::unique_ptr<OGRCoordinateTransformation, decltype(&OGRCoordinateTransformation::DestroyCT)>
            transform(OGRCreateCoordinateTransformation(&source, &target), &OGRCoordinateTransformation::DestroyCT);
        auto points = json::array();
        for (const auto& point : input["points"]) {
            if (!point.is_array() || point.size() != 2 || !point[0].is_number() || !point[1].is_number()) {
                sendErr(res, 400, "BAD_POINTS", "测绘点须包含 X、Y 数值"); return;
            }
            double x = point[0].get<double>(), y = point[1].get<double>();
            if (!transform || !transform->Transform(1, &x, &y) || !std::isfinite(x) || !std::isfinite(y)) {
                sendErr(res, 422, "BAD_CRS", "无法转换测绘坐标"); return;
            }
            points.push_back({x, y});
        }
        sendJson(res, 200, {{"points", std::move(points)}});
#else
        sendErr(res, 501, "GDAL_UNAVAILABLE", "此服务构建未启用 GDAL");
#endif
    });
    svr.Post("/api/v1/solar-designs/import-geotiff", [&registry, designMutex](const httplib::Request& req, httplib::Response& res) {
        if (!workspaceOf(registry, req, res)) return;
#ifdef GEOFORGE_DESIGN_GDAL
        if (req.body.empty() || req.body.size() > 8 * 1024 * 1024) {
            sendErr(res, 400, "BAD_RASTER", "GeoTIFF 文件必须在 8 MB 以内"); return;
        }
        OGRSpatialReference sourceOverride;
        const bool hasOverride = req.has_param("epsg");
        const bool dem = req.get_param_value("kind") == "dem";
        if (hasOverride) {
            const auto code = req.get_param_value("epsg");
            int epsg = 0;
            const auto end = code.data() + code.size();
            const auto parsed = std::from_chars(code.data(), end, epsg);
            if (parsed.ec != std::errc{} || parsed.ptr != end || epsg <= 0 ||
                sourceOverride.importFromEPSG(epsg) != OGRERR_NONE) {
                sendErr(res, 400, "BAD_RASTER", "无效的源坐标系 EPSG 编号"); return;
            }
        }
        std::lock_guard<std::mutex> guard(*designMutex);
        GDALAllRegister();
        const char* path = "/vsimem/geoforge-source.tif";
        const char* png = "/vsimem/geoforge-source.png";
        auto* file = VSIFileFromMemBuffer(path, reinterpret_cast<GByte*>(const_cast<char*>(req.body.data())), req.body.size(), FALSE);
        if (!file) { sendErr(res, 500, "IMPORT_FAILED", "无法读取影像"); return; }
        VSIFCloseL(file);
        const char* allowed[] = {"GTiff", nullptr};
        auto* source = GDALOpenEx(path, GDAL_OF_RASTER, allowed, nullptr, nullptr);
        double transform[6];
        OGRSpatialReference target;
        char* sourceWkt = nullptr;
        char* targetWkt = nullptr;
        if (hasOverride) sourceOverride.exportToWkt(&sourceWkt);
        target.importFromEPSG(4326);
        target.exportToWkt(&targetWkt);
        auto* warped = source && targetWkt && (hasOverride ? sourceWkt != nullptr : GDALGetSpatialRef(source) != nullptr)
            && GDALGetGeoTransform(source, transform) == CE_None
            ? GDALAutoCreateWarpedVRT(source, sourceWkt, targetWkt, GRA_Bilinear, 0, nullptr) : nullptr;
        CPLFree(sourceWkt);
        CPLFree(targetWkt);
        bool success = false;
        if (warped && GDALGetGeoTransform(warped, transform) == CE_None) {
            const auto setRasterHeaders = [&] {
                const auto bounds = json::array({transform[0], transform[3] + transform[5] * GDALGetRasterYSize(warped),
                    transform[0] + transform[1] * GDALGetRasterXSize(warped), transform[3]});
                res.set_header("X-GeoForge-Bounds", bounds.dump());
                if (hasOverride) {
                    res.set_header("X-GeoForge-Source-EPSG", req.get_param_value("epsg"));
                } else {
                    const auto spatialRef = GDALGetSpatialRef(source);
                    const auto* authority = OSRGetAuthorityName(spatialRef, nullptr);
                    const auto* code = OSRGetAuthorityCode(spatialRef, nullptr);
                    if (authority && code && std::string_view(authority) == "EPSG") res.set_header("X-GeoForge-Source-EPSG", code);
                }
            };
            if (dem) {
                setRasterHeaders();
                sendJson(res, 200, {{"kind", "dem"}});
                success = true;
            } else {
                char arg0[] = "-of", arg1[] = "PNG", arg2[] = "-outsize", limit[] = "1200", automatic[] = "0";
                const bool landscape = GDALGetRasterXSize(warped) >= GDALGetRasterYSize(warped);
                char* args[] = {arg0, arg1, arg2, landscape ? limit : automatic, landscape ? automatic : limit, nullptr};
                auto* options = GDALTranslateOptionsNew(args, nullptr);
                auto* output = GDALTranslate(png, warped, options, nullptr);
                GDALTranslateOptionsFree(options);
                if (output) {
                    GDALClose(output);
                    vsi_l_offset size = 0;
                    auto* bytes = VSIGetMemFileBuffer(png, &size, FALSE);
                    if (bytes && size) {
                        setRasterHeaders();
                        res.set_content(reinterpret_cast<const char*>(bytes), static_cast<size_t>(size), "image/png");
                        success = true;
                    }
                }
            }
        }
        if (warped) GDALClose(warped);
        if (source) GDALClose(source);
        VSIUnlink(png);
        VSIUnlink(path);
        if (!success) sendErr(res, 422, "BAD_RASTER", "无法读取 GeoTIFF 坐标或生成预览");
#else
        sendErr(res, 501, "GDAL_UNAVAILABLE", "此服务构建未启用 GDAL");
#endif
    });
    svr.Post("/api/v1/solar-designs/import-dxf", [&registry, designMutex](const httplib::Request& req, httplib::Response& res) {
        if (!workspaceOf(registry, req, res)) return;
#ifdef GEOFORGE_DESIGN_GDAL
        if (req.body.empty() || req.body.size() > 8 * 1024 * 1024) {
            sendErr(res, 400, "BAD_DXF", "DXF 文件必须在 8 MB 以内"); return;
        }
        std::lock_guard<std::mutex> guard(*designMutex);
        GDALAllRegister();
        OGRSpatialReference sourceCrs;
        OGRSpatialReference wgs84;
        std::unique_ptr<OGRCoordinateTransformation, decltype(&OGRCoordinateTransformation::DestroyCT)>
            transform(nullptr, OGRCoordinateTransformation::DestroyCT);
        if (req.has_param("epsg")) {
            const auto code = req.get_param_value("epsg");
            if (code.empty() || code.size() > 6 || !std::all_of(code.begin(), code.end(), [](char c) { return c >= '0' && c <= '9'; }) ||
                sourceCrs.importFromEPSG(std::stoi(code)) != OGRERR_NONE || wgs84.importFromEPSG(4326) != OGRERR_NONE) {
                sendErr(res, 400, "BAD_CRS", "无法识别指定的 EPSG 平面坐标系"); return;
            }
            sourceCrs.SetAxisMappingStrategy(OAMS_TRADITIONAL_GIS_ORDER);
            wgs84.SetAxisMappingStrategy(OAMS_TRADITIONAL_GIS_ORDER);
            transform.reset(OGRCreateCoordinateTransformation(&sourceCrs, &wgs84));
            if (!transform) { sendErr(res, 400, "BAD_CRS", "无法转换指定的 EPSG 坐标系"); return; }
        }
        const char* path = "/vsimem/geoforge-solar.dxf";
        auto* file = VSIFileFromMemBuffer(path, reinterpret_cast<GByte*>(const_cast<char*>(req.body.data())), req.body.size(), FALSE);
        if (!file) { sendErr(res, 500, "IMPORT_FAILED", "无法读取 DXF"); return; }
        VSIFCloseL(file);
        const char* allowed[] = {"DXF", nullptr};
        auto* dataset = static_cast<GDALDataset*>(GDALOpenEx(path, GDAL_OF_VECTOR, allowed, nullptr, nullptr));
        auto entities = json::array();
        const bool strictLayers = req.get_param_value("layers") == "defined";
        if (dataset) {
            if (auto* layer = dataset->GetLayer(0)) {
                for (auto&& feature : *layer) {
                    const json info = {{"layer", feature->GetFieldAsString("Layer")},
                        {"id", feature->GetFieldAsString("EntityHandle")}};
                    const auto before = entities.size();
                    if (auto* geometry = feature->GetGeometryRef()) {
                        const auto* style = feature->GetStyleString();
                        const bool label = strictLayers && (feature->GetFieldAsString("Text")[0] != '\0' ||
                            (style && std::string_view(style).substr(0, 5) == "LABEL"));
                        if (!label && (!transform || geometry->transform(transform.get()) == OGRERR_NONE)) {
                            collectDesignGeometry(*geometry, info, entities, strictLayers);
                        }
                    }
                    if (strictLayers && before == entities.size()) {
                        auto unsupported = info;
                        unsupported["points"] = json::array();
                        unsupported["hasZ"] = false;
                        entities.push_back(std::move(unsupported));
                    }
                    if (entities.size() >= 20000) break;
                }
            }
            GDALClose(dataset);
        }
        VSIUnlink(path);
        if (strictLayers && entities.size() >= 20000) {
            sendErr(res, 422, "DXF_LIMIT", "DXF 实体达到解析上限，请拆分图纸"); return;
        }
        if (entities.empty()) { sendErr(res, 422, "EMPTY_DXF", "DXF 中没有可用的点、线或轮廓"); return; }
        sendJson(res, 200, {{"entities", std::move(entities)}});
#else
        sendErr(res, 501, "DXF_UNAVAILABLE", "此服务构建未启用 GDAL");
#endif
    });

    svr.Get("/api/v1/capabilities", [&registry](const httplib::Request& req, httplib::Response& res) {
        auto* rt = workspaceOf(registry, req, res);
        if (!rt) return;
        const WorkspaceConfig& cfg = rt->config();
        const WorkspaceUsage usage = rt->usage();

        json cap;
        cap["version"] = "0.1.0";
        cap["terrainDemLevelRange"] = json::array({1, 23});
        cap["imageLevelRange"] = json::array({1, 22});
        cap["imagerySources"] = json::array({"ArcGIS", "OSM", "天地图（注）"});
        cap["maxTiles"] = 4096;
        cap["workspace"] = {
            {"id", cfg.id},
            {"quota", {{"maxProjects", cfg.quota.maxProjects},
                       {"maxQueuedJobs", cfg.quota.maxQueuedJobs},
                       {"maxDiskMb", cfg.quota.maxDiskMb}}},
            {"usage", {{"projects", usage.projects},
                       {"queuedJobs", usage.queuedJobs},
                       {"diskBytes", usage.diskBytes}}},
        };
        sendJson(res, 200, {{"ok", true}, {"capabilities", cap}});
    });

    svr.Get("/api/v1/projects", [&registry](const httplib::Request& req, httplib::Response& res) {
        auto* rt = workspaceOf(registry, req, res);
        if (!rt) return;
        auto& store = rt->store();
        auto list = store.listAll();
        json arr = json::array();
        for (const auto& p : list) arr.push_back(p.toJson());
        sendJson(res, 200, {{"ok", true}, {"workspace", rt->config().id}, {"projects", arr}});
    });

    svr.Post("/api/v1/projects", [&registry](const httplib::Request& req, httplib::Response& res) {
        auto* rt = workspaceOf(registry, req, res);
        if (!rt) return;
        auto& store = rt->store();
        auto& runner = rt->runner();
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

        std::unique_lock<std::mutex> admission(rt->admissionMutex());
        std::string quotaMessage;
        const std::string quotaCode = rt->checkQuota(quotaMessage);
        if (!quotaCode.empty()) { sendErr(res, 429, quotaCode, quotaMessage); return; }

        auto meta = store.create(name, body["region"], params);
        sendJson(res, 201, {{"ok", true}, {"project", meta.toJson()}});

        runner.enqueue(meta.id);
    });

    svr.Get(R"(/api/v1/projects/([^/]+))", [&registry](const httplib::Request& req, httplib::Response& res) {
        auto* rt = workspaceOf(registry, req, res);
        if (!rt) return;
        auto& store = rt->store();
        std::string id = req.matches[1].str();
        if (!isValidProjectId(id)) { sendErr(res, 404, "NOT_FOUND", "项目不存在"); return; }
        auto meta = store.get(id);
        if (meta.id.empty()) { sendErr(res, 404, "NOT_FOUND", "项目不存在"); return; }
        json out = meta.toJson();
        out["workspace"] = rt->config().id;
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

    // ---- SSE 进度流 ----
    // 首次连接推送 snapshot + 后续增量；项目进入终态后发送 done 并关闭。
    // 断线重连时可用 Last-Event-ID（或 ?since=N）补发遗漏事件。
    svr.Get(R"(/api/v1/projects/([^/]+)/events)", [&registry](const httplib::Request& req, httplib::Response& res) {
        auto* rt = workspaceOf(registry, req, res);
        if (!rt) return;
        auto& store = rt->store();
        const std::string id = req.matches[1].str();
        if (!isValidProjectId(id)) { sendErr(res, 404, "NOT_FOUND", "项目不存在"); return; }
        auto meta = store.get(id);
        if (meta.id.empty()) { sendErr(res, 404, "NOT_FOUND", "项目不存在"); return; }

        auto st = std::make_shared<SseState>();
        st->id = id;
        st->eventsPath = (fs::path(store.root()) / id / "events.jsonl").string();
        st->lastPing = std::chrono::steady_clock::now();

        std::string lastId = req.get_header_value("Last-Event-ID");
        if (lastId.empty()) lastId = req.get_param_value("since");
        if (!lastId.empty()) {
            try {
                st->lastSeq = std::stoull(lastId);
                st->resume = true;
            } catch (...) { /* 非法断点则从头回放 */ }
        } else {
            // 首次连接只看 snapshot + 后续增量；历史事件由项目详情接口提供。
            std::error_code ec;
            const auto size = fs::file_size(st->eventsPath, ec);
            if (!ec) st->offset = static_cast<std::uint64_t>(size);
        }

        res.status = 200;
        res.set_header("Cache-Control", "no-cache");
        res.set_header("X-Accel-Buffering", "no");
        res.set_chunked_content_provider(
            "text/event-stream; charset=utf-8",
            [st, &store](std::size_t, httplib::DataSink& sink) {
                if (st->done) return false;
                const auto now = std::chrono::steady_clock::now();

                if (!st->hello) {
                    st->hello = true;
                    if (!writeSse(sink, "retry: 2000\n\n")) return false;
                    const auto m = store.get(st->id);
                    if (!writeSse(sink, "event: snapshot\ndata: " +
                                        statusSnapshot(m).dump() + "\n\n")) {
                        return false;
                    }
                }

                if (!pumpEvents(*st, sink)) return false;

                const auto m = store.get(st->id);
                const bool terminal = m.status == ProjectStatus::Ready ||
                                      m.status == ProjectStatus::Failed ||
                                      m.status == ProjectStatus::Cancelled;
                if (terminal) {
                    if (!st->terminal) {
                        st->terminal = true;
                        st->terminalSince = now;
                    } else if (now - st->terminalSince >= std::chrono::milliseconds(300)) {
                        // 终态后留出宽限期，确保最后一条事件已经落盘。
                        if (!writeSse(sink, "event: done\ndata: " +
                                            statusSnapshot(m).dump() + "\n\n")) {
                            return false;
                        }
                        st->done = true;
                        if (sink.done) sink.done();
                        return true;
                    }
                } else if (now - st->lastPing >= std::chrono::seconds(15)) {
                    st->lastPing = now;
                    if (!writeSse(sink, ": ping\n\n")) return false;
                }

                std::this_thread::sleep_for(std::chrono::milliseconds(200));
                return true;
            });
    });

    svr.Post(R"(/api/v1/projects/([^/]+)/cancel)", [&registry](const httplib::Request& req, httplib::Response& res) {
        auto* rt = workspaceOf(registry, req, res);
        if (!rt) return;
        auto& runner = rt->runner();
        std::string id = req.matches[1].str();
        if (!isValidProjectId(id)) { sendErr(res, 404, "NOT_FOUND", "项目不存在"); return; }
        if (rt->store().get(id).id.empty()) { sendErr(res, 404, "NOT_FOUND", "项目不存在"); return; }
        runner.cancel(id);
        sendJson(res, 200, {{"ok", true}});
    });

    svr.Delete(R"(/api/v1/projects/([^/]+))", [&registry](const httplib::Request& req, httplib::Response& res) {
        auto* rt = workspaceOf(registry, req, res);
        if (!rt) return;
        auto& store = rt->store();
        auto& runner = rt->runner();
        std::string id = req.matches[1].str();
        if (!isValidProjectId(id)) { sendErr(res, 404, "NOT_FOUND", "项目不存在"); return; }
        auto running = runner.runningIds();
        if (std::find(running.begin(), running.end(), id) != running.end()) {
            sendErr(res, 409, "PROJECT_RUNNING", "项目正在运行，无法删除"); return;
        }
        if (!store.remove(id)) { sendErr(res, 404, "NOT_FOUND", "项目不存在或仍在运行中"); return; }
        sendJson(res, 200, {{"ok", true}});
    });

    svr.Put(R"(/api/v1/projects/([^/]+)/thumbnail)", [&registry](const httplib::Request& req, httplib::Response& res) {
        auto* rt = workspaceOf(registry, req, res);
        if (!rt) return;
        auto& store = rt->store();
        const std::string& projectsRoot = rt->config().root;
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

    svr.Get(R"(/api/v1/projects/([^/]+)/artifacts/([^/]+))", [&registry](const httplib::Request& req, httplib::Response& res) {
        auto* rt = workspaceOf(registry, req, res);
        if (!rt) return;
        const std::string& projectsRoot = rt->config().root;
        std::string id = req.matches[1].str();
        std::string file = req.matches[2].str();
        if (!isValidProjectId(id) || file.find("..") != std::string::npos || file.find('/') != std::string::npos || file.find('\\') != std::string::npos) {
            res.status = 400; return;
        }
        fs::path p = fs::path(projectsRoot) / id / "artifacts" / file;
        if (!fs::exists(p)) { res.status = 404; return; }
        res.set_content(readFile(p), contentTypeOf(p.extension().string()));
    });

    svr.Get(R"(/api/v1/projects/([^/]+)/thumbnail.jpg)", [&registry](const httplib::Request& req, httplib::Response& res) {
        auto* rt = workspaceOf(registry, req, res);
        if (!rt) return;
        const std::string& projectsRoot = rt->config().root;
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
        [&registry, kTerrainAssetId](const httplib::Request& req, httplib::Response& res) {
            auto* rt = workspaceOf(registry, req, res);
            if (!rt) return;
            const std::string& projectsRoot = rt->config().root;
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
        [&registry, kTerrainAssetId](const httplib::Request& req, httplib::Response& res) {
            auto* rt = workspaceOf(registry, req, res);
            if (!rt) return;
            const std::string& projectsRoot = rt->config().root;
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

void registerAuthGuard(httplib::Server& svr, WorkspaceRegistry& registry) {
    if (!registry.authEnabled()) return;
    svr.set_pre_routing_handler([&registry](const httplib::Request& req, httplib::Response& res) {
        if (req.path.rfind("/api/", 0) != 0) {
            return httplib::Server::HandlerResponse::Unhandled;
        }
        // 健康检查保持公开，便于探活与启动脚本。
        if (req.path == "/api/health" || req.path == "/api/v1/health") {
            return httplib::Server::HandlerResponse::Unhandled;
        }

        if (registry.resolveToken(requestToken(req))) {
            return httplib::Server::HandlerResponse::Unhandled;
        }

        res.set_header("WWW-Authenticate", "Bearer realm=\"GeoForge\"");
        sendErr(res, 401, "UNAUTHORIZED", "缺少或无效的访问令牌");
        return httplib::Server::HandlerResponse::Handled;
    });
}

} // namespace geoforge::service
