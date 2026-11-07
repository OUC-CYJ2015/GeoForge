# 作业契约（v1）

> Phase 0 固化产物，Phase 2 追加可选 `mesh` 构网参数。机器可读版本见 [job.schema.json](job.schema.json)，返回与事件结构见 [result.schema.json](result.schema.json)、[event.schema.json](event.schema.json)，错误码枚举见 [error_codes.h](../sdk/include/geoforge/error_codes.h)。

库、CLI、服务共用同一份作业描述，差异只在入口：CLI 用 `--job job.json` 读取文件，服务用 `POST /api/v1/jobs` 提交 JSON 体，SDK 通过 C ABI 传字符串。

## 1. 公共字段

| 字段 | 类型 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| `version` | integer | 否 | 1 | 契约版本，当前仅接受 1 |
| `type` | string | 是 | — | 作业类型，见 §4 |
| `output` | string | 是 | — | 主产物路径；相对路径相对作业工作区解析 |
| `input` | string | 条件 | — | 输入产物路径：`CutMesh` / `CutImage` 必需；`DownloadBrd` 可用它指定本地 GeoJSON 源 |
| `region` | array | 是 | — | 区域环，`[[lon, lat], ...]`（WGS84），至少 3 点，首尾闭合可省略 |
| `crs` | string | 条件 | `WGS84UTM` | 目标投影坐标系，见 §2 |
| `centralMeridian` | number | 条件 | — | 投影带中央经线经度，`-180`～`180` |
| `demLevel` | integer | 条件 | 14 | 地形层级，`1`～`23` |
| `imageLevel` | integer | 条件 | 16 | 影像层级，`1`～`22` |
| `mapSource` | string | 条件 | `Tianditu` | 影像源：`Tianditu` / `Google` / `Gaode` / `ArcGIS` / `Custom`；`Custom` 需给出含 `{z}` `{x}` `{y}` 占位符的 http(s) URL 模板 |
| `terrainSource` | string | 否 | `CesiumIon` | 地形源：`CesiumIon` / `ArcGIS` / `Custom` |
| `featureType` | string | 条件 | — | 矢量要素：`Building` / `Water`，仅 `DownloadBrd` 需要 |
| `threads` | integer | 否 | 4 | 并发线程数，`1`～`64` |
| `useCache` | boolean | 否 | `true` | 是否复用瓦片缓存 |
| `retry` | integer | 否 | 2 | 瓦片 / 矢量下载失败后的重试次数（指数退避），`0`～`10`，0 表示不重试 |
| `holes` | array | 否 | — | 孔洞环数组，见 §4.2；仅 `ExportMesh` / `ExportDnm` 使用 |
| `breaklines` | array | 否 | — | 断裂线折线数组，见 §4.2；仅 `ExportMesh` / `ExportDnm` 使用 |
| `mesh` | object | 否 | 见 §4.1 | 构网参数，`ExportMesh` / `CutMesh` / `ExportDnm` 使用 |

`region` 是**有序闭环**：点序即多边形顶点顺序，允许重复首点闭合。跨 180° 经线的区域暂不支持。

层级上下限是契约允许范围，具体数据源实际可用的层级由 `GET /api/v1/capabilities` 返回。

## 2. 坐标系取值

`crs` 的字符串与旧项目 `cs` 字段完全一致，便于迁移对照：

| 契约值 | 旧项目 `cs` 值 | 说明 |
| --- | --- | --- |
| `WGS84UTM` | `WGS84UTM` | WGS84 UTM |
| `CGCS2000` | `CGCS2000` | CGCS2000 高斯-克吕格 |
| `BEIJING1954` | `blue` | 北京 1954（旧值不直观，新契约改名） |
| `XIAN1980` | `XIAN1980` | 西安 1980 |
| `VN2000` | `VN2000` | 越南 2000 |

`BEIJING1954` 是唯一发生改名的枚举，迁移时需按上表转换。

## 3. 属性约束

- `additionalProperties: false`：未知字段直接判定为 `JobSchema` 错误，避免拼写错误被静默忽略。
- 相对 `output` 一律落在作业工作区内；绝对路径必须由服务端的 `RuntimeConfig` 允许。
- 数值型字段不接受字符串形式的数字（例如 `"16"`），由调用方负责序列化。

