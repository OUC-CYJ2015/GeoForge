# geoforge_imagery：影像处理聚合模块（瓦片下载 / 拼接 / 裁切）。
if(NOT GEOFORGE_STANDALONE_ONLY)
  add_library(geoforge_imagery STATIC
    tile_fetcher.cpp
    stitch.cpp
    clip.cpp)
  add_library(geoforge::imagery ALIAS geoforge_imagery)
  target_include_directories(geoforge_imagery
    PUBLIC
      $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
      $<INSTALL_INTERFACE:include>)
  set_target_properties(geoforge_imagery PROPERTIES EXPORT_NAME imagery)

  target_link_libraries(geoforge_imagery
    PUBLIC geoforge_core
    PRIVATE httplib::httplib)

  if(TARGET GDAL::GDAL)
    target_link_libraries(geoforge_imagery PRIVATE GDAL::GDAL)
  endif()
endif()
