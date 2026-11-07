# GeoForge 数据格式

> 本文列出 GeoForge 读写的三类二进制格式：DNM v1（数模网格）、quantized-mesh（地形瓦片）、BRD v2（矢量轮廓）。均为显式小端。

## 1. DNM v1（自有数模格式）

定义：`core/dnm/include/geoforge/dnm/dnm.h`。自有格式，不依赖 Windows-only 的 Eicad `DnmFileIO`。

```
8 字节  magic "GFDNM1\0\0"
u32     version = 1
u32     crsId                    # 坐标系标识
f64     centralMeridian          # 中央子午线
f64     minLon / maxLon / minLat / maxLat
u32     vertexCount
u32     triangleCount
顶点    vertexCount × (f64 x, f64 y, f32 z)   # 投影坐标米 + 高程米
三角形  triangleCount × (3 × u32 顶点索引)
```

- 读写：`DnmV1Writer` / `readDnmV1`；格式错误返回 `false` 并写 `err`。
- 可替换写出器接口 `IDnmWriter`，Eicad 适配器（`GEOFORGE_WITH_EICAD`）可实现同一接口。

## 2. quantized-mesh-1.0（地形 MESH）

定义：`core/terrain/quantized_mesh/include/geoforge/qmesh/types.h`，编解码在 `codec.cpp`。遵循 Cesium quantized-mesh-1.0 规范。

```
88 字节头
  f64×3   瓦片中心 ECEF
  f32×2   minimumHeight / maximumHeight（米）
  f64×4   包围球中心 ECEF + 半径
  f64×3   地平线遮挡点 ECEF
顶点数据
  u32 vertexCount
  u/v/h   各 vertexCount 个量化值（0..32767），zigzag + delta 变长编码
三角形
  u32 triangleCount
  3×triangleCount 个索引（高位 watermark 变长编码）
边界索引
  西/南/东/北：各 u32 count + count 个 u32 索引
扩展段
  u8 extensionId + u32 length + length 字节 payload
```

GeoForge 写出的瓦片带两条扩展：

| extensionId | 内容 | 用途 |
| --- | --- | --- |
| `1` | 顶点法线（每存活顶点 3 字节） | CesiumJS 光照 / 预览 |
| `0x47` | 32 字节小端 `f64 minLon, maxLon, minLat, maxLat` | GeoForge 自定义经纬度边界；`CutMesh` 据此反量化输入瓦片，缺失或长度 ≠32 时返回 `Data` 错误 |

- 编码前置校验：`u/v/h` 等长、索引数为 3 的倍数、三角形与边界索引 `< vertexCount`；
- 解码全程边界检查，失败写 `err`；
- 旧版无 `0x47` 扩展的 `.mesh` 不能被 `CutMesh` 切分，需用新版 `ExportMesh` 重新生成。

## 3. BRD v2（建筑 / 水系轮廓）

定义：`core/vector/brd.h`。

```
3 字节  magic "RBD"
u32     version = 2
u64     regionCount
每区域（version > 1）
  i32   type        # 0 = Building，1 = Water
  f64   elv         # 建筑高度 / 水位高程
  u64   pointCount
  点    pointCount × (f64 x, f64 y)
```

- `version == 1` 时无 `type` 字段，按 Building 读取（向后兼容）；
- 读写：`BrdFile::save` / `BrdFile::load`，错误信息写入 `BrdFile::error`；
- 数据源：`DownloadBrd` 支持 Overpass API 与本地 GeoJSON 两种来源。

## 4. 作业 / 事件 / 结果 JSON

非二进制契约见：

- [job-schema.md](job-schema.md) 与 [job.schema.json](job.schema.json)：六类作业字段、`mesh` 参数、`holes` / `breaklines` / `retry`；
- [event.schema.json](event.schema.json)：进度 / 日志事件；
- [result.schema.json](result.schema.json)：作业结果与产物清单。
