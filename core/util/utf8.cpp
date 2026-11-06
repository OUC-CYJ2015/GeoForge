#include "utf8.h"

namespace geoforge {

namespace {

constexpr char32_t kReplacement = 0xFFFD; // U+FFFD REPLACEMENT CHARACTER

// 是否 UTF-8 后续字节（10xxxxxx）
bool isContinuation(unsigned char c)
{
    return (c & 0xC0) == 0x80;
}

void appendUtf8(std::string& out, char32_t cp)
{
    if (cp < 0x80) {
        out.push_back(static_cast<char>(cp));
    } else if (cp < 0x800) {
        out.push_back(static_cast<char>(0xC0 | (cp >> 6)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else if (cp < 0x10000) {
        out.push_back(static_cast<char>(0xE0 | (cp >> 12)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else {
        out.push_back(static_cast<char>(0xF0 | (cp >> 18)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    }
}

} // namespace

std::u16string utf8ToUtf16(const std::string& str)
{
    std::u16string out;
    out.reserve(str.size());

    const size_t n = str.size();
    auto byteAt = [&](size_t i) { return static_cast<unsigned char>(str[i]); };

    size_t i = 0;
    while (i < n) {
        const unsigned char c = byteAt(i);
        char32_t cp = 0;
        size_t len = 0; // 0 表示非法序列

        if (c < 0x80) {
            cp = c;
            len = 1;
        } else if (c >= 0xC2 && c <= 0xDF) {
            if (i + 1 < n && isContinuation(byteAt(i + 1))) {
                cp = (static_cast<char32_t>(c & 0x1F) << 6)
                   | static_cast<char32_t>(byteAt(i + 1) & 0x3F);
                len = 2;
            }
        } else if (c >= 0xE0 && c <= 0xEF) {
            if (i + 2 < n && isContinuation(byteAt(i + 1)) && isContinuation(byteAt(i + 2))) {
                const unsigned char c1 = byteAt(i + 1);
                // 排除过长编码（E0 的第二字节须 >= A0）与代理区（ED 的第二字节须 < A0）
                const bool valid = !(c == 0xE0 && c1 < 0xA0) && !(c == 0xED && c1 >= 0xA0);
                if (valid) {
                    cp = (static_cast<char32_t>(c & 0x0F) << 12)
                       | (static_cast<char32_t>(c1 & 0x3F) << 6)
                       | static_cast<char32_t>(byteAt(i + 2) & 0x3F);
                    len = 3;
                }
            }
        } else if (c >= 0xF0 && c <= 0xF4) {
            if (i + 3 < n && isContinuation(byteAt(i + 1)) && isContinuation(byteAt(i + 2))
                && isContinuation(byteAt(i + 3))) {
                const unsigned char c1 = byteAt(i + 1);
                // 排除过长编码（F0 第二字节须 >= 90）与超 U+10FFFF（F4 第二字节须 < 90）
                const bool valid = !(c == 0xF0 && c1 < 0x90) && !(c == 0xF4 && c1 >= 0x90);
                if (valid) {
                    cp = (static_cast<char32_t>(c & 0x07) << 18)
                       | (static_cast<char32_t>(c1 & 0x3F) << 12)
                       | (static_cast<char32_t>(byteAt(i + 2) & 0x3F) << 6)
                       | static_cast<char32_t>(byteAt(i + 3) & 0x3F);
                    len = 4;
                }
            }
        }

        if (len == 0) {
            out.push_back(static_cast<char16_t>(kReplacement));
            ++i; // 非法字节：逐字节跳过
            continue;
        }

        if (cp <= 0xFFFF) {
            out.push_back(static_cast<char16_t>(cp));
        } else {
            cp -= 0x10000;
            out.push_back(static_cast<char16_t>(0xD800 + (cp >> 10)));
            out.push_back(static_cast<char16_t>(0xDC00 + (cp & 0x3FF)));
        }
        i += len;
    }
    return out;
}

std::string utf16ToUtf8(const std::u16string& str)
{
    std::string out;
    out.reserve(str.size());

    for (size_t i = 0; i < str.size(); ++i) {
        char32_t cp = str[i];
        if (cp >= 0xD800 && cp <= 0xDBFF) {
            // 高代理项：须有紧随的低代理项，否则孤立替换
            if (i + 1 < str.size() && str[i + 1] >= 0xDC00 && str[i + 1] <= 0xDFFF) {
                cp = 0x10000 + ((cp - 0xD800) << 10) + (str[i + 1] - 0xDC00);
                ++i;
            } else {
                cp = kReplacement;
            }
        } else if (cp >= 0xDC00 && cp <= 0xDFFF) {
            cp = kReplacement; // 孤立低代理项
        }
        appendUtf8(out, cp);
    }
    return out;
}

} // namespace geoforge
