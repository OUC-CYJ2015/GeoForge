// Tile fetcher implementation: Cesium ion URL builder + cpp-httplib backed HTTP fetcher
// with std::filesystem on-disk tile cache.
#include "geoforge/terrain/tile_fetcher.h"

#include <httplib.h>
#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <future>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>

using nlohmann::json;

namespace geoforge::terrain {

// Cesium Ion endpoint 解析结果
struct ResolvedEndpoint {
    std::string baseUrl;       // 如 https://assets.ion.cesium.com/.../v1.2/
    std::string accessToken;   // 临时 asset-level token，用于实际瓦片下载
    bool valid = false;
};

// 调 https://api.cesium.com/v1/assets/{assetId}/endpoint?access_token={token}
// 拿到真正的 CDN base URL + 临时下载 token。
static ResolvedEndpoint resolveEndpoint(std::uint32_t assetId, const std::string& token)
{
    ResolvedEndpoint ep;
    if (token.empty()) return ep;

    httplib::Client cli("https://api.cesium.com");
    cli.set_connection_timeout(10);
    cli.set_read_timeout(15);

    std::ostringstream path;
    path << "/v1/assets/" << assetId << "/endpoint?access_token=" << token;

    auto res = cli.Get(path.str());
    if (!res || res->status != 200) return ep;

    try {
        auto j = json::parse(res->body);
        if (j.contains("url") && j.contains("accessToken")) {
            ep.baseUrl = j["url"].get<std::string>();
            ep.accessToken = j["accessToken"].get<std::string>();
            // 确保 baseUrl 以 / 结尾
            if (!ep.baseUrl.empty() && ep.baseUrl.back() != '/')
                ep.baseUrl += '/';
            ep.valid = true;
        }
    } catch (...) {
        // JSON 解析失败
    }
    return ep;
}

std::string buildCesiumTerrainUrl(std::uint32_t assetId, std::uint32_t level,
                                  std::uint32_t x, std::uint32_t y,
                                  const std::string& version,
                                  const std::string& token)
{
    std::ostringstream oss;
    oss << "https://api.cesium.com/v1/assets/" << assetId
        << "/terrain/" << level << "/" << x << "/" << y
        << ".terrain?v=" << version;
    if (!token.empty())
        oss << "&access_token=" << token;
    return oss.str();
}

std::vector<TileResult> ITileFetcher::fetchBatch(
    core::ThreadPool& pool,
    const std::vector<std::tuple<std::uint32_t, std::uint32_t, std::uint32_t>>& requests,
    const std::atomic<bool>* cancel)
{
    std::vector<std::future<std::optional<std::vector<std::uint8_t>>>> futures;
    futures.reserve(requests.size());

    for (const auto& [level, x, y] : requests) {
        if (cancel && cancel->load())
            break;
        futures.push_back(pool.submit([this, level, x, y, cancel] {
            return fetch(level, x, y, cancel);
        }));
    }

    std::vector<TileResult> results;
    results.reserve(requests.size());
    for (std::size_t i = 0; i < futures.size(); ++i) {
        TileResult r;
        r.level = std::get<0>(requests[i]);
        r.x = std::get<1>(requests[i]);
        r.y = std::get<2>(requests[i]);
        try {
            r.data = futures[i].get();
        } catch (...) {
            r.data = std::nullopt;
        }
        results.push_back(std::move(r));
    }
    return results;
}

namespace {

std::string cachePath(const std::string& cacheDir, std::uint32_t assetId,
                      std::uint32_t level, std::uint32_t x, std::uint32_t y)
{
    namespace fs = std::filesystem;
    fs::path dir = fs::path(cacheDir) / std::to_string(assetId) /
                   std::to_string(level) / std::to_string(x);
    return (dir / (std::to_string(y) + ".terrain")).string();
}

bool readFile(const std::string& path, std::vector<std::uint8_t>& out)
{
    std::ifstream f(path, std::ios::binary | std::ios::ate);
    if (!f.is_open())
        return false;
    const auto sz = f.tellg();
    if (sz < 0)
        return false;
    f.seekg(0);
    out.resize(static_cast<std::size_t>(sz));
    f.read(reinterpret_cast<char*>(out.data()), sz);
    return f.good();
}

bool writeFile(const std::string& path, const std::vector<std::uint8_t>& data)
{
    namespace fs = std::filesystem;
    fs::create_directories(fs::path(path).parent_path());
    std::ofstream f(path, std::ios::binary);
    if (!f.is_open())
        return false;
    f.write(reinterpret_cast<const char*>(data.data()),
            static_cast<std::streamsize>(data.size()));
    return f.good();
}

// Splits a full URL like https://api.cesium.com/v1/assets/... into host + path.
struct SplitUrl {
    std::string host;
    std::string path;
};

SplitUrl splitUrl(const std::string& url)
{
    SplitUrl out;
    const std::string scheme = "https://";
    std::size_t start = 0;
    if (url.rfind(scheme, 0) == 0)
        start = scheme.size();
    else if (url.rfind("http://", 0) == 0)
        start = 7;
    const auto slash = url.find('/', start);
    if (slash == std::string::npos) {
        out.host = url.substr(start);
        out.path = "/";
    } else {
        out.host = url.substr(start, slash - start);
        out.path = url.substr(slash);
    }
    return out;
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

class HttpTileFetcher final : public ITileFetcher {
public:
    HttpTileFetcher(std::uint32_t assetId, std::string cacheDir, std::string version,
                    std::uint32_t retry, std::string token)
        : assetId_(assetId), cacheDir_(std::move(cacheDir)),
          version_(std::move(version)), retry_(std::min(retry, 5u)),
          token_(std::move(token))
    {
        // 启动时解析 Cesium Ion endpoint，拿到 CDN URL + 临时下载 token
        if (!token_.empty()) {
            ep_ = resolveEndpoint(assetId_, token_);
        }
    }

    std::optional<std::vector<std::uint8_t>> fetch(
        std::uint32_t level, std::uint32_t x, std::uint32_t y,
        const std::atomic<bool>* cancel) override
    {
        const std::string cp = cachePath(cacheDir_, assetId_, level, x, y);
        namespace fs = std::filesystem;
        if (fs::exists(cp)) {
            std::vector<std::uint8_t> data;
            if (readFile(cp, data))
                return data;
            // cached file unreadable — fall through to re-download
        }

        if (cancel && cancel->load())
            return std::nullopt;

        // 构建瓦片 URL：优先用解析出的 CDN endpoint；解析失败就降级走老的 api.cesium.com 路径。
        // 注意：内部 (level,x,y) 的 y 为北起算，Cesium Ion 地形瓦片是 TMS（南起算），需翻转。
        const std::uint32_t yTms = ((1u << level) - 1u) - y;
        std::string url;
        if (ep_.valid) {
            std::ostringstream oss;
            oss << ep_.baseUrl << level << "/" << x << "/" << yTms
                << ".terrain?access_token=" << ep_.accessToken;
            url = oss.str();
        } else {
            url = buildCesiumTerrainUrl(assetId_, level, x, yTms, version_, token_);
        }
        auto [host, path] = splitUrl(url);

        // 失败重试：仅网络错误或 429/5xx 可重试，其余 4xx 直接失败。
        httplib::Result res;
        for (std::uint32_t attempt = 0;; ++attempt) {
            if (cancel && cancel->load())
                return std::nullopt;
            httplib::Client cli("https://" + host);
            cli.set_connection_timeout(10);
            cli.set_read_timeout(30);
            res = cli.Get(path);
            if (res && res->status == 200)
                break;
            const bool retryable = !res || res->status == 429 || res->status >= 500;
            if (!retryable || attempt >= retry_)
                return std::nullopt;
            if (!sleepWithCancel(backoffMs(attempt), cancel))
                return std::nullopt;
        }

        if (cancel && cancel->load())
            return std::nullopt;

        std::vector<std::uint8_t> data(res->body.begin(), res->body.end());
        writeFile(cp, data);
        return data;
    }

private:
    std::uint32_t assetId_;
    std::string cacheDir_;
    std::string version_;
    std::uint32_t retry_ = 0;
    std::string token_;
    ResolvedEndpoint ep_;   // Cesium Ion 解析出的 CDN endpoint + 临时 token
};

}  // namespace

std::unique_ptr<ITileFetcher> makeHttpTileFetcher(std::uint32_t assetId,
                                                  const std::string& cacheDir,
                                                  const std::string& version,
                                                  std::uint32_t retry,
                                                  const std::string& token)
{
    return std::make_unique<HttpTileFetcher>(assetId, cacheDir, version, retry, token);
}

}  // namespace geoforge::terrain
