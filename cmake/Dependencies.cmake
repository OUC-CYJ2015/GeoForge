include_guard(GLOBAL)

# STANDALONE_ONLY 只构建 geoforge_tin / geoforge_qmesh（仅依赖标准库），
# 不解析任何外部第三方库，供第三方项目独立引用构网与 MESH 编解码模块。
if(NOT GEOFORGE_STANDALONE_ONLY)

# 外部第三方库统一入口。
#
# 约定：
# - 依赖由 vcpkg manifest（vcpkg.json）提供，本文件只做 find_package 与校验，不内置源码。
# - EICAD、DNM 等 Windows-only 内部库不属于外部依赖，隔离在 adapters/dnm_eicad，
#   由 GEOFORGE_WITH_EICAD 单独控制。
# - 版本下限与 README §3 一致，低于下限直接判定为缺失，避免静默降级。

set(GEOFORGE_GDAL_MIN 3.7)
set(GEOFORGE_PROJ_MIN 9.2)
set(GEOFORGE_GEOGRAPHICLIB_MIN 2.3)
set(GEOFORGE_CLIPPER2_MIN 1.4)
set(GEOFORGE_HTTPLIB_MIN 0.27)
set(GEOFORGE_OPENSSL_MIN 3.0)
set(GEOFORGE_JSON_MIN 3.11.3)
set(GEOFORGE_ZLIB_MIN 1.3)
set(GEOFORGE_MINIZIP_MIN 1.3.1)
set(GEOFORGE_CGAL_MIN 6.0)

set(GEOFORGE_MISSING_DEPS "")
set(GEOFORGE_MISSING_DETAILS "")

macro(geoforge_dep_missing name hint)
  list(APPEND GEOFORGE_MISSING_DEPS "${name}")
  string(APPEND GEOFORGE_MISSING_DETAILS "  - ${name}: ${hint}\n")
endmacro()

find_package(GDAL ${GEOFORGE_GDAL_MIN} CONFIG QUIET)
if(GDAL_FOUND AND TARGET GDAL::GDAL)
  message(STATUS "已找到 GDAL ${GDAL_VERSION}")
else()
  geoforge_dep_missing("GDAL >= ${GEOFORGE_GDAL_MIN}" "栅格与矢量读写；vcpkg 端口 gdal")
endif()

find_package(PROJ ${GEOFORGE_PROJ_MIN} CONFIG QUIET)
if(PROJ_FOUND AND TARGET PROJ::proj)
  message(STATUS "已找到 PROJ ${PROJ_VERSION}")
else()
  geoforge_dep_missing("PROJ >= ${GEOFORGE_PROJ_MIN}" "坐标系转换；vcpkg 端口 proj（含 proj.db）")
endif()

find_package(GeographicLib ${GEOFORGE_GEOGRAPHICLIB_MIN} CONFIG QUIET)
if(GeographicLib_FOUND)
  message(STATUS "已找到 GeographicLib ${GeographicLib_VERSION}")
else()
  geoforge_dep_missing("GeographicLib >= ${GEOFORGE_GEOGRAPHICLIB_MIN}" "大地高转正常高；vcpkg 端口 geographiclib")
endif()

find_package(Clipper2 ${GEOFORGE_CLIPPER2_MIN} CONFIG QUIET)
if(Clipper2_FOUND AND TARGET Clipper2::Clipper2)
  message(STATUS "已找到 Clipper2")
else()
  geoforge_dep_missing("Clipper2 >= ${GEOFORGE_CLIPPER2_MIN}" "多边形求交与裁切；vcpkg 端口 clipper2")
endif()

find_package(httplib ${GEOFORGE_HTTPLIB_MIN} CONFIG QUIET)
if(httplib_FOUND AND TARGET httplib::httplib)
  message(STATUS "已找到 cpp-httplib")
else()
  geoforge_dep_missing("cpp-httplib >= ${GEOFORGE_HTTPLIB_MIN}" "HTTPS 瓦片下载与服务端 HTTP；vcpkg 端口 cpp-httplib")
endif()

find_package(OpenSSL ${GEOFORGE_OPENSSL_MIN} QUIET)
if(OPENSSL_FOUND)
  message(STATUS "已找到 OpenSSL ${OPENSSL_VERSION}")
else()
  geoforge_dep_missing("OpenSSL >= ${GEOFORGE_OPENSSL_MIN}" "TLS 与签名；vcpkg 端口 openssl")
endif()

find_package(nlohmann_json ${GEOFORGE_JSON_MIN} CONFIG QUIET)
if(nlohmann_json_FOUND AND TARGET nlohmann_json::nlohmann_json)
  message(STATUS "已找到 nlohmann/json")
else()
  geoforge_dep_missing("nlohmann_json >= ${GEOFORGE_JSON_MIN}" "作业描述与配置解析；vcpkg 端口 nlohmann-json")
endif()

find_package(ZLIB ${GEOFORGE_ZLIB_MIN} QUIET)
if(ZLIB_FOUND)
  message(STATUS "已找到 zlib ${ZLIB_VERSION_STRING}")
else()
  geoforge_dep_missing("zlib >= ${GEOFORGE_ZLIB_MIN}" "压缩传输；vcpkg 端口 zlib")
endif()

find_package(unofficial-minizip ${GEOFORGE_MINIZIP_MIN} CONFIG QUIET)
if(unofficial-minizip_FOUND AND TARGET unofficial::minizip::minizip)
  message(STATUS "已找到 minizip")
else()
  geoforge_dep_missing("minizip >= ${GEOFORGE_MINIZIP_MIN}" "资源包与缓存压缩；vcpkg 端口 minizip")
endif()

# CGAL 仅用于规划中的构网能力，默认关闭，避免无谓拉入 boost/gmp/mpfr。
if(GEOFORGE_WITH_CGAL)
  find_package(CGAL ${GEOFORGE_CGAL_MIN} CONFIG QUIET)
  if(CGAL_FOUND AND TARGET CGAL::CGAL)
    message(STATUS "已找到 CGAL ${CGAL_VERSION}")
  else()
    geoforge_dep_missing("CGAL >= ${GEOFORGE_CGAL_MIN}" "Delaunay 构网；vcpkg 端口 cgal（需启用 mesher-cgal 特性）")
  endif()
endif()

if(GEOFORGE_MISSING_DEPS)
  string(REPLACE ";" ", " missing_list "${GEOFORGE_MISSING_DEPS}")
  message(FATAL_ERROR
    "缺少外部第三方依赖：${missing_list}\n\n${GEOFORGE_MISSING_DETAILS}\n"
    "安装方式（任选其一）：\n"
    "  1. vcpkg manifest：设置 VCPKG_ROOT 后执行\n"
    "       vcpkg install --triplet x64-windows\n"
    "  2. 使用带 vcpkg 工具链的 CMake 预设（见 CMakePresets.json），\n"
    "     预设会由 CMake 自动按 vcpkg.json 安装依赖\n\n"
    "说明：vcpkg.json 只包含外部第三方库；EICAD/DNM 等 Windows 内部库不在此列。")
endif()

endif() # NOT GEOFORGE_STANDALONE_ONLY
