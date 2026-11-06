# geoforge_terrain：地形处理聚合模块（瓦片下载 / 采样 / mesh→quantized-mesh 转换）。
# 依赖 geoforge_tin / geoforge_qmesh / geoforge_core_util / cpp-httplib。

if(NOT GEOFORGE_STANDALONE_ONLY)
  add_library(geoforge_terrain STATIC
    tile_fetcher.cpp
    terrain_sampler.cpp
    mesh_to_qmesh.cpp
    projector.cpp)
  add_library(geoforge::terrain ALIAS geoforge_terrain)
  target_include_directories(geoforge_terrain
    PUBLIC
      $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
      $<INSTALL_INTERFACE:include>)
  target_link_libraries(geoforge_terrain
    PRIVATE
      geoforge_tin
      geoforge_qmesh
      geoforge_core_util
      geoforge_core_projection
      httplib::httplib)
  set_target_properties(geoforge_terrain PROPERTIES EXPORT_NAME terrain)
endif()
