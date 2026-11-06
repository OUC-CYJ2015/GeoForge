# 几何环工具（面积 / 包含 / 自交），支撑区域校验。
# 注意：谓词与半边源码位于 core/terrain/tin/src，编入独立 target geoforge_tin，不进本库。
add_library(geoforge_core_geometry OBJECT
  ring.cpp)
target_include_directories(geoforge_core_geometry PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/..)
