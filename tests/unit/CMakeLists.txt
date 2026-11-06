# 单元测试：手写 main + check 风格，不引入测试框架。
# 目标存在时才注册对应测试（STANDALONE_ONLY 模式只有 tin / qmesh）。

# 错误码契约测试：只依赖 sdk/include，不链接任何 GeoForge 库。
add_executable(geoforge_unit_error_codes test_error_codes.cpp)
target_include_directories(geoforge_unit_error_codes PRIVATE ${CMAKE_SOURCE_DIR}/sdk/include)
target_compile_features(geoforge_unit_error_codes PRIVATE cxx_std_17)
add_test(NAME unit.error_codes COMMAND $<TARGET_FILE:geoforge_unit_error_codes>)

if(TARGET geoforge_core)
  add_executable(geoforge_unit_util test_util.cpp)
  target_link_libraries(geoforge_unit_util PRIVATE geoforge_core)
  add_test(NAME unit.util COMMAND $<TARGET_FILE:geoforge_unit_util>)

  add_executable(geoforge_unit_projection test_projection.cpp)
  target_link_libraries(geoforge_unit_projection PRIVATE geoforge_core)
  # 测试用 proj.db 搜索路径（vcpkg 安装的 PROJ 数据）。
  if(NOT VCPKG_INSTALLED_DIR)
    set(VCPKG_INSTALLED_DIR ${CMAKE_SOURCE_DIR}/vcpkg_installed)
  endif()
  if(NOT VCPKG_TARGET_TRIPLET)
    set(VCPKG_TARGET_TRIPLET x64-windows)
  endif()
  target_compile_definitions(geoforge_unit_projection PRIVATE
    GEOFORGE_TEST_PROJ_DATA="${VCPKG_INSTALLED_DIR}/${VCPKG_TARGET_TRIPLET}/share/proj")
  add_test(NAME unit.projection COMMAND $<TARGET_FILE:geoforge_unit_projection>)

  add_executable(geoforge_unit_tile test_tile.cpp)
  target_link_libraries(geoforge_unit_tile PRIVATE geoforge_core)
  add_test(NAME unit.tile COMMAND $<TARGET_FILE:geoforge_unit_tile>)

  add_executable(geoforge_unit_ring test_ring.cpp)
  target_link_libraries(geoforge_unit_ring PRIVATE geoforge_core)
  add_test(NAME unit.ring COMMAND $<TARGET_FILE:geoforge_unit_ring>)

  add_executable(geoforge_unit_brd test_brd.cpp)
  target_link_libraries(geoforge_unit_brd PRIVATE geoforge_core)
  add_test(NAME unit.brd COMMAND $<TARGET_FILE:geoforge_unit_brd>)

  add_executable(geoforge_unit_dnm test_dnm.cpp)
  target_link_libraries(geoforge_unit_dnm PRIVATE geoforge_core)
  add_test(NAME unit.dnm COMMAND $<TARGET_FILE:geoforge_unit_dnm>)
endif()

if(TARGET geoforge_qmesh)
  add_executable(geoforge_unit_qmesh test_qmesh_codec.cpp)
  target_link_libraries(geoforge_unit_qmesh PRIVATE geoforge_qmesh)
  add_test(NAME unit.qmesh COMMAND $<TARGET_FILE:geoforge_unit_qmesh>)
endif()

if(TARGET geoforge_tin)
  add_executable(geoforge_unit_predicates test_exact_predicates.cpp)
  target_link_libraries(geoforge_unit_predicates PRIVATE geoforge_tin)
  add_test(NAME unit.predicates COMMAND $<TARGET_FILE:geoforge_unit_predicates>)

  add_executable(geoforge_unit_halfedge test_half_edge_mesh.cpp)
  target_link_libraries(geoforge_unit_halfedge PRIVATE geoforge_tin)
  add_test(NAME unit.halfedge COMMAND $<TARGET_FILE:geoforge_unit_halfedge>)

  add_executable(geoforge_unit_delaunay test_delaunay.cpp)
  target_link_libraries(geoforge_unit_delaunay PRIVATE geoforge_tin)
  add_test(NAME unit.delaunay COMMAND $<TARGET_FILE:geoforge_unit_delaunay>)

  add_executable(geoforge_unit_cdt test_cdt.cpp)
  target_link_libraries(geoforge_unit_cdt PRIVATE geoforge_tin)
  add_test(NAME unit.cdt COMMAND $<TARGET_FILE:geoforge_unit_cdt>)

  add_executable(geoforge_unit_simplify test_simplify.cpp)
  target_link_libraries(geoforge_unit_simplify PRIVATE geoforge_tin)
  add_test(NAME unit.simplify COMMAND $<TARGET_FILE:geoforge_unit_simplify>)
endif()

if(TARGET geoforge_tin_capi)
  add_executable(geoforge_unit_capi test_tin_capi.cpp)
  target_link_libraries(geoforge_unit_capi PRIVATE geoforge_tin_capi nlohmann_json::nlohmann_json)
  target_compile_features(geoforge_unit_capi PRIVATE cxx_std_17)
  # 测试 exe 与 C ABI DLL 不在同一目录，运行前复制一份。
  add_custom_command(TARGET geoforge_unit_capi POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E copy_if_different
      $<TARGET_FILE:geoforge_tin_capi> $<TARGET_FILE_DIR:geoforge_unit_capi>)
  add_test(NAME unit.capi COMMAND $<TARGET_FILE:geoforge_unit_capi>)
endif()

if(TARGET geoforge_pipeline)
  add_executable(geoforge_unit_pipeline test_pipeline_mesh.cpp)
  target_link_libraries(geoforge_unit_pipeline PRIVATE
    geoforge_pipeline geoforge_qmesh geoforge_terrain geoforge_core)
  if(NOT VCPKG_INSTALLED_DIR)
    set(VCPKG_INSTALLED_DIR ${CMAKE_SOURCE_DIR}/vcpkg_installed)
  endif()
  if(NOT VCPKG_TARGET_TRIPLET)
    set(VCPKG_TARGET_TRIPLET x64-windows)
  endif()
  target_compile_definitions(geoforge_unit_pipeline PRIVATE
    GEOFORGE_TEST_PROJ_DATA="${VCPKG_INSTALLED_DIR}/${VCPKG_TARGET_TRIPLET}/share/proj")
  add_test(NAME unit.pipeline COMMAND $<TARGET_FILE:geoforge_unit_pipeline>)

  add_executable(geoforge_unit_pipeline_extras test_pipeline_extras.cpp)
  target_link_libraries(geoforge_unit_pipeline_extras PRIVATE
    geoforge_pipeline geoforge_qmesh geoforge_terrain geoforge_core)
  if(TARGET GDAL::GDAL)
    target_link_libraries(geoforge_unit_pipeline_extras PRIVATE GDAL::GDAL)
  endif()
  target_compile_definitions(geoforge_unit_pipeline_extras PRIVATE
    GEOFORGE_TEST_PROJ_DATA="${VCPKG_INSTALLED_DIR}/${VCPKG_TARGET_TRIPLET}/share/proj")
  add_test(NAME unit.pipeline_extras COMMAND $<TARGET_FILE:geoforge_unit_pipeline_extras>)
endif()
