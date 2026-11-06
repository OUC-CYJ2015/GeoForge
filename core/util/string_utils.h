// 字符串工具：split / replaceAll / format / trim。
// 移植自 ZcGisWorker strTool.cpp（splitString / StringReplace / string_format），
// 去除 wstring 与平台 API 依赖，语义保持一致。
#pragma once

#include <string>
#include <vector>

namespace geoforge {

// 切分字符串：seps 中任一字符均为分隔符，跳过空段（同旧 splitString）。
// str 或 seps 为空时返回空数组。
std::vector<std::string> split(const std::string& str, const std::string& seps);

// 全局替换 base 中所有 from 为 to；from 为空不动作（同旧 StringReplace，补空串保护）。
void replaceAll(std::string& base, const std::string& from, const std::string& to);

// 格式化字符串（vsnprintf 实现，同旧 string_format）；fmt 为空返回空串。
std::string format(const char* fmt, ...);

// 去掉两端空白字符（空格 / \t / \r / \n）。
std::string trim(const std::string& str);

} // namespace geoforge
