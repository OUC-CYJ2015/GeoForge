# 外部第三方依赖

> 依赖声明在 [vcpkg.json](../vcpkg.json)，CMake 解析入口在 [Dependencies.cmake](../cmake/Dependencies.cmake)。EICAD / DNM 等 Windows-only 内部库**不在**本清单内，见 §6。

## 1. 管理原则

- **一切外部库走 vcpkg manifest**：版本、特性、平台支持全部声明在 `vcpkg.json`，不把源码拷进仓库。
- **CMake 只做 `find_package` + 版本校验**：低于版本下限直接报缺失，不静默降级。
- **不引入 Windows-only 依赖**：外部依赖必须能在 Windows / Linux / macOS 上构建；内部库隔离在 `adapters/dnm_eicad`。
- **关闭无关默认特性**：GDAL、PROJ、cpp-httplib 均关闭 `default-features`，只开项目实际用到的特性，缩短构建时间、缩小发布包。

## 2. 依赖矩阵

| 库 | 版本下限 | vcpkg 端口 | CMake 目标 | 用途 |
| --- | --- | --- | --- | --- |
| GDAL | 3.7 | `gdal` | `GDAL::GDAL` | 栅格 / 矢量读写、重投影 |
| PROJ | 9.2 | `proj` | `PROJ::proj` | 坐标系转换，附带 `proj.db` |
| GeographicLib | 2.3 | `geographiclib` | `GeographicLib::GeographicLib` | EGM2008 大地高转正常高 |
| Clipper2 | 1.4 | `clipper2` | `Clipper2::Clipper2` | 多边形求交、裁切（替代 Clipper 1.x） |
| cpp-httplib | 0.27 | `cpp-httplib` | `httplib::httplib` | HTTPS 瓦片下载、服务端 HTTP |
| OpenSSL | 3.0 | `openssl` | `OpenSSL::SSL` / `OpenSSL::Crypto` | TLS、签名 |
| nlohmann/json | 3.11.3 | `nlohmann-json` | `nlohmann_json::nlohmann_json` | 作业与配置解析 |
| zlib | 1.3.1 | `zlib` | `ZLIB::ZLIB` | 压缩传输 |
| minizip | 1.3.1 | `minizip` | `unofficial::minizip::minizip` | 资源包、缓存压缩 |
| CGAL（可选） | 6.0 | `cgal` | `CGAL::CGAL` | Delaunay 对照 / 可选适配（默认关闭；内置 CDT 已实现） |

> 当前接入状态：PROJ、GeographicLib、cpp-httplib、OpenSSL、nlohmann/json、zlib 已实际使用；GDAL、Clipper2、minizip 已安装但尚未接入代码（影像 / 裁切 / 资源包模块仍为 stub）；CGAL 默认关闭。

### 已启用的特性

| 端口 | 启用特性 | 说明 |
| --- | --- | --- |
| `gdal` | `jpeg` `png` `openjpeg` `openssl` | 影像读写与 HTTPS 虚拟文件系统；其余默认特性（netcdf/hdf5/postgresql/kml 等）关闭 |
| `cpp-httplib` | `openssl` `zlib` | HTTPS 瓦片源必需 |
| `proj` | 无 | 关闭 `tiff`/`net`，只做坐标转换 |

CGAL 通过 manifest 特性 `mesher-cgal` 提供，默认不安装；启用需要 `GEOFORGE_WITH_CGAL=ON` 且 `VCPKG_MANIFEST_FEATURES=mesher-cgal`（见预设 `ninja-x64-windows-cgal`）。

## 3. 安装

### 3.1 Windows（本机现状）

```powershell
$env:VCPKG_ROOT = 'D:\Code\vcpkg'
& "$env:VCPKG_ROOT\vcpkg.exe" install --triplet x64-windows
```

或直接使用预设，CMake 会按 `vcpkg.json` 自动安装：

```powershell
cmake --preset vs2022-x64
cmake --build --preset vs2022-x64-release
```

> Windows 下 `ninja-*` 预设需要在 VS 开发者命令行中运行（或先执行 `vcvars64.bat`），否则 CMake 可能优先选用 PATH 中的 MinGW 编译器。`vs2022-x64` 由 Visual Studio 生成器自行定位 MSVC，不受此影响。

预设依赖环境变量 `VCPKG_ROOT`，未设置时 toolchain 路径为空，configure 会直接失败；先 `setx VCPKG_ROOT D:\Code\vcpkg` 即可。

### 3.2 Linux

```bash
export VCPKG_ROOT=$HOME/vcpkg
$VCPKG_ROOT/vcpkg install --triplet x64-linux
cmake --preset ninja-x64-linux
```

### 3.3 macOS

```bash
export VCPKG_ROOT=$HOME/vcpkg
$VCPKG_ROOT/vcpkg install --triplet x64-osx
cmake --preset ninja-x64-osx
```

Apple Silicon 追加自定义三元组 `arm64-osx`，或在 `CMakePresets.json` 中复制一份把 `VCPKG_TARGET_TRIPLET` 改为 `arm64-osx`。

### 3.4 依赖安装位置

manifest 模式下依赖安装在仓库内的 `vcpkg_installed/`（已加入 `.gitignore`），不污染全局 `installed/`。所有预设都固定 `VCPKG_INSTALLED_DIR=${sourceDir}/vcpkg_installed`，多个构建目录共享同一份安装结果，避免每换一个 `binaryDir` 就重编 GDAL。三元组不同时（如 `x64-windows` 与 `x64-linux`）会落到各自子目录，互不覆盖。

## 4. 数据资产（不走 vcpkg）

以下大文件属于运行时数据，**不是**依赖包，由 `RuntimeConfig` 注入路径：

| 资产 | 来源 | 说明 |
| --- | --- | --- |
| `proj.db` | PROJ 安装包自带 | 可由 PROJ 端口提供，也可由部署方替换为更新版本 |
| `egm2008-1.pgm` | 外部下载 | 约 700 MB，不入仓库；缺失时 `Dependency` 错误 |
| 瓦片缓存 | 运行期生成 | 由 `RuntimeConfig` 指定 |

## 5. 升级与验证

1. 更新 `builtin-baseline`（vcpkg 仓库的提交号）与 `version>=`。
2. 执行 `vcpkg install`，确认 `Dependencies.cmake` 输出的版本符合预期。
3. 运行 `ctest --preset <preset>`，兼容性自检必须全绿。
4. 版本升级若改变几何或投影行为，需重新采集基线（见 [migration.md](migration.md)）。

## 6. 明确排除的依赖

| 组件 | 排除原因 | 处理方式 |
| --- | --- | --- |
| `DnmFileIO2019.dll`、`EiTinMesher8.dll` | 闭源、仅 Windows | 不接入：Eicad DNM 适配器已决策不做（README §14）；`GEOFORGE_WITH_EICAD` 保持默认关闭且无实现 |
| CEF | 旧桌面壳遗留，跨平台后端不需要 | 不迁移；Web 前端独立构建 |
| Qt | 可选外壳，非核心依赖 | 由 `GEOFORGE_BUILD_QT` 单独控制，使用 Qt 官方安装包而非 vcpkg |

许可证提示：GDAL、PROJ、GeographicLib、cpp-httplib、nlohmann/json、zlib、minizip 为宽松许可；**CGAL 为 GPL/LGPL 双许可**，商用集成前需确认选用的许可条款。
