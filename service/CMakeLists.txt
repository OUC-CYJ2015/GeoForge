# geoforge-service：HTTP 后端（当前承载 TIN 可视化测试台接口，后续扩展作业 API）。
add_executable(geoforge-service
  main.cpp)
target_link_libraries(geoforge-service
  PRIVATE
    geoforge::tin
    httplib::httplib
    nlohmann_json::nlohmann_json)
# 测试台静态页面目录：开发期直接指向源码目录，打包期由 GEOFORGE_BUILD_WEB 接管。
target_compile_definitions(geoforge-service PRIVATE
  GEOFORGE_WEB_ROOT="${CMAKE_SOURCE_DIR}/frontend/web")
