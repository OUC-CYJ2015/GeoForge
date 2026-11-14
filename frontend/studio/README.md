# GeoForge Studio

三维地形引擎前端：**GIS 项目控制台 → 范围与坐标系 → Three.js 三维地形场景（物理大气 / 体积云 / 光照）**。

首页为全屏卫星地图工作台（参考 `F:\EIPower` 的 `DashboardPage`/`Map2D`）：地图上以标记展示项目位置，左侧项目清单、右下比例尺、
底部选中项目卡片，点击标记或卡片进入三维设计。支持**地点/项目搜索**（Photon + 本地）与**路网图层**（Esri World Transportation），
全站采用琥珀色 + 深蓝黑配色（与 EIPower 一致）。项目数据仍存在本地 `localStorage`，后续可切到服务端。

本工程是 `GeoForge`（C++17 GIS 数据处理引擎）的前端工作台，位于 `frontend/studio`，与 `frontend/web`（CesiumJS 控制台）并存、互不影响。
三维场景的天空与云参考 `F:\ThreeJS\vue3-threejs`（`src/components/water/VolumetricSky.ts`）的 takram 大气 + 体积云组合，并重写为「地形场景」版本。

![项目控制台](qa/19-dashboard-closed.png)
![项目设置](qa/02-setup.png)
![三维场景](qa/09-scene-imagery.png)

---

## 1. 快速开始

```bash
cd frontend/studio
pnpm install
pnpm dev        # http://localhost:5183
```

生产构建与预览：

```bash
pnpm build
pnpm preview    # http://localhost:5184
pnpm typecheck  # vue-tsc 严格检查
```

> Node ≥ 20；pnpm 12 需要允许 esbuild 的构建脚本（已在 `pnpm-workspace.yaml` 声明）。
> 开发服务器默认代理 `/api` → `http://127.0.0.1:8080`（可用 `GEOFORGE_SERVICE` 覆盖），对应 `geoforge-service` 的默认端口。

### 与后端联调

`geoforge-service` 未启动时前端**自动降级**为「本地演示高程」，界面与三维场景不受影响。
联调步骤：

```bash
# 仓库根目录
cmake --preset windows-debug   # 或你惯用的 preset
cmake --build --preset windows-debug --target geoforge-service
./build/.../geoforge-service            # 默认 127.0.0.1:8080
```

服务在线后，`GET /api/v1/health` 通过，侧栏状态变为 `SERVICE`，创建项目会走服务作业队列并轮询进度。

---

## 2. 页面与功能

| 路由 | 页面 | 关键能力 |
| --- | --- | --- |
| `#/` | 项目控制台（GIS 地图首页） | 全屏卫星地图 + 项目标记（点选/双击进入三维）、**地点/项目搜索**（Photon + 本地匹配）、**路网图层**（Esri World Transportation）、左侧项目清单（搜索）、顶部统计与服务状态、底部选中项目卡（面积/尺寸/层级/坐标）、比例尺与图层开关、新建项目弹窗 |
| `#/projects/:id/setup` | 范围与坐标系 | 拖拽四至控制点、8 向手柄、滚轮缩放、范围预设、坐标系与分带、高程/影像层级、网格参数、瓦片估算、提交下载 |
| `#/projects/:id/scene` | 三维场景 | 地形实体（含切割侧壁）、等高线、高程夸张、日期/时刻太阳、云量、薄雾、云层精度、自动环绕、截图存封面、坐标/高程/比例尺/FPS 状态栏 |

### 交互要点

- 首页：拖拽平移、滚轮缩放（以光标为锚点）、双击放大；点标记或清单项选中并跳转到该场址，双击/「三维 →」进入场景。
- 首页搜索：输入地点或项目名，本地项目即时匹配 + Photon（OSM）地名检索（320 ms 防抖），键盘 ↑/↓/Enter/Esc；
  选中地点后地图定位到 Z12 并落一个脉冲标记（点击标记清除），选中项目则直接选中并飞达。
- 路网图层：右上「路网」开关，叠加 Esri World Transportation 透明瓦片（Z6 以上生效，透明度 0.55）。
- 设置页拖拽框内移动范围、拖拽 8 个控制点改四至、滚轮以光标为中心缩放，框外拖拽平移视野。
- 「20 × 15 km」等预设以**当前中心**重设范围；四至输入精确到 5 位小数。
- 场景内鼠标悬停读取经纬度与高程（对地形网格做 raycast）；比例尺随相机距离实时换算；指北针随相机朝向旋转。
- 「保存截图」把当前画布写成 JPEG dataURL 存入项目封面。

