# geoforge_tin：构网内核（精确谓词 + 半边拓扑 + 增量 Delaunay）。
# 只依赖 C++17 标准库，可脱离 GeoForge 独立引用（geoforge::tin）。
add_library(geoforge_tin STATIC
  src/exact_predicates.cpp
  src/half_edge_mesh.cpp
  src/delaunay.cpp
  src/quality.cpp
  src/cdt_util.cpp
  src/segment_recovery.cpp
  src/quality_optimize.cpp
  src/simplify.cpp
  src/cdt.cpp)
add_library(geoforge::tin ALIAS geoforge_tin)
target_include_directories(geoforge_tin
  PUBLIC
    $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
    $<INSTALL_INTERFACE:include>)
set_target_properties(geoforge_tin PROPERTIES EXPORT_NAME tin)
