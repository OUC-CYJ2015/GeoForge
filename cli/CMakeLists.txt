add_executable(geoforge main.cpp)
target_include_directories(geoforge PRIVATE ${CMAKE_SOURCE_DIR}/sdk/include)
target_link_libraries(geoforge PRIVATE
    geoforge_core
    geoforge_job
    geoforge_pipeline)
target_compile_features(geoforge PRIVATE cxx_std_17)
