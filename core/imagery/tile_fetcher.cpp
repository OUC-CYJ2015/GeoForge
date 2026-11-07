// 影像瓦片下载：各影像源 URL 构造 + cpp-httplib 下载 + 文件缓存。
#include "geoforge/imagery/tile_fetcher.h"

#include <httplib.h>

#include <algorithm>
#include <cctype>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <future>
#include <sstream>
#include <string>
#include <thread>

namespace geoforge::imagery {

namespace {

std::string lowerCase(std::string value)
{
    std::transform(value.begin(), value.end(), value.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return value;
}

std::string sanitize(std::string value)
{
    for (char& c : value) {
        const unsigned char uc = static_cast<unsigned char>(c);
        if (!std::isalnum(uc) && c != '-' && c != '_')
            c = '_';
    }
    return value;
}

std::string replaceAll(std::string text, const std::string& from,
                       const std::string& to)
{
    if (from.empty())
        return text;
    std::size_t pos = 0;
    while ((pos = text.find(from, pos)) != std::string::npos) {
        text.replace(pos, from.size(), to);
        pos += to.size();
    }
    return text;
}

std::string cachePath(const std::string& cacheDir, const std::string& source,
                      std::uint32_t level, std::uint32_t x, std::uint32_t y)
{
    namespace fs = std::filesystem;
    const fs::path dir = fs::path(cacheDir) / "imagery" / sanitize(source) /
                         std::to_string(level) / std::to_string(x);
    return (dir / (std::to_string(y) + ".img")).string();
}

bool readFileBytes(const std::string& path, std::vector<std::uint8_t>& out)
{
    std::ifstream f(path, std::ios::binary | std::ios::ate);
    if (!f.is_open())
        return false;
    const auto size = f.tellg();
    if (size < 0)
        return false;
    f.seekg(0);
    out.resize(static_cast<std::size_t>(size));
    if (!out.empty())
        f.read(reinterpret_cast<char*>(out.data()), size);
    return static_cast<bool>(f);
}

bool writeFileBytes(const std::string& path, const std::vector<std::uint8_t>& data)
{
    namespace fs = std::filesystem;
    std::error_code ec;
    fs::create_directories(fs::path(path).parent_path(), ec);
    if (ec)
        return false;
    std::ofstream f(path, std::ios::binary | std::ios::trunc);
    if (!f.is_open())
        return false;
    if (!data.empty())
        f.write(reinterpret_cast<const char*>(data.data()),
                static_cast<std::streamsize>(data.size()));
    return static_cast<bool>(f);
}

struct SplitUrl {
    std::string base;  // https://host
    std::string path;
};

SplitUrl splitUrl(const std::string& url)
{
    SplitUrl out;
    std::size_t schemeLen = 0;
    if (url.rfind("https://", 0) == 0)
        schemeLen = 8;
    else if (url.rfind("http://", 0) == 0)
        schemeLen = 7;
    const std::size_t slash = url.find('/', schemeLen);
    if (slash == std::string::npos) {
        out.base = url;
        out.path = "/";
    } else {
        out.base = url.substr(0, slash);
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

class HttpImageryFetcher final : public IImageryTileFetcher {
public:
    HttpImageryFetcher(std::string source, std::string cacheDir, std::string token,
                       std::uint32_t retry)
        : source_(std::move(source)), cacheDir_(std::move(cacheDir)),
          token_(std::move(token)), retry_(std::min(retry, 5u))
    {
    }

    std::optional<std::vector<std::uint8_t>> fetch(
        std::uint32_t level, std::uint32_t x, std::uint32_t y,
        const std::atomic<bool>* cancel) override
    {
        if (!cacheDir_.empty()) {
            const std::string path = cachePath(cacheDir_, source_, level, x, y);
            if (std::filesystem::exists(path)) {
                std::vector<std::uint8_t> cached;
                if (readFileBytes(path, cached))
                    return cached;
            }
        }

        if (cancel && cancel->load())
            return std::nullopt;

        const std::string url = buildImageryUrl(source_, level, x, y, token_);
        if (url.empty())
            return std::nullopt;

        const SplitUrl split = splitUrl(url);
        // 失败重试：仅网络错误或 429/5xx 可重试，其余 4xx 直接失败。
        httplib::Result res;
        for (std::uint32_t attempt = 0;; ++attempt) {
            if (cancel && cancel->load())
                return std::nullopt;
            httplib::Client cli(split.base);
            cli.set_connection_timeout(10);
            cli.set_read_timeout(30);
            cli.set_follow_location(true);
            res = cli.Get(split.path);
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
        if (data.empty())
            return std::nullopt;
        if (!cacheDir_.empty())
            writeFileBytes(cachePath(cacheDir_, source_, level, x, y), data);
        return data;
    }

private:
    std::string source_;
    std::string cacheDir_;
    std::string token_;
    std::uint32_t retry_ = 0;
};

} // namespace

std::vector<ImageryTileResult> IImageryTileFetcher::fetchBatch(
    core::ThreadPool& pool,
    const std::vector<std::tuple<std::uint32_t, std::uint32_t, std::uint32_t>>& requests,
    const std::atomic<bool>* cancel)
{
    std::vector<std::future<std::optional<std::vector<std::uint8_t>>>> futures;
    futures.reserve(requests.size());
    for (const auto& [level, x, y] : requests) {
        if (cancel && cancel->load())
            break;
        futures.push_back(pool.submit(
            [this, level, x, y, cancel] { return fetch(level, x, y, cancel); }));
    }

    std::vector<ImageryTileResult> results;
    results.reserve(requests.size());
    for (std::size_t i = 0; i < futures.size(); ++i) {
        ImageryTileResult r;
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

bool isSupportedMapSource(const std::string& source)
{
    const std::string name = lowerCase(source);
    if (name == "tianditu" || name == "google" || name == "gaode" ||
        name == "arcgis")
        return true;
    return source.rfind("http://", 0) == 0 || source.rfind("https://", 0) == 0;
}

std::string buildImageryUrl(const std::string& source, std::uint32_t level,
                            std::uint32_t x, std::uint32_t y,
                            const std::string& token)
{
    const std::string name = lowerCase(source);
    const std::string z = std::to_string(level);
    const std::string xs = std::to_string(x);
    const std::string ys = std::to_string(y);

    if (name == "tianditu") {
        if (token.empty())
            return {};
        return "https://t0.tianditu.gov.cn/img_w/wmts?SERVICE=WMTS&REQUEST=GetTile"
               "&VERSION=1.0.0&LAYER=img&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles"
               "&TILEMATRIX=" + z + "&TILEROW=" + ys + "&TILECOL=" + xs +
               "&tk=" + token;
    }
    if (name == "google")
        return "https://mt1.google.com/vt/lyrs=s&x=" + xs + "&y=" + ys + "&z=" + z;
    if (name == "gaode")
        return "https://webst01.is.autonavi.com/appmaptile?style=6&x=" + xs +
               "&y=" + ys + "&z=" + z;
    if (name == "arcgis")
        return "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/"
               "MapServer/tile/" + z + "/" + ys + "/" + xs;

    if (source.rfind("http://", 0) == 0 || source.rfind("https://", 0) == 0) {
        std::string templ = source;
        templ = replaceAll(templ, "{z}", z);
        templ = replaceAll(templ, "{x}", xs);
        templ = replaceAll(templ, "{y}", ys);
        templ = replaceAll(templ, "{token}", token);
        return templ;
    }
    return {};
}

std::unique_ptr<IImageryTileFetcher> makeHttpImageryFetcher(
    const std::string& source, const std::string& cacheDir,
    const std::string& token, std::uint32_t retry)
{
    return std::make_unique<HttpImageryFetcher>(source, cacheDir, token, retry);
}

} // namespace geoforge::imagery
