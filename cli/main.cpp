// GeoForge CLI：解析作业、执行管线、写出 job/result/events。
#include "geoforge/error_codes.h"
#include "geoforge/job/job_context.h"
#include "geoforge/job/job_parser.h"
#include "geoforge/job/job_types.h"
#include "geoforge/job/runtime_config.h"
#include "geoforge/pipeline/event_sink.h"
#include "geoforge/pipeline/pipeline.h"

#include "projection/crs_type.h"
#include "util/file_utils.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <exception>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <memory>
#include <string>
#include <vector>

namespace fs = std::filesystem;
using json = nlohmann::json;

namespace {

constexpr const char* kVersion = "0.2.0";

void printHelp()
{
    std::cout << "geoforge - GIS 数据处理引擎命令行\n";
    std::cout << "用法: geoforge [选项]\n";
    std::cout << "  --job PATH         作业 JSON 文件\n";
    std::cout << "  --job-id ID        指定工作区 ID（缺省自动分配 job-<序号>）\n";
    std::cout << "  --progress-json    进度事件输出到 stdout (JSONL)\n";
    std::cout << "  --capabilities     打印能力清单 (JSON)\n";
    std::cout << "  --version          打印版本\n";
    std::cout << "  --help             本帮助\n";
    std::cout << "\n退出码:\n";
    std::cout << "  0 成功\n  1 参数/契约错误\n  2 网络/数据源\n  3 数据/瓦片\n  4 取消\n  5 内部/IO/依赖\n";
}

int writeResultFile(const fs::path& path, geoforge_error_code code,
                    const std::string& message,
                    const std::vector<std::string>& artifacts)
{
    std::error_code ec;
    if (!path.parent_path().empty())
        fs::create_directories(path.parent_path(), ec);

    std::ofstream out(path, std::ios::out | std::ios::trunc);
    if (!out)
        return -1;

    json result;
    result["code"] = geoforge_error_code_name(code);
    result["message"] = message;
    result["artifacts"] = artifacts;
    out << result.dump(2);
    return 0;
}

void printCapabilities()
{
    json cap;
    cap["version"] = kVersion;
    cap["implementedJobTypes"] = json::array({"ExportMesh", "CutMesh"});
    cap["plannedJobTypes"] =
        json::array({"ExportDnm", "ExportImage", "DownloadBrd", "CutImage"});
    cap["crs"] = json::array({
        geoforge::crsToString(geoforge::CrsType::WGS84UTM),
        geoforge::crsToString(geoforge::CrsType::CGCS2000),
        geoforge::crsToString(geoforge::CrsType::BEIJING1954),
        geoforge::crsToString(geoforge::CrsType::XIAN1980),
        geoforge::crsToString(geoforge::CrsType::VN2000)});
    cap["levels"] = {
        {"dem", json::array({1, 23})},
        {"image", json::array({1, 22})}};
    cap["mesh"] = {
        {"maxErrorMeters", true},
        {"minAngleDeg", true},
        {"maxEdgeMeters", true},
        {"keepBreaklines", false},
        {"quantizeBits", {{"fixed", 15}}}};
    cap["providers"] = {
        {"terrain", {{"CesiumIon", "http"}}},
        {"imagery", "unavailable"},
        {"brd", "unavailable"},
        {"dnm", "unavailable"}};
    std::cout << cap.dump(2) << "\n";
}

std::string nextJobId(const fs::path& root)
{
    std::uint64_t maxId = 0;
    std::error_code ec;
    for (auto it = fs::directory_iterator(root, ec);
         !ec && it != fs::directory_iterator(); it.increment(ec)) {
        const std::string name = it->path().filename().string();
        if (name.rfind("job-", 0) != 0)
            continue;
        const std::string suffix = name.substr(4);
        if (suffix.empty())
            continue;
        bool digits = true;
        for (char c : suffix) {
            if (!std::isdigit(static_cast<unsigned char>(c))) {
                digits = false;
                break;
            }
        }
        if (!digits)
            continue;
        try {
            maxId = std::max<std::uint64_t>(maxId, std::stoull(suffix));
        } catch (...) {
            // 忽略异常大的编号。
        }
    }
    return "job-" + std::to_string(maxId + 1);
}

bool createJobDir(const fs::path& root, const std::string& requested,
                  std::string& jobId, std::string& err)
{
    std::error_code ec;
    if (!requested.empty()) {
        const fs::path dir = root / requested;
        if (fs::exists(dir)) {
            err = "jobId 已存在: " + requested;
            return false;
        }
        if (!fs::create_directories(dir, ec) || ec) {
            err = "无法创建工作区: " + dir.string();
            return false;
        }
        jobId = requested;
        return true;
    }

    for (int attempt = 0; attempt < 1000; ++attempt) {
        const std::string candidate = nextJobId(root);
        const fs::path dir = root / candidate;
        if (fs::create_directories(dir, ec) && !ec) {
            jobId = candidate;
            return true;
        }
        ec.clear();
    }
    err = "无法分配唯一的 jobId";
    return false;
}

int runJobCli(const std::string& jobPath, const std::string& requestedId,
              bool progressJson)
{
    const geoforge::job::RuntimeConfig cfg = geoforge::job::RuntimeConfig::fromEnv();
    const fs::path root =
        cfg.workspaceRoot.empty() ? fs::current_path() : fs::path(cfg.workspaceRoot);
    std::error_code ec;
    fs::create_directories(root, ec);

    auto parsed = geoforge::job::parseJobFile(jobPath);
    if (!parsed.second.empty()) {
        const std::string& message = parsed.second;
        writeResultFile(fs::current_path() / "result.json",
                        GEOFORGE_E_JOB_SCHEMA, message, {});
        std::cerr << "作业解析失败: " << message << "\n";
        return geoforge_exit_code(GEOFORGE_E_JOB_SCHEMA);
    }

    const geoforge::job::NormalizedJob& job = parsed.first;
    std::string jobId;
    std::string err;
    if (!createJobDir(root, requestedId, jobId, err)) {
        writeResultFile(fs::current_path() / "result.json",
                        GEOFORGE_E_ARGUMENT, err, {});
        std::cerr << err << "\n";
        return geoforge_exit_code(GEOFORGE_E_ARGUMENT);
    }

    const fs::path jobDir = root / jobId;
    fs::create_directories(jobDir / "temp", ec);

    if (!geoforge::writeFile((jobDir / "job.json").string(),
                             geoforge::job::jobToJsonText(job))) {
        const std::string message = "无法写入 job.json";
        writeResultFile(jobDir / "result.json", GEOFORGE_E_IO, message, {});
        std::cerr << message << "\n";
        return geoforge_exit_code(GEOFORGE_E_IO);
    }

    auto jsonlSink =
        geoforge::pipeline::makeJsonlSink((jobDir / "events.jsonl").string());
    std::unique_ptr<geoforge::pipeline::IEventSink> stdoutSink;
    if (progressJson)
        stdoutSink = geoforge::pipeline::makeStdoutSink();

    geoforge::job::JobContext ctx(job, cfg, jobId);
    ctx.setEventCallback([&](const geoforge::job::Event& event) {
        if (jsonlSink)
            jsonlSink->writeEvent(event);
        if (stdoutSink)
            stdoutSink->writeEvent(event);
    });

    const geoforge::pipeline::JobResult result =
        geoforge::pipeline::runJob(ctx);

    if (jsonlSink)
        jsonlSink->close();
    if (stdoutSink)
        stdoutSink->close();

    writeResultFile(jobDir / "result.json", result.code, result.message,
                    result.artifacts);
    if (result.code != GEOFORGE_OK)
        std::cerr << "作业失败: " << result.message << "\n";
    return geoforge_exit_code(result.code);
}

} // namespace

