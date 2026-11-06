// 文件工具：readFile / writeFile / traversalFile。
// 移植自 ZcGisWorker common.cpp 同名函数，改用 std::filesystem，路径按 UTF-8 解释。
#pragma once

#include <string>
#include <vector>

namespace geoforge {

// 读取整个文件（二进制）到 content；失败返回 false 且 content 清空。
bool readFile(const std::string& pathUtf8, std::string& content);

// 以二进制覆盖写入 content 到文件；失败返回 false。
bool writeFile(const std::string& pathUtf8, const std::string& content);

// 递归收集目录下所有文件的完整路径（UTF-8），追加到 pathsUtf8；目录不存在返回 false。
bool traversalFile(const std::string& dirUtf8, std::vector<std::string>& pathsUtf8);

} // namespace geoforge
