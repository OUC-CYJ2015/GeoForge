# 公路安全性评价平台 · 安全分析评价模块策划

> GeoForge 前端骨架（Studio 的 5 个业务 tab、权限体系、RBAC 角色）已在 `feature/road-safety-eval` 分支落地；本文聚焦**评价模块本身**的深度设计——指标体系、规则引擎、数据模型深化、校审闭环、智能体介入点。

---

## Repository Research

### 已有的基础（不用重做）

| 资产 | 状态 | 说明 |
| --- | --- | --- |
| Studio 前端骨架 | 完整 | 路由 `/projects/:id/` 下 drawings / models / simulation / safety 五个 tab；`ProjectShell.vue` 统一外壳；`ProjectRole` / `PERMS` 权限 key 体系已定义（`safety.generate_report`、`safety.edit_report`、`safety.export_pdf`、`approval.safety_report`、`regulator.force_review`、`regulator.audit_trail`） |
| SafetyView.vue | 完整 UI 壳 | 报告生成、分项指标条、风险点卡片、PDF 导出占位、JSON 下载、历史列表；但**数据全是 store mock**（前端本地 roll） |
| SimulationView.vue | 完整 UI 壳 | 工况列表、AI 一键生成 5 个典型工况、运行控制、日志、指标展示；`goSafety()` 跳转带 runId query |
| SimulationView → SafetyView 衔接 | 有入口 | `goSafety(r)` 跳转 SafetyView 并带 `?runId=` 参数（SafetyView 已在 `generateTargetRunId` 读取） |
| SafetyReport 类型 | 基础版本 | 含 id/projectId/runId/drawingIds/generatedAt/level/totalScore/metrics[]/summary/hazards[]；但缺**状态字段、版本号、审计链、桩号定位** |
| SimRun / SimMetric 类型 | 完整 | avgSpeedKmh / maxSpeedKmh / lonAccel / latAccel / minTtcSec / headwaySec / laneDeviationCm / brakeCount / overSpeedRatio；runId 可跨模块关联 |
| Drawing / RoadModel 类型 | 完整 | Drawing 有 format（pdf/dwg）、category（平面/纵断/横断）、layers；RoadModel 有 kind（road/intersection/terrain）、designSpeedKmh、lanes、lengthKm |
| 安全评价 mock 逻辑 | 硬编码 | `rollSafetyMetrics()` 6 项指标固定权重随机打分；`rollHazards()` 5 类模板随机取 2-4 个；`composeSummary()` 按总分阈值生成三档总结文本 |
| RBAC 体系 | 完整 | owner（业主）/ regulator（监管）/ engineer（工程师）/ project_pmo（负责人）/ viewer（只读）；已预定义**审批**（`approval.safety_report`）和**监管强制整改**（`regulator.force_review`）权限 key |
| driving-sim 前端 | 独立 demo | Three.js 场景 + scenario.js 工况生成器（场景预设/车流/事件/天气）+ ECharts 指标图 + CSV 导出；**与 Studio 无 API 打通** |

### 缺口（本文要补的核心）

1. **评价指标体系不科学**：6 项 mock 指标没有对齐 JTG 规范；权重没有按公路等级/速度调整；没有区分静态（图纸几何）和动态（仿真运行）两个来源。
2. **规则引擎不存在**：只有随机数生成器，没有真正的"从图纸→线形参数→规范比对"管线。
3. **SafetyReport 缺生命周期**：没有 draft → submitted → reviewed → approved → rejected 状态机；没有版本号和审计链。
4. **风险点缺空间精度**：只有 title/category/severity，没有桩号（Kxxx+xxx）/坐标定位——这意味着风险点无法在图纸上标红定位。
5. **智能体（DeepSeek Harness）没有接入设计**：PERMS 里有预留角色，但具体在哪个环节介入、怎么用、输出什么结构化内容——完全空白。
6. **驾驶仿真数据未打通**：driving-sim 导出 CSV → SafetyView 之间没有后端 API；SimulationView 的 run 完成后 → SafetyView 的评价触发完全是手动。
7. **报告结构未设计**：PDF/Word 的章节模板、哪些动态生成、哪些固定——只有前端 JSON 数据结构，没有文档模板设计。

---

## 核心设计

### 一、评价指标体系（对齐 JTG 规范）

将 mock 中的 6 项指标扩展为**三维度、分来源、按规范**的体系。指标分两类来源：**静态几何安全**（来自图纸矢量图层解析 → 线形参数）和**动态运行安全**（来自驾驶仿真 → SimMetric）。第三维度**环境与风险**可以由两者交叉验证得出。

#### 维度 1：静态几何安全（6 项，来源：图纸 GeoJSON 矢量图层解析）