## 4. 作业类型与必填字段

| `type` | 必填（除公共字段外） | 产物 |
| --- | --- | --- |
| `ExportDnm` | `crs` `centralMeridian` `demLevel` `imageLevel` | `.dnm` |
| `ExportMesh` | `demLevel` | `.mesh` |
| `ExportImage` | `imageLevel` `mapSource` | `.jpg` / `.tif` |
| `DownloadBrd` | `featureType` | `.brd` |
| `CutMesh` | `input` | `.mesh` |
| `CutImage` | `input` | `.jpg` / `.tif` |

> 产物格式：`ExportMesh` / `CutMesh` 写 quantized-mesh；`ExportDnm` 写自有 DNM v1（小端，magic `GFDNM1`，8 字节 magic + `u32` 版本 + `u32` crsId + `f64` 中央经线 + `f64` 经纬度包围盒 + 顶点/三角形计数 + 每顶点 `f64 x` / `f64 y` / `f32 z` + 每三角形 3×`u32`，布局见 `core/dnm/include/geoforge/dnm/dnm.h`）；`ExportImage` / `CutImage` 按扩展名写 GeoTIFF（`.tif`）或 JPEG（`.jpg`），GeoTIFF 按区域环裁边并保留透明度，JPEG 按外接矩形裁剪。
>
> `DownloadBrd` 的 `input` 非空时读取本地 GeoJSON（支持 `FeatureCollection` / `Feature` / `Polygon` / `MultiPolygon`，属性 `height` / `elv` / `levels` 映射为高程）；为空时查询 Overpass。影像瓦片使用 Web Mercator（EPSG:3857）编号，输出重投影到 WGS84。

示例可直接使用仓库中的样例：[export-dnm-small.json](../fixtures/jobs/export-dnm-small.json)、[export-image-small.json](../fixtures/jobs/export-image-small.json)。

```json
{
  "version": 1,
  "type": "ExportDnm",
  "output": "workspace/job-dnm-small/output.dnm",
  "region": [[116.10, 39.90], [116.50, 39.90], [116.50, 40.20], [116.10, 40.20]],
  "crs": "CGCS2000",
  "centralMeridian": 117,
  "demLevel": 14,
  "imageLevel": 16,
  "mapSource": "Tianditu",
  "threads": 4,
  "useCache": true
}
```

### 4.1 构网参数 `mesh`

`mesh` 为 Phase 2 新增的可选对象，缺省值即现有默认行为，不改变既有作业语义；`ExportMesh` / `CutMesh` / `ExportDnm` 三条构网管线共用同一份参数与采样构网流程。

| 字段 | 类型 | 默认 | 约束 | 说明 |
| --- | --- | --- | --- | --- |
| `maxErrorMeters` | number | `0.0` | ≥ 0 | 相对源高程的最大允许偏差 |
| `minAngleDeg` | number | `15.0` | > 0，< 60 | 三角形最小角目标（质量优化） |
| `maxEdgeMeters` | number | `30.0` | > 0 | 边界与断裂线加密的最大边长 |
| `keepBreaklines` | boolean | `true` | — | 是否保留水系 / 道路等断裂线 |
| `quantizeBits` | integer | `15` | `1`～`15` | quantized-mesh 顶点量化位数 |

> 当前 `mesh` 参数已完成解析并随作业模型持久化；`minAngleDeg` / `maxEdgeMeters` 已用于质量优化，`maxErrorMeters` 已接入 LOD 边收缩简化，`keepBreaklines` 控制 `breaklines` 是否进入构网（见 §4.2）；`quantizeBits` 尚未接入作业管线（quantized-mesh 编码当前固定 15 位）。
>
> `ExportMesh` 写出的 quantized-mesh 追加了两条扩展：顶点法线扩展与自定义 `0x47` 经纬度边界扩展（32 字节小端 f64：`minLon, maxLon, minLat, maxLat`）。`CutMesh` 依赖 `0x47` 反量化输入瓦片；缺失或长度不符时返回 `Data`。

### 4.2 孔洞 `holes` 与断裂线 `breaklines`

