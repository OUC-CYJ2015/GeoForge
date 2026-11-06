#pragma once
#include "geoforge/job/job_types.h"
#include <string>
#include <utility>

namespace geoforge::job {

// 解析 JSON 文本 → (NormalizedJob, errorMessage)。errorMessage 为空=成功。
// 错误映射：JOB_SCHEMA / REGION / CRS / ARGUMENT
std::pair<NormalizedJob, std::string> parseJobJson(const std::string& jsonText);
// 从文件解析（IO 错误也返回到 errorMessage）
std::pair<NormalizedJob, std::string> parseJobFile(const std::string& filePath);

} // namespace geoforge::job
