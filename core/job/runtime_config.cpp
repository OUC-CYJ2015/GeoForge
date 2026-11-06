#include "geoforge/job/runtime_config.h"
#include <cstdlib>

namespace geoforge::job {

namespace {
std::string envOrEmpty(const char* name) {
    const char* v = std::getenv(name);
    return v ? std::string(v) : std::string();
}
}

RuntimeConfig RuntimeConfig::fromEnv() {
    RuntimeConfig cfg;
    cfg.projDbPath      = envOrEmpty("GEOFORGE_PROJ_DB");
    cfg.egm2008Path     = envOrEmpty("GEOFORGE_EGM2008");
    cfg.cacheDir        = envOrEmpty("GEOFORGE_CACHE_DIR");
    cfg.workspaceRoot   = envOrEmpty("GEOFORGE_WORKSPACE");
    cfg.proxy           = envOrEmpty("GEOFORGE_PROXY");
    cfg.terraServiceToken = envOrEmpty("TERRA_SERVICE_TOKEN");
    return cfg;
}

} // namespace geoforge::job
