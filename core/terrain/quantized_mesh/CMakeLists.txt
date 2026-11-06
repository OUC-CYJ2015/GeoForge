# geoforge_qmesh：Cesium quantized-mesh 地形瓦片编解码。
# 只依赖 C++17 标准库，可脱离 GeoForge 独立引用（geoforge::qmesh）。
add_library(geoforge_qmesh STATIC
  src/codec.cpp
  src/geo.cpp)
add_library(geoforge::qmesh ALIAS geoforge_qmesh)
target_include_directories(geoforge_qmesh
  PUBLIC
    $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
    $<INSTALL_INTERFACE:include>)
set_target_properties(geoforge_qmesh PROPERTIES EXPORT_NAME qmesh)
