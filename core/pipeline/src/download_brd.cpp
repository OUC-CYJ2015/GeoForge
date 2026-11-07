// DownloadBrd：从本地 GeoJSON 或 Overpass 获取建筑/水系轮廓，写出 BRD。
#include "pipeline_internal.h"

#include "util/file_utils.h"
#include "vector/brd.h"

#include <httplib.h>
#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cctype>
#include <filesystem>
#include <limits>
#include <sstream>
#include <thread>

namespace geoforge::pipeline::detail {

namespace {

using json = nlohmann::json;

JobResult fail(job::JobContext& ctx, geoforge_error_code code,
               const std::string& message, const char* phase)
{
    ctx.error(message, phase);
    return JobResult{code, message, {}};
}

bool inBBox(const Vec2& p, const RegionInfo& region)
{
    return p.x >= region.minLon - 1e-12 && p.x <= region.maxLon + 1e-12 &&
           p.y >= region.minLat - 1e-12 && p.y <= region.maxLat + 1e-12;
}

bool ringFromCoordinates(const json& ring, std::vector<Vec2>& out)
{
    if (!ring.is_array())
        return false;
    out.clear();
    for (const auto& coord : ring) {
        if (!coord.is_array() || coord.size() < 2 || !coord[0].is_number() ||
            !coord[1].is_number())
            return false;
        out.push_back(Vec2{coord[0].get<double>(), coord[1].get<double>()});
    }
    return out.size() >= 3;
}

// 取 Polygon 外环或 MultiPolygon 的每个外环。
void geometryRings(const json& geometry, std::vector<std::vector<Vec2>>& rings)
{
    if (!geometry.is_object() || !geometry.contains("type") ||
        !geometry.contains("coordinates"))
        return;
    const std::string type = geometry["type"].get<std::string>();
    const json& coords = geometry["coordinates"];

    if (type == "Polygon") {
        std::vector<Vec2> ring;
        if (ringFromCoordinates(coords.is_array() && !coords.empty() ? coords[0] : json(),
                                ring))
            rings.push_back(std::move(ring));
    } else if (type == "MultiPolygon") {
        if (!coords.is_array())
            return;
        for (const auto& polygon : coords) {
            std::vector<Vec2> ring;
            if (polygon.is_array() && !polygon.empty() &&
                ringFromCoordinates(polygon[0], ring))
                rings.push_back(std::move(ring));
        }
    }
}

double numericProperty(const json& props, const char* key)
{
    if (!props.is_object() || !props.contains(key))
        return std::numeric_limits<double>::quiet_NaN();
    const json& v = props[key];
    if (v.is_number())
        return v.get<double>();
    if (v.is_string()) {
        try {
            std::size_t used = 0;
            const double parsed = std::stod(v.get<std::string>(), &used);
            if (used > 0)
                return parsed;
        } catch (...) {
        }
    }
    return std::numeric_limits<double>::quiet_NaN();
}

double featureElevation(const json& props, BrdType type)
{
    double value = numericProperty(props, "height");
    if (std::isfinite(value))
        return value;
    value = numericProperty(props, "elv");
    if (std::isfinite(value))
        return value;
    if (type == BrdType::Building) {
        value = numericProperty(props, "levels");
        if (std::isfinite(value))
            return value * 3.0;
        value = numericProperty(props, "building:levels");
        if (std::isfinite(value))
            return value * 3.0;
    }
    return 0.0;
}

void addRegion(std::vector<BrdRegion>& out, BrdType type, double elv,
               std::vector<Vec2> ring, const RegionInfo& region)
{
    if (ring.size() < 3)
        return;
    bool touches = false;
    for (const Vec2& p : ring)
        touches = touches || inBBox(p, region);
    if (!touches)
        return;
    if (ring.front().x != ring.back().x || ring.front().y != ring.back().y)
        ring.push_back(ring.front());
    BrdRegion brd;
    brd.type = type;
    brd.elv = elv;
    brd.pts = std::move(ring);
    out.push_back(std::move(brd));
}

std::string lowerCase(std::string value)
{
    std::transform(value.begin(), value.end(), value.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return value;
}

bool parseGeoJson(const std::string& text, BrdType type, const RegionInfo& region,
                  std::vector<BrdRegion>& out, std::string& err)
{
    json root;
    try {
        root = json::parse(text);
    } catch (const std::exception& e) {
        err = std::string("GeoJSON 解析失败: ") + e.what();
        return false;
    }

    std::vector<json> features;
    if (root.is_object() && root.contains("type") && root["type"].is_string()) {
        const std::string kind = root["type"].get<std::string>();
        if (kind == "FeatureCollection") {
            if (!root.contains("features") || !root["features"].is_array()) {
                err = "GeoJSON FeatureCollection 缺少 features";
                return false;
            }
            for (const auto& f : root["features"])
                features.push_back(f);
        } else if (kind == "Feature") {
            features.push_back(root);
        } else {
            features.push_back(root);
        }
    } else {
        err = "GeoJSON 缺少 type 字段";
        return false;
    }

    for (const auto& feature : features) {
        if (!feature.is_object())
            continue;
        const json* geometry = nullptr;
        if (feature.contains("geometry"))
            geometry = &feature["geometry"];
        else if (feature.contains("coordinates"))
            geometry = &feature;

        std::vector<std::vector<Vec2>> rings;
        if (geometry)
            geometryRings(*geometry, rings);

        const json props = feature.contains("properties") ? feature["properties"] : json::object();
        const double elv = featureElevation(props, type);
        for (auto& ring : rings)
            addRegion(out, type, elv, std::move(ring), region);
    }
    return true;
}

// 指数退避毫秒数：200ms 起逐次翻倍，上限 3.2s。
std::uint32_t backoffMs(std::uint32_t attempt)
{
    return 200u << std::min(attempt, 4u);
}

// 分片 sleep（50ms 一片）以便及时响应取消；返回 false 表示已取消。
bool sleepWithCancel(std::uint32_t ms, const std::atomic<bool>* cancel)
{
    std::uint32_t waited = 0;
    while (waited < ms) {
        if (cancel && cancel->load())
            return false;
        const std::uint32_t step = std::min(50u, ms - waited);
        std::this_thread::sleep_for(std::chrono::milliseconds(step));
        waited += step;
    }
    return true;
}

std::string overpassQuery(BrdType type, const RegionInfo& region)
{
    std::ostringstream oss;
    oss.setf(std::ios::fixed);
    oss.precision(7);
    const std::string bbox = "(" + std::to_string(region.minLat) + "," +
                             std::to_string(region.minLon) + "," +
                             std::to_string(region.maxLat) + "," +
                             std::to_string(region.maxLon) + ")";
    oss << "[out:json][timeout:60];(";
    if (type == BrdType::Building) {
        oss << "way[\"building\"]" << bbox << ";"
            << "relation[\"building\"]" << bbox << ";";
    } else {
        oss << "way[\"natural\"=\"water\"]" << bbox << ";"
            << "relation[\"natural\"=\"water\"]" << bbox << ";"
            << "way[\"waterway\"=\"riverbank\"]" << bbox << ";"
            << "relation[\"waterway\"=\"riverbank\"]" << bbox << ";";
    }
    oss << ");out geom;";
    return oss.str();
}

bool parseOverpass(const std::string& text, BrdType type, const RegionInfo& region,
                   std::vector<BrdRegion>& out, std::string& err)
{
    json root;
    try {
        root = json::parse(text);
    } catch (const std::exception& e) {
        err = std::string("Overpass 响应解析失败: ") + e.what();
        return false;
    }
    if (!root.is_object() || !root.contains("elements") || !root["elements"].is_array()) {
        err = "Overpass 响应缺少 elements";
        return false;
    }

    for (const auto& element : root["elements"]) {
        if (!element.is_object() || !element.contains("geometry") ||
            !element["geometry"].is_array())
            continue;
        std::vector<Vec2> ring;
        for (const auto& node : element["geometry"]) {
            if (!node.is_object() || !node.contains("lon") || !node.contains("lat"))
                continue;
            if (!node["lon"].is_number() || !node["lat"].is_number())
                continue;
            ring.push_back(Vec2{node["lon"].get<double>(), node["lat"].get<double>()});
        }
        const json props = element.contains("tags") ? element["tags"] : json::object();
        addRegion(out, type, featureElevation(props, type), std::move(ring), region);
    }
    return true;
}

} // namespace

JobResult runDownloadBrd(job::JobContext& ctx, const PipelineDeps& deps)
{
    (void)deps;
    const job::NormalizedJob& job = ctx.job();

    ctx.progress(0.02, "校验作业参数", "validate");
    if (job.output.empty())
        return fail(ctx, GEOFORGE_E_JOB_SCHEMA, "DownloadBrd 缺少 output", "validate");
    if (job.featureType.empty())
        return fail(ctx, GEOFORGE_E_JOB_SCHEMA, "DownloadBrd 缺少 featureType", "validate");

    const std::string feature = lowerCase(job.featureType);
    BrdType brdType;
    if (feature == "building")
        brdType = BrdType::Building;
    else if (feature == "water")
        brdType = BrdType::Water;
    else
        return fail(ctx, GEOFORGE_E_JOB_SCHEMA,
                    "未知 featureType: " + job.featureType +
                        "（可选 Building / Water）",
                    "validate");

    RegionInfo region;
    std::string message;
    if (validateRegion(job, region, message) != GEOFORGE_OK)
        return fail(ctx, GEOFORGE_E_REGION, message, "validate");

    std::vector<BrdRegion> regions;

    if (!job.input.empty()) {
        // ---- 本地 GeoJSON ----
        ctx.progress(0.15, "读取本地 GeoJSON", "fetch");
        const std::string inputPath = resolvePath(ctx.config(), job.input);
        std::string content;
        if (!geoforge::readFile(inputPath, content))
            return fail(ctx, GEOFORGE_E_IO, "无法读取输入文件: " + job.input, "fetch");
        if (ctx.cancelled())
            return fail(ctx, GEOFORGE_E_CANCELLED, "已取消", "fetch");

        ctx.progress(0.55, "解析要素", "parse");
        if (!parseGeoJson(content, brdType, region, regions, message))
            return fail(ctx, GEOFORGE_E_DATA, message, "parse");
    } else {
        // ---- Overpass ----
        ctx.progress(0.15, "查询 Overpass", "fetch");
        const std::string query = overpassQuery(brdType, region);

        httplib::Client cli("https://overpass-api.de");
        cli.set_connection_timeout(10);
        cli.set_read_timeout(60);
        const std::string& proxy = ctx.config().proxy;
        if (!proxy.empty()) {
            const std::size_t pos = proxy.rfind(':');
            if (pos != std::string::npos && pos + 1 < proxy.size()) {
                int port = 80;
                try {
                    port = std::stoi(proxy.substr(pos + 1));
                } catch (...) {
                }
                cli.set_proxy(proxy.substr(0, pos), port);
            } else {
                cli.set_proxy(proxy, 80);
            }
        }

        // 失败重试：仅网络错误或 429/5xx 可重试，其余 4xx 直接失败。
        const std::uint32_t maxRetries = std::min(job.retry, 5u);
        httplib::Result res;
        for (std::uint32_t attempt = 0;; ++attempt) {
            if (ctx.cancelled())
                return fail(ctx, GEOFORGE_E_CANCELLED, "已取消", "fetch");
            res = cli.Post("/api/interpreter", query, "text/plain; charset=utf-8");
            if (res && res->status == 200)
                break;
            const bool retryable = !res || res->status == 429 || res->status >= 500;
            if (!retryable || attempt >= maxRetries)
                break;
            if (!sleepWithCancel(backoffMs(attempt), ctx.cancelFlag()))
                return fail(ctx, GEOFORGE_E_CANCELLED, "已取消", "fetch");
        }
        if (ctx.cancelled())
            return fail(ctx, GEOFORGE_E_CANCELLED, "已取消", "fetch");
        if (!res)
            return fail(ctx, GEOFORGE_E_NETWORK, "Overpass 请求失败（网络不可用）", "fetch");
        if (res->status != 200)
            return fail(ctx, GEOFORGE_E_PROVIDER,
                        "Overpass 返回 HTTP " + std::to_string(res->status), "fetch");

        ctx.progress(0.55, "解析要素", "parse");
        if (!parseOverpass(res->body, brdType, region, regions, message))
            return fail(ctx, GEOFORGE_E_DATA, message, "parse");
    }

    ctx.progress(0.85, "写出 BRD", "write");
    BrdFile file;
    file.version = 2;
    file.regions = std::move(regions);
    const std::string outputPath = resolvePath(ctx.config(), job.output);
    const std::filesystem::path parent = std::filesystem::path(outputPath).parent_path();
    if (!parent.empty()) {
        std::error_code ec;
        std::filesystem::create_directories(parent, ec);
        if (ec)
            return fail(ctx, GEOFORGE_E_IO, "无法创建输出目录: " + parent.string(), "write");
    }
    if (!file.save(outputPath))
        return fail(ctx, GEOFORGE_E_IO, file.error, "write");

    ctx.progress(1.0, "下载完成", "write");
    return JobResult{GEOFORGE_OK, "DownloadBrd 完成", {job.output}};
}

} // namespace geoforge::pipeline::detail