---

## 3. 技术栈与目录

| 层 | 选型 |
| --- | --- |
| 构建 | Vite 6 + TypeScript 5.8 + vue-tsc |
| 框架 | Vue 3.5（`<script setup>`）+ Vue Router（hash 模式）+ Pinia |
| 三维 | three 0.177（WebGL2 渲染器）+ OrbitControls |
| 大气/云 | `@takram/three-atmosphere` 0.19.1、`@takram/three-clouds` 0.7.6、`@takram/three-geospatial` 0.9.1、`postprocessing` 6.39.5 |
| 字体 | Archivo（UI）、Newsreader（标题衬线）、IBM Plex Mono（数据），经 `@fontsource` 本地打包 |

```
src/
├─ lib/
│  ├─ geo.ts              经纬度/范围/面积/瓦片/ENU 换算与格式化
│  ├─ crs.ts              坐标系注册表 + 横轴墨卡托正反算（UTM / 高斯-克吕格）
│  ├─ api.ts              geoforge-service 客户端、令牌、瓦片计数
│  ├─ toast.ts            轻量提示
│  ├─ terrain/
│  │  ├─ procedural.ts    程序化高程（可复现，经纬度配准）
│  │  ├─ quantizedMesh.ts quantized-mesh 解码（与 C++ codec 逐字段对齐）
│  │  ├─ serviceTerrain.ts 服务瓦片拉取 → 解码 → ENU 合并网格
│  │  ├─ imageryMosaic.ts  卫星瓦片镶嵌（Esri → OSM 回退）
│  │  └─ shadows.ts        太阳方向射线步进的地形自阴影烘焙
│  └─ sky/{weather,WorldSky}.ts  太阳/月亮方向、takram 天空与体积云管线
├─ scene/
│  ├─ TerrainScene.ts     场景装配：渲染器、相机、地形、侧壁、边界、场址标记、拾取、统计
│  └─ terrainMaterial.ts  地形着色器（色带 / 等高线 / 直射光 / 自阴影 / 屏幕 UV 大气雾 / 影像贴图）
├─ components/
│  ├─ DashboardMap.vue      首页全屏地图：HTML 瓦片 + DOM 标记 + SVG 范围框 + 路网叠加
│  ├─ PlaceSearch.vue       地点/项目搜索（Photon 地名 + 本地项目，防抖 + 键盘操作）
│  ├─ NewProjectDialog.vue  新建项目弹窗（范围预览 + 坐标系 + 下载参数）
│  ├─ MapCanvas.vue         设置页范围编辑器（Canvas 切片地图）
│  └─ ContourMark.vue / ToastHost.vue
├─ views/                   DashboardHome / ProjectSetup / SceneView
├─ stores/projects.ts       项目状态、localStorage 持久化、服务轮询 / 本地任务推进
└─ styles/main.css          设计系统（夜间测绘仪器风格）
```

---

## 4. 数据模型

项目（`src/types.ts`）关键字段：

```ts
{
  id, code,                 // GF-2026-0xx
  name, subtitle, tags,
  extent: { west, south, east, north },   // WGS84 度，存储基准
  center: [lon, lat], crs, zone,          // 出图坐标系与分带
  params: { demLevel, imageLevel, includeImagery, threads, mesh{...} },
  status, progress, message,
  tiles: { terrain, imagery },             // 按层级估算
  source: 'demo' | 'service',
  baseElevation, relief, seed,             // 演示高程参数
  thumbnail                                // 场景截图 dataURL
}
```

- 范围与瓦片下载**统一用 WGS84 经纬度**；坐标系只影响出图、坐标读数与施工放样口径。
- 支持：WGS84、CGCS2000、CGCS2000 3° 高斯-克吕格、WGS84 UTM、北京 54 / 西安 80（后者标注「需七参数」，仅按椭球近似，成果不得直接用于施工）。
- 项目数据存于 `localStorage: geoforge.studio.projects.v2`；服务在线时另存 `serviceProjectId` 用于产物地址。

---

## 5. 三维场景实现

### 5.1 天空与体积云（takram）

沿用参考工程的组合方式：

