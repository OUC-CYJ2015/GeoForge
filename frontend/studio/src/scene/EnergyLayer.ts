import { createModuleModel, moduleSize } from './photovoltaic/ModuleModel'
import { equipmentModel } from '@/lib/newenergy/equipment'
import * as THREE from 'three'
import { shadowColors } from '@/lib/newenergy/pvShadow'
import { SiteModel } from './ServiceAreaLayer'
import { SERVICE_AREA_CANOPY_HEIGHT, SERVICE_AREA_LAYERS, SERVICE_AREA_STALLS, SERVICE_AREA_STALL_WIDTH } from '@/lib/newenergy/serviceArea'
import type { TerrainScene } from './TerrainScene'
import type { EnergyFacility, EnergyZone, EnergyZoneKind } from '@/types'

export interface EnergyLayerVisibility {
  zones: boolean
  pv: boolean
  storage: boolean
  charger: boolean
  shadows: boolean
}

const ZONE_COLOR: Record<EnergyZoneKind, number> = {
  roof: 0x4a90e2,
  ground: 0x52c41a,
  carport: 0xf2a33c,
  parking: 0xa78bfa,
}

/**
 * 光储充总图三维图层：候选区域面、光伏阵列、储能柜、充电桩与投影阴影。
 * 数据坐标统一使用 WGS84，经 TerrainScene 转为项目局部米制坐标后渲染。
 */
export class EnergyLayer {
  private readonly terrain: TerrainScene
  private readonly root = new THREE.Group()
  private readonly siteGroup = new THREE.Group()
  private readonly zoneGroup = new THREE.Group()
  private readonly pvGroup = new THREE.Group()
  private readonly storageGroup = new THREE.Group()
  private readonly chargerGroup = new THREE.Group()
  private readonly shadowGroup = new THREE.Group()

  private zones: EnergyZone[] = []
  private facilities: EnergyFacility[] = []
  private visibility: EnergyLayerVisibility = {
    zones: true,
    pv: true,
    storage: true,
    charger: true,
    shadows: true,
  }
  private siteModel?: SiteModel
  private zoneDisposables: Array<THREE.BufferGeometry | THREE.Material> = []
  private disposables: Array<THREE.BufferGeometry | THREE.Material> = []
  private pvFacilities: EnergyFacility[] = []
  private solidFacilities: Array<{
    facility: EnergyFacility
    height: number
    halfW: number
    halfD: number
    base: number
  }> = []
  private planView = false
  /** 屋顶候选区域 → 屋面高程（由园区建筑图层计算） */
  private readonly canopyTops = new Map<string, number>()
  private roofTops: Record<string, number> = {}
  private shadowMesh: THREE.Mesh | null = null
  private pvModel?: ReturnType<typeof createModuleModel>
  private pvParts: THREE.InstancedMesh[] = []
  private readonly equipmentMeshes = new Map<THREE.Object3D, EnergyFacility[]>()
  private pvMesh: THREE.InstancedMesh | null = null
  private shadowHeatmap: THREE.InstancedMesh | null = null
  private selectedPvId: string | null = null
  private pvHighlight: THREE.LineSegments | null = null

  constructor(terrain: TerrainScene) {
    this.terrain = terrain
    this.root.name = '光储充总图'
    this.root.add(this.siteGroup, this.zoneGroup, this.pvGroup, this.storageGroup, this.chargerGroup, this.shadowGroup)
    terrain.overlayRoot.add(this.root)
  }

  setData(zones: EnergyZone[], facilities: EnergyFacility[]) {
    this.zones = zones
    this.facilities = facilities
    this.rebuildServiceArea()
    this.rebuildZones()
    this.rebuildFacilities()
    this.updateShadows()
    this.applyVisibility()
  }

  setVisibility(patch: Partial<EnergyLayerVisibility>) {
    this.visibility = { ...this.visibility, ...patch }
    this.applyVisibility()
  }

  setPlanView(on: boolean) {
    this.planView = on
    this.applyVisibility()
  }

