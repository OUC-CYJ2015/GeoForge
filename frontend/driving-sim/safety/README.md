# GeoForge · 公路安全性评价模块 策划文档

> 版本：v1.0 · 日期：2026-11-18 · 作者：GeoForge Team
> 适用范围：与 `frontend/driving-sim` 驾驶仿真系统配套运行，面向公路路线设计审查、ADAS 验证、驾驶行为评估场景。

---

## 1 需求背景

公路安全性评价（Highway Safety Evaluation）是交通工程中对已建/拟建公路进行安全等级认定的核心手段。现有主流体系（美国 HSM / 中国 JTG D50 / 欧盟 Road Safety Inspection）均依赖静态线形验算，缺乏与**真实驾驶仿真**结合的动态评价能力。本模块定位为：

| 对比维度 | 传统 HSM | 本模块 |
|---------|---------|-------|
| 输入 | 道路几何参数 + 事故历史 | **驾驶仿真时序数据** + 道路几何 + 环境 |
| 方法 | 回归模型 | **6 维度加权指标** + 交通冲突识别 |
| 输出 | 单一安全等级 | **多维度雷达图 + 冲突热力图 + ADAS 介入报告** |
| 适用 | 工可研/初步设计 | 施工图审查、ADAS 验证、驾驶行为对比 |

## 2 总体设计

### 2.1 模块位置

```
driving-sim/                         ← 已存在的驾驶仿真基座
├── src/
│   ├── recorder.js                  ← 时序数据记录
│   ├── autopilot.js                 ← ADAS 控制
│   └── ...
│
└── safety/                          ← 本策划新增
    ├── README.md                    ← 本文件
    ├── safety-engine.js             ← 评价引擎（核心）
    ├── thresholds.js                ← 阈值/权重配置
    ├── report-builder.js            ← 报告格式化（Markdown/JSON）
    └── safety-charts.js             ← 评价专用图表（雷达/热力/箱线）
```

### 2.2 指标体系（6 大维度）

| 维度 | 代码 | 含义 | 核心指标 |
|-----|------|-----|---------|
| **运行安全** | `ops_safe` | 车辆运行状态是否稳定 | 速度超限率、急加速/急减次数、速度变异系数 |
| **冲突安全** | `conflict_safe` | 交通冲突（接近碰撞事件）严重程度 | 最小 TTC、冲突次数（TTC<3s）、最大制动强度 |
| **跟车安全** | `car_follow` | 跟车距离是否充足 | 车头时距 THW 均值、THW<1s 占比 |
| **车道安全** | `lane_safe` | 车道保持质量 | 车道偏离次数、最大横向偏移、横摆角速度方差 |
| **环境安全** | `env_safe` | 天气/摩擦/能见度对安全的约束 | 摩擦系数加权、能见度约束下的安全速度符合性 |
| **ADAS 效能** | `adas_eff` | ADAS 介入是否有效避免碰撞 | AEB 介入次数、介入时 TTC 均值、成功避免碰撞率 |

### 2.3 加权评分模型

```
SafetyIndex = 100 - Σ (w_i × Penalty_i)

其中：
  Penalty_i = 维度 i 的扣分（0~100，越高越危险）
  w_i ∈ [0,1]，默认权重：
    ops_safe      = 0.20
    conflict_safe = 0.25    ← 最高权重，交通冲突是核心
    car_follow    = 0.15
    lane_safe     = 0.15
    env_safe      = 0.10
    adas_eff      = 0.15
```

> **可配置权重**：不同场景类型（高速/城快/乡村/路口）采用不同权重模板，见 4.1。

### 2.4 安全等级划分（对标 GB 51358-2019）

| 等级 | 区间 | 含义 | 建议 |
|-----|-----|-----|-----|
| **A 优秀** | ≥ 90 | 线形与运行均安全，仅零星低风险事件 | — |
| **B 良好** | 75 – 89 | 整体安全，存在可容忍的一般风险点 | 关注预警事件 |
| **C 一般** | 60 – 74 | 存在需整改的安全隐患 | 建议优化线形或限速 |
| **D 危险** | 40 – 59 | 存在显著事故风险 | 必须整改 |
| **E 极危险** | < 40 | 运行条件恶劣，极易发生事故 | 封闭 / 立即整改 |

---

## 3 详细设计 · 指标计算口径