| 指标 | 对应规范条文 | 输入来源 | 评分方法 | 高速权重 | 城市权重 |
| --- | --- | --- | --- | --- | --- |
| 平面线形—圆曲线半径 | JTG D20 §3.1.2 | 图纸道路中心线图层 | 实测半径 / 设计速度要求最小半径 → 比率 | 0.12 | 0.10 |
| 平面线形—缓和曲线长度 | JTG D20 §3.2 | 图纸道路中心线图层 | 实测缓和曲线长 / 规范最小值 → 比率 | 0.08 | 0.07 |
| 纵向线形—最大纵坡 | JTG D20 §3.3.1 | 图纸纵断面图层 / 地形 mesh 高程采样 | 实测纵坡 / 规范最大值 → 反向比率（越接近规范值分数越低） | 0.10 | 0.12 |
| 纵向线形—竖曲线半径 | JTG D20 §3.4 | 图纸纵断面图层 | 实测竖曲线半径 / 规范最小值 → 比率 | 0.08 | 0.07 |
| 横断面—超高与横向力系数 | JTG D20 §4.0 | 图纸横断面图层 | 实测超高值 → 计算横向力系数 → 与允许值比对 | 0.06 | 0.05 |
| 视距—停车/会车/超车视距 | JTG D20 §5 | 图纸平纵面联合 + 地形 mesh 遮挡 | 逐桩号计算视距 → 不满足桩段长度占比 | 0.12 | 0.10 |

#### 维度 2：动态运行安全（6 项，来源：SimMetric + run 日志）

| 指标 | 对应规范/标准 | 输入来源 | 评分方法 | 高速权重 | 城市权重 |
| --- | --- | --- | --- | --- | --- |
| 车速符合性 | JTG B01 限速规定 | SimMetric.avgSpeedKmh / overSpeedRatio | 超速率 0%→100 分，≤5%→85，≤10%→70，>10%→50 | 0.14 | 0.10 |
| 碰撞时间 TTC | ISO 15622 / 行业共识 | SimMetric.minTtcSec | 高速 ≥3.0s→100，城市 ≥2.0s→100，交叉口 ≥1.5s→100；低于阈值线性扣分 | 0.16 | 0.12 |
| 车道保持偏离 | 行业共识 | SimMetric.laneDeviationCm | ≤15cm（高速）/≤20cm（城市）→100；超阈值按比例扣分 | 0.10 | 0.10 |
| 纵向加速度舒适性 | JTG D20 §6 纵向力系数 | SimMetric.lonAccel | 绝对值 ≤1.5m/s²→100；2.5→80；3.0→60；>3.5→40 | 0.08 | 0.08 |
| 接管频次 | L4 行业验收 | run.takeover / run.logs | 0 次→100，1 次→85，2→65，>2→40 | 0.14 | 0.14 |
| 碰撞/冲突事件 | 行业事故预警 | run.collision + 日志 severity | 无碰撞→100，1 次临界冲突→60，碰撞→0 | 0.10 | 0.10 |

#### 维度 3：环境与风险（4 项，来源：图纸/仿真/地形交叉验证）

| 指标 | 对应规范条文 | 输入来源 | 评分方法 | 权重 |
| --- | --- | --- | --- | --- |
| 路面抗滑系数 | JTG D82 §5 | 仿真场景 weather friction + 图纸路面类型 | 雨天/雪天摩擦系数 × 路面抗滑系数 → 综合评分 | 0.06 |
| 夜间照明照度 | JTG D82 §6 | 仿真 weather=night + 图纸照明布置 | 夜间视距 vs 规范要求 → 差距占比扣分 | 0.04 |
| 特殊路段识别 | JTG D20 连续下坡/桥隧 | 图纸纵断面 + 地形 mesh | 识别连续下坡 ≥3%×800m、隧道段、桥梁段 → 附加风险标记 | 0.06 |
| 交叉口渠化度 | JTG D20 交叉口 | 图纸交叉口图层 | 是否有左转待转区、渠化岛、信号配时 → 综合评分 | 0.04 |

#### 权重自适应逻辑

- 同一份 SafetyReport 中，静态指标和动态指标**必须同时存在**才出综合分；只有静态数据时仅输出"静态安全评价（不含动态运行）"
- 权重由**公路等级**决定（DesignSpeed ≥ 100 km/h → 高速权重集；60-100 → 一级/城市；<60 → 二级/城乡）
- 天气条件触发**动态阈值修正**（雨天摩擦系数 0.6 → TTC 阈值从 3.0s 提高到 3.6s）

**这部分需要新增的类型定义**（扩展 types.ts）：

