# 驾驶仿真模块 · 策划书（公路安全性评价系统子模块）
> 版本 v3.0 · 2026-11-18 · 修订说明：驾驶仿真落点为 **`frontend/studio`（Vue 3 公路安全性评价平台）项目页的「驾驶模拟」tab**，三维仿真视窗嵌入页面内，不再单独占一页；`frontend/web`（Cesium 沙盘）不做改动。

---

## 1 模块定位

| 项 | 错误做法 | 当前定位 |
|---|---|---|
| 形态 | 独立 HTML 页面 `frontend/driving-sim/` | `frontend/studio` 内 `SimulationView.vue`（驾驶模拟 tab）嵌三维视窗 |
| 打分 | 页面内自建 6 维加权引擎 | **不自行打分**，只产出指标，由 `safety-microservice` 规则引擎判定 |
| 数据 | 页面内闭环展示 | 仿真指标 → 运行记录 → 安全报告「第 4 章 动态运行安全评价」 |
| 入口 | 独立 URL | 项目页顶部 tab「驾驶模拟」，路由 `#/projects/:id/simulation` |
| 产出 | CSV + 本地评分 | `SimRun.metrics` → 安全评价页生成报告（可导出 docx/pdf） |

一句话：**驾驶仿真负责「跑出数据」，安全评价负责「判分与出报告」。**

---

## 2 系统架构

```
┌──────────────────────────── 公路安全性评价系统（studio）───────────────────┐
│                                                                          │
│  frontend/studio （Vue 3.5 + Pinia + vue-router hash + Three.js 0.177）    │
│  ├── 项目库 / 系统运维                                                     │
│  └── ProjectShell（项目页 4 个 tab）                                       │
│        ├── 图纸管理 drawings                                               │
│        ├── 三维模型 models                                                 │
│        ├── 驾驶模拟 simulation   ← 本模块                                  │
│        │     ├── SimulationView.vue   工况表单 / 工况卡片 / 运行历史        │
│        │     ├── SimStage.vue         三维视窗 + HUD + 播放控制             │
│        │     └── src/simulation/                                            │
│        │           ├── scenario.ts  工况 → 可执行世界（类型/天气/交通/事件） │
│        │           ├── scene.ts     Three.js 道路、车流、天气、多视角       │
│        │           ├── vehicle.ts   简化车辆动力学                         │
│        │           ├── autopilot.ts ACC / LKA / AEB / LDW                  │
│        │           └── engine.ts    固定步长推进 + 实时指标聚合             │
│        └── 安全评价 safety                                                 │
│                                                                          │
│                           │ SimRun.metrics（真实运行指标）                  │
│                           ▼                                              │
│  safety-microservice （FastAPI :8849）                                    │
│  ├── POST /reports       生成 SafetyReport                                │
│  ├── GET  /rules         规则清单                                         │
│  └── engine/rules/core.py  5 条「动态运行」规则消费仿真指标                 │
│        ├── JTG_B01_speed_compliance   车速符合性   ← over_speed_ratio      │
│        ├── ISO_15622_ttc              碰撞时间     ← min_ttc_sec           │
│        ├── lane_keeping_deviation     车道保持     ← lane_deviation_cm     │
│        ├── l4_takeover_rate           接管频次     ← takeover_count        │
│        └── conflict_event             冲突事件     ← collision             │
└──────────────────────────────────────────────────────────────────────────┘
```

---

## 3 功能范围

| 编号 | 功能 | 说明 | 是否本模块 |
|---|---|---|---|
| F1 | 工况生成 | 依据工况类型/天气/交通密度/设计速度生成可复现世界（种子取自工况 id） | ✅ |
| F2 | 自动驾驶仿真 | ACC/LKA/AEB/LDW 默认全开，输出控制量与时序状态 | ✅ |
| F3 | 手动接管 | 引擎预留 takeover 字段，当前阶段无人工驾驶入口 | ⚠️ |
| F4 | 数据采集 | 30Hz 采样：速度、加速度、TTC、车距、横向偏移 | ✅ |
| F5 | 指标汇总 | 时序数据 → `SimMetric` 聚合指标 | ✅ |
| F6 | 评价联动 | 「基于本次运行生成安全评价」跳转 safety?runId=，指标随运行记录传递 | ✅ |
| F7 | 图表分析 | 页面右栏以指标面板 + 运行日志呈现，暂不引入图表库 | ⚠️ |
| F8 | 安全等级判定 | ❌ 由 `safety-microservice` 规则引擎负责 | ❌ |
| F9 | 报告生成/导出 | ❌ 由微服务 `report/docx_builder.py` 负责 | ❌ |

