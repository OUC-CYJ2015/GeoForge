import { equipmentModel, PV_WIDTH_M, PV_DEPTH_M } from './equipment'
import { SERVICE_AREA_ID, SERVICE_AREA_LAYERS, SERVICE_AREA_STALLS, SERVICE_AREA_STALL_WIDTH } from './serviceArea'
import { clamp, extentHeightKm, extentWidthKm } from '@/lib/geo'
import type {
  EnergyConstraints,
  EnergyFacility,
  EnergyMetrics,
  EnergyObjectives,
  EnergyScheme,
  EnergyZone,
  EnergyZoneKind,
  Project,
} from '@/types'

/** 单块组件参数（约 580 Wp 双面组件） */
const PANEL_W = PV_WIDTH_M
const PANEL_D = PV_DEPTH_M
const PANEL_KWP = 0.58
/** 单机储能柜 */
const CABINET_KWH = 215
const CABINET_COST = 22
const CHARGER_COST = 3.5
/** 全年等效发电小时（基准，MWh / kWp） */
const SPECIFIC_YIELD = 1.18
/** 组件布置上限（保证浏览器三维性能） */
const MAX_PANELS = 560

export const DEFAULT_CONSTRAINTS: EnergyConstraints = {
  tiltDeg: 22,
  rowSpacingM: 1.2,
  maxSlopeDeg: 12,
  minAreaM2: 600,
  gridCapacityKw: 1200,
  chargerRatio: 0.3,
  roofOnly: false,
  maxInvestmentWan: 900,
}

export const DEFAULT_OBJECTIVES: EnergyObjectives = {
  efficiency: 72,
  cost: 55,
  stability: 62,
  roi: 66,
}

export const ZONE_KIND_META: Record<EnergyZoneKind, { label: string; short: string; tone: string }> = {
  roof: { label: '建筑屋顶', short: 'ROOF', tone: '#4a90e2' },
  ground: { label: '地面场地', short: 'GROUND', tone: '#52c41a' },
  carport: { label: '光伏车棚', short: 'CARPORT', tone: '#f2a33c' },
  parking: { label: '停车场', short: 'PARKING', tone: '#a78bfa' },
}