```typescript
/** 公路等级 → 评价参数集 */
export type RoadGrade = 'expressway' | 'first_class' | 'urban_main' | 'urban_secondary' | 'rural_secondary'

/** 单条规则执行结果 */
export interface RuleResult {
  /** 规则唯一 ID，如 "JTG_D20_3_1_2_curve_radius" */
  ruleId: string
  /** 规范条文引用，如 "JTG D20-2017 §3.1.2" */
  specRef: string
  /** pass = 满足规范（score 为加权基准）；warn = 临界；fail = 不满足 */
  pass: boolean
  /** 原始计算值（如实测半径 480m） */
  actual?: number
  /** 规范要求值（如最小半径 500m） */
  required?: number
  /** 扣分/扣分权重（0-100） */
  score: number
  /** 证据链 —— 哪段桩号/哪个坐标不满足 */
  evidence?: Array<{
    chainage: string     // K128+300 ~ K128+520
    lon: number; lat: number
    detail: string
  }>
}

/** 增强版风险点（原 hazards 数组的替换/扩展） */
export interface HazardPoint {
  id: string
  title: string
  category: string      // 平面线形 / 纵断面 / 横断面 / 视距 / 交叉口 / 路面 / 照明
  severity: 'low' | 'medium' | 'high' | 'critical'
  description: string
  suggestion?: string
  /** 精确定位 —— 方便图纸上标红 */
  location?: {
    chainageStart?: string   // K12+300
    chainageEnd?: string     // K13+100
    lon?: number; lat?: number
    // 若为交叉口，可存连接的道路 id
    intersectionOf?: string[]
  }
  /** 关联的规则执行结果 id */
  ruleRefs?: string[]
}
```

---

### 二、规则引擎架构

规则引擎是评价模块的核心。它把"图纸矢量 + 地形 mesh + 仿真指标" → 经过"线形参数提取 → 规范比对 → 结果聚合"管线 → 输出 SafetyReport。

#### 管线架构

```
输入层                     计算层                      输出层
─────────────────────────────────────────────────────────────────────────────
图纸 GeoJSON 图层 ──→ 线形参数提取（解析道路中心线 → 识别平曲线/竖曲线/横坡）
地形 quantized-mesh ──→ 高程采样（沿桩号采样 → 生成纵断面剖面 → 识别纵坡/边坡）
SimMetric + run  ──→ 动态指标归并（按天气/交通修正阈值 → 规则输入）
                                                    │
                                                    ▼
                              ┌───────────────────────────────────────────┐
                              │           规则引擎 RuleEngine             │
                              │                                           │
                              │  1. 规则集选择（按 RoadGrade + Weather）   │
                              │  2. 逐条执行 Rule.evaluate(input)        │
                              │     → 每条输出 RuleResult                 │
                              │  3. 权重加权汇总 → 分项指标分            │
                              │  4. 总分 → 等级映射（excellent/good/…）  │
                              │  5. RuleResult 聚合 → HazardPoint 列表   │
                              │                                           │
                              └───────────────────────────────────────────┘
                                                    │
                                                    ▼
                                          SafetyReport（完整版本）
                                          ├── metrics[]（已算分加权）
                                          ├── hazards[]（有桩号定位）
                                          ├── summary（按规则结果生成）
                                          ├── ruleResults[]（证据链）
                                          └── auditChain[]
```

#### 核心抽象

```python
# Python 伪代码 —— 规则引擎核心接口

class SafetyRule(ABC):
    rule_id: str                    # "JTG_D20_3_1_2_curve_radius"
    spec_ref: str                   # "JTG D20-2017 §3.1.2"
    applicable_grades: set[RoadGrade]

    @abstractmethod
    def evaluate(self, context: EvaluationContext) -> RuleResult:
        """接收所有可用输入，返回单条规则结果"""
        ...

class EvaluationContext:
    road_grade: RoadGrade
    design_speed_kmh: int
    weather: WeatherParam           # 仿真场景 weather 参数
    terrain_profile: TerrainProfile # 沿桩号的高程剖面
    road_alignment: RoadAlignment   # 平曲线参数（从图纸解析）
    cross_section: CrossSection     # 横断面参数
    sim_metrics: SimMetric | None   # 仿真运行指标（可选，仅关联 runId 时有）
    drawings: list[DrawingGeoJSON]  # 关联的图纸矢量数据
```

#### 线形参数提取（关键前置步骤）

这是规则引擎能工作的前提——**把图纸的矢量图层解析成可比对的数值参数**：

