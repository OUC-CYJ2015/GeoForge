# 投影与高程：CRS 转换（PROJ）、EGM2008 高程异常（GeographicLib）、火星/百度坐标纠偏。
add_library(geoforge_core_projection OBJECT
  crs_type.cpp
  crs_transform.cpp
  geoid.cpp
  china_datum.cpp)
target_include_directories(geoforge_core_projection PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/..)
target_link_libraries(geoforge_core_projection PRIVATE PROJ::proj GeographicLib::GeographicLib)
