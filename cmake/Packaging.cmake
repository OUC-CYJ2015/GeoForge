include_guard(GLOBAL)

# 最小打包：仅导出独立模块 geoforge_tin / geoforge_qmesh（geoforge::tin / geoforge::qmesh）。
# geoforge_core 的发布随 SDK 阶段落地。

include(GNUInstallDirs)
include(CMakePackageConfigHelpers)

install(TARGETS geoforge_tin geoforge_qmesh
  EXPORT geoforgeTargets
  ARCHIVE DESTINATION ${CMAKE_INSTALL_LIBDIR}
  LIBRARY DESTINATION ${CMAKE_INSTALL_LIBDIR}
  RUNTIME DESTINATION ${CMAKE_INSTALL_BINDIR}
  INCLUDES DESTINATION ${CMAKE_INSTALL_INCLUDEDIR})

install(DIRECTORY ${CMAKE_CURRENT_SOURCE_DIR}/core/terrain/tin/include/
  DESTINATION ${CMAKE_INSTALL_INCLUDEDIR})
install(DIRECTORY ${CMAKE_CURRENT_SOURCE_DIR}/core/terrain/quantized_mesh/include/
  DESTINATION ${CMAKE_INSTALL_INCLUDEDIR})

install(EXPORT geoforgeTargets
  FILE geoforgeTargets.cmake
  NAMESPACE geoforge::
  DESTINATION ${CMAKE_INSTALL_LIBDIR}/cmake/geoforge)

configure_package_config_file(
  ${CMAKE_CURRENT_SOURCE_DIR}/cmake/geoforgeConfig.cmake.in
  ${CMAKE_CURRENT_BINARY_DIR}/geoforgeConfig.cmake
  INSTALL_DESTINATION ${CMAKE_INSTALL_LIBDIR}/cmake/geoforge)

write_basic_package_version_file(
  ${CMAKE_CURRENT_BINARY_DIR}/geoforgeConfigVersion.cmake
  VERSION ${PROJECT_VERSION}
  COMPATIBILITY SameMajorVersion)

install(FILES
  ${CMAKE_CURRENT_BINARY_DIR}/geoforgeConfig.cmake
  ${CMAKE_CURRENT_BINARY_DIR}/geoforgeConfigVersion.cmake
  DESTINATION ${CMAKE_INSTALL_LIBDIR}/cmake/geoforge)
