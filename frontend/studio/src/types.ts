/** 经纬度范围（WGS84，度） */
export interface Extent {
  west: number
  south: number
  east: number
  north: number
}

/* =============================================================
 * 图纸管理（PDF / DWG）
 * ============================================================= */
export type DrawingFormat = 'pdf' | 'dwg'
export type DrawingStatus = 'uploading' | 'ready' | 'parsing' | 'failed'

export interface Drawing {
  id: string
  projectId: string
  name: string
  originalName: string
  format: DrawingFormat
  sizeBytes: number
  /** 页数（PDF）或图层数（DWG），解析后填充 */
  pages?: number
  layers?: string[]
  /** 图纸类型：道路平面 / 纵断面 / 横断面 / 其他 */
  category: string
  /** 原始坐标参考系（DWG 可能有） */
  sourceCrs?: string
  /** 关联道路名 */
  roadName?: string
  status: DrawingStatus
  error?: string
  uploadedAt: number
  /** 本地 blob URL 或服务端路径 */
  url?: string
  /** DWG 转为 PDF 后的预览地址 */
  previewUrl?: string
  thumbnail?: string | null
  notes?: string
}

/* =============================================================
 * 模型管理（建模 + 三维场景）
 * ============================================================= */
export type ModelKind = 'terrain' | 'road' | 'bridge' | 'intersection' | 'scenario'
export type ModelStatus = 'draft' | 'building' | 'ready' | 'failed'

export interface RoadModel {
  id: string
  projectId: string
  name: string
  kind: ModelKind
  status: ModelStatus
  progress: number
  message?: string
  /** 关联的 SceneView 场景 id（可为空表示尚未进入场景） */
  sceneId?: string
  /** 基础地形参数引用，用于快速加载地形底座 */
  terrainSeed?: number
  /** 路面长度（km），演示字段 */
  lengthKm?: number
  /** 车道数 */
  lanes?: number
  /** 设计速度（km/h） */
  designSpeedKmh?: number
  createdAt: number
  updatedAt: number
  thumbnail?: string | null
}

/* =============================================================
 * 驾驶模拟仿真（L4 智能生成 + 自动实施）
 * ============================================================= */
export type ScenarioWeather = 'clear' | 'cloudy' | 'rain' | 'snow' | 'fog' | 'night'
export type ScenarioTraffic = 'light' | 'medium' | 'heavy'
export type ScenarioDifficulty = 'easy' | 'normal' | 'hard' | 'extreme'
export type SimStatus = 'draft' | 'generating' | 'ready' | 'running' | 'paused' | 'completed' | 'failed'

export interface SimScenario {
  id: string
  projectId: string
  name: string
  /** 工况类型：跟车 / 变道 / 交叉口 / 匝道汇入 / 紧急避险 … */
  type: string
  difficulty: ScenarioDifficulty
  weather: ScenarioWeather
  traffic: ScenarioTraffic
  /** 本车起点终点（场景局部坐标，米） */
  from?: [number, number, number]
  to?: [number, number, number]
  /** 设计速度 km/h */
  targetSpeedKmh: number
  /** 持续时长（秒） */
  durationSec: number
  /** 智能生成输入参数 */
  aiParams?: Record<string, unknown>
  createdAt: number
}

export interface SimMetric {
  /** 平均速度 km/h */
  avgSpeedKmh: number
  /** 最大速度 km/h */
  maxSpeedKmh: number
  /** 纵向加速度 m/s² */
  lonAccel: number
  /** 横向加速度 m/s² */
  latAccel: number
  /** TTC 最小（秒，Time To Collision） */
  minTtcSec: number
  /** 车头时距（秒） */
  headwaySec: number
  /** 车道保持偏离 cm */
  laneDeviationCm: number
  /** 制动次数 */
  brakeCount: number
  /** 超速时长占比 0-1 */
  overSpeedRatio: number
}

