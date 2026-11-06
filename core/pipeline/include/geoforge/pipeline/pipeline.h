// 作业执行管线入口：按 JobType 分发到具体执行器。
#pragma once

#include "geoforge/pipeline/job_result.h"
#include "geoforge/imagery/tile_fetcher.h"
#include "geoforge/job/job_context.h"
#include "geoforge/job/job_types.h"
#include "geoforge/job/runtime_config.h"
#include "geoforge/terrain/tile_fetcher.h"

#include <cstdint>
#include <functional>
#include <memory>
#include <string>

namespace geoforge::pipeline {

// 可注入依赖：测试用 Mock 替换网络下载器；生产环境留空走默认 Cesium HTTP fetcher。
struct PipelineDeps {
    std::function<std::unique_ptr<terrain::ITileFetcher>(
        const job::NormalizedJob&, const job::RuntimeConfig&)> makeTerrainFetcher;
    std::function<std::unique_ptr<imagery::IImageryTileFetcher>(
        const job::NormalizedJob&, const job::RuntimeConfig&)> makeImageryFetcher;
    std::uint32_t cesiumAssetId = 1;
    std::string terrainVersion = "1.0";
};

JobResult runJob(job::JobContext& ctx, const PipelineDeps& deps = {});

} // namespace geoforge::pipeline
