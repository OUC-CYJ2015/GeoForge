# 基线采集与迁移（Phase 0 起）

> 旧项目 `ZcGisWorker` 只作为行为基线，不成为运行时依赖。采集结果写入 [manifest.json](../fixtures/baseline/manifest.json)，对比工具见 [compare_metrics.py](../tests/compat/compare_metrics.py)。

## 0. 当前状态

Phase 0 已完成（契约、错误码、兼容框架），基线采集延后为 Phase 2 前置项；Phase 1 已完成，Phase 2 进行中：

- 已采集 **0/4** 用例，`manifest.json` 中 `captured` 均为 `null`；
- 脚本、清单、指标模板、对比器与结构校验均已就绪（`compat.baseline` 通过）；
- 上次试跑 `image-small` 失败，原因是运行环境的数据源与代理冲突：天地图直连返回 200、经 `127.0.0.1:7890` 代理返回 418；谷歌必须走代理才能访问；
- 解除阻塞：关闭系统代理后采天地图，或保留代理并把数据源切到谷歌，二者择一；
- 旧 DLL 对照夹具（`tin_oracle`）因版本不匹配与内部访问违例被隔离为跳过状态，待可用配套 DLL 后启用。

进入 Phase 2 的语义对比前，必须先补齐 4 个用例，或明确改为「按规范验收、放弃兼容对齐」。

## 1. 前置条件

旧程序为 CEF 桌面壳，`--mode` 只能预填界面参数，**必须人工点击“下载”**完成采集。已部署的可用副本：

```
F:\DnnGisWorker\x64\Release\
├─ DnnGisWorker.exe
├─ proj.db                 # 投影
├─ egm2008-1.pgm           # 高程
├─ DnmFileIO2019.dll       # DNM 写出（仅 Windows）
├─ EiTinMesher8.dll        # 构网（仅 Windows）
└─ ...                     # CEF / GDAL / OpenSSL 运行时
```

另外需要：

- 可访问天地图或对应数据源的网络（或已有瓦片缓存）；
- 旧程序的资源令牌由宿主传入 `--token`，本仓库不保存任何令牌，不得把令牌写入文档、脚本或清单。

## 2. 采集步骤

1. 为用例准备输出目录，例如 `fixtures/baseline/cases/image-small/`。
2. 启动旧程序：

   ```powershell
   & 'F:\DnnGisWorker\x64\Release\DnnGisWorker.exe' --mode 2 --path '<已导出的区域 json>'
   ```

3. 在界面中确认层级、数据源、输出路径，点击“下载”，等待任务完成；mode 0 成功后程序自动关闭，其余模式需手动关闭窗口。
4. 关闭后运行采集脚本，归集产物哈希并回写清单：

   ```powershell
   .\tests\compat\tools\capture_baseline.ps1 -CaseId image-small -Mode 2 -Path '<区域 json>'
   ```

5. 检查 `fixtures/baseline/manifest.json` 中该用例的 `captured` 是否已填充。

## 3. 用例清单

`fixtures/baseline/manifest.json` 预置四类用例，`captured` 为 `null` 表示尚未采集：

| 用例 | 旧入口 | 说明 |
| --- | --- | --- |
| `image-small` | `--mode 2 --path <json>` | 小范围影像，`level` 16 |
| `dnm-small` | `--mode 0 --path <输出路径>` | 输出路径即 `--path` |
| `brd-small` | `--mode 1 --path <输出路径>` | 建筑 / 水面矢量 |
| `mesh-small` | 无 `--mode`，界面“导出MESH” | `--path` 传输出目录 |

旧程序没有可用的无头 CLI，因此本清单只记录“输入 + 产物 + 哈希”，不承诺自动重跑。

## 4. 清单结构

```json
{
  "version": 1,
  "legacy": { "exe": "...", "requiredRuntimeFiles": ["proj.db", "egm2008-1.pgm"] },
  "cases": [
    {
      "id": "image-small",
      "mode": 2,
      "input": "fixtures/baseline/legacy/image-small.json",
      "captured": {
        "at": "2026-11-05T12:00:00+08:00",
        "legacyExeSha256": "...",
        "artifacts": [
          { "path": "output.jpg", "bytes": 1234, "sha256": "..." }
        ]
      }
    }
  ]
}
```