export interface SimRun {
  id: string
  projectId: string
  scenarioId: string
  scenarioName: string
  modelId?: string
  status: SimStatus
  progress: number
  /** 时间戳日志（仿真进度） */
  logs: Array<{ t: number; level: 'info' | 'warn' | 'error' | 'ok'; text: string }>
  /** 完成后指标 */
  metrics?: SimMetric
  /** 是否碰撞/接管 */
  collision?: boolean
  takeover?: boolean
  startedAt?: number
  endedAt?: number
  error?: string
}

/* =============================================================
 * 安全性评价分析（报告 + 规则引擎 + 校审）
 * ============================================================= */

/** 安全等级（五档） */
export type SafetyLevel = 'excellent' | 'good' | 'average' | 'poor' | 'critical'

/** 公路等级 —— 决定评价权重集 */
export type RoadGrade = 'expressway' | 'first_class' | 'urban_main' | 'urban_secondary' | 'rural_secondary'

/** 安全报告状态机 */
export type ReportStatus = 'draft' | 'submitted' | 'reviewing' | 'approved' | 'rejected'

/** 分项指标打分（SafetyMetricScore 与后端 ScoreRuleResult 对齐） */
export interface SafetyMetricScore {
  key: string
  label: string
  /** 分值 0-100 */
  score: number
  /** 权重 0-1 */
  weight: number
  /** 简短评语 */
  note?: string
}

/** 规则引擎单条执行结果 */
export interface RuleResult {
  /** 规则唯一 ID，如 "JTG_D20_3_1_2_curve_radius" */
  ruleId: string
  /** 规范条文引用，如 "JTG D20-2017 §3.1.2" */
  specRef: string
  /** pass = 满足规范；warn = 临界；fail = 不满足 */
  pass: boolean
  /** 原始计算值（如实测半径 480m） */
  actual?: number
  /** 规范要求值（如最小半径 500m） */
  required?: number
  /** 扣分（0-100） */
  score: number
  /** 证据链 —— 不满足的桩号/坐标 */
  evidence?: Array<{
    chainage: string
    lon?: number
    lat?: number
    detail: string
  }>
}

/** 增强版风险点（带精确桩号定位） */
export interface HazardPoint {
  id: string
  title: string
  /** 平面线形 / 纵断面 / 横断面 / 视距 / 交叉口 / 路面 / 照明 */
  category: string
  severity: 'low' | 'medium' | 'high' | 'critical'
  description: string
  suggestion?: string
  /** 精确定位 —— 方便图纸上标红 */
  location?: {
    chainageStart?: string
    chainageEnd?: string
    lon?: number
    lat?: number
    intersectionOf?: string[]
  }
  /** 关联的规则执行结果 id */
  ruleRefs?: string[]
}

/** 安全报告审计链条目 */
export interface SafetyReportAuditEntry {
  actor: string
  action: 'create' | 'edit' | 'submit' | 'approve' | 'reject' | 'revise' | 'force_review' | 'export' | 'delete'
  ts: number
  refs?: string[]
  /** 审核意见（approve/reject 时必填） */
  comment?: string
}

/** 报告表格（核查一览表、主要问题及建议措施表等） */
export interface SafetyReportTable {
  /** 表题，如 "表6.1.2-1 圆曲线半径核查表" */
  caption: string
  headers: string[]
  rows: string[][]
  widthsCm?: number[]
}

/** 报告章节（支持自动生成 + 人工编辑） */
export interface SafetyReportSection {
  /** 章节编号，如 "3.2"；附件等不编号章节为空 */
  sectionNo: string
  title: string
  /** Markdown 正文 */
  body: string
  /** true = 规则引擎输出；false = 人工写 */
  autoGenerated: boolean
  sourceRuleIds?: string[]
  /** 1=章 2=节 3=小节 */
  level?: number
  tables?: SafetyReportTable[]
}