1. `CloudsEffect`（体积云）+ `AerialPerspectiveEffect`（大气透视）组成离屏 `EffectPass`，在**空深度**下渲染出纯天空的线性 HDR 图像（`HalfFloatType`）；
2. 主场景放一个全屏四边形，按屏幕 UV 采样该图作为背景（负 `renderOrder`，不写深度）；
3. 预计算散射纹理来自 `public/takram/**`（与参考工程同源，未改写）。

天气侧：`SunClock` 按「当地平太阳时」求太阳/月亮方向，`getSunLightColor` 取大气透射后的日光色，直接驱动地形着色器。

### 5.2 地形

- 几何：两种来源——
  - **服务 DEM**：quantized-mesh 瓦片解码后按经纬度投影到局部 ENU，多瓦片合并为一个网格（见 §6.1）；
  - **演示高程**：`grid²` 顶点高度场（默认 288²），程序化生成、可复现。
  两者顶点位置都是**局部 ENU 米制**（X 东 / Y 上 / Z 南），UV 为经纬度归一化值，`aElev` 携带真实海拔。
- 着色：高程 + 坡度色带（草甸 → 灌丛 → 裸岩 → 雪）、计曲线加粗的等高线、直射光 + 天光 + 冷色补光。
- 自阴影：按太阳方向对高程场做射线步进（`lib/terrain/shadows.ts`），在 1/4 抽稀网格上求解后双线性上采样，
  烘焙到 `aShadow` 顶点属性调制直射光；太阳角变化 >1° 且间隔 ≥300 ms 时重算，单次约 40 ms。
- 大气雾：片元用 `gl_Position.xy/w` 得到屏幕 UV，直接采样同一帧的大气背景，远端地形融入天际线。
- 侧壁（`buildSkirt`）：沿边界向下拉伸，让场地呈现为「有厚度的地形模型」，避免悬浮薄片感。
- 高程夸张通过 `group.scale.y` + 法线补偿（`uExaggeration`）实现，等高线按真实海拔绘制。

### 5.3 卫星影像镶嵌

`lib/terrain/imageryMosaic.ts`：按项目范围选出「瓦片数 ≤ 64」的最大层级（通常 Z13），并发抓取 XYZ 瓦片，
拼进 2048² 画布，作为地形贴图按经纬度 UV 贴合；单张失败自动回退 OSM，失败过半则整体放弃并回退配色。
服务在线时改用 `/artifacts/imagery.jpg`。

### 5.4 性能与质量

- 渲染器 `pixelRatio ≤ 2`，`ACESFilmic` 色调映射，`SRGBColorSpace`。
- 云层质量三档（低/中/高）对应 0.55/0.75/0.9 的离屏分辨率倍率；仅相机或参数变化时重绘天空 pass。
- 帧率、三角面、draw call、比例尺、朝向在状态栏实时显示。

---