int main(int argc, char** argv)
{
    std::string jobPath;
    std::string jobId;
    bool progressJson = false;

    for (int i = 1; i < argc; ++i) {
        const std::string arg = argv[i];
        if (arg == "--help" || arg == "-h") {
            printHelp();
            return 0;
        }
        if (arg == "--version") {
            std::cout << "GeoForge " << kVersion << "\n";
            return 0;
        }
        if (arg == "--capabilities") {
            printCapabilities();
            return 0;
        }
        if (arg == "--progress-json") {
            progressJson = true;
            continue;
        }
        if (arg == "--job" && i + 1 < argc) {
            jobPath = argv[++i];
            continue;
        }
        if (arg == "--job-id" && i + 1 < argc) {
            jobId = argv[++i];
            continue;
        }
        std::cerr << "未知参数: " << arg << "\n";
        return 1;
    }

    if (jobPath.empty()) {
        std::cerr << "--job 是必需的。运行 geoforge --help\n";
        return 1;
    }

    try {
        return runJobCli(jobPath, jobId, progressJson);
    } catch (const std::exception& e) {
        writeResultFile(fs::current_path() / "result.json",
                        GEOFORGE_E_INTERNAL, e.what(), {});
        std::cerr << "内部错误: " << e.what() << "\n";
        return geoforge_exit_code(GEOFORGE_E_INTERNAL);
    } catch (...) {
        writeResultFile(fs::current_path() / "result.json",
                        GEOFORGE_E_INTERNAL, "未知异常", {});
        std::cerr << "内部错误: 未知异常\n";
        return geoforge_exit_code(GEOFORGE_E_INTERNAL);
    }
}