/** 专家评审意见（附于报告，可增删、标记是否采纳） */
export interface ExpertOpinion {
  id: string
  /** 专家姓名 */
  expertName: string
  /** 所在单位 */
  organization?: string
  /** 职务 / 职称 */
  title?: string
  /** 意见所属专业方向 */
  category: 'general' | 'route' | 'subgrade' | 'bridge' | 'interchange' | 'traffic' | 'other'
  /** 意见内容 */
  content: string
  /** 提出时间 */
  createdAt: number
  /** 是否采纳 */
  adopted: boolean
  /** 处理说明（回复意见） */
  reply?: string
}

/** 完整安全报告（扩展后） */
export interface SafetyReport {
  // —— 基础字段（保留）——
  id: string
  projectId: string
  /** 项目全名（报告封面与页眉使用） */
  projectName?: string
  /** 评价阶段，如「初步设计阶段」 */
  phase?: string
  /** 编制单位 */
  compiler?: string
  name: string
  runId?: string
  drawingIds?: string[]
  generatedAt: number
  level: SafetyLevel
  totalScore: number
  metrics: SafetyMetricScore[]
  summary: string

  // —— 风险点（增强版，带桩号定位）——
  hazards: HazardPoint[]

  // —— 状态机 & 版本 ——
  status: ReportStatus
  version: number

  // —— 评价上下文 ——
  roadGrade: RoadGrade
  specVersion: string

  // —— 规则引擎证据链 ——
  ruleResults: RuleResult[]

  // —— 章节结构（替代单一 summary）——
  sections: SafetyReportSection[]

  // —— 审计链 ——
  auditChain: SafetyReportAuditEntry[]

  // —— 专家评审意见 ——
  expertOpinions?: ExpertOpinion[]

  // —— 导出产物 ——
  pdfUrl?: string
  docxUrl?: string
}

/* =============================================================
 * 新能源总图设计（光储充微电网 · 环境识别 + 智能布局）
 * ============================================================= */

/** 候选区域类型：屋顶 / 地面 / 光伏车棚 / 停车场 */
export type EnergyZoneKind = 'roof' | 'ground' | 'carport' | 'parking'

/** 设施类型：光伏组件 / 储能柜 / 充电桩 */
export type EnergyFacilityKind = 'pv' | 'storage' | 'charger'

/** 环境数据源类型 */
export type EnergyEnvKind = 'satellite' | 'aerial' | 'ground' | 'dem' | 'drawing'

/** 设施来源状态 */
export type EnergyFacilityStatus = 'planned' | 'recognized' | 'locked'

/** 环境数据源（卫星 / 航拍 / 地面采集 / DEM / 图纸） */
export interface EnergyEnvDataset {
  id: string
  name: string
  kind: EnergyEnvKind
  /** 分辨率描述，如 0.5 m/px */
  resolution: string
  /** 覆盖范围描述 */
  coverage: string
  status: 'ready' | 'analyzing' | 'done' | 'failed'
  /** 识别置信度 0-1 */
  confidence: number
  note?: string
}

/** 环境识别得到的候选布置区域 */
export interface EnergyZone {
  id: string
  name: string
  kind: EnergyZoneKind
  /** 区域中心（WGS84） */
  center: [number, number]
  /** 区域多边形边界（WGS84，顺时针） */
  boundary: Array<[number, number]>
  /** 有效面积 m² */
  areaM2: number
  /** 坡度（度） */
  slopeDeg: number
  /** 遮挡率 0-1（建筑 / 树木 / 地形） */
  shadingRatio: number
  /** 建筑密度 0-1 */
  buildingDensity: number
  /** 适宜性综合评分 0-100 */
  score: number
  /** 是否满足当前约束 */
  suitable: boolean
  /** 识别来源 */
  source: 'satellite' | 'aerial' | 'ground' | 'drawing'
  /** 不适宜原因 */
  excludedReason?: string
  /** 是否参与当前布局 */
  enabled: boolean
}