---

## 4 接口契约

### 4.1 前端内部：仿真引擎 → 视图

```ts
// src/simulation/engine.ts 导出
type SimResult = {
  metrics: {
    avgSpeedKmh: number;      // mean(speed)
    maxSpeedKmh: number;
    lonAccel: number;         // max(|ax|) m/s²
    latAccel: number;         // max(|ay|) m/s²
    minTtcSec: number;        // 无前车时兜底 9.9
    headwaySec: number;       // mean(前车距 / (v/3.6))，无前车兜底 2.5
    laneDeviationCm: number;  // max(|横向偏移|)×100
    brakeCount: number;       // 制动踏板事件（>0.15，2.5s 去抖）
    overSpeedRatio: number;   // speed > 1.05×设计速度 的样本占比
  };
  collision: boolean;         // 前车距 < 2m 或 TTC ≤ 0.2s
  takeover: boolean;
  durationSec: number;
  distanceM: number;
};

// SimulationView 将 SimResult 写入 Pinia：projects.finishRun(runId, result)
// 运行记录 SimRun 即页面右栏与安全评价的数据源
```

### 4.2 前端 → 安全微服务

现有 `POST /reports` 请求体 **缺少仿真指标字段**（`GenerateReportRequest` 只有 project_id / run_id / drawing_ids / road_grade / design_speed_kmh / name）。必须补齐：

```jsonc
// POST /reports  （契约扩展）
{
  "project_id": "p-20261113-170653-niv3",
  "run_id": "run-8f3a",
  "road_grade": "expressway",
  "design_speed_kmh": 120,
  "name": "G5 京昆高速 K128 段 · 动态运行评价",
  "simulation": {
    "avg_speed_kmh": 96.4,
    "max_speed_kmh": 128.2,
    "over_speed_ratio": 0.083,
    "min_ttc_sec": 1.6,
    "headway_sec": 1.9,
    "lane_deviation_cm": 12.5,
    "lon_accel_ms2": 3.4,
    "takeover_count": 1,
    "collision": false,
    "weather": "rain",
    "traffic": "medium"
  }
}
```

**后端缺口**（需修改 2 处）：

1. `app/models.py` 新增 `SimulationMetrics`，并挂到 `GenerateReportRequest.simulation`
2. `app/main.py` 构造 `EvaluationContext` 时透传这 9 个字段

修改后，规则引擎自动激活 5 条动态规则；未传 `simulation` 时保持现状（动态规则因输入为 `None` 而跳过，记为合格）。

> studio 当前安全评价页使用 Pinia 本地报告生成；上述契约已在 `safety-microservice` 就绪，接入时按此提交即可。

### 4.3 指标 → 规则字段映射表（口径）

| 仿真指标（studio） | 单位 | 计算口径 | 评价上下文字段 | 消费规则 |
|---|---|---|---|---|
| 平均速度 `avgSpeedKmh` | km/h | `mean(speed)` | `avg_speed_kmh` | 报告展示 |
| 最高速度 `maxSpeedKmh` | km/h | `max(speed)` | `max_speed_kmh` | 报告展示 |
| 超速率 `overSpeedRatio` | — | `count(speed > 1.05×设计速度)/N` | `over_speed_ratio` | 车速符合性 |
| 最小 TTC `minTtcSec` | s | `min(ttc, ttc<∞)`，无前车兜底 9.9 | `min_ttc_sec` | 碰撞时间 |
| 平均车头时距 `headwaySec` | s | `mean(前车距 / (v/3.6))`，无前车兜底 2.5 | `headway_sec` | 报告展示 |
| 最大横向偏移 `laneDeviationCm` | cm | `max(|laneOffset|)×100` | `lane_deviation_cm` | 车道保持 |
| 最大纵向加速度 `lonAccel` | m/s² | `max(|ax|)` | `lon_accel_ms2` | 报告展示 |
| 接管 `takeover` | bool | 自动→手动切换（当前未启用） | `takeover_count` | 接管频次 |
| 最大横向加速度 `latAccel` | m/s² | `max(|ay|)` | — | 报告展示 |
| 制动次数 `brakeCount` | 次 | 制动踏板 >0.15 且 2.5s 去抖 | — | 报告展示 |
| 是否碰撞 `collision` | bool | 前车距 < 2m 或 TTC ≤ 0.2s | `collision` | 冲突事件 |
| 天气 | 枚举 | 工况配置 | `weather` | TTC 阈值修正 |
| 交通密度 | 枚举 | 工况配置 | `traffic` | 报告展示 |

