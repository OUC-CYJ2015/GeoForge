#include "string_utils.h"

#include <cstdarg>
#include <cstdio>
#include <vector>

namespace geoforge {

std::vector<std::string> split(const std::string& str, const std::string& seps)
{
    std::vector<std::string> results;
    if (str.empty() || seps.empty()) {
        return results;
    }

    std::string::size_type pos1 = 0;
    std::string::size_type pos2 = 0;
    while (true) {
        pos1 = str.find_first_not_of(seps, pos2);
        if (pos1 == std::string::npos) {
            break;
        }
        pos2 = str.find_first_of(seps, pos1);
        if (pos2 == std::string::npos) {
            results.push_back(str.substr(pos1));
            break;
        }
        results.push_back(str.substr(pos1, pos2 - pos1));
    }
    return results;
}

void replaceAll(std::string& base, const std::string& from, const std::string& to)
{
    if (from.empty()) {
        return;
    }
    std::string::size_type pos = 0;
    while ((pos = base.find(from, pos)) != std::string::npos) {
        base.replace(pos, from.size(), to);
        pos += to.size();
    }
}

std::string format(const char* fmt, ...)
{
    if (fmt == nullptr) {
        return "";
    }

    va_list args;
    va_start(args, fmt);

    va_list measure;
    va_copy(measure, args);
    const int length = std::vsnprintf(nullptr, 0, fmt, measure);
    va_end(measure);

    std::string result;
    if (length > 0) {
        std::vector<char> buffer(static_cast<size_t>(length) + 1, '\0');
        std::vsnprintf(buffer.data(), buffer.size(), fmt, args);
        result = buffer.data();
    }

    va_end(args);
    return result;
}

std::string trim(const std::string& str)
{
    static const char* const kWhitespace = " \t\r\n";
    const std::string::size_type first = str.find_first_not_of(kWhitespace);
    if (first == std::string::npos) {
        return "";
    }
    const std::string::size_type last = str.find_last_not_of(kWhitespace);
    return str.substr(first, last - first + 1);
}

} // namespace geoforge