### 3.1 维度一：运行安全 `ops_safe`

| 指标 | 单位 | 公式/定义 | 扣分规则 |
|-----|-----|---------|---------|
| SpeedExceedRate | % | `(speedKmh > 1.05×speedLimit) 的样本占比` | 每 1% 扣 0.5 分，上限 30 |
| HardAccelCount | 次 | `ax > 3.0 m/s²` 的事件数（>2s 间隔算新事件） | 每 1 次扣 3 分 |
| HardBrakeCount | 次 | `ax < -4.0 m/s²` 的事件数 | 每 1 次扣 4 分 |
| SpeedCOV | — | `std(speedKmh) / mean(speedKmh)`，仅在 speed>20 时段 | COV>0.3 扣 15 分 |
| SpeedingRatio | — | `mean(speedKmh) / speedLimit` | >0.95 不扣，>1.05 扣 10，>1.15 扣 25 |

### 3.2 维度二：冲突安全 `conflict_safe`

| 指标 | 单位 | 公式/定义 | 扣分规则 |
|-----|-----|---------|---------|
| MinTTC | s | 全程 `min(ttc)`（ttc 为正且 finite） | <0.5 → 30 分；0.5~1.0 → 20；1.0~2.0 → 10；>3.0 → 0 |
| ConflictCount | 次 | `ttc < 3.0s` 的独立冲突事件（ttc 回升到 >5s 视为事件结束） | 每 1 次扣 5 分 |
| MaxBrakeIntensity | — | `max(|ax|)` 出现在制动阶段的样本 | >7 m/s² 扣 15 分 |
| PEDConflict | 次 | 特殊事件行人横穿时的 TTC | 每次 PED 事件额外扣 15 分 |

### 3.3 维度三：跟车安全 `car_follow`

| 指标 | 单位 | 公式/定义 | 扣分规则 |
|-----|-----|---------|---------|
| MeanTHW | s | `mean(frontDistance / (speed/3.6))`（仅 leadingVehicle 存在时） | <1.0 → 20；1.0~2.0 → 10；>2.5 → 0 |
| THWViolationRate | % | `THW < 1.0` 的样本占比（有前车时） | 每 1% 扣 0.8 分，上限 40 |
| ClosestDistance | m | `min(frontDistance)` | <5 扣 25；<10 扣 10；≥20 扣 0 |

### 3.4 维度四：车道安全 `lane_safe`

| 指标 | 单位 | 公式/定义 | 扣分规则 |
|-----|-----|---------|---------|
| LaneDepartCount | 次 | `abs(y_offset) > laneWidth/2` 的独立偏离事件 | 每 1 次扣 5 分 |
| MaxLateralOffset | m | `max(abs(y_offset))` | >1.0m 扣 15 |
| YawRateVar | (rad/s)² | `var(yawRate)` | >0.05 扣 10 |
| SteeringJerk | — | `|steering(t) - steering(t-1)|` 超过阈值的次数 | 每 1 次扣 2 分 |

### 3.5 维度五：环境安全 `env_safe`

| 指标 | 单位 | 公式/定义 | 扣分规则 |
|-----|-----|---------|---------|
| FrictionCompliance | — | `mean(ax) <= 0.8×friction×g` 全程满足率 | 每 1% 不满足扣 0.5 分 |
| VisibilityCompliance | — | `speedKmh <= visibility×3.6/5` 满足率（能见度/安全速度规则） | 每 1% 不满足扣 0.8 分 |
| WeatherPenalty | — | 天气本身的基础扣分 | 晴 0；多云 3；小雨 8；雾天 15；夜间 10 |

### 3.6 维度六：ADAS 效能 `adas_eff`

| 指标 | 单位 | 公式/定义 | 扣分规则（**效能差→扣分**） |
|-----|-----|---------|---------|
| AEBInterveneCount | 次 | AEB 触发次数 | 不扣分，作为输入指标 |
| AEBInterveneTTC | s | AEB 触发时 TTC 均值 | **>1.0s → 效能差，扣 5 分**（太早刹车浪费通行效率） |
| CrashAvoidRate | — | `(理论碰撞次数 - AEB 后碰撞次数) / 理论碰撞次数` | <0.6 → 扣 15；0.6~0.9 → 5；=1.0 → 0 |
| ADASOffImpact | — | 关闭 ADAS 后冲突次数增量与开启时比值 | **增量 > 200% → ADAS 有效，加分**；增量 < 50% → ADAS 冗余，扣 10 |

