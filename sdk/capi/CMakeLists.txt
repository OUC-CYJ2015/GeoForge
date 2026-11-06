# C ABI：JSON in/out，供非 C++ 宿主使用。
# 只在 tin 与 nlohmann_json 都可用时构建。
if(TARGET geoforge_tin AND TARGET nlohmann_json::nlohmann_json)
  add_library(geoforge_tin_capi SHARED
    geoforge_tin_c.cpp
    geoforge_tin_c.h)
  add_library(geoforge::tin_capi ALIAS geoforge_tin_capi)

  target_include_directories(geoforge_tin_capi
    PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}
    PRIVATE ${CMAKE_SOURCE_DIR}/sdk/include)
  target_link_libraries(geoforge_tin_capi
    PRIVATE geoforge_tin nlohmann_json::nlohmann_json)

  set_target_properties(geoforge_tin_capi PROPERTIES
    WINDOWS_EXPORT_ALL_SYMBOLS ON
    RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin")
endif()