  /** 设置屋顶高程表，使屋顶光伏与阴影落在建筑屋面上 */
  setRoofTops(roofTops: Record<string, number>) {
    this.roofTops = { ...roofTops }
    if (this.facilities.length) {
      this.rebuildZones()
      this.rebuildFacilities()
      this.updateShadows()
    }
  }

  private applyVisibility() {
    this.zoneGroup.visible = !this.planView && this.visibility.zones
    this.pvGroup.visible = !this.planView && this.visibility.pv
    this.storageGroup.visible = !this.planView && this.visibility.storage
    this.chargerGroup.visible = !this.planView && this.visibility.charger
    this.shadowGroup.visible = !this.planView && this.visibility.shadows
    if (this.pvHighlight) {
      this.pvHighlight.visible = this.visibility.pv && !!this.selectedPvId
    }
  }

  /** 当前可见设备的主体实例网格 */
  get pickables(): THREE.Object3D[] {
    return [...this.equipmentMeshes].filter(([, list]) => this.visibility[list[0].kind]).map(([mesh]) => mesh)
  }

  /** 实例网格和序号对应的设备 */
  getFacility(object: THREE.Object3D, instanceIndex: number): EnergyFacility | null {
    return this.equipmentMeshes.get(object)?.[instanceIndex] ?? null
  }

  /** 选中单块光伏组件（传 null 取消） */
  selectPv(facilityId: string | null) {
    this.selectedPvId = facilityId
    if (!facilityId) {
      if (this.pvHighlight) this.pvHighlight.visible = false
      return
    }
    if (!this.pvHighlight) {
      const box = new THREE.BoxGeometry(1.06, 1.8, 1.06)
      const edges = new THREE.EdgesGeometry(box)
      box.dispose()
      const material = new THREE.LineBasicMaterial({
        color: 0xf2a33c,
        depthTest: false,
        transparent: true,
      })
      this.pvHighlight = new THREE.LineSegments(edges, material)
      this.pvHighlight.renderOrder = 21
    }
    this.syncPvHighlight()
  }

  /** 拖动中的单块光伏位移（局部米制 XZ） */
  nudgePv(facilityId: string, dx: number, dz: number) {
    if (!this.pvMesh) return
    const index = this.pvFacilities.findIndex((facility) => facility.id === facilityId)
    if (index < 0) return
    this.translatePv(index, dx, dz)
    this.syncPvHighlight()
  }

  private translatePv(index: number, dx: number, dz: number) {
    const matrix = new THREE.Matrix4()
    for (const mesh of this.pvParts) {
      mesh.getMatrixAt(index, matrix)
      matrix.elements[12] += dx
      matrix.elements[14] += dz
      mesh.setMatrixAt(index, matrix)
      mesh.instanceMatrix.needsUpdate = true
      mesh.boundingSphere = null
    }
  }

  getPvElevation(facilityId: string) {
    const index = this.pvFacilities.findIndex(facility => facility.id === facilityId)
    if (index < 0 || !this.pvMesh) return undefined
    const matrix = new THREE.Matrix4()
    this.pvMesh.getMatrixAt(index, matrix)
    const center = new THREE.Vector3().setFromMatrixPosition(matrix)
    return this.pvMesh.localToWorld(center).y
  }

  private syncPvHighlight() {
    if (!this.pvHighlight) return
    const index = this.pvFacilities.findIndex((facility) => facility.id === this.selectedPvId)
    if (index < 0 || !this.pvMesh || !this.visibility.pv) {
      this.pvHighlight.visible = false
      return
    }
    this.pvHighlight.visible = true
    if (!this.pvHighlight.parent) this.pvGroup.add(this.pvHighlight)
    const matrix = new THREE.Matrix4()
    this.pvMesh.getMatrixAt(index, matrix)
    this.pvHighlight.matrix.copy(matrix)
    this.pvHighlight.matrixAutoUpdate = false
    this.pvHighlight.matrixWorldNeedsUpdate = true
  }

  private clearGroup(group: THREE.Group) {
    group.clear()
  }

