#pragma once

#include "geoforge/error_codes.h"

#include <string>
#include <vector>

namespace geoforge::pipeline {

// 一次作业执行的最终结果；CLI 负责把它写成 result.json。
struct JobResult {
    geoforge_error_code code = GEOFORGE_OK;
    std::string message;
    std::vector<std::string> artifacts;
};

} // namespace geoforge::pipeline