/** 设计约束条件 */
export interface EnergyConstraints {
  panelWidthM?: number
  panelDepthM?: number
  roofSetbackM?: number
  roofAzimuthDeg?: number
  /** 组件倾角（度） */
  tiltDeg: number
  /** 阵列行间距（米） */
  rowSpacingM: number
  /** 最大可布置坡度（度） */
  maxSlopeDeg: number
  /** 最小可布置面积（m²） */
  minAreaM2: number
  /** 并网容量上限（kW） */
  gridCapacityKw: number
  /** 充电车位占比 0-1 */
  chargerRatio: number
  /** 仅屋顶布置 */
  roofOnly: boolean
  /** 投资上限（万元） */
  maxInvestmentWan: number
}

/** 设计目标权重（0-100） */
export interface EnergyObjectives {
  /** 能源利用效率 */
  efficiency: number
  /** 系统成本控制 */
  cost: number
  /** 稳定性与可持续性 */
  stability: number
  /** 投资回报 */
  roi: number
}

/** 光储充设施实例 */
export interface EnergyFacility {
  roofMount?: { tilt: number; azimuth: number; edge: number; obstacleGap: number; height: number; portrait?: boolean }
  rooftop?: {
    surfaceElevation?: number
    slopeX?: number
    slopeZ?: number
    buildingId: string
    faceId?: string
    elevation?: number
    needsAdjustment: boolean
  }
  model?: EnergyFacilityModel
  panelWidthM?: number
  panelDepthM?: number
  id: string
  kind: EnergyFacilityKind
  name: string
  zoneId: string
  lon: number
  lat: number
  /** 朝向（度，正北为 0，顺时针） */
  rotationDeg: number
  /** 光伏倾角（度） */
  tiltDeg?: number
  /** 光伏装机（kWp） */
  capacityKw?: number
  /** 储能容量（kWh） */
  energyKwh?: number
  /** 设备额定功率（kW） */
  powerKw?: number
  /** 造价（万元） */
  costWan: number
  /** 年发电量（MWh，仅光伏） */
  annualMwh?: number
  status: EnergyFacilityStatus
}

export interface EnergyFacilityModel {
  code: string
  widthM: number
  depthM: number
  heightM: number
  mounting?: 'ground' | 'roof' | 'canopy'
  connectorCount?: number
}

/** 方案指标 */
export interface EnergyMetrics {
  /** 光伏装机 kWp */
  pvCapacityKwp: number
  /** 储能容量 kWh */
  storageKwh: number
  /** 充电桩数量 */
  chargerCount: number
  /** 年发电量 MWh */
  annualYieldMwh: number
  /** 自发自用比例 0-1 */
  selfConsumptionRatio: number
  /** 阴影损失率 0-1 */
  shadowLossRatio: number
  /** 总投资（万元） */
  capexWan: number
  /** 平准化度电成本（元/kWh） */
  lcoe: number
  /** 内部收益率 0-1 */
  irr: number
  /** 静态投资回收期（年） */
  paybackYears: number
  /** 全生命周期投资回报率 0-1 */
  roiRatio: number
  /** 年减排量（吨 CO₂） */
  co2Tons: number
  /** 设施覆盖率 0-1 */
  coverageRatio: number
  /** 综合评分 0-100 */
  score: number
}

/** 布局方案 */
export interface EnergyScheme {
  /** 方案独立保存的详细屋面组件坐标 */
  shadowRoofLayout?: boolean
  id: string
  projectId: string
  name: string
  /** 策略说明 */
  strategy: string
  constraints: EnergyConstraints
  objectives: EnergyObjectives
  facilities: EnergyFacility[]
  metrics: EnergyMetrics
  createdAt: number
  /** 是否为推荐方案 */
  recommended: boolean
}

/** 图纸识别得到的符号条目 */
export interface EnergyRecognitionItem {
  id: string
  kind: EnergyFacilityKind
  label: string
  count: number
  /** 置信度 0-1 */
  confidence: number
  /** 图纸归一化包围盒 [x, y, w, h]（0-1） */
  bbox: [number, number, number, number]
  /** 识别容量描述 */
  capacityText: string
}

/** 图纸识别结果 */
export interface EnergyRecognitionResult {
  drawingId: string
  drawingName: string
  scannedAt: number
  items: EnergyRecognitionItem[]
  /** 整体置信度 0-1 */
  totalConfidence: number
}

