# DNM 数字导航模型：自有 v1 二进制读写。
add_library(geoforge_core_dnm OBJECT
  dnm.cpp)
target_include_directories(geoforge_core_dnm PUBLIC
  ${CMAKE_CURRENT_SOURCE_DIR}/include)
