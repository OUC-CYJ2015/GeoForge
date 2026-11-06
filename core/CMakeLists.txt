# core 编排：独立模块（tin / qmesh）任何模式都构建；其余模块聚合成 geoforge_core。

add_subdirectory(terrain/tin)
add_subdirectory(terrain/quantized_mesh)

if(NOT GEOFORGE_STANDALONE_ONLY)
  add_subdirectory(util)
  add_subdirectory(projection)
  add_subdirectory(tile)
  add_subdirectory(geometry)
  add_subdirectory(vector)
  add_subdirectory(dnm)
  add_subdirectory(terrain)
  add_subdirectory(job)

  # geoforge_core：抽取层聚合库（投影 / 瓦片 / 几何环 / BRD / 工具）。
  add_library(geoforge_core STATIC version.cpp)
  add_library(geoforge::core ALIAS geoforge_core)
  target_include_directories(geoforge_core PUBLIC ${CMAKE_CURRENT_SOURCE_DIR})
  target_link_libraries(geoforge_core
    PUBLIC
      geoforge_core_util
      geoforge_core_projection
      geoforge_core_tile
      geoforge_core_geometry
      geoforge_core_vector
      geoforge_core_dnm
      geoforge_job)

  # 影像模块依赖 geoforge_core（几何工具），需在其定义之后加入。
  add_subdirectory(imagery)

  # 作业执行管线依赖 geoforge_core，需在其定义之后加入。
  add_subdirectory(pipeline)
endif()