| 提取项 | 来源图层 | 提取方法 |
| --- | --- | --- |
| 平曲线（圆 + 缓和） | 道路中心线（GeoJSON LineString） | 离散点 → 曲率分布 → 识别曲率连续段 → 拟合圆/回旋线 → 输出半径和长度 |
| 纵坡 / 竖曲线 | 纵断面图（GeoJSON 折线 + 高程属性）或地形 mesh 沿桩号采样 | 差分算纵坡 → 识别变坡点 → 拟合抛物线竖曲线 → 输出半径 |
| 横坡 / 超高 | 横断面图层（GeoJSON Polygon + 属性） | 读取属性字段或从横断面几何差分计算 |
| 路面宽度 / 车道数 | 道路面图层 + 属性字段 | 直接读取属性 |
| 交叉口类型 | 交叉口图层 | 判定十字/T型/环岛，读信号配时属性 |
| 视距遮挡 | 道路中心线 + 地形 mesh 高程 | 逐桩号切线方向射线 → 地形遮挡检查 → 输出可视距离剖面 |

> **实现路径**：首期用 Python + shapely 处理 GeoJSON 矢量计算；视距遮挡需要地形 mesh 的三维空间查询，可复用 GeoForge core/terrain 的采样能力（通过 C ABI 或 CLI 输出后 Python 读取）。

---

### 三、SafetyReport 数据模型深化

当前 types.ts 中的 `SafetyReport` 缺少以下字段，需要扩展：

```typescript
export type ReportStatus = 'draft' | 'submitted' | 'reviewing' | 'approved' | 'rejected'

export interface SafetyReportAuditEntry {
  /** 操作人 username */
  actor: string
  /** 操作：create / edit / submit / approve / reject / force_review */
  action: string
  /** 时间戳 */
  ts: number
  /** 关联的 runId / drawingIds / ruleId */
  refs?: string[]
  /** 审核意见（approve / reject 时必填） */
  comment?: string
}

export interface SafetyReportSection {
  /** 章节编号，如 "3.2" */
  sectionNo: string
  /** 章节标题 */
  title: string
  /** Markdown 正文（支持手动编辑） */
  body: string
  /** 是否系统自动生成（true = 规则引擎输出，false = 人工写） */
  autoGenerated: boolean
  /** 关联的规则 id（autoGenerated=true 时有值） */
  sourceRuleIds?: string[]
}

export interface SafetyReport {
  // —— 已有字段（保留）——
  id: string
  projectId: string
  name: string
  runId?: string
  drawingIds?: string[]
  generatedAt: number
  level: SafetyLevel
  totalScore: number
  metrics: SafetyMetricScore[]
  summary: string
  hazards: HazardPoint[]   // ← 替换为增强版 HazardPoint

  // —— 新增字段 ——
  /** 状态机：draft → submitted → reviewing → approved / rejected */
  status: ReportStatus
  /** 版本号（每次 edit +1，审核通过时冻结版本） */
  version: number
  /** 评价所依据的公路等级（决定权重集） */
  roadGrade: RoadGrade
  /** 评价所依据的规范版本（如 "JTG D20-2017"） */
  specVersion: string
  /** 完整章节结构（替代单一 summary 字段） */
  sections: SafetyReportSection[]
  /** 规则引擎原始执行结果（证据链，PDF 附录可用） */
  ruleResults: RuleResult[]
  /** 审计链（每次状态变更或编辑追加一条） */
  auditChain: SafetyReportAuditEntry[]
  /** PDF 导出路径（后端生成后回填） */
  pdfUrl?: string
  /** Word 导出路径 */
  docxUrl?: string
}
```

#### 状态机

```
  draft ── submit() ──→ submitted
   ▲                       │
   │                       ├── approve() ──→ approved（冻结，版本号固定）
   │                       │
   │                       └── reject() ──→ rejected（带审核意见）
   │                                        │
   └──────── revise() ──────────────────────┘
                    ↑
                    │
  [监管角色] ── forceReview() ──→ reviewing（强制重评，生成新版本 draft+1）
```

#### 章节结构（PDF/Word 报告模板）

