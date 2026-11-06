// Quantized-mesh vertex dequantization — restore geodetic coordinates from the Tile's
// u/v/h quantized arrays and a known quantization domain.
#include "geoforge/terrain/terrain_sampler.h"
#include "geoforge/qmesh/geo.h"

#include <algorithm>
#include <cstddef>
#include <future>
#include <string>

namespace geoforge::terrain {

std::vector<tin::Point> sampleTileVertices(const qmesh::Tile& tile,
                                           const TileBounds& bounds,
                                           const SamplerOptions& opts)
{
    std::vector<tin::Point> pts;
    const std::size_t n = tile.u.size();
    if (n != tile.v.size() || n != tile.h.size()) {
        if (opts.err)
            *opts.err = "quantized arrays u/v/h have unequal lengths";
        return pts;
    }

    std::size_t limit = n;
    if (opts.maxPoints > 0 && opts.maxPoints < n)
        limit = opts.maxPoints;

    pts.reserve(limit);
    for (std::size_t i = 0; i < limit; ++i) {
        tin::Point p;
        p.x = qmesh::dequantize(tile.u[i], bounds.minLon, bounds.maxLon);
        p.y = qmesh::dequantize(tile.v[i], bounds.minLat, bounds.maxLat);
        p.z = qmesh::dequantize(tile.h[i], bounds.minH, bounds.maxH);
        pts.push_back(p);
    }
    return pts;
}

std::vector<std::vector<tin::Point>> sampleTilesParallel(
    core::ThreadPool& pool,
    const std::vector<std::pair<qmesh::Tile, TileBounds>>& tiles,
    const SamplerOptions& opts)
{
    std::vector<std::future<std::vector<tin::Point>>> futures;
    futures.reserve(tiles.size());

    for (const auto& [tile, bounds] : tiles) {
        futures.push_back(pool.submit([&tile, &bounds, opts] {
            return sampleTileVertices(tile, bounds, opts);
        }));
    }

    std::vector<std::vector<tin::Point>> results;
    results.reserve(tiles.size());
    for (auto& f : futures) {
        try {
            results.push_back(f.get());
        } catch (...) {
            results.emplace_back();
        }
    }
    return results;
}

}  // namespace geoforge::terrain