## 6. 与 geoforge-service 的接口

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/v1/health` | 探活（前端据此切换 `SERVICE` / `DEMO`） |
| GET | `/api/v1/capabilities` | 层级范围与配额（可选用） |
| POST | `/api/v1/projects` | 建项目：`{ name, region: [[lon,lat]...], params }` |
| GET | `/api/v1/projects/:id` | 进度、`terrainUrl`、`imageryUrl`、`terrainMeshUrl` |
| GET | `/api/v1/projects/:id/events` | SSE 进度（前端目前用轮询，接口已保留） |
| PUT | `/api/v1/projects/:id/thumbnail` | 上传缩略图（text/plain dataURL） |

- 访问令牌：`?token=xxx` 或 `localStorage['geoforge.token']`，请求带 `Authorization: Bearer`，静态资源带 `?token=`。
- `imageryUrl`（服务拼好的整幅影像）会作为 `texture` 贴到地形上，UV 与地形经纬度一致。
- 服务不可用或请求失败：任务降级为本地演示管线（420 ms 节拍推进），并在界面明确标注「本地演示高程」。

### 6.1 真实 DEM：quantized-mesh 瓦片

场景加载时若项目 `source === 'service'`，会调用 `lib/terrain/serviceTerrain.ts`：

1. `GET /tiles/layer.json` 读取 `available`（各层级瓦片范围，TMS）；
2. 选「瓦片数 ≤ 48」的最深层级，并发下载 `/tiles/{z}/{x}/{y}.terrain`；
3. `lib/terrain/quantizedMesh.ts` 解码（与 `core/terrain/quantized_mesh/src/codec.cpp` 逐字段对齐）：
   - 头 88 B：center×3(f64)、min/max 高程(f32×2)、包围球(f64×4)、地平遮挡点(f64×3)；
   - 顶点 u/v/h：u16 + zigzag + 前向差分，量化到 0..32767；
   - 索引：`code = highest - index` 高水位，`code === 0` 时 highest 自增；奇数索引补 2 字节；
   - 四边索引（u32 数量 + u16 元素）与扩展段（id=1 为法线）；
4. 顶点经纬度 → 以项目中心为原点的局部 ENU 米制坐标，UV 按整块范围归一化，合并为单一网格；
5. 网格为规则网格时不可用（服务瓦片），因此**服务 DEM 暂不参与地形自阴影烘焙**，界面会置灰该开关。

失败（无瓦片、HTTP 错误、解码异常）自动回退本地演示高程，并在顶栏与提示条说明。

![服务 DEM（模拟 4 瓦片）](qa/11-service-dem.png)

---

## 7. 已知限制

1. **真实 DEM 取决于服务端瓦片是否就绪**：服务在线且项目已下载地形时，场景使用 quantized-mesh 真实高程；
   否则回退本地程序化高程（影像仍是真实 Esri 瓦片）。回退时影像与起伏不对应，界面有明确标注。
2. 大气与云当前跑在 **WebGL2**（takram 的 postprocessing 管线），不是 `three/webgpu`。
   参考工程同样是 WebGL2；若要走 WebGPU，需要换 `WebGPURenderer` 并改用 TSL 版本的 clouds，工作量与风险都较大。
3. 影像瓦片与设置页底图同源（ArcGIS World Imagery → OSM 回退）；部分区域高层级无影像，
   设置页适配层级上限 12.4，镶嵌层级按瓦片数上限自动选择（典型 Z13，约 8 m/px）。
4. 项目数据与截图存 `localStorage`，容量有限（大截图会挤占配额）；生产应改为服务端项目表 + 对象存储。
5. 北京 54 / 西安 80 未做七参数换算（界面已提示）。
6. 服务 DEM 为非规则网格：不做地形自阴影烘焙；相邻瓦片按各自高程极值量化，接边存在厘米级高差。
7. 尚未做阴影贴图（方向光实时阴影）；如需日照分析需另加 shadow map 或离线计算。

---

## 8. 质量校验

`qa/` 下是 Playwright（复用本机 Edge，`playwright-core`）脚本：

```bash
node qa/dashboard.mjs        # 首页：标记 / 清单 / 弹窗 / 进入三维并返回
node qa/search-roads.mjs     # 首页：地点搜索、搜索结果标记、路网图层、琥珀色系截图
node qa/shoot.mjs            # 设置 / 场景截图（首页截图见 dashboard.mjs）
node qa/flow.mjs             # 端到端：新建项目 → 改范围 → 下载 → 场景 → 回首页
node qa/decoder-test.mjs     # quantized-mesh 解码器往返校验（顶点/索引/高程/范围）
node qa/quantized-mesh.mjs   # 模拟服务端 2×2 瓦片，验证解码 → 合并 → 渲染 → 数据源标签
node qa/manual-svc.mjs       # 前端 + mock 服务联调冒烟（作业等待 → 服务 DEM → 场景）
node qa/mock-service.mjs     # 端口 8080 的 geoforge-service mock（真实格式瓦片）
node qa/imagery.mjs          # 卫星影像镶嵌与关闭对比
node qa/shadows.mjs          # 地形自阴影：17:36 / 18:24 / 关闭对比
node qa/tune.mjs             # 场景光照/云量参数对比
node qa/responsive.mjs       # 1440 / 1280 布局检查
```

已通过：`vue-tsc` 0 error、`vite build` 成功、端到端流程无页面错误；
`decoder-test` 顶点/索引/高程/范围与写入完全互逆；`quantized-mesh` 模拟服务端返回 4 瓦片、
1156 顶点、海拔 3094–3640 m，场景正确切换为「服务 DEM Z12」且无控制台错误。
场景页自阴影单次重算约 40 ms（18° 低太阳角），影像镶嵌 20 块瓦片约 1.5 s（视网络）。
截图中的云层噪点是 headless SwiftShader 软渲染帧率过低（约 1 FPS）导致时域累积不足，真实 GPU 下会收敛。