export type ProjectStatus = 'draft' | 'downloading' | 'ready' | 'failed'

export interface TerrainParams {
  /** 高程（DEM）层级 */
  demLevel: number
  /** 影像层级 */
  imageLevel: number
  /** 服务端影像下载源。旧项目未设置时使用服务端默认源。 */
  mapSource?: 'ArcGIS' | 'OSM' | 'Tianditu'
  /** 是否下载卫星影像 */
  includeImagery: boolean
  /** 并发线程数 */
  threads: number
  /** 网格简化参数 */
  mesh: {
    maxErrorMeters: number
    minAngleDeg: number
    maxEdgeMeters: number
    quantizeBits: number
  }
}

/** 产品线：新能源总图设计系统 / 公路安全性评价系统 */
export type ProductMode = 'newenergy' | 'highway'

export interface Project {
  id: string
  /** 所属产品线，项目只在对应系统内可见 */
  system: ProductMode
  /** 项目编号，如 GF-2026-041 */
  code: string
  name: string
  subtitle: string
  createdAt: number
  updatedAt: number
  center: [number, number]
  extent: Extent
  /** 坐标系 id，见 lib/crs.ts */
  crs: string
  /** 投影分带（UTM / GK 用） */
  zone: number | null
  params: TerrainParams
  status: ProjectStatus
  progress: number
  message: string
  areaSqKm: number
  /** 演示高程基准（米），仅本地演示数据源使用 */
  baseElevation: number
  /** 演示高程起伏（米） */
  relief: number
  /** 地形种子，保证同一项目地形可复现 */
  seed: number
  tiles: { terrain: number; imagery: number }
  /** 数据源：service = geoforge-service 瓦片；demo = 浏览器本地生成 */
  source: 'service' | 'demo'
  serviceProjectId?: string
  thumbnail?: string | null
  tags: string[]
}

export interface SlippyTile {
  x: number
  y: number
  z: number
}

/** 项目库/首页之外的临时搜索结果（地点或项目） */
export interface PlaceResult {
  id: string
  kind: 'project' | 'place'
  label: string
  sub: string
  lon: number
  lat: number
  projectId?: string
}

/** 三维地形网格（局部 ENU 米制坐标，Y 轴向上） */
export interface TerrainMeshData {
  positions: Float32Array
  normals: Float32Array
  uvs: Float32Array
  indices: Uint32Array
  /** 每顶点真实海拔（米） */
  elevations: Float32Array
  minElev: number
  maxElev: number
  /** 网格尺寸（米） */
  widthM: number
  heightM: number
  kind: 'demo' | 'service'
}

/* =============================================================
 *  角色体系（GeoForge Studio · RBAC）
 * ============================================================= */

/** 系统角色键 */
export type RoleKey =
  | 'super_admin'          // 超级管理员 · 跨租户 / 审计 / API Key
  | 'system_admin'         // 系统管理员 · 本租户用户 / 项目 / 配置
  | 'engineer'             // 工程师 · 统一业务生产角色（按项目裁剪业务域）
  | 'project_pmo'          // 项目负责人 · 项目内全权限 + 成员管理
  | 'owner'                // 业主 · 只读 + 审批关键输出
  | 'regulator'            // 行业监管 · 只读 + 强制整改 + 审计追溯
  | 'viewer'               // 只读查看者 · 纯只读

/** 业务域（工程师角色按项目裁剪） */
export type DomainKey = 'drawings' | 'models' | 'simulation' | 'safety' | 'newenergy'

/** 单个业务域的权限开关 */
export interface DomainGrants {
  drawings: boolean
  models: boolean
  simulation: boolean
  safety: boolean
  newenergy: boolean
}

/** 项目级角色与业务域裁剪（用户在某个项目上的实际身份） */
export interface ProjectRole {
  projectId: string
  /** 在该项目上的主角色（一个用户可能同时在多项目上拥有不同角色） */
  role: RoleKey
  /** 仅 engineer 角色生效：在本项目上开放哪些业务域 */
  domains?: DomainGrants
}

