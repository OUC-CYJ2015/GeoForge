add_library(geoforge_pipeline STATIC
  event_sink.cpp
  src/pipeline.cpp
  src/terrain_mesh_build.cpp
  src/export_mesh.cpp
  src/export_dnm.cpp
  src/cut_mesh.cpp
  src/download_brd.cpp
  src/export_image.cpp
  src/cut_image.cpp)
add_library(geoforge::pipeline ALIAS geoforge_pipeline)
target_include_directories(geoforge_pipeline
  PUBLIC
    ${CMAKE_SOURCE_DIR}/core/pipeline/include
    ${CMAKE_SOURCE_DIR}/sdk/include
  PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_link_libraries(geoforge_pipeline
  PUBLIC
    geoforge_core
    geoforge_job
    geoforge_terrain
    geoforge_imagery
  PRIVATE
    geoforge_tin
    geoforge_qmesh
    httplib::httplib
    nlohmann_json::nlohmann_json)