---

## 4 接口设计 · Safety Engine

### 4.1 配置对象 `SafetyConfig`

```typescript
interface SafetyConfig {
  weights: {
    ops_safe:      number;   // 运行安全
    conflict_safe: number;   // 冲突安全
    car_follow:    number;   // 跟车安全
    lane_safe:     number;   // 车道安全
    env_safe:      number;   // 环境安全
    adas_eff:      number;   // ADAS 效能
  };
  thresholds: {
    hardAccel:        number;   // m/s²，默认 3.0
    hardBrake:        number;   // m/s²，默认 -4.0
    ttcConflict:      number;   // s，默认 3.0
    ttcCritical:      number;   // s，默认 1.0
    thwViolation:     number;   // s，默认 1.0
    speedExceedRatio: number;   // 默认 1.05 (5%)
    laneDepartRatio:  number;   // 默认 0.5 (半车道)
  };
  weather: 'clear' | 'cloudy' | 'rain' | 'night' | 'fog';
  friction: number;            // 摩擦系数，默认 1.0
  visibility: number;           // m，默认 5000
  scenarioType: 'highway' | 'urban' | 'rural' | 'intersection';
}
```

### 4.2 输入 DTO · `SafetyInput`

```typescript
interface SafetyInput {
  samples: Array<{
    t:              number;    // 仿真时刻 s
    speedKmh:       number;
    ax:             number;    // 纵向加速度 m/s²
    ay:             number;    // 横向加速度 m/s²
    brake:          number;    // 制动踏板 0-1
    throttle:       number;
    ttc:            number;    // 与前车 TTC s（Infinity 表示无车）
    frontDistance:   number;    // m（Infinity 表示无车）
    speedLimit:     number;    // km/h
    steeringDeg:    number;    // 方向盘转角 °
    yawRate?:       number;    // 横摆角速度 rad/s（可选）
    laneOffset?:    number;    // 横向偏离车道中心 m（可选）
    gear:           string;
  }>;
  events: Array<{
    ts:   number;
    level: 'info' | 'warn' | 'danger';
    text: string;
    type?: 'aeb_triggered' | 'pedestrian' | 'cutin' | 'brake_event' | ...;
  }>;
  scenarioMeta: {
    laneWidth: number;
    speedLimit: number;
    weather: string;
    type: string;
  };
  adasToggleHistory?: Array<{ t: number; adasOff: boolean }>;
}
```

### 4.3 输出 DTO · `SafetyReport`

```typescript
interface SafetyReport {
  generatedAt:     string;     // ISO 时间戳
  scenarioLabel:   string;
  totalDuration:   number;     // s
  totalDistance:   number;     // m

  // ============ 6 维扣分 ============
  dimensions: Record<DimCode, {
    penalty:    number;   // 该维扣分 0-100
    score:      number;   // 该维得分 = 100 - penalty
    details:    Array<{
      indicator:    string;
      value:        number;
      unit:         string;
      threshold:    string;
      penaltyAdd:   number;   // 该指标贡献的扣分
    }>;
  }>;

  // ============ 综合评分 ============
  safetyIndex:     number;     // 0-100 综合安全指数
  safetyLevel:     'A'|'B'|'C'|'D'|'E';
  levelLabel:      string;
  gradeBreakdown:  Record<string, number>;  // 各等级事件占比

  // ============ 冲突画像 ============
  conflicts: Array<{
    t:             number;    // s
    ttc:           number;    // s
    severity:       'critical'|' serious'|'moderate'|'minor';
    triggerType:    string;   // brake / cutin / pedestrian / obstacle
  }>;

  // ============ ADAS 效能 ============
  adas: {
    aebInterveneCount: number;
    aebMeanTTC:        number;
    crashAvoidRate:    number;
    verdict:           string;    // "有效" / "一般" / "冗余"
  };

  // ============ 关键风险点 ============
  hotspots: Array<{
    posT:           number;
    posX:           number;      // 假设沿道路位置 m
    riskType:       string;
    riskValue:      number;
    recommendation: string;
  }>;

  // ============ 图表序列（直接喂 ECharts） ============
  chartData: {
    radar:     { indicator: Array<{name:string;max:number}>; value: number[] };
    timeline:  Array<{ t:number; risk:number; level:string }>;
    box:       Array<{ dim:string; values:number[] }>;
    compliance:Array<{ indicator:string; compliant:number; total:number }>;
  };
}

type DimCode = 'ops_safe'|'conflict_safe'|'car_follow'|'lane_safe'|'env_safe'|'adas_eff';
```

