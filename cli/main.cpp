#include "geoforge/error_codes.h"
#include "geoforge/job/job_parser.h"
#include "geoforge/job/job_context.h"
#include "geoforge/job/runtime_config.h"
#include <iostream>
#include <fstream>
#include <filesystem>
#include <nlohmann/json.hpp>

using json = nlohmann::json;
namespace fs = std::filesystem;

static void printHelp() {
    std::cout << "geoforge - GIS 数据处理引擎命令行\n";
    std::cout << "用法: geoforge [选项]\n";
    std::cout << "  --job PATH         作业 JSON 文件\n";
    std::cout << "  --progress-json     进度事件输出到 stdout (JSONL)\n";
    std::cout << "  --version           打印版本\n";
    std::cout << "  --help              本帮助\n";
    std::cout << "\n退出码:\n";
    std::cout << "  0 成功\n  1 参数/契约错误\n  2 网络/数据源\n  3 数据/瓦片\n  4 取消\n  5 内部/IO/依赖\n";
}

int main(int argc, char** argv) {
    std::string jobPath;
    bool progressJson = false;
    
    for (int i = 1; i < argc; ++i) {
        std::string arg = argv[i];
        if (arg == "--help" || arg == "-h") { printHelp(); return 0; }
        else if (arg == "--version") { std::cout << "GeoForge 0.2.0\n"; return 0; }
        else if (arg == "--progress-json") { progressJson = true; }
        else if (arg == "--job" && i + 1 < argc) { jobPath = argv[++i]; }
        else { std::cerr << "未知参数: " << arg << "\n"; return 1; }
    }
    
    if (jobPath.empty()) {
        std::cerr << "--job 是必需的。运行 geoforge --help\n";
        return 1;
    }
    
    // 解析作业
    auto [job, errMsg] = geoforge::job::parseJobFile(jobPath);
    if (!errMsg.empty()) {
        json result = {{"code", "JobSchema"}, {"message", errMsg}};
        std::ofstream out("result.json");
        out << result.dump(2);
        std::cerr << "作业解析失败: " << errMsg << "\n";
        return 1;
    }
    
    // RuntimeConfig
    auto cfg = geoforge::job::RuntimeConfig::fromEnv();
    
    // 创建工作区
    std::string jobId = "job-local-001";
    std::string workspace = cfg.workspaceRoot.empty() ? fs::current_path().string() : cfg.workspaceRoot;
    fs::path jobDir = fs::path(workspace) / jobId;
    fs::create_directories(jobDir / "temp");
    
    // JobContext
    geoforge::job::JobContext ctx(job, cfg, jobId);
    
    // 写规范化 job.json
    auto jobToJson = [](const geoforge::job::NormalizedJob& j) -> json {
        // 简化：不写所有字段，只写 type + output（真实实现 Phase 2 后半段补）
        return {{"type", geoforge::job::jobTypeToString(j.type)}, {"output", j.output}};
    };
    std::ofstream njob(jobDir / "job.json");
    njob << jobToJson(job).dump(2);
    
    // 管线 stub — Phase 2 后半段补全
    // 目前报告所有类型为 placeholder
    ctx.progress(0.1, "作业已加载，正在执行...");
    
    geoforge_error_code code = GEOFORGE_OK;
    std::string message;
    std::string artifactPath;
    
    switch (job.type) {
        case geoforge::job::JobType::ExportMesh:
        case geoforge::job::JobType::ExportDnm:
        case geoforge::job::JobType::ExportImage:
        case geoforge::job::JobType::CutMesh:
        case geoforge::job::JobType::CutImage:
        case geoforge::job::JobType::DownloadBrd:
            code = GEOFORGE_E_INTERNAL;
            message = "管线尚未实现（Phase 2 后续步骤补全）";
            break;
    }
    
    if (code == GEOFORGE_OK && !job.output.empty()) {
        // 实际写个占位文件
        artifactPath = (jobDir / job.output).string();
        fs::create_directories(fs::path(artifactPath).parent_path());
        std::ofstream ofs(artifactPath);
        ofs << "placeholder";
        ctx.progress(1.0, "产物已写出");
    }
    
    // 写 result.json
    json result = {{"code", (code == GEOFORGE_OK ? "Ok" : "Internal")}, {"message", message}};
    if (code == GEOFORGE_OK && !artifactPath.empty())
        result["artifacts"] = json::array({artifactPath});
    std::ofstream rfile(jobDir / "result.json");
    rfile << result.dump(2);
    
    // 写 events.jsonl
    auto eventToJson = [](const geoforge::job::Event& e) -> json {
        return {{"seq", e.seq}, {"ts", e.ts}, {"level", e.level},
                {"phase", e.phase}, {"message", e.message}, {"progress", e.progress}};
    };
    std::ofstream efile(jobDir / "events.jsonl");
    for (const auto& e : ctx.events())
        efile << eventToJson(e).dump() << "\n";
    
    if (progressJson) {
        for (const auto& e : ctx.events())
            std::cout << eventToJson(e).dump() << "\n";
    }
    
    return geoforge_exit_code(code);
}