/** 用户数据权限范围 */
export type DataScope = 'all' | 'org' | 'project' | 'self'

/** Studio 用户（demo 用虚拟用户，未来接 SSO/OAuth） */
export interface StudioUser {
  id: string
  /** 登录账号（可在个人信息设置中修改） */
  username?: string
  name: string
  /** 职位/身份描述，如 "交通设计院 · 高级工程师" */
  title: string
  /** 头像 emoji 或字母缩写（demo 用 emoji） */
  avatar: string
  /** 全局主角色（展示用，实际以项目级 ProjectRole 为准） */
  primaryRole: RoleKey
  /** 所属机构 id */
  orgId: string
  /** 数据权限范围：全平台 / 本机构 / 指定项目 / 仅本人 */
  dataScope?: DataScope
  /** dataScope = 'project' 时可访问的项目 id 列表 */
  dataProjectIds?: string[]
  /** 参与的项目 + 项目内角色 */
  projectRoles: ProjectRole[]
}

/** 机构 / 组织（设计院、业主方、监管单位等） */
export interface Organization {
  id: string
  /** 机构名称 */
  name: string
  /** 机构简称 */
  shortName: string
  /** 机构类型 */
  kind: 'design' | 'owner' | 'regulator' | 'construction' | 'consulting' | 'operator'
  /** 联系人 */
  contact?: string
  /** 联系电话 */
  phone?: string
  /** 备注 */
  note?: string
  /** 机构状态 */
  active: boolean
  createdAt: number
}

/**
 *  细粒度权限 key（操作级）
 *  前端 v-permission 指令直接用这些 key 做判定
 */
export const PERMS = {
  // —— 图纸管理 ——
  'drawings.view': '查看图纸',
  'drawings.upload': '上传 PDF/DWG',
  'drawings.parse': '解析 DWG 图层',
  'drawings.edit_category': '修改图纸分类',
  'drawings.delete': '删除图纸',
  // —— 模型管理 ——
  'models.view': '查看模型',
  'models.create': '创建模型',
  'models.edit': '编辑模型参数',
  'models.delete': '删除模型',
  'models.sync_scene': '同步到三维场景',
  // —— 驾驶仿真 ——
  'simulation.view': '查看仿真运行',
  'simulation.generate_scenario': '创建/AI 生成工况',
  'simulation.run': '启动 L4 仿真',
  'simulation.cancel': '取消仿真',
  'simulation.delete': '删除工况/运行记录',
  // —— 安全评价 ——
  'safety.view': '查看安全报告',
  'safety.generate_report': '生成安全报告',
  'safety.edit_report': '编辑报告内容',
  'safety.delete_report': '删除报告',
  'safety.export_pdf': '导出 PDF',
  'safety.export_json': '导出 JSON',
  // —— 新能源总图设计 ——
  'newenergy.view': '查看新能源总图',
  'newenergy.analyze_env': '环境识别与分析',
  'newenergy.generate_layout': '生成/优化布局方案',
  'newenergy.edit_layout': '调整设计约束',
  'newenergy.import_drawing': '图纸识别并导入',
  'newenergy.export_scheme': '导出总图方案',
  // —— 项目基础 ——
  'project.view': '查看项目基础信息',
  'project.download_terrain': '下载地形/影像',
  'project.manage_members': '管理项目成员',
  'project.manage_config': '管理项目坐标系/范围',
  // —— 监管特有 ——
  'regulator.force_review': '强制触发重新评价',
  'regulator.audit_trail': '查看审计追溯日志',
  // —— 审批 ——
  'approval.drawings_compliance': '审批图纸合规性',
  'approval.model_readiness': '审批模型仿真就绪性',
  'approval.safety_report': '审批安全报告整改闭环',
  // —— 平台级 ——
  'platform.tenant_config': '租户级系统配置',
  'platform.audit_log': '查看全量审计日志',
  'platform.api_key': '管理 API Key',
} as const

export type PermissionKey = keyof typeof PERMS