### 4.4 主入口签名

```javascript
// safety-engine.js
export class SafetyEngine {
  constructor(config: SafetyConfig);
  evaluate(input: SafetyInput): SafetyReport;
  /** 批量多工况对比 */
  evaluateBatch(inputs: SafetyInput[]): Array<{ scenario: string; report: SafetyReport }>;
}
```

---

## 5 数据字典 · 指标字段来源

| 输出指标 | 字段 | 计算 / 来源 | 依赖输入字段 |
|---------|------|-----------|------------|
| MinTTC | 系统计算 | `min(samples.ttc where isFinite)` | `ttc` |
| MeanTHW | 系统计算 | `mean(frontDistance / (speedKmh/3.6))` 有前车时 | `frontDistance`, `speedKmh` |
| SpeedExceedRate | 系统计算 | `count(speedKmh > 1.05×speedLimit) / count` | `speedKmh`, `speedLimit` |
| HardBrakeCount | 系统计算 | 事件检测（ax<-4 且持续>0.3s，间隔>2s 算新事件） | `ax` |
| AEBInterveneCount | 系统计算 | `count(events where type==='aeb_triggered')` | `events[].type` |
| WeatherPenalty | 查表 | `thresholds.weatherPenalty[weather]` | `config.weather` |
| LaneDepartCount | 系统计算 | `count(abs(laneOffset) > laneWidth/2)` | `laneOffset`, `scenarioMeta.laneWidth` |

**缺失字段的降级策略**（按 ExperienceRecall 经验：不确定项必须收敛为可执行分支）：

| 缺失字段 | 降级行为 | 影响 |
|---------|---------|------|
| `laneOffset` | 用 `ay` 推断横向偏移积分 | 车道安全维度精度下降，扣分偏保守 |
| `yawRate` | 用 `steeringDeg / wheelbase` 近似 | 同上 |
| `ttc` 全部 Infinity | 冲突安全维度扣分只基于制动事件 | 无前车场景的评价保守 |
| `events` 无 type | 用 level 推断（danger → critical conflict） | ADAS 效能维度无法计算 |
| `scenarioMeta` 缺失 | 从 samples 推断 `speedLimit` 众数，`laneWidth` 默认 3.5 | 输出报告标记 `metaEstimated: true` |

---

## 6 ECharts 图表规格（评价专用）

### 6.1 综合雷达图 `radar`

```javascript
// report.chartData.radar 可直接喂
echarts.setOption({
  radar: {
    indicator: [
      { name: '运行安全',  max: 100 },
      { name: '冲突安全',  max: 100 },
      { name: '跟车安全',  max: 100 },
      { name: '车道安全',  max: 100 },
      { name: '环境安全',  max: 100 },
      { name: 'ADAS效能',  max: 100 }
    ],
    center: ['50%', '55%'], radius: '60%'
  },
  series: [{ type: 'radar', data: [{
    value: report.chartData.radar.value,   // [score1..score6]
    name: '安全得分',
    itemStyle: { color: '#3ee6a0' },
    areaStyle: { opacity: 0.25 }
  }]}]
});
```

### 6.2 风险时序热力图

```javascript
// xAxis: 时间 s; yAxis: 风险类型; color: 风险指数 0~1
echarts.setOption({
  tooltip: { position: 'top' },
  grid: { top: 20, bottom: 40, left: 80, right: 20 },
  xAxis: { type: 'category', data: timeBins, splitArea: { show: true } },
  yAxis: { type: 'category', data: riskTypes },
  visualMap: { min: 0, max: 1, calculable: true, orient: 'horizontal',
               inRange: { color: ['#3ee6a0', '#ffd93d', '#ff6b6b'] } },
  series: [{ type: 'heatmap', data: heatData,
             label: { show: true, formatter: p => p.value[2].toFixed(2) } }]
});
```

### 6.3 六维箱线对比（多工况）