```
封面（项目名 + 报告编号 GF-SR-XXXX-XXX + 评价日期 + 编制/审核人）
目录
1. 项目概况 [autoGenerated]
   1.1 项目名称与编号
   1.2 路线起终点 / 桩号范围
   1.3 公路等级 / 设计速度
   1.4 评价依据（规范条文清单）
2. 评价方法与指标体系 [autoGenerated · 固定模板]
   2.1 评价维度与分项指标
   2.2 评分方法与权重
   2.3 规则集版本
3. 静态几何安全评价 [autoGenerated · 可人工编辑]
   3.1 平面线形（含平曲线半径/缓和曲线逐条检查 + 桩号证据）
   3.2 纵向线形
   3.3 横断面
   3.4 视距
4. 动态运行安全评价 [autoGenerated · 可人工编辑]
   4.1 车速符合性
   4.2 碰撞时间 TTC
   4.3 车道保持
   4.4 加速度舒适性
   4.5 接管频次
   4.6 冲突事件
5. 环境与风险识别 [autoGenerated · 可人工编辑]
   5.1 路面抗滑
   5.2 夜间照明
   5.3 特殊路段
   5.4 交叉口渠化
6. 综合评价结论 [autoGenerated · 含等级判定依据 + 分项加权明细]
7. 整改建议 [autoGenerated · 可人工大幅编辑]
   7.1 高风险点整改方案（按 HazardPoint.critical → high → medium → low 排序）
   7.2 中期优化建议
   7.3 后续持续监测方案
8. 附录 [autoGenerated]
   8.1 规则引擎原始执行结果（RuleResult 全量）
   8.2 引用规范条文原文片段
   8.3 仿真运行原始数据（SimRun.metrics）
   8.4 审计链（SafetyReport.auditChain）
```

---

### 四、校审闭环设计

#### 参与者与权限映射（PERMS 已预定义，只需把状态机与权限挂钩）

| 角色 | 可执行动作 | 触发的状态变更 | 来源 |
| --- | --- | --- | --- |
| engineer（工程师，项目成员） | generate（新建报告 draft v1）、edit（edit_report）、submit（提交审批） | draft → submitted | PERMS.safety.generate_report / safety.edit_report |
| project_pmo（项目负责人） | approve（审批通过）、reject（驳回） | submitted → approved / rejected | PERMS.approval.safety_report |
| regulator（监管单位） | force_review（强制重新评价，驳回已通过报告）、audit_trail（查看审计链） | approved → reviewing → draft vN+1 | PERMS.regulator.force_review / regulator.audit_trail |
| owner（业主） | 只读 | — | PERMS.safety.view |

#### 前端交互设计（SafetyView 增强）

- **状态标签**：报告详情顶部显著位置显示状态 badge（draft 灰色可编辑、submitted 黄色审核中、approved 绿色冻结、rejected 红色驳回）
- **审计链 tab**：报告详情右侧边栏增加"审计追溯"折叠区，显示完整 auditChain 时间线
- **编辑权限**：状态为 draft 时所有 section.body 可编辑；submitted/approved 时只读；rejected 时可编辑并在顶部显示驳回意见
- **版本对比**：两份报告可并排对比（比如 draft v2 vs approved v1，查看哪些章节被修改）
- **PDF/Word 导出**：approved 状态下导出带电子签章占位；draft/submitted 状态下导出标记"未审批 · 仅供内部参考"

---

### 五、DeepSeek Harness 智能体接入点（预留设计）

**不直接改规则引擎——智能体定位在规则引擎之后、校审之前，辅助人做以下四件事：**

#### 接入点 1：规则结果增强（建议生成）

触发时机：规则引擎执行完成后

输入：RuleResult 列表 + 规范条文库（结构化）

输出：`AgentSuggestion { riskId, suggestedFix[], costEstimate, tradeoffNote }`

Prompt 设计（协议层 `agent/interface.py` 定义）：

```
你是道路工程安全专家。以下是规则引擎发现的风险点：

{RuleResult 列表，带 actual / required / evidence 桩号}

相关规范条文：
{JTG D20-2017 §3.1.2 原文片段}

请为每个风险点提出具体整改建议，包含：
1. 整改方案（至少 2 种不同思路）
2. 对工程规模/造价的粗略估算
3. 方案间的权衡（trade-off）
4. 引用规范条文佐证

以 JSON 输出，格式见 schema。
```

#### 接入点 2：条文检索与引用补充

触发时机：用户手动编辑报告章节时（输入关键词 → Agent 返回相关规范条文原文）

输入：用户查询词（如"高速公路连续下坡制动"）

输出：规范条文原文片段 + 条文编号 + 适用场景说明

#### 接入点 3：交叉验证（规则引擎 ↔ 仿真结果）

触发时机：SafetyReport 同时关联 drawings + runId 时

任务：检查规则引擎的静态评价结论与仿真的动态运行表现是否一致

输出：`AgentConsistencyReport { conflicts: [{ hazard_from_static, metric_from_sim, explanation }], consensus: [...] }`

> 典型场景：规则引擎发现"平曲线半径满足规范"（静态 pass），但仿真中该段 laneDeviationCm 持续超阈值（动态 fail）——Agent 需要指出这种矛盾并给出解释（可能是视线遮挡或标线不清导致驾驶员实际偏离）。

