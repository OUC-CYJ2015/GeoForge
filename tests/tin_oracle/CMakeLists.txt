# TinMesher（旧引擎 DLL）运行时对照夹具：以旧引擎的构网结果作为 GeoForge CDT 的基准。
# 仅 Windows 且头文件与 DLL 均存在时构建；缺失时整目录跳过，不影响主构建。
# 注意：头文件版本必须与 DLL 内嵌版本一致。这里选用 5.51:2025.11.07 组合；
# F:\DnnGisWorker 下的 EiTinMesher8.dll 是旧的 4.00:2021.02.23 构建（接口用 const char*），
# 与本头文件混用会在 buildTin 时触发旧引擎内部异常。
set(GEOFORGE_LEGACY_TIN_INCLUDE "F:/EICAD5/TinMesher/TinMesher"
    CACHE PATH "旧 TinMesher 接口头文件所在目录（ITinMesher.h，版本需与 DLL 一致）")
set(GEOFORGE_LEGACY_TIN_DLL "F:/EICAD5/EICAD5_Setup/EICAD/Bin_64bit/EiTinMesher8.dll"
    CACHE FILEPATH "旧 TinMesher 部署 DLL 全路径")

if(NOT WIN32)
  message(STATUS "tin_oracle: 非 Windows 平台，跳过旧 TinMesher 对照测试")
  return()
endif()
if(NOT EXISTS "${GEOFORGE_LEGACY_TIN_INCLUDE}/ITinMesher.h"
   OR NOT EXISTS "${GEOFORGE_LEGACY_TIN_DLL}")
  message(STATUS "tin_oracle: 旧 TinMesher 头文件或 DLL 缺失，跳过对照测试"
                 "（可通过 GEOFORGE_LEGACY_TIN_INCLUDE / GEOFORGE_LEGACY_TIN_DLL 指定）")
  return()
endif()

add_executable(geoforge_tin_oracle test_tin_oracle.cpp)
target_link_libraries(geoforge_tin_oracle PRIVATE geoforge_tin)
target_include_directories(geoforge_tin_oracle PRIVATE ${GEOFORGE_LEGACY_TIN_INCLUDE})
target_compile_definitions(geoforge_tin_oracle PRIVATE
  GEOFORGE_LEGACY_TIN_DLL=L"${GEOFORGE_LEGACY_TIN_DLL}")
# 旧引擎含 VTK/CGAL 深栈调用，默认 1MB 栈会在 buildTin 内溢出为 C0000005。
target_link_options(geoforge_tin_oracle PRIVATE /STACK:67108864)
add_test(NAME tin.oracle COMMAND $<TARGET_FILE:geoforge_tin_oracle>)