```javascript
// 同一条道路不同 ADAS 开关 / 不同天气的得分分布对比
echarts.setOption({
  tooltip: { trigger: 'item' },
  legend: { data: scenarioLabels },
  xAxis: { type: 'category', data: dimNames },
  yAxis: { type: 'value', name: '安全得分', min: 0, max: 100 },
  series: scenarioLabels.map((label, i) => ({
    name: label, type: 'boxplot',
    data: batchReports.map(r => computeBox(r.dimensions[dim]))
  }))
});
```

### 6.4 合规性仪表盘（速度 / 摩擦 / 能见度）

```javascript
echarts.setOption({
  series: report.chartData.compliance.map((c, i) => ({
    type: 'gauge', center: [`${25 + i*25}%`, '55%'], radius: '60%',
    progress: { show: true, width: 12 },
    axisLine: { lineStyle: { width: 12, color: [[0.6, '#ff6b6b'], [0.85, '#ffd93d'], [1, '#3ee6a0']] } },
    detail: { valueAnimation: true, formatter: v => v + '%' },
    title: { offsetCenter: [0, '80%'] },
    data: [{ value: Math.round(c.compliant / c.total * 100), name: c.indicator }]
  }))
});
```

---

## 7 阈值与权重配置

### 7.1 场景权重模板

| 维度 | 高速 | 城快 | 乡村 | 路口 |
|-----|------|------|------|------|
| ops_safe | 0.20 | 0.15 | 0.20 | 0.10 |
| conflict_safe | 0.30 | 0.25 | 0.20 | 0.30 |
| car_follow | 0.15 | 0.15 | 0.15 | 0.10 |
| lane_safe | 0.10 | 0.15 | 0.15 | 0.15 |
| env_safe | 0.10 | 0.10 | 0.15 | 0.15 |
| adas_eff | 0.15 | 0.20 | 0.15 | 0.20 |

### 7.2 天气惩罚表

| 天气 | friction | visibility(m) | WeatherPenalty |
|-----|----------|---------------|----------------|
| clear | 1.00 | 5000 | 0 |
| cloudy | 0.95 | 3000 | 3 |
| rain | 0.60 | 1200 | 8 |
| night | 0.85 | 400 | 10 |
| fog | 0.50 | 80 | 15 |

---

## 8 实施路线

| 阶段 | 产物 | 依赖 | 时间估计 |
|-----|-----|-----|---------|
| P0 · 评价引擎 | `safety-engine.js` + `thresholds.js` + 单元测试 | `driving-sim recorder` 输出 | 3 人日 |
| P1 · 图表面板 | `safety-charts.js` + driving-sim 评价 Tab | ECharts | 2 人日 |
| P2 · 批量对比 | `evaluateBatch()` + CSV 对比导出 | P0 | 1 人日 |
| P3 · 报告生成 | `report-builder.js` (Markdown/JSON) | P0 | 1 人日 |
| P4 · 实路对标 | 用真实 GPS + OBD 数据反向验证阈值 | 外部数据源 | — |

---

## 9 关键风险 & 决策树

| 风险 | 触发条件 | 应对策略 |
|-----|---------|---------|
| 仿真数据不足 | `ttc` 全部 Infinity | 降级：冲突安全维度仅基于制动事件；报告标记 `degraded: true` |
| 阈值与地区法规冲突 | 例如欧盟 vs 中国的 TTC 阈值不同 | 按 `scenarioType + config.weather` 查表，阈值参数化，见 `thresholds.js` |
| 多车场景冲突识别 | 三车以上穿插 | 对每辆车独立计算 TTC 并取最小 |
| 批量仿真计算量大 | 100 工况 × 1000 时序点 | 前端 Web Worker + 降采样（10Hz → 5Hz） |

---

## 10 术语表

| 术语 | 全称 | 说明 |
|-----|-----|------|
| TTC | Time To Collision | 碰撞时间（s），越小越危险 |
| THW | Time Headway | 车头时距（s），= 车距 / 自车速度 |
| AEB | Automatic Emergency Braking | 自动紧急刹车 |
| LKA | Lane Keeping Assist | 车道保持辅助 |
| ADAS | Advanced Driver Assistance System | 高级驾驶辅助系统 |
| HSM | Highway Safety Manual | 美国公路安全手册 |
| COV | Coefficient Of Variation | 变异系数（标准差/均值） |