> **关键点**：`weather` 直接影响 TTC 阈值（`TTCRule.WEATHER_MULTIPLIER`：rain ×1.2、fog ×1.5），因此仿真工况的天气必须一并回传，否则评分口径不一致。

---

## 5 与既有规则引擎的对应关系

动态规则**已经实现**，无需新增：

| rule_id | 规范 | 阈值来源 | 仿真数据不足时 |
|---|---|---|---|
| `JTG_B01_speed_compliance` | JTG B01 + 项目限速 | 超速率分档 0/5/10/20% | `over_speed_ratio=None` → 跳过记 100 |
| `ISO_15622_ttc` | ISO 15622 | 公路等级基线 × 天气系数 | `min_ttc_sec=None` → 跳过记 100 |
| `lane_keeping_deviation` | 行业共识 | 高速 15cm … 乡村 25cm | 同上 |
| `l4_takeover_rate` | L4 验收 | 0/1/2/5 次分档 | 同上 |
| `conflict_event` | 事故预警 | 碰撞即 0 分 | `collision=None` → 记 100 |

权重已在 `WEIGHT_TABLE` 中按 5 种公路等级配置，仿真指标对应权重合计约 **0.42~0.50**，是报告中占比最高的一组。

---

## 6 UI 集成方案

### 6.1 路由与入口

```
#/login                              登录
#/                                   项目库
#/projects/:id/drawings              项目 · 图纸管理
#/projects/:id/models                项目 · 三维模型
#/projects/:id/simulation            项目 · 驾驶模拟  ← 本模块
#/projects/:id/safety                项目 · 安全评价
```

入口即项目页顶部 tab「驾驶模拟」，由 `ProjectShell.vue` 提供，无独立页面。

### 6.2 页面布局（SimulationView）

```
┌────────────────────────────────────────────────────────────┐
│ 项目名 / 驾驶模拟                                   用户徽章 │
│ [图纸管理] [三维模型] [驾驶模拟] [安全评价]                   │
├───────────────────────────────────────┬────────────────────┤
│ 驾驶模拟仿真          [新建工况][AI 生成] │ 运行 · xxxxxx       │
│ ┌───────────────────────────────────┐ │ 状态 chip / 进度条   │
│ │ Three.js 三维视窗（400px）          │ │ 仿真指标 6 项        │
│ │ HUD：速度 TTC 前车距 进度 行驶里程   │ │ [生成安全评价 →]     │
│ │ 控制：暂停/继续 重置 倍速 切换视角   │ │ 运行日志（实时）      │
│ └───────────────────────────────────┘ │                    │
│ 工况卡片（执行仿真 / 删除）             │                    │
│ 历史仿真运行                            │                    │
└───────────────────────────────────────┴────────────────────┘
```

交互流程：
1. 选中工况 → 视窗即时预览该工况场景（静止）；
2. 点击「执行仿真」→ Pinia `startRun({ auto:false })` 建运行记录，引擎装载工况并运行；
3. 引擎按固定步长推进，每 500ms 回传进度，C3 类告警写入运行日志；
4. 达到 `durationSec` → `finishRun` 写入真实 `SimMetric`，右栏展示指标；
5. 「基于本次运行生成安全评价 →」跳转 `safety?runId=`。

### 6.3 目录结构

