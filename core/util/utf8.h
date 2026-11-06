// UTF-8 与 UTF-16 互转：手写编解码，不依赖 locale / codecvt / 平台 API，
// 替代旧 strTool 的 MultiByteToWideChar(CP_UTF8) / WideCharToMultiByte 体系。
#pragma once

#include <string>

namespace geoforge {

// UTF-8 → UTF-16；超出 BMP 的码点展开为代理对，非法字节序列替换为 U+FFFD。
std::u16string utf8ToUtf16(const std::string& str);

// UTF-16 → UTF-8；代理对合并为单个码点，孤立代理项替换为 U+FFFD。
std::string utf16ToUtf8(const std::u16string& str);

} // namespace geoforge
