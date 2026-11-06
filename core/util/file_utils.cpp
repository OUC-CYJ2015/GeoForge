#include "file_utils.h"

#include <filesystem>
#include <fstream>

namespace geoforge {

namespace {

namespace fs = std::filesystem;

fs::path pathFromUtf8(const std::string& pathUtf8)
{
    return fs::u8path(pathUtf8);
}

} // namespace

bool readFile(const std::string& pathUtf8, std::string& content)
{
    content.clear();

    std::ifstream file(pathFromUtf8(pathUtf8), std::ios::binary | std::ios::in);
    if (!file.is_open()) {
        return false;
    }

    file.seekg(0, std::ios::end);
    const std::streamoff length = file.tellg();
    if (length < 0) {
        return false;
    }
    file.seekg(0, std::ios::beg);

    content.resize(static_cast<size_t>(length));
    if (length > 0) {
        file.read(&content[0], length);
        if (!file) {
            content.clear();
            return false;
        }
    }
    return true;
}

bool writeFile(const std::string& pathUtf8, const std::string& content)
{
    std::ofstream file(pathFromUtf8(pathUtf8), std::ios::binary | std::ios::out | std::ios::trunc);
    if (!file.is_open()) {
        return false;
    }
    if (!content.empty()) {
        file.write(content.data(), static_cast<std::streamsize>(content.size()));
    }
    return file.good();
}

bool traversalFile(const std::string& dirUtf8, std::vector<std::string>& pathsUtf8)
{
    std::error_code ec;
    const fs::path dir = pathFromUtf8(dirUtf8);
    if (!fs::is_directory(dir, ec)) {
        return false;
    }

    fs::recursive_directory_iterator it(dir, ec);
    const fs::recursive_directory_iterator end;
    while (!ec && it != end) {
        if (it->is_regular_file(ec)) {
            pathsUtf8.push_back(it->path().u8string());
        }
        it.increment(ec);
    }
    return !ec;
}

} // namespace geoforge
