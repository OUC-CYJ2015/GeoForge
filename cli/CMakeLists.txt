add_executable(geoforge main.cpp)
target_include_directories(geoforge PRIVATE ${CMAKE_SOURCE_DIR}/sdk/include)
target_link_libraries(geoforge PRIVATE
    geoforge_core
    geoforge_job
    geoforge_pipeline)
target_compile_features(geoforge PRIVATE cxx_std_17)

# CLI 能力自述：退出码 0 即视为通过。
if(GEOFORGE_BUILD_TESTS)
  add_test(NAME cli.capabilities COMMAND $<TARGET_FILE:geoforge> --capabilities)
endif()
