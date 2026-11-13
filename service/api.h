// api.h —— 注册项目相关 HTTP 路由
#pragma once

#include "httplib.h"
#include "project_store.h"
#include "job_runner.h"

#include <string>

namespace geoforge::service {

void registerProjectRoutes(httplib::Server& svr,
                           ProjectStore& store,
                           JobRunner& runner,
                           const std::string& projectsRoot);

} // namespace geoforge::service
