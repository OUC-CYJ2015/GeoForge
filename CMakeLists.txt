cmake_minimum_required(VERSION 3.21)

project(GeoForge
  VERSION 0.1.0
  DESCRIPTION "跨平台 GIS 数据处理引擎与后端服务"
  LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

option(GEOFORGE_BUILD_CLI "构建命令行程序" ON)
option(GEOFORGE_BUILD_SERVICE "构建 HTTP 后端" ON)
option(GEOFORGE_BUILD_TESTS "构建单元测试与 CTest" ON)
option(GEOFORGE_WITH_EICAD "启用 Windows Eicad 适配（内部库，非外部依赖）" OFF)
option(GEOFORGE_BUILD_WEB "打包 Web 前端资源" OFF)
option(GEOFORGE_BUILD_QT "构建 Qt 壳" OFF)
option(GEOFORGE_WITH_CGAL "启用 CGAL 构网（对应 vcpkg 特性 mesher-cgal）" OFF)

# 外部第三方库统一在此解析；内部库（Eicad/DNM）不参与。
include(${CMAKE_CURRENT_SOURCE_DIR}/cmake/Dependencies.cmake)

if(GEOFORGE_BUILD_TESTS)
  enable_testing()
  add_subdirectory(tests/compat)
endif()
