# 矢量格式：BRD（建筑 / 水系轮廓）读写。
add_library(geoforge_core_vector OBJECT
  brd.cpp)
target_include_directories(geoforge_core_vector PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/..)
