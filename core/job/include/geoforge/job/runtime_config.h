#pragma once
#include <string>

namespace geoforge::job {

struct RuntimeConfig {
    std::string projDbPath;       // 空 = PROJ 自找
    std::string egm2008Path;      // 空 = 不加载
    std::string cacheDir;         // 瓦片缓存根
    std::string workspaceRoot;   // 工作区根
    std::string proxy;            // 空 = 无代理
    std::string terraServiceToken;
    
    static RuntimeConfig fromEnv();
};

} // namespace geoforge::job