`holes` / `breaklines` 为 Phase 2 追加的可选顶层数组，仅 `ExportMesh` / `ExportDnm` 两条构网管线使用，其余作业类型忽略：

```json
{
  "type": "ExportMesh",
  "output": "workspace/job-002/output.mesh",
  "region": [[116.10, 39.90], [116.50, 39.90], [116.50, 40.20], [116.10, 40.20]],
  "demLevel": 14,
  "holes": [
    [[116.20, 40.00], [116.25, 40.00], [116.25, 40.05], [116.20, 40.05]]
  ],
  "breaklines": [
    [[116.12, 39.95], [116.30, 40.02], [116.48, 40.15]]
  ]
}
```

- 坐标为 WGS84 经纬度 `[lon, lat]`，与 `region` 一致；孔洞每环至少 3 点（闭合首点可省略），断裂线每条至少 2 点。
- 几何约束：孔洞顶点必须落在 `region` 内；孔洞环不得自交，环与环、环与外边界不得相交或接触；断裂线不得自交，与环或其它断裂线相交会被拒绝（恰好一个公共端点除外）。违反约束返回 `Region` 或 `Data` 错误。
- 管线行为：孔洞环与断裂线随外边界一起投影并按 `mesh.maxEdgeMeters` 加密，顶点高程取最近采样点；孔洞作为约束环参与 CDT 构网后裁掉内部三角形，断裂线作为约束边保留在网格中。`mesh.keepBreaklines=false` 时 `breaklines` 不进入构网。
- 取消在加密与构网阶段均生效，取消后不产出半成品。

## 5. 统一返回

```json
{
  "code": "Ok",
  "message": "",
  "artifacts": ["workspace/job-dnm-small/output.dnm"]
}
```

- `code`：错误码字符串，见 §6；成功固定为 `Ok`。
- `message`：面向人的说明，不含堆栈、不含绝对路径。
- `artifacts`：最终产物相对路径列表，顺序稳定（主产物在前）。

机器可读结构见 [result.schema.json](result.schema.json)：`code` 与 `artifacts` 必填，`message` 可选，且禁止出现未知字段。

## 6. 错误码

| `code` 字符串 | 枚举 | 含义 | CLI 退出码 | HTTP |
| --- | --- | --- | --- | --- |
| `Ok` | `GEOFORGE_OK` | 成功 | 0 | 200 |
| `Argument` | `GEOFORGE_E_ARGUMENT` | 参数缺失或取值非法 | 1 | 400 |
| `JobSchema` | `GEOFORGE_E_JOB_SCHEMA` | 作业 JSON 不符合契约 | 1 | 400 |
| `Region` | `GEOFORGE_E_REGION` | 区域退化、自交或点数不足 | 1 | 400 |
| `Crs` | `GEOFORGE_E_CRS` | 坐标系或中央子午线不支持 | 1 | 400 |
| `Provider` | `GEOFORGE_E_PROVIDER` | 数据源不可用或鉴权失败 | 2 | 502 |
| `Network` | `GEOFORGE_E_NETWORK` | 连接超时、代理或 TLS 失败 | 2 | 502 |
| `Tile` | `GEOFORGE_E_TILE` | 瓦片缺失或解码失败 | 3 | 422 |
| `Data` | `GEOFORGE_E_DATA` | 输入数据格式错误 | 3 | 422 |
| `Io` | `GEOFORGE_E_IO` | 磁盘写入、权限或路径冲突 | 5 | 500 |
| `Dependency` | `GEOFORGE_E_DEPENDENCY` | 缺少 proj.db / EGM2008 / GDAL | 5 | 500 |
| `Cancelled` | `GEOFORGE_E_CANCELLED` | 作业被取消 | 4 | 409 |
| `Internal` | `GEOFORGE_E_INTERNAL` | 未分类内部错误 | 5 | 500 |

约束：错误码数值与字符串**只追加、不修改**；同一错误不得在不同入口映射到不同 `code`。

## 7. 产物布局

```
workspace/
└─ job-001/
   ├─ job.json       # 收到的作业 + 默认值填充后的规范化结果
   ├─ result.json    # 统一返回，失败时同样写出
   ├─ events.jsonl   # 进度与日志事件，SSE 与 --progress-json 共用同一序列
   ├─ output.dnm
   └─ temp/          # 可清理的中间产物
```

