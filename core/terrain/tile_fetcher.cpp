// Tile fetcher implementation: Cesium ion URL builder + cpp-httplib backed HTTP fetcher
// with std::filesystem on-disk tile cache.
#include "geoforge/terrain/tile_fetcher.h"

#include <httplib.h>

#include <filesystem>
#include <fstream>
#include <future>
#include <sstream>
#include <string>

namespace geoforge::terrain {

std::string buildCesiumTerrainUrl(std::uint32_t assetId, std::uint32_t level,
                                  std::uint32_t x, std::uint32_t y,
                                  const std::string& version)
{
    std::ostringstream oss;
    oss << "https://api.cesium.com/v1/assets/" << assetId
        << "/terrain/" << level << "/" << x << "/" << y
        << ".terrain?v=" << version;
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

class HttpTileFetcher final : public ITileFetcher {
public:
    HttpTileFetcher(std::uint32_t assetId, std::string cacheDir, std::string version)
        : assetId_(assetId), cacheDir_(std::move(cacheDir)),
          version_(std::move(version)) {}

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

        const std::string url = buildCesiumTerrainUrl(assetId_, level, x, y, version_);
        auto [host, path] = splitUrl(url);

        httplib::Client cli("https://" + host);
        cli.set_connection_timeout(10);
        cli.set_read_timeout(30);
        auto res = cli.Get(path);

        if (!res || res->status != 200)
            return std::nullopt;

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
};

}  // namespace

std::unique_ptr<ITileFetcher> makeHttpTileFetcher(std::uint32_t assetId,
                                                  const std::string& cacheDir,
                                                  const std::string& version)
{
    return std::make_unique<HttpTileFetcher>(assetId, cacheDir, version);
}

}  // namespace geoforge::terrain
