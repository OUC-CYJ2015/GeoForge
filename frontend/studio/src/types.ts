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
 * 安全性评价分析（报告）
 * ============================================================= */
export type SafetyLevel = 'excellent' | 'good' | 'average' | 'poor' | 'critical'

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

export interface SafetyReport {
  id: string
  projectId: string
  name: string
  /** 评价所基于的仿真运行 id */
  runId?: string
  /** 评价所基于的图纸 id（可选） */
  drawingIds?: string[]
  /** 评价日期 */
  generatedAt: number
  /** 综合安全等级 */
  level: SafetyLevel
  /** 综合得分 0-100 */
  totalScore: number
  /** 分项指标 */
  metrics: SafetyMetricScore[]
  /** PDF 报告路径 */
  pdfUrl?: string
  /** Markdown/文本正文 */
  summary: string
  /** 风险点定位（可能对应图纸坐标） */
  hazards: Array<{
    title: string
    category: string
    severity: 'low' | 'medium' | 'high' | 'critical'
    description: string
    suggestion?: string
  }>
}

export type ProjectStatus = 'draft' | 'downloading' | 'ready' | 'failed'

export interface TerrainParams {
  /** 高程（DEM）层级 */
  demLevel: number
  /** 影像层级 */
  imageLevel: number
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

export interface Project {
  id: string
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
export type DomainKey = 'drawings' | 'models' | 'simulation' | 'safety'

/** 单个业务域的权限开关 */
export interface DomainGrants {
  drawings: boolean
  models: boolean
  simulation: boolean
  safety: boolean
}

/** 项目级角色与业务域裁剪（用户在某个项目上的实际身份） */
export interface ProjectRole {
  projectId: string
  /** 在该项目上的主角色（一个用户可能同时在多项目上拥有不同角色） */
  role: RoleKey
  /** 仅 engineer 角色生效：在本项目上开放哪些业务域 */
  domains?: DomainGrants
}

/** Studio 用户（demo 用虚拟用户，未来接 SSO/OAuth） */
export interface StudioUser {
  id: string
  name: string
  /** 职位/身份描述，如 "交通设计院 · 高级工程师" */
  title: string
  /** 头像 emoji 或字母缩写（demo 用 emoji） */
  avatar: string
  /** 全局主角色（展示用，实际以项目级 ProjectRole 为准） */
  primaryRole: RoleKey
  /** 参与的项目 + 项目内角色 */
  projectRoles: ProjectRole[]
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
