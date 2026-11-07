cmake_minimum_required(VERSION 3.21)

project(GeoForge
  VERSION 0.1.0
  DESCRIPTION "跨平台 GIS 数据处理引擎与后端服务"
  LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(MSVC)
  # 源码统一 UTF-8（含中文注释），避免默认代码页把注释当成续行吞掉后续代码。
  add_compile_options(/utf-8)
endif()

option(GEOFORGE_BUILD_CLI "构建命令行程序" ON)
option(GEOFORGE_BUILD_SERVICE "构建 HTTP 后端" ON)
option(GEOFORGE_BUILD_TESTS "构建单元测试与 CTest" ON)
option(GEOFORGE_WITH_EICAD "启用 Windows Eicad 适配（内部库，非外部依赖）" OFF)
option(GEOFORGE_BUILD_WEB "打包 Web 前端资源" OFF)
option(GEOFORGE_BUILD_QT "构建 Qt 壳" OFF)
option(GEOFORGE_WITH_CGAL "启用 CGAL 构网（对应 vcpkg 特性 mesher-cgal）" OFF)
option(GEOFORGE_STANDALONE_ONLY "只构建 geoforge_tin / geoforge_qmesh，不解析外部依赖" OFF)

# 外部第三方库统一在此解析；内部库（Eicad/DNM）不参与。
# STANDALONE_ONLY 模式下 Dependencies.cmake 内部整体跳过。
include(${CMAKE_CURRENT_SOURCE_DIR}/cmake/Dependencies.cmake)

# 先开启测试，保证各子目录（CLI/单元测试）注册的 add_test 都能被收集。
if(GEOFORGE_BUILD_TESTS)
  enable_testing()
endif()

add_subdirectory(core)

# SDK 出口（C ABI）依赖 nlohmann_json，STANDALONE_ONLY 下无外部依赖可用。
if(NOT GEOFORGE_STANDALONE_ONLY)
  add_subdirectory(sdk)
endif()

# STANDALONE_ONLY 下不解析外部依赖（httplib/json），无服务可构建。
if(GEOFORGE_BUILD_SERVICE AND NOT GEOFORGE_STANDALONE_ONLY)
  add_subdirectory(service)
endif()

if(GEOFORGE_BUILD_CLI AND NOT GEOFORGE_STANDALONE_ONLY)
  add_subdirectory(cli)
endif()

if(GEOFORGE_BUILD_TESTS)
  add_subdirectory(tests/unit)
  add_subdirectory(tests/compat)
  add_subdirectory(tests/tin_oracle)
  add_subdirectory(tests/benchmark)
endif()

include(${CMAKE_CURRENT_SOURCE_DIR}/cmake/Packaging.cmake)
