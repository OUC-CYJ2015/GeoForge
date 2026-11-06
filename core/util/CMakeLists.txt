# 字符串 / 文件工具 + 线程池（无 UI、无全局状态）。
add_library(geoforge_core_util OBJECT
  string_utils.cpp
  utf8.cpp
  file_utils.cpp
  thread_pool.cpp)
target_include_directories(geoforge_core_util
  PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}/..
    ${CMAKE_CURRENT_SOURCE_DIR}/include)
