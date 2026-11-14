/** 经纬度范围（WGS84，度） */
export interface Extent {
  west: number
  south: number
  east: number
  north: number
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