```
frontend/studio/src/
├── views/SimulationView.vue        # 驾驶模拟页：工况/运行历史/指标/日志
├── components/sim/SimStage.vue     # 三维视窗 + HUD + 播放控制
├── simulation/
│   ├── scenario.ts                 # SimScenario → ScenarioSpec（道路/天气/交通/事件）
│   ├── scene.ts                    # Three.js 场景与多视角相机
│   ├── vehicle.ts                  # 车辆动力学
│   ├── autopilot.ts                # ACC/LKA/AEB/LDW
│   └── engine.ts                   # 固定步长循环 + 指标聚合 + 事件回调
└── stores/projects.ts              # SimRun：startRun / updateRun / pushRunLog / finishRun
```

`frontend/web`（Cesium 沙盘）与 `frontend/driving-sim`（已删除的独立页面）均不再承载本模块。

---

## 7 数据流时序

```
用户                SimulationView          SimulationEngine        Pinia / 安全评价
 │  选中工况         │                        │                       │
 ├─────────────────▶ │ buildScenarioSpec      │                       │
 │                  ├───────────────────────▶│ 建模（道路/车流/天气）  │
 │  点击「执行仿真」  │ startRun(auto:false)   │                       │
 ├─────────────────▶ ├───────────────────────▶│ 固定步长推进 + ADAS    │
 │                  │◀── tick / log / alert ──┤ 30Hz 采样             │
 │  到达时长         │                        │                       │
 │                  │◀──── SimResult ────────┤ 聚合真实指标           │
 │                  ├──── finishRun(metrics) ───────────────────────▶ │
 │                  │  「生成安全评价」→ safety?runId=                  │
 │  ◀── 指标/日志 ───┤                        │                       │
```

---

## 8 实施阶段

| 阶段 | 内容 | 交付物 | 状态 |
|---|---|---|---|
| P0 | 后端补 `simulation` 入参 | `models.py` / `main.py` | 已完成 |
| P0 | studio 仿真引擎 + 三维视窗 + 播放控制 | `src/simulation/*` / `SimStage.vue` | 已完成 |
| P0 | 驾驶模拟页接入真实运行与指标 | `SimulationView.vue` / `projects.ts` | 已完成 |
| P0 | 清理错误落点（web / 独立页面） | `frontend/web` 回滚、`frontend/driving-sim` 删除 | 已完成 |
| P1 | 项目几何接入场景 | 用项目 bbox/地形高度替换平面路面 | 待办 |
| P1 | ADAS 开关与人工接管 UI | 打通 `setAdasEnabled` / takeoverCount | 待办 |
| P1 | 多工况批量仿真 | 批量执行 + 报告对比 | 待办 |
| P2 | 报告第 4 章图表嵌入 | docx_builder 插入时序图 | 待办 |

---

## 9 风险与降级

| 风险 | 触发条件 | 降级策略 |
|---|---|---|
| 安全微服务未启动 | 生成报告接口不可用 | 安全评价页提示，运行记录与指标仍保留 |
| 项目无地形数据 | `project.status !== 'ready'` | 使用平面占位路面，报告标注「几何为占位」 |
| 仿真时长过短 | 工况 `durationSec < 10` | 表单限制最小 10s；运行仍可完成 |
| 无前车数据 | 全程无同车道前车 | TTC 兜底 9.9s、车头时距兜底 2.5s，规则按安全值处理 |
| WebGL 不可用 | 浏览器禁用硬件加速 | 视窗空态提示，运行记录仍可创建 |
| 工况缺省 | 项目无工况 | 页面引导「AI 一键生成 5 工况」 |

---

## 10 验收标准

1. 项目页顶部 tab 可见「驾驶模拟」，进入后同在项目外壳内，不跳独立页面；
2. 选中工况后三维视窗显示道路、车流与天气，支持暂停/继续/重置/倍速/切换视角；
3. 点击「执行仿真」后：进度条实时推进、HUD 速度/TTC/前车距变化、日志记录真实事件；
4. 完成后右栏展示 6 项真实指标（非随机值），「基于本次运行生成安全评价 →」可跳转；
5. `frontend/web` 无驾驶仿真相关改动，`frontend/driving-sim` 独立页面已删除。
