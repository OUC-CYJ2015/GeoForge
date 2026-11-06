# geoforge_imagery：影像处理聚合模块（瓦片下载 / 拼接 / 裁切）。
# 目前为 stub 占位，后续接入 GDAL 与 cpp-httplib。

if(NOT GEOFORGE_STANDALONE_ONLY)
  find_package(GDAL QUIET)

  add_library(geoforge_imagery STATIC
    tile_fetcher.cpp
    stitch.cpp
    clip.cpp)
  add_library(geoforge::imagery ALIAS geoforge_imagery)
  target_include_directories(geoforge_imagery
    PUBLIC
      $<BUILD_INTERFACE:${CMAKE_SOURCE_DIR}>
      $<INSTALL_INTERFACE:include>)
  set_target_properties(geoforge_imagery PROPERTIES EXPORT_NAME imagery)

  if(GDAL_FOUND AND TARGET GDAL::GDAL)
    target_link_libraries(geoforge_imagery PRIVATE GDAL::GDAL)
  endif()
endif()