  private rebuildZones() {
    this.clearGroup(this.zoneGroup)
    for (const item of this.zoneDisposables) item.dispose()
    this.zoneDisposables = []
    for (const zone of this.zones) {
      const local = zone.boundary.map(([lon, lat]) => this.terrain.lonLatToLocal(lon, lat))
      if (local.length < 3) continue
      const center = local.reduce((acc, p) => ({ x: acc.x + p.x / local.length, z: acc.z + p.z / local.length }), { x: 0, z: 0 })
      const shape = new THREE.Shape()
      local.forEach((p, index) => {
        const x = p.x - center.x
        const y = -(p.z - center.z)
        if (index === 0) shape.moveTo(x, y)
        else shape.lineTo(x, y)
      })
      shape.closePath()
      const geometry = new THREE.ShapeGeometry(shape)
      const color = ZONE_COLOR[zone.kind] ?? 0x7fb7c9
      const material = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: zone.enabled && zone.suitable ? 0.24 : 0.07,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
      const mesh = new THREE.Mesh(geometry, material)
      mesh.rotation.x = -Math.PI / 2
      mesh.userData.zoneId = zone.id
      const outlinePoints = local.map((p) => new THREE.Vector3(p.x, 0, p.z))
      outlinePoints.push(outlinePoints[0].clone())
      mesh.position.set(
        center.x,
        (this.roofTops[zone.id] ?? this.zoneGroundHeight(center.x, center.z, local)) + 0.9,
        center.z,
      )
      this.zoneGroup.add(mesh)
      this.zoneDisposables.push(geometry, material)

      const lineGeometry = new THREE.BufferGeometry().setFromPoints(outlinePoints)
      const lineMaterial = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: zone.enabled && zone.suitable ? 0.85 : 0.28,
        depthWrite: false,
      })
      const line = new THREE.Line(lineGeometry, lineMaterial)
      line.userData.zoneId = zone.id
      line.position.y = mesh.position.y + 0.5
      this.zoneGroup.add(line)
      this.zoneDisposables.push(lineGeometry, lineMaterial)
    }
  }

  private zoneGroundHeight(cx: number, cz: number, points: Array<{ x: number; z: number }>) {
    const heights = points.map((p) => this.terrain.sampleGroundHeightLocal(p.x, p.z))
    heights.sort((a, b) => a - b)
    const median = heights[Math.floor(heights.length / 2)] ?? this.terrain.sampleGroundHeightLocal(cx, cz)
    const max = heights[heights.length - 1] ?? median
    return Math.max(median, max * 0.35 + median * 0.65)
  }

  private rebuildServiceArea() {
    this.siteModel?.dispose()
    this.canopyTops.clear()
    const model = this.siteModel = new SiteModel(this.siteGroup, (x, z) => this.terrain.sampleGroundHeightLocal(x, z))
    const box = model.box.bind(model)

    for (const layer of SERVICE_AREA_LAYERS) {
      const zone = this.zones.find((item) => item.id === layer.layer)
      if (!zone) continue
      const { x, z } = this.terrain.lonLatToLocal(...zone.center)
      const ground = this.terrain.sampleGroundHeightLocal(x, z)
      const { w, d } = layer
      if (layer.kind === 'roof') {
        box(x, ground + 0.09, z, w + 1, 0.18, d + 1, 0xa6adb0)
      } else if (layer.kind === 'carport') {
        box(x, ground + 0.084, z, w + 2, 0.168, d + 1, 0x343c41)
        for (let i = 0; i <= SERVICE_AREA_STALLS; i++) {
          const lx = x + (i - SERVICE_AREA_STALLS / 2) * SERVICE_AREA_STALL_WIDTH
          model.mark(lx, z + 3.1, 0.12, 6.2)
        }
        model.mark(x, z + 6.2, SERVICE_AREA_STALLS * SERVICE_AREA_STALL_WIDTH, 0.12)
        for (let i = 0; i < SERVICE_AREA_STALLS; i++) {
          const lx = x + (i + 0.5 - SERVICE_AREA_STALLS / 2) * SERVICE_AREA_STALL_WIDTH
          box(lx, ground + 0.23, z + 0.43, 1.65, 0.13, 0.22, 0xbbb5a1)
        }
        this.canopyTops.set(zone.id, ground + SERVICE_AREA_CANOPY_HEIGHT + 0.11)
        box(x, ground + SERVICE_AREA_CANOPY_HEIGHT, z, w, 0.22, d, 0x66778b)
        for (let offset = -27; offset <= 27; offset += 9) {
          box(x + offset, ground + 4.33, z, 0.18, 0.3, d, 0x84959d)
          for (const edge of [-5.6, -0.35]) {
            box(x + offset, ground + SERVICE_AREA_CANOPY_HEIGHT / 2, z + edge, 0.3, SERVICE_AREA_CANOPY_HEIGHT, 0.3, 0xb7c3cc)
            box(x + offset, ground + 0.21, z + edge, 0.62, 0.42, 0.62, 0x919b9b)
          }
        }
        for (const edge of [-6.5, 6.5]) box(x, ground + 4.52, z + edge, w, 0.24, 0.16, 0x8b9ca4)
        model.sign(x, ground + 4.34, z + 6.66, '小客车 · 充电')
      } else {
        box(x, ground + 0.13, z, w, 0.26, d, 0x535b66)
        box(x, ground + 0.29, z + 4, w - 4, 0.06, 2.5, 0xa2a39d)
        box(x, ground + 0.23, z - 3, w - 5, 0.07, 7, 0x9ca3a5)
        for (const edge of [-1, 1]) {
          const rail = 0x8b9ca9
          const zz = z + edge * d / 2
          const xx = x + edge * w / 2
          for (const h of [0.42, 1.63]) {
            box(xx, ground + h, z, 0.08, 0.09, d, rail)
            if (edge > 0) box(x, ground + h, zz, w, 0.09, 0.08, rail)
            else for (const side of [-1, 1]) box(x + side * (w + 4) / 4, ground + h, zz, (w - 4) / 2, 0.09, 0.08, rail)
          }
          for (let u = -w / 2; u <= w / 2; u += 0.5) {
            if (edge < 0 && Math.abs(u) < 2) continue
            box(x + u, ground + 0.99, zz, 0.042, 1.28, 0.04, rail)
          }
          for (let v = -d / 2; v <= d / 2; v += 0.5) box(xx, ground + 0.99, z + v, 0.04, 1.28, 0.042, rail)
        }
        model.sign(x + 5, ground + 1.75, z - d / 2 - 0.1, '储能设备区', Math.PI)
      }
    }
    const activeCanopies = new Set(this.facilities.filter((facility) => facility.kind === 'pv').map((facility) => facility.zoneId))
    for (const zone of this.zones) {
      if (zone.kind !== 'carport' || this.canopyTops.has(zone.id) || !activeCanopies.has(zone.id) || zone.boundary.length < 4) continue
      const { x, z } = this.terrain.lonLatToLocal(...zone.center)
      const [a, b, , d] = zone.boundary.map(([lon, lat]) => this.terrain.lonLatToLocal(lon, lat))
      const width = Math.hypot(b.x - a.x, b.z - a.z)
      const depth = Math.hypot(d.x - a.x, d.z - a.z)
      const angle = Math.atan2(b.z - a.z, b.x - a.x)
      const top = this.terrain.sampleGroundHeightLocal(x, z) + SERVICE_AREA_CANOPY_HEIGHT + 0.11
      this.canopyTops.set(zone.id, top)
      box(x, top - 0.11, z, width, 0.22, depth, 0x66778b, -angle)
      const columns = Math.max(1, Math.ceil(width / 9))
      for (let i = 0; i <= columns; i++) {
        const u = (i / columns - 0.5) * (width - 0.5)
        for (const v of [-depth / 2 + 0.25, depth / 2 - 0.25]) {
          const px = x + u * Math.cos(angle) - v * Math.sin(angle)
          const pz = z + u * Math.sin(angle) + v * Math.cos(angle)
          const ground = this.terrain.sampleGroundHeightLocal(px, pz)
          const height = Math.max(0.1, top - 0.22 - ground)
          box(px, ground + height / 2, pz, 0.24, height, 0.24, 0x8d9da9, -angle)
        }
      }
    }
    model.finish()
  }

  get shadowObstacles() {
    return [this.siteGroup, this.storageGroup, this.chargerGroup]
  }

  shadowPanels(facilities: EnergyFacility[]) {
    const kinds = new Map(this.zones.map(zone => [zone.id, zone.kind]))
    const pose = new THREE.Object3D()
    const portrait = new THREE.Matrix4().makeRotationY(Math.PI / 2)
    return facilities.filter(item => item.kind === 'pv').map(facility => {
      const { x, z } = this.terrain.lonLatToLocal(facility.lon, facility.lat)
      const model = equipmentModel(facility, kinds.get(facility.zoneId))
      const base = this.roofTops[facility.zoneId] ?? this.canopyTops.get(facility.zoneId) ??
        this.terrain.sampleGroundHeightLocal(x, z)
      const tilt = THREE.MathUtils.degToRad(facility.tiltDeg ?? 22)
      const clearance = model.mounting === 'ground' ? 0.9 : model.mounting === 'roof' ? 0.28 : 0.2
      pose.position.set(x, facility.rooftop?.elevation ?? (base + clearance + Math.sin(tilt) * model.depthM / 2), z)
      pose.rotation.set(tilt, -THREE.MathUtils.degToRad(facility.rotationDeg), 0, 'YXZ')
      pose.scale.set(model.widthM, model.heightM, model.depthM)
      pose.updateMatrix()
      if (facility.roofMount?.portrait) pose.matrix.multiply(portrait)
      return { id: facility.id, matrix: pose.matrix.toArray() }
    })
  }

  setShadowHeatmap(scores?: Record<string, number>, facilities = this.pvFacilities) {
    if (this.shadowHeatmap) {
      this.shadowHeatmap.removeFromParent()
      this.shadowHeatmap.geometry.dispose()
      ;(this.shadowHeatmap.material as THREE.Material).dispose()
      this.shadowHeatmap.dispose()
      this.shadowHeatmap = null
    }
    if (!scores) return
    const panels = this.shadowPanels(facilities).filter(panel => scores[panel.id] != null)
    if (!panels.length) return
    const geometry = new THREE.PlaneGeometry(1, 1)
    geometry.rotateX(-Math.PI / 2).translate(0, 0.53, 0)
    const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
    const mesh = new THREE.InstancedMesh(geometry, material, panels.length)
    const palette = shadowColors.map(color => new THREE.Color(color))
    const matrix = new THREE.Matrix4()
    const color = new THREE.Color()
    panels.forEach((panel, index) => {
      const level = THREE.MathUtils.clamp(scores[panel.id], 0, 1) * (palette.length - 1)
      const lower = Math.min(Math.floor(level), palette.length - 2)
      color.copy(palette[lower]).lerp(palette[lower + 1], level - lower)
      mesh.setColorAt(index, color)
      mesh.setMatrixAt(index, matrix.fromArray(panel.matrix))
    })
    this.shadowHeatmap = mesh
    this.pvGroup.add(mesh)
  }

  private rebuildFacilities() {
    this.setShadowHeatmap()
    for (const mesh of [...this.pvGroup.children, ...this.storageGroup.children, ...this.chargerGroup.children]) {
      if (mesh instanceof THREE.InstancedMesh) mesh.dispose()
    }
    this.clearGroup(this.pvGroup)
    this.clearGroup(this.storageGroup)
    this.clearGroup(this.chargerGroup)
    for (const item of this.disposables) item.dispose()
    this.disposables = []
    this.equipmentMeshes.clear()
    this.pvParts = []
    this.solidFacilities = []
    this.pvMesh = null
    const zones = new Map(this.zones.map((zone) => [zone.id, zone.kind]))

    type Part = { color: number; matrices: THREE.Matrix4[] }
    const parts = new Map<string, Part>()
    const transform = new THREE.Object3D()
    const box = (key: string, color: number, parent: THREE.Matrix4,
      x: number, y: number, z: number, width: number, height: number, depth: number) => {
      transform.position.set(x, y, z)
      transform.scale.set(width, height, depth)
      transform.updateMatrix()
      let part = parts.get(key)
      if (!part) {
        part = { color, matrices: [] }
        parts.set(key, part)
      }
      part.matrices.push(new THREE.Matrix4().multiplyMatrices(parent, transform.matrix))
    }
    const moduleKeys = ['frame', 'module-back', 'module-cells']
    const render = (group: THREE.Group, facilities: EnergyFacility[]) => {
      if (!parts.size) return
      const geometry = new THREE.BoxGeometry(1, 1, 1)
      this.disposables.push(geometry)
      for (const [key, { color, matrices }] of parts) {
        const modelIndex = group === this.pvGroup ? moduleKeys.indexOf(key) : -1
        const modelPart = modelIndex < 0 ? undefined : this.pvModel?.lite[modelIndex]
        const material = modelPart?.material ?? new THREE.MeshBasicMaterial({ color })
        const mesh = new THREE.InstancedMesh(modelPart?.geometry ?? geometry, material, matrices.length)
        if (group === this.pvGroup) facilities.forEach((facility,index) => {
          if (facility.rooftop?.needsAdjustment) mesh.setColorAt(index,new THREE.Color(1.5,0.55,0.28))
        })
        matrices.forEach((matrix, index) => mesh.setMatrixAt(index, matrix))
        mesh.instanceMatrix.needsUpdate = true
        group.add(mesh)
        if (!modelPart) this.disposables.push(material)
        if (group === this.pvGroup) this.pvParts.push(mesh)
        if (modelPart || key === 'body') this.equipmentMeshes.set(mesh, facilities)
        if (key === 'frame') this.pvMesh = mesh
      }
      parts.clear()
    }

    this.pvFacilities = this.facilities.filter((facility) => facility.kind === 'pv')
    if (this.pvFacilities.length && !this.pvModel) {
      this.pvModel = createModuleModel(this.terrain.renderer.capabilities.getMaxAnisotropy(), false)
      for (const { geometry } of this.pvModel.lite) {
        geometry.translate(0, -moduleSize.height / 2, -moduleSize.thickness / 2)
          .scale(1 / moduleSize.width, 1 / moduleSize.height, 1 / moduleSize.thickness)
          .rotateX(-Math.PI / 2)
      }
    }
    const portrait = new THREE.Matrix4().makeRotationY(Math.PI / 2)
    const pose = new THREE.Object3D()
    for (const facility of this.pvFacilities) {
      const { x, z } = this.terrain.lonLatToLocal(facility.lon, facility.lat)
      const model = equipmentModel(facility, zones.get(facility.zoneId))
      const { widthM: w, depthM: d, heightM: h } = model
      const ground = this.terrain.sampleGroundHeightLocal(x, z)
      const base = this.roofTops[facility.zoneId] ?? this.canopyTops.get(facility.zoneId) ?? ground
      const tilt = THREE.MathUtils.degToRad(facility.tiltDeg ?? 22)
      const yaw = THREE.MathUtils.degToRad(facility.rotationDeg)
      const clearance = model.mounting === 'ground' ? 0.9 : model.mounting === 'roof' ? 0.28 : 0.2
      const elevation = facility.rooftop?.elevation != null
        ? facility.rooftop.elevation - base
        : clearance + Math.sin(tilt) * d / 2
      pose.position.set(x, base + elevation, z)
      pose.rotation.set(tilt, -yaw, 0, 'YXZ')
      pose.updateMatrix()
      for (const key of moduleKeys) {
        box(key, 0xffffff, pose.matrix, 0, 0, 0, w, h, d)
        if (facility.roofMount?.portrait) parts.get(key)?.matrices.at(-1)?.multiply(portrait)
      }
      const supportBase = facility.rooftop?.surfaceElevation ?? base
      pose.position.y = supportBase
      pose.rotation.x = 0
      pose.updateMatrix()
      const postWidth = model.mounting === 'ground' ? 0.09 : 0.055
      for (const side of [-1, 1]) {
        for (const end of [-1, 1]) {
          const supportDepth = end * d * 0.35
          const u = side * w * 0.33
          const v = supportDepth * Math.cos(tilt)
          const foot = model.mounting === 'ground'
            ? this.terrain.sampleGroundHeightLocal(x + u * Math.cos(yaw) - v * Math.sin(yaw), z + u * Math.sin(yaw) + v * Math.cos(yaw)) - base
            : 0
          const dx = u * Math.cos(yaw) - v * Math.sin(yaw)
          const dz = u * Math.sin(yaw) + v * Math.cos(yaw)
          const roofFoot = facility.rooftop?.surfaceElevation == null ? foot :
            (facility.rooftop.slopeX ?? 0) * dx + (facility.rooftop.slopeZ ?? 0) * dz
          const height = Math.max(0.04, base + elevation - supportBase - Math.sin(tilt) * supportDepth - roofFoot)
          box(`support-${side}-${end}`, 0x74838e, pose.matrix,
            u, roofFoot + height / 2, v, postWidth, height, postWidth)
        }
      }
    }
    render(this.pvGroup, this.pvFacilities)

    for (const kind of ['storage', 'charger'] as const) {
      const list = this.facilities.filter((facility) => facility.kind === kind)
      for (const facility of list) {
        const { x, z } = this.terrain.lonLatToLocal(facility.lon, facility.lat)
        const model = equipmentModel(facility)
        const { widthM: w, depthM: d, heightM: h } = model
        const base = this.terrain.sampleGroundHeightLocal(x, z) + (facility.zoneId === 'A-CANOPY' ? 0.168 : facility.zoneId === 'E-STORAGE' ? 0.26 : 0)
        pose.position.set(x, base, z)
        pose.rotation.set(0, -THREE.MathUtils.degToRad(facility.rotationDeg), 0)
        pose.updateMatrix()
        box('body', kind === 'storage' ? 0xd8e2e8 : 0x24364c, pose.matrix, 0, (h + 0.12) / 2, 0, w, h - 0.12, d)
        box('plinth', 0x647485, pose.matrix, 0, 0.06, 0, w, 0.12, d)
        if (kind === 'storage') {
          for (const side of [-1, 1]) {
            box(`door-${side}`, 0xa5bbc7, pose.matrix, side * w * 0.25, h * 0.52, d / 2, w * 0.46, h * 0.82, 0.035)
            box(`handle-${side}`, 0x42525d, pose.matrix, side * w * 0.09, h * 0.51, d / 2 + 0.025, 0.035, 0.17, 0.03)
          }
          for (let row = 0; row < 5; row++) {
            box(`vent-${row}`, 0x566773, pose.matrix, w * 0.25, h * 0.26 + row * 0.055, d / 2 + 0.024, w * 0.29, 0.026, 0.012)
          }
        } else {
          box('face', 0x43a999, pose.matrix, 0, h * 0.73, -d / 2, w * 0.88, h * 0.35, 0.035)
          box('screen', 0x111f2b, pose.matrix, 0, h * 0.77, -d / 2 - 0.025, w * 0.52, h * 0.1, 0.02)
          for (const side of [-1, 1]) {
            if (side < 0 || (model.connectorCount ?? 2) > 1) {
              box(`plug-${side}`, 0x14212f, pose.matrix, side * w * 0.48, h * 0.58, -d * 0.25, 0.09, 0.19, 0.12)
              box(`cable-${side}`, 0x252d35, pose.matrix, side * w * 0.52, h * 0.38, -d * 0.25, 0.035, h * 0.36, 0.04)
            }
            box(`bollard-${side}`, 0xe5b74c, pose.matrix, side * 0.46, 0.39, -0.37, 0.1, 0.78, 0.1)
            if (facility.zoneId !== 'A-CANOPY' && ['parking', 'carport'].includes(zones.get(facility.zoneId) ?? '')) {
              box(`stall-${side}`, 0xe3edf0, pose.matrix, side * 1.42, 0.025, -2.28, 0.08, 0.025, 4.5)
            }
          }
        }
        this.solidFacilities.push({ facility, height: h, halfW: w / 2, halfD: d / 2, base })
      }
      render(kind === 'storage' ? this.storageGroup : this.chargerGroup, list)
    }

    this.syncPvHighlight()
  }

  /** 按当前太阳方向重建阴影投影，用于阴影影响可视化 */
  updateShadows() {
    this.clearGroup(this.shadowGroup)
    if (this.shadowMesh) {
      this.shadowMesh.geometry.dispose()
      ;(this.shadowMesh.material as THREE.Material).dispose()
      this.shadowMesh = null
    }
    if (!this.visibility.shadows) return
    const sun = this.terrain.sunDirection
    if (sun.y <= 0.06) return

    const positions: number[] = []
    const pushQuad = (corners: Array<{ x: number; y: number; z: number }>) => {
      const projected = corners.map((c) => {
        const t = Math.max(0, c.y - 0.2) / sun.y
        const x = c.x - sun.x * t
        const z = c.z - sun.z * t
        return { x, z, y: this.terrain.sampleGroundHeightLocal(x, z) + 0.9 }
      })
      const order = [0, 1, 2, 0, 2, 3]
      for (const idx of order) {
        positions.push(projected[idx].x, projected[idx].y, projected[idx].z)
      }
    }

    // 光伏阵列投影（按组件外框）
    const matrix = new THREE.Matrix4()
    if (this.pvMesh) {
      for (let i = 0; i < this.pvFacilities.length; i++) {
        this.pvMesh.getMatrixAt(i, matrix)
        pushQuad([[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]
          .map(([x, z]) => new THREE.Vector3(x, 0.5, z).applyMatrix4(matrix)))
      }
    }

    // 储能 / 充电桩投影（矩形水平投影）
    for (const item of this.solidFacilities) {
      const { x, z } = this.terrain.lonLatToLocal(item.facility.lon, item.facility.lat)
      const yaw = THREE.MathUtils.degToRad(item.facility.rotationDeg)
      const cos = Math.cos(yaw)
      const sin = Math.sin(yaw)
      const y = item.base + item.height
      const corners = [
        [-item.halfW, -item.halfD],
        [item.halfW, -item.halfD],
        [item.halfW, item.halfD],
        [-item.halfW, item.halfD],
      ].map(([u, v]) => {
        const dx = u * cos - v * sin
        const dz = u * sin + v * cos
        return { x: x + dx, y, z: z + dz }
      })
      pushQuad(corners)
    }

    if (!positions.length) return
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    const material = new THREE.MeshBasicMaterial({
      color: 0x05070a,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    const mesh = new THREE.Mesh(geometry, material)
    this.shadowMesh = mesh
    this.shadowGroup.add(mesh)
  }

  dispose() {
    this.setShadowHeatmap()
    for (const item of this.zoneDisposables) item.dispose()
    for (const mesh of [...this.pvGroup.children, ...this.storageGroup.children, ...this.chargerGroup.children]) {
      if (mesh instanceof THREE.InstancedMesh) mesh.dispose()
    }
    this.equipmentMeshes.clear()
    this.siteModel?.dispose()
    this.clearGroup(this.zoneGroup)
    this.clearGroup(this.pvGroup)
    this.clearGroup(this.storageGroup)
    this.clearGroup(this.chargerGroup)
    this.clearGroup(this.shadowGroup)
    if (this.shadowMesh) {
      this.shadowMesh.geometry.dispose()
      ;(this.shadowMesh.material as THREE.Material).dispose()
      this.shadowMesh = null
    }
    if (this.pvHighlight) {
      this.pvHighlight.geometry.dispose()
      ;(this.pvHighlight.material as THREE.Material).dispose()
      this.pvHighlight = null
    }
    this.pvMesh = null
    for (const item of this.disposables) item.dispose()
    this.disposables = []
    this.pvModel?.dispose()
    this.terrain.overlayRoot.remove(this.root)
  }
}
