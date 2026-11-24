import type { EnergyFacility, EnergyScheme, EnergyZone } from '@/types'
import { fits, overlaps, panelOutline, separation, type DetailedBuilding, type PlanPoint } from './buildingDetail'
import { checkZone } from './engine'
import { equipmentModel } from './equipment'
import { validateRoofPanels, type PanelCoordinates } from './roofPanels'

export function shadowCandidates(
  scheme: EnergyScheme, zones: EnergyZone[], buildings: DetailedBuilding[], coordinates: PanelCoordinates,
) {
  const zoneById = new Map(zones.map(zone => [zone.id, zone]))
  const buildingByZone = new Map(buildings.map(building => [building.zoneId, building]))
  const groups = new Map<string, EnergyFacility[]>()
  const originals = new Map(scheme.facilities.map(item => [item.id, item]))
  for (const item of scheme.facilities) {
    if (item.kind !== 'pv' || item.status !== 'planned' || item.rooftop?.needsAdjustment) continue
    const zone = zoneById.get(item.zoneId)
    if (!buildingByZone.has(item.zoneId) && (!zone?.enabled || !checkZone(zone, scheme.constraints).suitable)) continue
    const key = JSON.stringify([item.zoneId, item.rooftop?.faceId, item.rotationDeg])
    const group = groups.get(key) ?? []
    group.push(item)
    groups.set(key, group)
  }
  const outlines = (item: EnergyFacility) => {
    const model = equipmentModel(item, zoneById.get(item.zoneId)?.kind)
    const tilt = (item.tiltDeg ?? 22) * Math.PI / 180
    const depth = item.kind === 'pv' ? model.depthM * Math.cos(tilt) + model.heightM * Math.sin(tilt) : model.depthM
    return panelOutline(coordinates.toLocal(item.lon, item.lat), model.widthM, depth, item.rotationDeg * Math.PI / 180)
  }
  const candidates = []
  for (const [gap, shiftU, shiftV] of [[0.2, 0, 0], [0.5, 0, 0], [1, 0, 0],
    [0, 0, 0.5], [0, 0, -0.5], [0, 1, 0], [0, -1, 0], [0.3, 0, 0.5], [0.3, 0, -0.5]]) {
    if (gap && scheme.constraints.rowSpacingM + gap > 4) continue
    const moved = new Map<string, EnergyFacility>()
    for (const group of groups.values()) {
      const yaw = group[0].rotationDeg * Math.PI / 180
      const cos = Math.cos(yaw), sin = Math.sin(yaw)
      const points = group.map(item => coordinates.toLocal(item.lon, item.lat))
      const rows = points.map(point => -point.x * sin + point.z * cos)
      const origin = rows[0]
      const rowPitch = equipmentModel(group[0], zoneById.get(group[0].zoneId)?.kind).depthM *
        Math.cos((group[0].tiltDeg ?? 22) * Math.PI / 180) + scheme.constraints.rowSpacingM + 0.35
      const rowNumbers = rows.map(row => Math.round((row - origin) / rowPitch))
      const mean = rowNumbers.reduce((sum, row) => sum + row, 0) / rowNumbers.length
      group.forEach((item, index) => {
        const point = points[index]
        const shift = shiftV + gap * (rowNumbers[index] - mean)
        if (Math.abs(shift) + Math.abs(shiftU) < 0.001) return
        moved.set(item.id, { ...item, ...coordinates.toWorld(point.x + shiftU * cos - shift * sin,
          point.z + shiftU * sin + shift * cos) })
      })
    }
    if (!moved.size) continue
    const facilities = scheme.facilities.map(item => moved.get(item.id) ?? item)
    let valid = true
    for (const building of buildings) {
      const panels = facilities.filter(item => item.kind === 'pv' && item.zoneId === building.zoneId)
      if (!panels.some(item => moved.has(item.id))) continue
      const checked = validateRoofPanels({ ...building, panels }, coordinates, scheme.constraints.roofSetbackM ?? 2)
      if (checked.some(item => item.rooftop?.needsAdjustment && !originals.get(item.id)?.rooftop?.needsAdjustment ||
        moved.has(item.id) && item.rooftop?.faceId !== originals.get(item.id)?.rooftop?.faceId)) {
        valid = false
        break
      }
      for (const item of checked) if (moved.has(item.id)) moved.set(item.id, item)
    }
    if (!valid) continue
    const cells = new Map<string, { item: EnergyFacility; polygon: PlanPoint[] }[]>()
    const keys = (polygon: PlanPoint[]) => {
      const xs = polygon.map(point => point.x), zs = polygon.map(point => point.z)
      const result = []
      for (let x = Math.floor(Math.min(...xs) / 5); x <= Math.floor(Math.max(...xs) / 5); x++) {
        for (let z = Math.floor(Math.min(...zs) / 5); z <= Math.floor(Math.max(...zs) / 5); z++) result.push(`${x},${z}`)
      }
      return result
    }
    const boundaries = new Map(zones.map(zone => [zone.id, zone.boundary.map(point => coordinates.toLocal(...point))]))
    for (const item of facilities) {
      if (buildingByZone.has(item.zoneId) && item.kind === 'pv') continue
      const polygon = outlines(item)
      if (moved.has(item.id)) {
        const boundary = boundaries.get(item.zoneId)
        const setback = zoneById.get(item.zoneId)?.kind === 'roof' ? scheme.constraints.roofSetbackM ?? 2 : 2
        if (!boundary || !fits(boundary, polygon) || separation(boundary, polygon) < setback ||
          (zoneById.get(item.zoneId)?.kind === 'ground' && buildings.some(building => overlaps(building.footprint, polygon)))) {
          valid = false
          break
        }
      }
      for (const key of keys(polygon)) {
        const entries = cells.get(key) ?? []
        if (entries.some(other => (moved.has(item.id) || moved.has(other.item.id)) && overlaps(other.polygon, polygon))) valid = false
        entries.push({ item, polygon })
        cells.set(key, entries)
      }
      if (!valid) break
    }
    if (!valid) continue
    const distance = [...moved.values()].reduce((sum, item) => {
      const old = originals.get(item.id)!
      const a = coordinates.toLocal(old.lon, old.lat), b = coordinates.toLocal(item.lon, item.lat)
      return sum + Math.hypot(a.x - b.x, a.z - b.z)
    }, 0)
    candidates.push({ facilities: facilities.map(item => moved.get(item.id) ?? item), distance })
  }
  return candidates
}
