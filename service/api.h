// api.h —— 注册项目相关 HTTP 路由
#pragma once

#include "httplib.h"
#include "workspace.h"

namespace geoforge::service {

// 路由按请求令牌解析工作区，项目数据严格限定在所属工作区内。
void registerProjectRoutes(httplib::Server& svr, WorkspaceRegistry& registry);

// 注册 /api/* 启动令牌校验；未配置任何令牌时不启用（仅限本机开发模式）。
void registerAuthGuard(httplib::Server& svr, WorkspaceRegistry& registry);

} // namespace geoforge::service
