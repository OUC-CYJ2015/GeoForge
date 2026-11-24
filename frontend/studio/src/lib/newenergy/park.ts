import type { DetailedBuilding } from './buildingDetail'
import { SERVICE_AREA_ID, SERVICE_AREA_LAYOUT } from './serviceArea'
import { clamp, extentHeightKm, extentWidthKm } from '@/lib/geo'
import { localToLonLat, lonLatToLocal, mulberry32 } from './engine'
import type { EnergyZone, Project } from '@/types'

/** 园区建筑类型：办公 / 厂房 / 仓储 / 配套 / 门卫 */
export type ParkBuildingKind = 'office' | 'plant' | 'warehouse' | 'aux' | 'gate'

/** 园区建筑物（用于三维体块渲染，与屋顶候选区域关联） */
export interface ParkBuilding {
  id: string
  name: string
  kind: ParkBuildingKind
  /** 建筑中心（WGS84） */
  center: [number, number]
  widthM: number
  depthM: number
  /** 朝向（度，与候选区域矩形一致） */
  rotationDeg: number
  heightM: number
  floors: number
  /** 关联屋顶候选区域（仅屋顶建筑） */
  zoneId?: string
  detail?: DetailedBuilding
}

interface LocalFootprint {
  cx: number
  cz: number
  widthM: number
  depthM: number
  rot: number
}

/** 由候选区域矩形边界反算局部坐标下的中心 / 尺寸 / 朝向 */
function footprintOf(project: Project, zone: EnergyZone): LocalFootprint | null {
  if (zone.boundary.length < 4) return null
  const [p0, p1, , p3] = zone.boundary
  const a = lonLatToLocal(project, p0[0], p0[1])
  const b = lonLatToLocal(project, p1[0], p1[1])
  const c = lonLatToLocal(project, p3[0], p3[1])
  const center = lonLatToLocal(project, zone.center[0], zone.center[1])
  const widthM = Math.hypot(b.x - a.x, b.z - a.z)
  const depthM = Math.hypot(c.x - a.x, c.z - a.z)
  if (widthM < 4 || depthM < 4) return null
  return {
    cx: center.x,
    cz: center.z,
    widthM,
    depthM,
    rot: (Math.atan2(b.z - a.z, b.x - a.x) * 180) / Math.PI,
  }
}

/** 屋顶建筑的高度与类型由区域名称决定，保证同一项目可复现 */
function roofProfile(name: string): { kind: ParkBuildingKind; heightM: number } {
  if (name.includes('综合')) return { kind: 'office', heightM: 19.2 }
  if (name.includes('厂房') || name.includes('生产')) return { kind: 'plant', heightM: 15.6 }
  if (name.includes('仓储') || name.includes('仓库')) return { kind: 'warehouse', heightM: 12.4 }
  return { kind: 'aux', heightM: 10.8 }
}

/**
 * 生成园区建筑物体块。
 *
 * - 屋顶候选区域（综合楼 / 生产厂房 / 仓储中心）生成对应建筑实体，
 *   屋顶承载光伏阵列，建筑高度作为组件布置的基准面；
 * - 另按站址尺度补充研发中心、食堂、配电房与门卫等配套建筑，
 *   使俯视视角下的园区形态完整。
 */
export function buildParkBuildings(
  project: Project,
  zones: EnergyZone[],
  auxOffsets: Record<string, [number, number]> = {},
): ParkBuilding[] {
  const buildings: ParkBuilding[] = []
  const rng = mulberry32((project.seed || 1) * 131 + 29)

  for (const zone of zones) {
    if (zone.kind !== 'roof') continue
    const footprint = footprintOf(project, zone)
    if (!footprint) continue
    const profile = roofProfile(zone.name)
    const heightM = project.id === SERVICE_AREA_ID ? 8.4 : profile.heightM + (rng() - 0.5) * 1.8
    // 建筑轮廓略大于屋顶区域，保证光伏阵列落在屋面范围内
    buildings.push({
      id: `bld-${zone.id}`,
      name: zone.name,
      kind: profile.kind,
      center: localToLonLat(project, footprint.cx, footprint.cz),
      widthM: footprint.widthM + 3,
      depthM: footprint.depthM + 3,
      rotationDeg: Number(footprint.rot.toFixed(2)),
      heightM: Number(heightM.toFixed(1)),
      floors: Math.max(1, Math.round(heightM / 4)),
      zoneId: zone.id,
    })
  }

  if (project.id === SERVICE_AREA_ID) {
    const hall = SERVICE_AREA_LAYOUT.southHall
    const id = 'bld-service-area-south'
    const [lon, lat] = localToLonLat(project, hall.x, hall.z)
    const [dLon, dLat] = auxOffsets[id] ?? [0, 0]
    buildings.push({ id, name: '南区服务大厅', kind: 'office', center: [lon + dLon, lat + dLat],
      widthM: hall.width, depthM: hall.depth, heightM: hall.height, floors: 2, rotationDeg: 0 })
    return buildings
  }

  const widthM = Math.max(200, extentWidthKm(project.extent) * 1000)
  const heightM = Math.max(200, extentHeightKm(project.extent) * 1000)
  const siteSpan = clamp(Math.min(widthM, heightM) * 0.55, 320, 1000)
  const spanX = Math.min(widthM * 0.62, siteSpan)
  const spanZ = Math.min(heightM * 0.62, siteSpan)

  const aux: Array<{
    name: string
    kind: ParkBuildingKind
    x: number
    z: number
    w: number
    d: number
    rot: number
    h: number
  }> = [
    { name: '研发中心', kind: 'office', x: spanX * 0.04, z: -spanZ * 0.86, w: 34, d: 20, rot: 3, h: 17.5 },
    { name: '员工食堂', kind: 'aux', x: -spanX * 0.72, z: -spanZ * 0.76, w: 28, d: 18, rot: -7, h: 10.2 },
    { name: '10kV 配电房', kind: 'aux', x: spanX * 0.72, z: spanZ * 0.74, w: 15, d: 9, rot: 8, h: 6.2 },
    { name: '园区门卫', kind: 'gate', x: -spanX * 0.02, z: spanZ * 0.84, w: 11, d: 7, rot: 0, h: 4.4 },
  ]

  for (const item of aux) {
    const x = clamp(item.x, -widthM / 2 + item.w, widthM / 2 - item.w)
    const z = clamp(item.z, -heightM / 2 + item.d, heightM / 2 - item.d)
    const id = `bld-aux-${item.name}`
    const [baseLon, baseLat] = localToLonLat(project, x, z)
    const offset = auxOffsets[id] ?? [0, 0]
    buildings.push({
      id,
      name: item.name,
      kind: item.kind,
      center: [baseLon + offset[0], baseLat + offset[1]],
      widthM: item.w,
      depthM: item.d,
      rotationDeg: item.rot,
      heightM: item.h,
      floors: Math.max(1, Math.round(item.h / 4)),
    })
  }

  return buildings
}