#### 接入点 4：多方案对比辅助

触发时机：同一路段有多份 SafetyReport 版本（整改前 v1 vs 整改后 v2）

任务：对比两份报告的分项得分变化、风险点消除情况、综合等级变化

输出：结构化 diff + 自然语言总结

#### 协议层设计（为 Harness 接入预留）

```python
# safety-microservice/app/agent/interface.py

class SafetyAgentInterface(ABC):
    """安全评价智能体抽象接口 —— 对接 DeepSeek Harness 时替换适配器"""

    @abstractmethod
    def enhance_rule_results(
        self,
        rule_results: list[RuleResult],
        spec_library: SpecLibrary,
    ) -> list[AgentSuggestion]: ...

    @abstractmethod
    def retrieve_spec_clauses(
        self,
        query: str,
        context: EvaluationContext,
    ) -> list[SpecClauseSnippet]: ...

    @abstractmethod
    def cross_validate(
        self,
        static_results: list[RuleResult],
        sim_metrics: SimMetric,
    ) -> AgentConsistencyReport: ...

    @abstractmethod
    def diff_reports(
        self,
        prev: SafetyReport,
        curr: SafetyReport,
    ) -> AgentDiffReport: ...
```

当前用 mock adapter（返回固定结构化 JSON），后期换 Harness 时只改 adapter 内部，接口不变。

---

### 六、驾驶仿真数据 → 评价指标映射

当前 driving-sim 是独立纯前端 demo，`frontend/studio/src/stores/projects.ts` 里的 SimRun/SimMetric 是 store mock 逻辑生成的。打通后需要：

#### 映射表

| driving-sim 输出 | SimMetric 字段 | 评价指标维度 |
| --- | --- | --- |
| 速度曲线 | avgSpeedKmh、maxSpeedKmh、overSpeedRatio | 动态维度 1：车速符合性 |
| 前后车距离曲线 + 速度 | minTtcSec、headwaySec | 动态维度 2：TTC |
| 横向位置曲线 | laneDeviationCm | 动态维度 3：车道保持 |
| 纵向加速度曲线 | lonAccel | 动态维度 4：加速度舒适性 |
| 接管次数 / 碰撞标志 | takeover、collision | 动态维度 5 + 6 |

#### 打通路径

1. **driving-sim 前端**：仿真完成后新增"推送到 Studio"按钮（或自动检测到 `?token=&projectId=` URL 参数时自动推送），POST SimRun 结果（JSON 格式）到 Studio 后端 `/api/v1/simulations/runs`
2. **Studio 后端**：C++ httplib 服务接收 → 转发到 Python 微服务 → 规则引擎执行 → 返回 SafetyReport 草稿
3. **SimulationView.vue**：`runScenario()` 完成后自动触发后端推送（调用 `lib/api.ts` 新函数），完成后提示"已触发安全评价，请到安全评价 tab 查看"
4. **SafetyView.vue**：已有关联 runId 的报告生成逻辑（`generateTargetRunId` query 参数读取），后端返回后刷新列表

---

## Files and Modules

### 新增

| 路径 | 说明 |
| --- | --- |
| `safety-microservice/app/engine/rule_base.py` | 规则引擎抽象基类 + 注册机制 |
| `safety-microservice/app/engine/rules/` | 首批规则实现（对齐 JTG D20/B01/D82 条文） |
| `safety-microservice/app/engine/scoring.py` | 权重自适应 + 等级映射 |
| `safety-microservice/app/engine/geometry_extract.py` | 图纸矢量 → 线形参数提取（Python + shapely） |
| `safety-microservice/app/engine/terrain_sampler.py` | 地形 mesh → 沿桩号高程采样（复用 GeoForge C ABI） |
| `safety-microservice/app/engine/sight_distance.py` | 视距遮挡计算（地形射线检测） |
| `safety-microservice/app/engine/hazard_aggregator.py` | RuleResult → HazardPoint（桩号合并 + 去重 + 严重级别判定） |
| `safety-microservice/app/engine/report_composer.py` | SafetyReportSection 自动生成（按 RuleResult 渲染章节 body） |
| `safety-microservice/app/agent/interface.py` | 智能体抽象接口（4 个接入点） |
| `safety-microservice/app/agent/deepseek_adapter.py` | mock + HTTP 直连适配器（预留 Harness SDK 替换） |
| `safety-microservice/app/report/docx_builder.py` | python-docx 按章节模板组装 Word |
| `safety-microservice/app/report/pdf_builder.py` | Playwright 渲染 HTML 模板 → PDF |
| `safety-microservice/app/report/template.html` | 章节样式（暗色主题，复用 Studio CSS） |
| `safety-microservice/data/specs/jtg_d20_2017.json` | JTG D20-2017 条文结构化片段（规则引擎引用源） |
| `safety-microservice/data/specs/jtg_b01_2014.json` | JTG B01-2014 |
| `safety-microservice/data/specs/jtg_d82_2012.json` | JTG D82-2012 |
| `safety-microservice/requirements.txt` | FastAPI、python-docx、playwright、shapely、pydantic、httpx |