## 5. 语义对比指标

字节级一致不是验收标准，按产物类型比较语义指标：

| 产物 | 指标 | 判定 |
| --- | --- | --- |
| DNM / MESH | 包围盒 | 绝对误差 ≤ 1 mm |
| DNM / MESH | 顶点数、三角形数 | 精确相等 |
| DNM / MESH | 表面积 | 相对误差 ≤ 1e-3 |
| MESH | 高程采样点 | 绝对误差 ≤ 1e-3 m |
| BRD | 实体数、要素类型 | 精确相等 |
| BRD | 包围盒、面积 | 绝对误差 ≤ 1 mm；面积相对 ≤ 1e-3 |
| 影像 | 尺寸 | 精确相等 |
| 影像 | 地理范围 | 绝对误差 ≤ 1 像素对应地面距离 |
| 影像 | 像素差异 | 平均差 ≤ 1%，且无整块缺失瓦片 |

对比器 `compare_metrics.py` 只消费指标 JSON，不解析产物；DNM / MESH / BRD / 影像的语义指标解析器尚未实现，当前只能对比外部工具生成的指标 JSON。整数指标精确比较，浮点指标按 `atol/rtol` 判定。

### 5.1 指标模板与采集产物

每类用例的指标键与容差固化在 [metrics/index.json](../fixtures/baseline/metrics/index.json)，采集脚本按 `primaryExtensions` 选主产物并自动生成 `metrics/<case>.json`：

| 用例 | 指标键 | 默认容差 |
| --- | --- | --- |
| `image-small` | `width` `height` `bands` `bbox_wgs84` `missing_tiles` | `atol=1.0`、`rtol=1e-3` |
| `dnm-small` | `bbox_projected` `vertexCount` `triangleCount` `areaM2` | `atol=0.001`、`rtol=1e-3` |
| `brd-small` | `featureCount` `vertexCount` `bbox_projected` `areaM2` | `atol=0.001`、`rtol=1e-3` |
| `mesh-small` | `bbox_wgs84` `vertexCount` `triangleCount` `areaM2` `minAngleDeg` `maxElevationError` | `atol=0.001`、`rtol=1e-3` |

`artifact`（`bytes`、`sha256`）由采集脚本立即回填；语义指标先保持 `null`，待 Phase 2 剩余项的 DNM/MESH/BRD/影像解析器补齐，避免用文件大小冒充几何结果。

采集后按用例运行对比：

```bash
python tests/compat/compare_metrics.py fixtures/baseline/metrics/mesh-small.json out/job-mesh/metrics.json --atol 0.001 --rtol 1e-3
```

`compat.baseline`（CTest）只校验清单、模板与已采集指标的完整性，不要求已采集。

## 6. 迁移顺序

1. 旧项目打 tag `legacy-baseline`，保持可构建、可运行。
2. 采集小范围基线（DNM / MESH / JPG / BRD）。
3. 按“纯算法 → 管线 → 平台适配 → 外壳”迁移：投影、几何、quantized-mesh、BRD 先行。
4. 每阶段用语义对比验收，全部通过后归档旧项目。

## 7. 已知风险

- `DnmFileIO2019.dll` / `EiTinMesher8.dll` 闭源且仅 Windows。**已决策不接入**（Eicad DNM 适配器取消，见 README §14）：DNM 用自有 v1，MESH 用内置 CDT。
- 旧程序的瓦片下载受网络与令牌影响，同一区域多次采集可能不一致；对比时应固定数据源并使用缓存。
- 旧程序 `--mode` 无法无头执行，基线采集需要人工操作，不适合放进 CI；基线采集已决策放弃，见 README §14。
- 旧项目的区域坐标是投影坐标，与新契约的 WGS84 经纬度语义不同，迁移时不能直接比较数值。
