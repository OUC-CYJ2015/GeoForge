# 瓦片编号：global-mercator 与 global-geodetic 两套经纬度互算。
add_library(geoforge_core_tile OBJECT
  tile_math.cpp)
target_include_directories(geoforge_core_tile PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/..)
