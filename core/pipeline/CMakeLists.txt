add_library(geoforge_pipeline STATIC event_sink.cpp)
add_library(geoforge::pipeline ALIAS geoforge_pipeline)
target_include_directories(geoforge_pipeline PUBLIC ${CMAKE_SOURCE_DIR}/core/pipeline/include)
target_link_libraries(geoforge_pipeline PRIVATE geoforge_core geoforge_job)