### 修改

| 路径 | 改动 |
| --- | --- |
| `frontend/studio/src/types.ts` | 新增/扩展：ReportStatus、SafetyReportAuditEntry、SafetyReportSection、RuleResult、HazardPoint（桩号定位）、RoadGrade、评价相关 |
| `frontend/studio/src/stores/projects.ts` | mock 生成逻辑 → 调 Python 微服务 API（通过 C++ 后端转发）；保留本地 fallback |
| `frontend/studio/src/lib/api.ts` | 新增：generateSafetyReport / updateSafetyReport / exportPdf / exportDocx / pushSimRun |
| `frontend/studio/src/views/SafetyView.vue` | PDF/Word 下载按钮 → 真实调用 API；状态 badge + 审计链；章节编辑器；版本对比入口；reject 时驳回意见显示 |
| `frontend/studio/src/views/SimulationView.vue` | runScenario() 完成后自动触发后端推送；"推送中"状态 |
| `frontend/studio/src/components/ProjectShell.vue` | 安全评价 tab 旁显示"待审核"红点（review 权限视角） |
| `service/api.cpp` + `main.cpp` | 新增 `/api/v1/safety/*` 和 `/api/v1/simulations/*` 路由，内部 HTTP 调 Python 微服务 |
| `.env.example` | 新增 `SAFETY_SERVICE_URL` |

---

## Implementation Steps（依赖顺序）

### Step 1：规则引擎核心（Python 微服务骨架）

1.1 目录结构 + FastAPI 入口 + health check

1.2 线形参数提取管线（`geometry_extract.py`）：GeoJSON → 平曲线半径、纵坡、横坡

1.3 首批 8 条核心规则（对齐 JTG D20/B01）：
- 圆曲线半径（static）
- 最大纵坡（static）
- 竖曲线半径（static）
- 视距（static，简单版本）
- 车速符合性（dynamic，需 SimMetric）
- 碰撞时间 TTC（dynamic）
- 车道保持偏离（dynamic）
- 接管频次（dynamic）

1.4 权重自适应（scoring.py）：按 RoadGrade 选权重集

1.5 等级映射：totalScore → excellent/good/average/poor/critical

### Step 2：SafetyReport 深化

2.1 pydantic 模型扩展（对齐 types.ts 新增字段）

2.2 状态机实现：draft / submitted / reviewing / approved / rejected 的转换逻辑

2.3 HazardPoint 桩号定位：RuleResult.evidence → HazardPoint.location

2.4 章节自动生成：RuleResult → SafetyReportSection.body（Markdown 格式）

2.5 RuleResult 聚合 → HazardPoint（同桩段合并、去重、严重级别按 RuleResult.pass + score 判定）

### Step 3：报告生成 + 智能体接入

3.1 `docx_builder.py`：按章节模板 + 动态数据填充 Word

3.2 `pdf_builder.py`：Playwright 渲染 HTML 模板 → PDF（含封面、目录、章节样式）

3.3 Agent 接口层（4 个接入点）+ mock adapter

3.4 智能体建议增强：AgentSuggestion → 注入 SafetyReportSection（新增 7.1 高风险整改方案章节内容）

3.5 智能体交叉验证（同时关联 drawings + runId 时触发）

### Step 4：C++ 后端 + 前端 API 对接

4.1 C++ httplib 新增路由：`/api/v1/safety/reports`（CRUD + 状态变更）、`/api/v1/safety/reports/{id}/export`、`/api/v1/simulations/runs`（接收仿真推送）

4.2 转发 + 鉴权：C++ 后端做令牌鉴权 + 工作区隔离 → Python 微服务内部免鉴权调用

4.3 前端 `lib/api.ts` 新增函数

4.4 `projects.ts` mock → 真实 API，保留 serviceOnline=false 时 fallback

4.5 SafetyView 状态 badge + 审计链 + 章节编辑 + PDF/Word 下载

4.6 SimulationView 运行完成自动推送

### Step 5：驾驶仿真打通

5.1 driving-sim 新增 URL 参数支持（?token=&projectId=）→ 自动 POST 到 Studio 后端

5.2 Studio "打开驾驶仿真实验室"入口（新 tab 打开 driving-sim）