/** 确定性伪随机（同一项目 + 种子可复现） */
export function mulberry32(seed: number) {
  let a = seed >>> 0
  return function random() {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 项目局部米制坐标（X 东 / Z 南）→ 经纬度 */
export function localToLonLat(project: Project, x: number, z: number): [number, number] {
  const widthM = Math.max(200, extentWidthKm(project.extent) * 1000)
  const heightM = Math.max(200, extentHeightKm(project.extent) * 1000)
  const lon = project.extent.west + (x / widthM + 0.5) * (project.extent.east - project.extent.west)
  const lat = project.extent.north - (z / heightM + 0.5) * (project.extent.north - project.extent.south)
  return [lon, lat]
}

/** 经纬度 → 项目局部米制坐标 */
export function lonLatToLocal(project: Project, lon: number, lat: number): { x: number; z: number } {
  const widthM = Math.max(200, extentWidthKm(project.extent) * 1000)
  const heightM = Math.max(200, extentHeightKm(project.extent) * 1000)
  const x = ((lon - project.extent.west) / (project.extent.east - project.extent.west) - 0.5) * widthM
  const z = (0.5 - (lat - project.extent.south) / (project.extent.north - project.extent.south)) * heightM
  return { x, z }
}

interface ZoneSlot {
  kind: EnergyZoneKind
  /** 中心（相对项目中心，米） */
  x: number
  z: number
  /** 宽 / 深（米） */
  w: number
  d: number
  rot: number
  slope: number
  shading: number
  density: number
  name: string
}

/**
 * 环境自动识别（演示）：依据项目范围、种子与识别源，生成候选区域。
 * 识别结果包含屋顶、地面、车棚、停车场四类，并带有坡度 / 遮挡 / 建筑密度等环境因子。
 */
export function recognizeZones(project: Project, seed = project.seed): EnergyZone[] {
  if (project.id === SERVICE_AREA_ID) {
    return SERVICE_AREA_LAYERS.map((item) => ({
      id: item.layer,
      name: item.name,
      kind: item.kind,
      center: localToLonLat(project, item.x, item.z),
      boundary: rectBoundary(project, item.x, item.z, item.w, item.d, 0),
      areaM2: item.w * item.d,
      slopeDeg: 0,
      shadingRatio: 0.08,
      buildingDensity: 0.2,
      score: 92,
      suitable: true,
      source: 'drawing',
      enabled: true,
    }))
  }
  const rng = mulberry32((seed || 1) * 7919 + 41)
  const widthM = Math.max(200, extentWidthKm(project.extent) * 1000)
  const heightM = Math.max(200, extentHeightKm(project.extent) * 1000)
  // 光储充站址按约 1 km 级场地布置，不随公路项目数百平方公里范围无限放大
  const siteSpan = clamp(Math.min(widthM, heightM) * 0.55, 320, 1000)
  const spanX = Math.min(widthM * 0.62, siteSpan)
  const spanZ = Math.min(heightM * 0.62, siteSpan)

  const slots: ZoneSlot[] = [
    { kind: 'roof', name: '综合楼屋顶', x: -spanX * 0.34, z: -spanZ * 0.3, w: 62, d: 42, rot: -8, slope: 2.4, shading: 0.1, density: 0.72 },
    { kind: 'roof', name: '生产厂房屋顶', x: spanX * 0.3, z: -spanZ * 0.34, w: 88, d: 46, rot: 12, slope: 1.8, shading: 0.16, density: 0.66 },
    { kind: 'roof', name: '仓储中心屋顶', x: spanX * 0.36, z: spanZ * 0.24, w: 70, d: 38, rot: -18, slope: 3.1, shading: 0.22, density: 0.61 },
    { kind: 'ground', name: '东侧绿地', x: spanX * 0.63, z: spanZ * 0.02, w: 92, d: 66, rot: 6, slope: 5.4, shading: 0.08, density: 0.04 },
    { kind: 'ground', name: '南侧坡地', x: -spanX * 0.12, z: spanZ * 0.58, w: 104, d: 58, rot: -4, slope: 15.8, shading: 0.12, density: 0.03 },
    { kind: 'ground', name: '西侧空地', x: -spanX * 0.62, z: spanZ * 0.08, w: 86, d: 60, rot: 15, slope: 4.2, shading: 0.28, density: 0.06 },
    { kind: 'carport', name: '员工停车棚', x: -spanX * 0.32, z: spanZ * 0.26, w: 76, d: 26, rot: 2, slope: 1.2, shading: 0.18, density: 0.22 },
    { kind: 'carport', name: '物流装卸车棚', x: spanX * 0.1, z: -spanZ * 0.6, w: 64, d: 24, rot: -10, slope: 1.6, shading: 0.34, density: 0.3 },
    { kind: 'parking', name: '访客停车场', x: spanX * 0.52, z: spanZ * 0.44, w: 82, d: 48, rot: 8, slope: 1.1, shading: 0.2, density: 0.18 },
    { kind: 'ground', name: '北侧林带', x: -spanX * 0.46, z: -spanZ * 0.5, w: 78, d: 52, rot: 22, slope: 6.8, shading: 0.62, density: 0.08 },
  ]

  return slots.map((slot, index) => {
    const jitter = () => (rng() - 0.5) * 10
    const cx = clamp(slot.x + jitter(), -widthM * 0.44, widthM * 0.44)
    const cz = clamp(slot.z + jitter(), -heightM * 0.44, heightM * 0.44)
    const w = slot.w * (0.9 + rng() * 0.2)
    const d = slot.d * (0.9 + rng() * 0.2)
    const rot = slot.rot + (rng() - 0.5) * 8
    const slope = clamp(slot.slope + (rng() - 0.5) * 1.6, 0.4, 26)
    const shading = clamp(slot.shading + (rng() - 0.5) * 0.06, 0.02, 0.85)
    const density = slot.density
    const area = Math.round(w * d * 0.92)
    const bonus = slot.kind === 'roof' ? 9 : slot.kind === 'carport' ? 5 : slot.kind === 'parking' ? 3 : 0
    const score = clamp(100 - slope * 2.7 - shading * 62 - Math.abs(density - 0.3) * 22 + bonus, 18, 98)
    const source = slot.kind === 'roof' ? 'aerial' : slot.kind === 'ground' ? 'satellite' : 'ground'

    const boundary = rectBoundary(project, cx, cz, w, d, rot)
    return {
      id: `zone-${index + 1}`,
      name: slot.name,
      kind: slot.kind,
      center: localToLonLat(project, cx, cz),
      boundary,
      areaM2: area,
      slopeDeg: Number(slope.toFixed(1)),
      shadingRatio: Number(shading.toFixed(2)),
      buildingDensity: Number(density.toFixed(2)),
      score: Math.round(score),
      suitable: true,
      source,
      enabled: true,
    }
  })
}

/** 旋转矩形边界（经纬度） */
function rectBoundary(project: Project, cx: number, cz: number, w: number, d: number, rotDeg: number): Array<[number, number]> {
  const rad = (rotDeg * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const corners: Array<[number, number]> = [
    [-w / 2, -d / 2],
    [w / 2, -d / 2],
    [w / 2, d / 2],
    [-w / 2, d / 2],
  ]
  return corners.map(([u, v]) => {
    const x = cx + u * cos - v * sin
    const z = cz + u * sin + v * cos
    return localToLonLat(project, x, z)
  })
}

/** 根据约束复核区域是否适合布置 */
export function checkZone(zone: EnergyZone, constraints: EnergyConstraints): { suitable: boolean; reason?: string } {
  if (constraints.roofOnly && zone.kind !== 'roof') return { suitable: false, reason: '当前约束仅允许屋顶布置' }
  if (zone.areaM2 < constraints.minAreaM2) return { suitable: false, reason: `面积小于最小布置面积 ${constraints.minAreaM2} m²` }
  if (zone.slopeDeg > constraints.maxSlopeDeg) return { suitable: false, reason: `坡度 ${zone.slopeDeg}° 超限（≤${constraints.maxSlopeDeg}°）` }
  if (zone.shadingRatio > 0.55) return { suitable: false, reason: `遮挡率 ${(zone.shadingRatio * 100).toFixed(0)}% 过高` }
  return { suitable: true }
}

export interface OptimizeInput {
  project: Project
  zones: EnergyZone[]
  constraints: EnergyConstraints
  objectives: EnergyObjectives
  seed: number
  name: string
  strategy: string
}

/**
 * 智能布局优化：在候选区域内按倾角 / 行距 / 坡度 / 并网与投资约束排布光伏阵列，
 * 并按目标权重配置储能与充电桩，最终输出可三维展示的设施列表与方案指标。
 */
export function optimizeLayout(input: OptimizeInput): EnergyScheme {
  const { project, zones, constraints, objectives, seed, name, strategy } = input
  const rng = mulberry32((seed >>> 0) + 977)
  const usable = zones
    .map((zone) => ({ zone, check: checkZone(zone, constraints) }))
    .filter((item) => item.zone.enabled && item.check.suitable)
    .map((item) => item.zone)

  const facilities: EnergyFacility[] = []
  const tilt = clamp(constraints.tiltDeg, 5, 40)
  const isServiceArea = project.id === SERVICE_AREA_ID
  const utilization = clamp(0.78 - (objectives.cost / 100) * 0.16 + (objectives.efficiency / 100) * 0.04, 0.45, 0.9)

  /** 区域在项目局部坐标中的中心、朝向与尺寸 */
  const geometryOf = (zone: EnergyZone) => {
    const center = lonLatToLocal(project, zone.center[0], zone.center[1])
    const [p0, p1, , p3] = zone.boundary
    const a = lonLatToLocal(project, p0[0], p0[1])
    const b = lonLatToLocal(project, p1[0], p1[1])
    const c = lonLatToLocal(project, p3[0], p3[1])
    const widthM = Math.hypot(b.x - a.x, b.z - a.z)
    const depthM = Math.hypot(c.x - a.x, c.z - a.z)
    const rot = (Math.atan2(b.z - a.z, b.x - a.x) * 180) / Math.PI
    return { cx: center.x, cz: center.z, widthM, depthM, rot }
  }

  /** 区域内局部偏移（沿区域宽 / 深方向，米）→ 经纬度 */
  const pointOf = (zone: EnergyZone, u: number, v: number) => {
    const { cx, cz, rot } = geometryOf(zone)
    const rad = (rot * Math.PI) / 180
    const x = cx + u * Math.cos(rad) - v * Math.sin(rad)
    const z = cz + u * Math.sin(rad) + v * Math.cos(rad)
    return localToLonLat(project, x, z)
  }

  // 预算上限决定可布置规模
  const budgetScale = clamp(constraints.maxInvestmentWan / 900, 0.25, 1)
  let panelBudget = Math.round(MAX_PANELS * budgetScale)
  const totalWeight = usable.reduce((sum, zone) => sum + zone.areaM2 * (0.55 + zone.score / 100), 0) || 1

  for (const zone of usable) {
    if (panelBudget <= 0) break
    if (isServiceArea && zone.kind !== 'roof' && zone.kind !== 'carport') continue
    const weight = (zone.areaM2 * (0.55 + zone.score / 100)) / totalWeight
    const { widthM, depthM, rot } = geometryOf(zone)
    const roof = isServiceArea && zone.kind === 'roof'
    const panelWidthM = constraints.panelWidthM ?? PANEL_W
    const panelDepthM = constraints.panelDepthM ?? PANEL_D
    const setback = roof ? constraints.roofSetbackM ?? 2 : 2
    const yaw = roof ? constraints.roofAzimuthDeg ?? 0 : rot
    const across = roof && yaw === 90
    const colPitch = panelWidthM + 0.08
    const rowPitch = panelDepthM * Math.cos((tilt * Math.PI) / 180) +
      clamp(constraints.rowSpacingM, 0.4, 4) + 0.35
    const cols = Math.floor(((across ? depthM : widthM) - setback * 2) / colPitch)
    const rows = Math.floor(((across ? widthM : depthM) - setback * 2) / rowPitch)
    if (cols < 1 || rows < 1) continue
    const zoneTarget = Math.max(1, Math.round(MAX_PANELS * budgetScale * weight * utilization))
    const maxForZone = Math.min(cols * rows, roof ? panelBudget : zoneTarget, panelBudget)
    // 独立保留雨棚的布设额度，屋顶排布变化不占用其他设施的空间。
    const target = roof ? Math.min(maxForZone, 360) : maxForZone

    // 在区域内形成规整阵列块：按区域长宽比拆分行列，居中布置
    const aspect = Math.max(0.35, widthM / Math.max(1, depthM))
    const rowsUsed = roof ? rows : Math.max(1, Math.min(rows, Math.round(Math.sqrt(target / aspect))))
    const colsUsed = Math.max(1, Math.min(cols, Math.ceil(target / rowsUsed)))

    let placed = 0
    for (let r = 0; r < rowsUsed && placed < target; r++) {
      for (let c = 0; c < colsUsed && placed < target; c++) {
        const u = -((colsUsed - 1) * colPitch) / 2 + c * colPitch
        const v = -((rowsUsed - 1) * rowPitch) / 2 + r * rowPitch
        const [lon, lat] = pointOf(zone, across ? -v : u, across ? u : v)
        facilities.push({
          id: `pv-${seed}-${placed}-${facilities.length}`,
          kind: 'pv',
          name: `${zone.name} · 组件`,
          zoneId: zone.id,
          lon,
          lat,
          rotationDeg: Number(yaw.toFixed(1)),
          model: equipmentModel({ kind: 'pv', panelWidthM, panelDepthM }, zone.kind),
          panelWidthM,
          panelDepthM,
          tiltDeg: tilt,
          capacityKw: PANEL_KWP,
          costWan: Number((PANEL_KWP * 0.32).toFixed(3)),
          annualMwh: Number((PANEL_KWP * SPECIFIC_YIELD * (1 - zone.shadingRatio * 0.7)).toFixed(3)),
          status: 'planned',
        })
        placed++
      }
    }
    panelBudget -= placed
  }

  const pvCapacityKwp = facilities.filter((f) => f.kind === 'pv').reduce((s, f) => s + (f.capacityKw ?? 0), 0)

  const storageModel = equipmentModel({ kind: 'storage' })
  const chargerModel = equipmentModel({ kind: 'charger' })
  type Point = { x: number; z: number }
  const dot = (a: Point, b: Point) => a.x * b.x + a.z * b.z
  const footprint = (lon: number, lat: number, yaw: number, width: number, depth: number) => {
    const center = lonLatToLocal(project, lon, lat)
    const angle = yaw * Math.PI / 180
    const axes = [
      { x: Math.cos(angle), z: Math.sin(angle) },
      { x: -Math.sin(angle), z: Math.cos(angle) },
    ]
    const half = [width / 2, depth / 2]
    const corners = [-1, 1].flatMap((u) => [-1, 1].map((v) => ({
      x: center.x + u * half[0] * axes[0].x + v * half[1] * axes[1].x,
      z: center.z + u * half[0] * axes[0].z + v * half[1] * axes[1].z,
    })))
    return { center, axes, half, corners }
  }
  const occupied = facilities.filter((f) => f.model?.mounting === 'ground').map((f) =>
    footprint(f.lon, f.lat, f.rotationDeg, f.panelWidthM!, f.panelDepthM! * Math.cos(tilt * Math.PI / 180)),
  )
  const reserve = (zone: EnergyZone, lon: number, lat: number, yaw: number, width: number, depth: number) => {
    const area = footprint(lon, lat, yaw, width, depth)
    const polygon = zone.boundary.map(([x, z]) => lonLatToLocal(project, x, z))
    const inside = ({ x, z }: Point) => {
      let hit = false
      for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const a = polygon[i]
        const b = polygon[j]
        if ((a.z > z) !== (b.z > z) && x < (b.x - a.x) * (z - a.z) / (b.z - a.z) + a.x) hit = !hit
      }
      return hit
    }
    if (!area.corners.every(inside)) return false
    if (occupied.some((other) => {
      const offset = { x: other.center.x - area.center.x, z: other.center.z - area.center.z }
      return [...area.axes, ...other.axes].every((axis) => {
        const radius = (rect: typeof area) => rect.axes.reduce((sum, side, i) => sum + Math.abs(dot(axis, side)) * rect.half[i], 0)
        return Math.abs(dot(offset, axis)) < radius(area) + radius(other)
      })
    })) return false
    occupied.push(area)
    return true
  }

  // —— 储能：按稳定性目标配置 1.2 ~ 3.0 小时 ——
  const storageHours = clamp(1.1 + (objectives.stability / 100) * 1.9 - (objectives.cost / 100) * 0.35, 0.8, 3)
  const targetKwh = pvCapacityKwp * storageHours * 0.62
  const cabinetCount = pvCapacityKwp > 0
    ? isServiceArea ? 3 : Math.min(48, Math.max(1, Math.ceil(targetKwh / CABINET_KWH)))
    : 0
  const storageZones = usable.filter((z) => z.kind === 'ground')
  const storageZone = isServiceArea ? usable.find((z) => z.kind === 'ground') : storageZones[0]
  if (storageZone && cabinetCount > 0) {
    const { widthM, depthM, rot } = geometryOf(storageZone)
    for (let i = 0; i < cabinetCount; i++) {
      const col = i % 12
      const row = Math.floor(i / 12)
      const [lon, lat] = pointOf(storageZone, -widthM / 2 + 4 + col * (isServiceArea ? 3 : 1.9), depthM / 2 - (isServiceArea ? 1.3 : 3) - row * 1.6)
      if (!reserve(storageZone, lon, lat, rot, storageModel.widthM, storageModel.depthM)) continue
      facilities.push({
        model: storageModel,
        id: `storage-${seed}-${i}`,
        kind: 'storage',
        name: `${storageZone.name} · 储能柜 ${String(i + 1).padStart(2, '0')}`,
        zoneId: storageZone.id,
        lon,
        lat,
        rotationDeg: Number(rot.toFixed(1)),
        energyKwh: CABINET_KWH,
        powerKw: 100,
        costWan: CABINET_COST,
        status: 'planned',
      })
    }
  }

  // —— 充电桩：按停车类区域车位与目标占比配置 ——
  const parkingZones = usable.filter((z) => z.kind === 'parking' || z.kind === 'carport')
  const chargerCandidates = isServiceArea ? parkingZones : parkingZones.length ? parkingZones : usable.slice(0, 1)
  const chargerCount = Math.min(
    40,
    Math.round(
      chargerCandidates.reduce((sum, z) => sum + (isServiceArea ? SERVICE_AREA_STALLS : z.areaM2 / 30) * clamp(constraints.chargerRatio, 0, 0.8), 0),
    ),
  )
  let chargerIndex = 0
  for (const [zoneIndex, zone] of chargerCandidates.entries()) {
    const { widthM, depthM, rot } = geometryOf(zone)
    const cols = Math.max(1, Math.min(10, Math.floor(widthM / 3.1)))
    const limit = isServiceArea ? SERVICE_AREA_STALLS : cols * Math.floor(depthM / 5.2)
    const quota = Math.ceil((chargerCount - chargerIndex) / (chargerCandidates.length - zoneIndex))
    let placed = 0
    for (let i = 0; i < limit && placed < quota; i++) {
      const [lon, lat] = isServiceArea
        ? pointOf(zone, (i + 0.5 - SERVICE_AREA_STALLS / 2) * SERVICE_AREA_STALL_WIDTH, 6.08)
        : pointOf(zone, -widthM / 2 + (i % cols + 0.5) * 3.1, -depthM / 2 + 4.65 + Math.floor(i / cols) * 5.2)
      if (!reserve(zone, lon, lat, rot, chargerModel.widthM, chargerModel.depthM)) continue
      facilities.push({
        model: chargerModel,
        id: `charger-${seed}-${chargerIndex}`,
        kind: 'charger',
        name: `${zone.name} · 充电桩 ${String(chargerIndex + 1).padStart(2, '0')}`,
        zoneId: zone.id,
        lon,
        lat,
        rotationDeg: Number(rot.toFixed(1)),
        powerKw: clamp(60 + rng() * 60, 60, 180),
        costWan: CHARGER_COST,
        status: 'planned',
      })
      chargerIndex++
      placed++
    }
  }

  const enabledArea = usable.reduce((s, z) => s + z.areaM2, 0)
  const metrics = computeMetrics(facilities, usable, constraints, objectives, enabledArea)
  return {
    id: `scheme-${seed}`,
    projectId: project.id,
    name,
    strategy,
    constraints: { ...constraints },
    objectives: { ...objectives },
    facilities,
    metrics,
    createdAt: Date.now(),
    recommended: false,
  }
}

/** 指标测算：发电、自用、成本、LCOE、IRR、回收期、减排与综合评分 */
export function computeMetrics(
  facilities: EnergyFacility[],
  zones: EnergyZone[],
  constraints: EnergyConstraints,
  objectives: EnergyObjectives,
  enabledArea: number,
): EnergyMetrics {
  const pv = facilities.filter((f) => f.kind === 'pv')
  const storage = facilities.filter((f) => f.kind === 'storage')
  const chargers = facilities.filter((f) => f.kind === 'charger')

  const pvCapacityKwp = pv.reduce((s, f) => s + (f.capacityKw ?? 0), 0)
  const storageKwh = storage.reduce((s, f) => s + (f.energyKwh ?? 0), 0)
  const chargerCount = chargers.length

  const avgShading = zones.length
    ? zones.reduce((s, z) => s + z.shadingRatio, 0) / zones.length
    : 0.15
  const tiltLoss = Math.max(0, (constraints.tiltDeg - 32) / 90) * 0.12
  const rowLoss = Math.max(0, 1.1 - constraints.rowSpacingM) * 0.05
  const shadowLossRatio = clamp(avgShading * 0.72 + tiltLoss + rowLoss, 0.02, 0.4)

  const annualYieldMwh = pvCapacityKwp * SPECIFIC_YIELD * (1 - shadowLossRatio) * 0.98
  const dailyYield = annualYieldMwh * 1000 / 365
  const autonomyDays = dailyYield > 0 ? storageKwh / dailyYield : 0
  const selfConsumptionRatio = clamp(0.6 + autonomyDays * 0.12 + (objectives.stability / 100) * 0.1, 0.5, 0.96)

  const pvCost = pvCapacityKwp * 0.32
  const storageCost = storageKwh * 0.11
  const chargerCost = chargerCount * CHARGER_COST
  const capexWan = (pvCost + storageCost + chargerCost) * 1.12 + (pvCapacityKwp > 0 ? 8 : 0)

  const energyRevenueWan = annualYieldMwh * 0.055
  const chargingRevenueWan = chargerCount * 0.62
  const annualRevenueWan = energyRevenueWan + chargingRevenueWan
  const opexWan = capexWan * 0.015 + (pvCapacityKwp > 0 ? 2.2 : 0)
  const netAnnualWan = Math.max(0.1, annualRevenueWan - opexWan)
  const paybackYears = capexWan > 0 ? capexWan / netAnnualWan : 0
  const irr = solveIrr(capexWan, netAnnualWan, 25)
  const roiRatio = capexWan > 0 ? (netAnnualWan * 25 - capexWan) / capexWan : 0
  const lcoe =
    annualYieldMwh > 0
      ? (capexWan * 10000 + opexWan * 10000 * 25) / (annualYieldMwh * 1000 * 25 * 0.94)
      : 0.6
  const co2Tons = annualYieldMwh * 0.57
  const footprint = facilities.reduce((area, facility) => {
    const model = equipmentModel(facility)
    return area + model.widthM * model.depthM
  }, 0)
  const coverageRatio = enabledArea > 0 ? clamp(footprint / enabledArea, 0, 1) : 0

  const norm = (v: number, lo: number, hi: number) => clamp((v - lo) / (hi - lo), 0, 1)
  const efficiencyScore = pvCapacityKwp > 0 ? norm(annualYieldMwh / pvCapacityKwp, 0.85, 1.2) : 0
  const costScore = 1 - norm(lcoe, 0.12, 0.55)
  const stabilityScore = clamp(
    selfConsumptionRatio * 0.55 + clamp(autonomyDays / 2.2, 0, 1) * 0.25 + clamp(constraints.gridCapacityKw / Math.max(1, pvCapacityKwp) / 2, 0, 1) * 0.2,
    0,
    1,
  )
  const roiScore = norm(irr, 0.03, 0.2) * 0.6 + norm(1 / Math.max(0.5, paybackYears), 1 / 14, 1 / 4) * 0.4
  const weightSum =
    objectives.efficiency + objectives.cost + objectives.stability + objectives.roi || 1
  const score =
    ((efficiencyScore * objectives.efficiency +
      costScore * objectives.cost +
      stabilityScore * objectives.stability +
      roiScore * objectives.roi) /
      weightSum) *
    100

  return {
    pvCapacityKwp: Number(pvCapacityKwp.toFixed(1)),
    storageKwh: Number(storageKwh.toFixed(0)),
    chargerCount,
    annualYieldMwh: Number(annualYieldMwh.toFixed(1)),
    selfConsumptionRatio: Number(selfConsumptionRatio.toFixed(3)),
    shadowLossRatio: Number(shadowLossRatio.toFixed(3)),
    capexWan: Number(capexWan.toFixed(1)),
    lcoe: Number(lcoe.toFixed(3)),
    irr: Number(irr.toFixed(4)),
    paybackYears: Number(paybackYears.toFixed(1)),
    roiRatio: Number(roiRatio.toFixed(2)),
    co2Tons: Number(co2Tons.toFixed(1)),
    coverageRatio: Number(coverageRatio.toFixed(3)),
    score: Number(score.toFixed(1)),
  }
}

/** 二分法求解项目 IRR（25 年、年衰减 0.5%） */
function solveIrr(capexWan: number, netAnnualWan: number, years = 25): number {
  if (capexWan <= 0 || netAnnualWan <= 0) return 0
  const npv = (rate: number) => {
    let value = -capexWan
    for (let y = 1; y <= years; y++) {
      value += (netAnnualWan * Math.pow(0.995, y - 1)) / Math.pow(1 + rate, y)
    }
    return value
  }
  let lo = 0
  let hi = 0.6
  if (npv(hi) > 0) return hi
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2
    if (npv(mid) > 0) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

/** 一次生成四个策略方案（效率 / 成本 / 稳定 / 均衡），并标记推荐方案 */
export function buildSchemes(
  project: Project,
  zones: EnergyZone[],
  constraints: EnergyConstraints,
  objectives: EnergyObjectives,
  seedBase = project.seed + 100,
): EnergyScheme[] {
  const variants: Array<{
    name: string
    strategy: string
    objectives: EnergyObjectives
    constraints: EnergyConstraints
  }> = [
    {
      name: '均衡方案',
      strategy: '在效率、成本、稳定性与回报之间取平衡',
      objectives: { ...objectives },
      constraints: { ...constraints },
    },
    {
      name: '效率优先',
      strategy: '提高组件排布密度与倾角，追求最大发电量',
      objectives: { efficiency: 92, cost: 35, stability: 48, roi: 45 },
      constraints: {
        ...constraints,
        tiltDeg: clamp(constraints.tiltDeg + 4, 5, 34),
        rowSpacingM: Math.max(0.7, constraints.rowSpacingM - 0.25),
      },
    },
    {
      name: '成本优先',
      strategy: '压缩储能与充电设施规模，降低单位造价',
      objectives: { efficiency: 45, cost: 92, stability: 40, roi: 68 },
      constraints: {
        ...constraints,
        tiltDeg: clamp(constraints.tiltDeg - 3, 5, 34),
        chargerRatio: clamp(constraints.chargerRatio * 0.6, 0.05, 0.8),
        maxInvestmentWan: constraints.maxInvestmentWan * 0.72,
      },
    },
    {
      name: '稳定优先',
      strategy: '加大储能与充电桩配置，提高自用率与并网友好性',
      objectives: { efficiency: 52, cost: 38, stability: 94, roi: 40 },
      constraints: {
        ...constraints,
        rowSpacingM: clamp(constraints.rowSpacingM + 0.5, 0.4, 4),
        chargerRatio: clamp(constraints.chargerRatio + 0.18, 0.05, 0.8),
      },
    },
  ]

  const schemes = variants.map((v, i) =>
    optimizeLayout({
      project,
      zones,
      constraints: v.constraints,
      objectives: v.objectives,
      seed: seedBase + i * 137,
      name: v.name,
      strategy: v.strategy,
    }),
  )
  const best = [...schemes].sort((a, b) => b.metrics.score - a.metrics.score)[0]
  if (best) best.recommended = true
  return schemes
}