- 作业 ID 由服务端分配，本地 CLI 缺省为 `job-<序号>`；同一工作区不得重名。
- 所有中间产物必须落在 `temp/`，取消后保留，成功后可被清理。
- 产物不得写出到工作区之外，`output` 为绝对路径时由服务端裁剪到工作区。

CLI 执行约定（与上表一致）：

- 作业目录默认为 `RuntimeConfig.workspaceRoot/job-<n>`；`--job-id` 可指定 ID，重名即报错。
- 解析失败时在当前目录写出 `result.json`（`JobSchema`），不创建作业目录。
- `ExportMesh` / `CutMesh` 成功时 `artifacts` 返回规范化后的 `output` 路径；失败时 `result.json` 与 `events.jsonl` 同样写出。
- 六类作业均已实现：成功时返回 `Ok`，失败时按 §6 返回对应错误码，并同样写出 `result.json` 与 `events.jsonl`。

`events.jsonl` 每行一条事件，结构见 [event.schema.json](event.schema.json)：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `seq` | integer | 是 | 作业内从 0 单调递增 |
| `ts` | string | 是 | RFC 3339 UTC 时间 |
| `level` | string | 是 | `info` / `warn` / `error` |
| `phase` | string | 否 | 管线阶段名，如 `fetch` / `stitch` / `build` / `encode` |
| `message` | string | 是 | 面向人的说明，不含堆栈 |
| `progress` | number | 否 | 整体进度 `0`～`1`，缺省表示该事件不推进进度 |

SSE 与 `--progress-json` 输出同一序列，仅传输形态不同。

## 8. 与旧项目的字段映射

旧程序入口为 `DnnGisWorker.exe --mode <0|1|2|3> --path <path>`，`--path` 在 mode 2 是作业 JSON，在 mode 0/1 直接是输出路径。迁移时的对应关系：

| GeoForge | 旧项目 | 备注 |
| --- | --- | --- |
| `type` | `--mode` / 界面功能 | `0`→`ExportDnm`，`1`→`DownloadBrd`，`2`→`ExportImage`；MESH 无 `--mode` 入口 |
| `output` | `sPath` / `path` | 旧程序由界面选择文件路径 |
| `region` | `region[{x,y}]` | **旧值为投影坐标**（x 可带带号），新契约为 WGS84 经纬度 |
| `crs` | `cs` | 见 §2 |
| `centralMeridian` | `cenL` | |
| `demLevel` | `demLevel` / `qualityDem` | 旧界面限制 13～14 |
| `imageLevel` | `mapLevel` / `qualityImg` / `level` | 旧界面限制 10～20 |
| `mapSource` | `mapSource` / `type` | |
| `useCache` | `isCache` / `useCache` | |
| `threads` | `settings.json` 的 `threadNum` | 旧程序为全局代理/线程设置 |
| `featureType` | BRD 类型（建筑 / 水面） | |

**关键差异**：`region` 从投影坐标改为 WGS84 经纬度。旧数据迁移或基线对照时必须先做投影反算，不能直接比较坐标数值。

## 9. 校验

契约自检（标准库实现，无需额外依赖，已注册为 CTest `compat.contract`）：

```bash
python tests/compat/validate_contract.py
```

覆盖：6 类作业样例通过、`fixtures/jobs/invalid/` 全部被拒、返回与事件样例通过、非法返回/事件被拒、`error_codes.h` 与本文档 §6 及 `result.schema.json` 枚举一致。

如需标准校验器（可选）：

```bash
python -m jsonschema -i fixtures/jobs/export-dnm-small.json docs/job.schema.json
```

## 10. 变更规则

- 新增可选字段不破坏兼容；删除字段、修改语义或枚举值需递增 `version`。
- 错误码、作业类型枚举、产物文件名均为稳定契约的一部分。
- 任何契约变更必须同步更新 `job.schema.json`、`result.schema.json`、`event.schema.json`、本文档与 `error_codes.h`，并保证 `ctest` 中的 `compat.contract` 与 `unit.error_codes` 通过。
