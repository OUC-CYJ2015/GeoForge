add_library(geoforge_job STATIC
    job_parser.cpp
    job_context.cpp
    job_types.cpp
    runtime_config.cpp)
add_library(geoforge::job ALIAS geoforge_job)
target_include_directories(geoforge_job PUBLIC ${CMAKE_SOURCE_DIR}/core/job/include)
target_link_libraries(geoforge_job PUBLIC nlohmann_json::nlohmann_json)