### Step 6：DeepSeek Harness 替换（后期）

6.1 adapter 从 HTTP mock 替换为 Harness SDK 调用

6.2 prompt 模板结构化（按 RuleResult 类型 + specRef 动态组合）

6.3 多 Agent 编排（规划者 → 分析者 → 审议者）

---

## Dependencies and Considerations

| 项目 | 说明 |
| --- | --- |
| Python 微服务独立部署 | 与 C++ httplib 解耦；端口 8849 可配置；任何一个挂掉另一个不崩 |
| 图纸矢量解析依赖 | 用 shapely（纯 Python，不依赖 GDAL），足够处理道路中心线曲率拟合、纵坡计算；复杂视距遮挡用 GeoForge C ABI |
| 地形视距遮挡 | 复用 GeoForge quantized-mesh 采样管线（CLI 输出高程剖面 JSON → Python 读取 → 射线遮挡计算）；首期可以简化为"平曲线半径 + 横净距"估算 |
| 规则集版本管理 | specs/ 目录下每个 JSON 带 version 字段；SafetyReport 生成时记录 specVersion 字段，保证历史报告可追溯 |
| Playwright 做 PDF | 比 weasyprint 对 Studio 暗色主题样式支持好；安装重但只在导出路径用到，可开关（ENABLE_PDF_EXPORT=0 降级为 Word-only） |
| 中文 PDF 渲染 | Playwright 渲染前注入系统中文字体（如思源黑体）；或用 weasyprint + 预装 font |
| 权限与状态机绑定 | PERMS 里的 approval.safety_report、regulator.force_review 与状态变更 hook：approve() 触发版本冻结 + auditChain 追加；force_review() 触发新版本 draft+1 |
| Agent 失败降级 | 智能体不可用时，hazard_aggregator 输出 HazardPoint 不带 suggestion 详情，报告中标记"建议由工程师补充" |
| 离线/降级 | Python 微服务挂 → 前端 fallback 现有 mock 生成（SafetyView.generate() 不崩溃）；driving-sim 无后端 → 本地 CSV 导出正常 |
| 驾驶仿真数据格式 | 当前 SimMetric schemaVersion=1.0；演进时新版本加新字段，旧字段保留，Python 微服务各版本独立解析器 |

---

## Validation

1. **规则引擎单元测试**：每条 Rule 对预定义的已知输入产出预期 RuleResult（圆曲线半径 480m 时 JTG D20 §3.1.2 返回 fail；520m 时返回 pass）
2. **权重聚合测试**：给定分项 RuleResult → 按 RoadGrade 权重集 → 总分和等级与预期一致
3. **状态机测试**：draft → submit → approve / reject → revise → resubmit 全路径；forceReview 触发新版本
4. **报告生成测试**：给定 RuleResult + drawings + run → 生成 PDF/Word 包含所有 8 个章节
5. **API 集成测试**：C++ 后端 → Python 微服务转发正常；微服务不可用时 C++ 后端返回降级提示不崩溃
6. **前端 E2E**（Playwright，复用 `npm run test:e2e`）：SafetyView 完整流程（生成 → 提交 → 审核 → 导出）、SimulationView 运行完成自动推送
7. **降级路径**：Python 微服务未启动 → Studio 前端 mock fallback 正常；driving-sim 无后端 token → 本地 CSV 正常

---

## Risks

| 风险 | 可能性 | 影响 | 对策 |
| --- | --- | --- | --- |
| 图纸矢量解析精确度不够 | 中 | 规则引擎输入不准，评价结果被质疑 | 首期人工标注验证 + 规则引擎输出证据链（桩号 + 原始数据）；后续优化拟合算法 |
| 视距遮挡计算需要三维地形射线检测 | 中 | 首期实现复杂 | 首期降级为"平曲线半径 + 横净距"估算；第二期接 GeoForge 地形采样管线 |
| DeepSeek Harness 最终选型不确定 | 高 | 当前 adapter 可能重写 | 抽象接口层只定义输入输出协议；当前用最简 HTTP 调用，后期只换 adapter 内部实现 |
| 规则引擎 vs 专业软件结果差异 | 高 | 评价结果被质疑 | 每条 RuleResult 附完整证据链和规范条文引用；报告中承认"首期规则简化" |
| 权限体系已定义但后端 auth 未实现 | 中 | 前端状态变更 hook 无法真正限制操作 | 首期用前端权限判断 + 后端同等校验（mock 模式后端可绕过）；Phase 3 后端 auth 上线后补齐 |
| Playwright PDF 安装体积大 | 中 | 首次部署慢 | 可开关降级为 Word-only；用 PyInstaller 打包 Python 微服务单 exe |
