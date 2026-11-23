# geoforge-service：HTTP 后端。
# Phase 2 新增：项目 API、异步作业队列（ExportMesh + 可选 ExportImage）、
# 前端 dist 自动识别。

add_library(geoforge_service_core STATIC
  project_store.cpp
  job_runner.cpp
  workspace.cpp
  api.cpp)
target_include_directories(geoforge_service_core
  PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}
  PRIVATE ${PROJECT_SOURCE_DIR}/sdk/include)
target_link_libraries(geoforge_service_core
  PUBLIC
    geoforge::pipeline
    geoforge::job
    httplib::httplib
    nlohmann_json::nlohmann_json)
if(TARGET GDAL::GDAL)
  target_link_libraries(geoforge_service_core PRIVATE GDAL::GDAL)
  target_compile_definitions(geoforge_service_core PRIVATE GEOFORGE_DESIGN_GDAL)
endif()

add_executable(geoforge-service main.cpp)
target_include_directories(geoforge-service PRIVATE ${PROJECT_SOURCE_DIR}/sdk/include)
target_link_libraries(geoforge-service
  PRIVATE
    geoforge_service_core
    geoforge::tin
    httplib::httplib
    nlohmann_json::nlohmann_json)
target_compile_definitions(geoforge-service PRIVATE
  GEOFORGE_WEB_ROOT="${CMAKE_SOURCE_DIR}/frontend/web"
  GEOFORGE_PROJECTS_ROOT_DEFAULT="${CMAKE_SOURCE_DIR}/workspace/projects")
