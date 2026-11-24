import type { EnergyFacility } from '@/types'
import { equipmentModel } from './equipment'
import { overlaps, panelPlacement, roofGeometry, type DetailedBuilding, type PlanPoint } from './buildingDetail'

export type PanelCoordinates = {
  toLocal: (lon: number, lat: number) => PlanPoint
  toWorld: (x: number, z: number) => { lon: number; lat: number }
}
type Placement = ReturnType<typeof panelPlacement>

function panelIndex() {
  const cells = new Map<string, Placement[]>()
  function keys({ outline }: Placement) {
    const xs = outline.map(p=>p.x), zs = outline.map(p=>p.z)
    const result: string[] = []
    for (let x=Math.floor(Math.min(...xs)/4); x<=Math.floor(Math.max(...xs)/4); x++) {
      for (let z=Math.floor(Math.min(...zs)/4); z<=Math.floor(Math.max(...zs)/4); z++) result.push(`${x},${z}`)
    }
    return result
  }
  return {
    add(placement: Placement) {
      for (const key of keys(placement)) {
        if (!cells.has(key)) cells.set(key,[])
        cells.get(key)!.push(placement)
      }
    },
    conflicts(placement: Placement) {
      return keys(placement).some(key=>cells.get(key)?.some(other=>overlaps(placement.outline,other.outline)))
    },
  }
}

export function validateRoofPanels(building: DetailedBuilding, coordinates: PanelCoordinates, setback: number) {
  const roof = roofGeometry(building)
  const index = panelIndex()
  return building.panels.map(panel => {
    const pose = panelPlacement(building,roof,panel,coordinates.toLocal(panel.lon,panel.lat),setback)
    const ok = pose.valid && !index.conflicts(pose)
    if (ok) index.add(pose)
    return {
      ...panel,
      rotationDeg: pose.yaw,
      tiltDeg: pose.pitch,
      rooftop: { buildingId: building.id, faceId: pose.faceId, elevation: pose.elevation, needsAdjustment: !ok,
        surfaceElevation: pose.surfaceElevation, slopeX: pose.slopeX, slopeZ: pose.slopeZ },
    }
  })
}

export function addRoofPanels(building: DetailedBuilding, template: EnergyFacility, coordinates: PanelCoordinates, setback: number, onlyAt?: PlanPoint) {
  const roof = roofGeometry(building)
  const result = [...building.panels]
  const index = panelIndex()
  for (const panel of building.panels) {
    const pose = panelPlacement(building,roof,panel,coordinates.toLocal(panel.lon,panel.lat),setback)
    if (pose.valid && !index.conflicts(pose)) index.add(pose)
  }
  const model = { ...equipmentModel(template,'roof'), mounting: 'roof' as const }
  const seed = { ...template, model, name: `${building.name} · 组件`, zoneId: building.zoneId }
  const add = (p: PlanPoint) => {
    const placement = panelPlacement(building,roof,seed,p,setback)
    if (!placement.valid || index.conflicts(placement)) return
    index.add(placement)
    result.push({ ...seed, ...coordinates.toWorld(p.x,p.z), id: `pv-${crypto.randomUUID()}` })
  }
  if (onlyAt) { add(onlyAt); return result }
  const columnGap = building.array?.columnGap ?? 0.12
  const rowGap = building.array?.rowGap ?? 0.24
  const phases = (pitch: number) => [((seed.roofMount?.edge ?? setback) % pitch) / pitch, 0, 1/3, 2/3]
  for (const face of roof.faces) {
    const singleFace = { ...roof, faces: [face] }
    const test = panelPlacement(building, singleFace, seed, face.points[0], setback)
    const yaw = test.yaw * Math.PI / 180
    const u = { x: Math.cos(yaw), z: Math.sin(yaw) }, v = { x: -u.z, z: u.x }
    const xs = face.points.map(p => p.x*u.x + p.z*u.z)
    const zs = face.points.map(p => p.x*v.x + p.z*v.z)
    const pitchX = test.width + Math.max(columnGap, 0.003)
    const pitchZ = test.depth + Math.max(rowGap, 0.003)
    const minX = Math.min(...xs) + test.width/2, maxX = Math.max(...xs) - test.width/2
    const minZ = Math.min(...zs) + test.depth/2, maxZ = Math.max(...zs) - test.depth/2
    let best: PlanPoint[] = []
    for (const phaseX of phases(pitchX)) for (const phaseZ of phases(pitchZ)) {
      const candidates: PlanPoint[] = []
      let tested = 0
      const limit = 10000 - result.length
      for (let z = minZ + phaseZ*pitchZ; z <= maxZ && tested < 30000 && candidates.length < limit; z += pitchZ) {
        for (let x = minX + phaseX*pitchX; x <= maxX && tested < 30000 && candidates.length < limit; x += pitchX) {
          tested++
          const point = { x: x*u.x + z*v.x, z: x*u.z + z*v.z }
          const pose = panelPlacement(building, singleFace, seed, point, setback)
          if (pose.valid && !index.conflicts(pose)) candidates.push(point)
        }
      }
      if (candidates.length > best.length) best = candidates
      if (limit <= 0) return result
    }
    for (const point of best) add(point)
  }
  return result
}

export function maximizeRoofPanels(building: DetailedBuilding, template: EnergyFacility, coordinates: PanelCoordinates, setback: number) {
  const fixed = building.panels.filter(panel => panel.status === 'locked' || panel.status === 'recognized')
  const existing = new Map(building.panels.filter(panel => panel.status === 'planned').map(panel => {
    const { x, z } = coordinates.toLocal(panel.lon, panel.lat)
    return [`${Math.round(x*100)},${Math.round(z*100)}`, panel.id] as const
  }))
  const next = addRoofPanels({ ...building, panels: fixed }, template, coordinates, setback)
  if (next.length === fixed.length) return null
  return next.map(panel => {
    if (panel.status !== 'planned') return panel
    const { x, z } = coordinates.toLocal(panel.lon, panel.lat)
    return { ...panel, id: existing.get(`${Math.round(x*100)},${Math.round(z*100)}`) ?? panel.id }
  })
}
