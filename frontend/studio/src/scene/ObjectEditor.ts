import type { TerrainScene } from './TerrainScene'
import type { ParkLayer } from './ParkLayer'
import type { EnergyLayer } from './EnergyLayer'
import type { EnergyFacility } from '@/types'

export type EditorSelection =
  | { type: 'building'; id: string; name: string; lon: number; lat: number; zoneId?: string }
  | { type: EnergyFacility['kind']; id: string; name: string; lon: number; lat: number; zoneId?: string }

interface EditorCallbacks {
  onSelect: (selection: EditorSelection | null) => void
  /** 建筑拖动结束：屋顶建筑回写区域位置，配套建筑回写偏移 */
  onMoveBuilding: (id: string, dLon: number, dLat: number, zoneId?: string) => void
  /** 光伏组件拖动结束：回写组件经纬度 */
  onMoveFacility: (id: string, lon: number, lat: number) => void
}

type DragState =
  | { kind: 'building'; id: string; zoneId?: string; startX: number; startZ: number; dx: number; dz: number }
  | {
      kind: 'pv'
      id: string
      facility: EnergyFacility
      startX: number
      startZ: number
      dx: number
      dz: number
    }

/**
 * 场景实体编辑器：拾取园区建筑和设备，支持拖动建筑与光伏组件。
 *
 * 交互在 pointerdown 捕获阶段拦截，命中实体时暂停 OrbitControls，
 * 拖动过程仅做视觉位移，松开鼠标后再把位移量提交给业务层持久化。
 */
export class ObjectEditor {
  private readonly canvas: HTMLCanvasElement
  private readonly host: HTMLElement
  private drag: DragState | null = null
  private pointerId = 0
  private disposed = false

  constructor(
    private readonly terrain: TerrainScene,
    private readonly park: ParkLayer,
    private readonly energy: EnergyLayer,
    private readonly callbacks: EditorCallbacks,
  ) {
    this.canvas = terrain.domElement
    this.host = this.canvas.parentElement ?? this.canvas
    this.host.addEventListener('pointerdown', this.onPointerDown, true)
    window.addEventListener('pointermove', this.onPointerMove)
    window.addEventListener('pointerup', this.onPointerUp)
    window.addEventListener('keydown', this.onKeyDown)
  }

  /** 取消选中并恢复相机交互 */
  clearSelection() {
    this.park.selectBuilding(null)
    this.energy.selectPv(null)
    this.callbacks.onSelect(null)
  }

  dispose() {
    this.disposed = true
    this.drag = null
    this.terrain.setControlsEnabled(true)
    this.host.removeEventListener('pointerdown', this.onPointerDown, true)
    window.removeEventListener('pointermove', this.onPointerMove)
    window.removeEventListener('pointerup', this.onPointerUp)
    window.removeEventListener('keydown', this.onKeyDown)
    this.clearSelection()
  }

  private onPointerDown = (event: PointerEvent) => {
    if (this.disposed || this.drag || event.button !== 0 || !this.terrain.overlayRoot.visible) return

    const buildingHit = this.terrain.raycastAt(event.clientX, event.clientY, this.park.pickables)[0]
    const equipmentHit = this.terrain.raycastAt(event.clientX, event.clientY, this.energy.pickables)[0]
    const useBuilding = !!buildingHit && (!equipmentHit || buildingHit.distance <= equipmentHit.distance)

    if (useBuilding) {
      const buildingId = buildingHit.object.userData.buildingId as string | undefined
      const info = buildingId ? this.park.getBuildingInfo(buildingId) : null
      const ground = info ? this.terrain.pickTerrainPoint(event.clientX, event.clientY) : null
      if (!info || !ground) return
      event.stopPropagation()
      event.preventDefault()
      this.beginDrag(event)
      this.drag = {
        kind: 'building',
        id: info.id,
        zoneId: info.zoneId,
        startX: ground.x,
        startZ: ground.z,
        dx: 0,
        dz: 0,
      }
      this.park.selectBuilding(info.id)
      this.energy.selectPv(null)
      this.callbacks.onSelect({
        type: 'building',
        id: info.id,
        name: info.name,
        lon: info.lon,
        lat: info.lat,
        zoneId: info.zoneId,
      })
      return
    }

    if (equipmentHit && equipmentHit.instanceId != null) {
      const facility = this.energy.getFacility(equipmentHit.object, equipmentHit.instanceId)
      if (!facility) return
      event.stopPropagation()
      event.preventDefault()
      const ground = facility.kind === 'pv' ? this.terrain.pickTerrainPoint(event.clientX, event.clientY) : null
      if (ground) {
        this.beginDrag(event)
        this.drag = {
          kind: 'pv',
          id: facility.id,
          facility,
          startX: ground.x,
          startZ: ground.z,
          dx: 0,
          dz: 0,
        }
      }
      this.park.selectBuilding(null)
      this.energy.selectPv(facility.kind === 'pv' ? facility.id : null)
      this.callbacks.onSelect({
        type: facility.kind,
        id: facility.id,
        name: facility.name,
        lon: facility.lon,
        lat: facility.lat,
        zoneId: facility.zoneId,
      })
      return
    }

    // 点击空白处取消选中，同时允许 OrbitControls 正常旋转
    this.clearSelection()
  }

  private beginDrag(event: PointerEvent) {
    this.terrain.setControlsEnabled(false)
    this.canvas.style.cursor = 'grabbing'
    this.pointerId = event.pointerId
    try {
      this.canvas.setPointerCapture(event.pointerId)
    } catch {
      /* 忽略指针捕获失败 */
    }
  }

  private onPointerMove = (event: PointerEvent) => {
    const drag = this.drag
    if (!drag || this.disposed) return
    const ground = this.terrain.pickTerrainPoint(event.clientX, event.clientY)
    if (!ground) return
    const dx = ground.x - drag.startX
    const dz = ground.z - drag.startZ
    const stepX = dx - drag.dx
    const stepZ = dz - drag.dz
    if (Math.abs(stepX) < 1e-4 && Math.abs(stepZ) < 1e-4) return

    if (drag.kind === 'building') {
      this.park.nudgeBuilding(drag.id, stepX, stepZ)
      if (drag.zoneId) this.energy.nudgeZone(drag.zoneId, stepX, stepZ)
    } else {
      this.energy.nudgePv(drag.id, stepX, stepZ)
    }
    drag.dx = dx
    drag.dz = dz
  }

  private onPointerUp = () => {
    const drag = this.drag
    if (!drag) return
    this.drag = null
    this.terrain.setControlsEnabled(true)
    this.canvas.style.cursor = ''
    try {
      this.canvas.releasePointerCapture(this.pointerId)
    } catch {
      /* 忽略 */
    }

    if (Math.abs(drag.dx) < 0.01 && Math.abs(drag.dz) < 0.01) return

    const origin = this.terrain.localToLonLat(0, 0)
    const target = this.terrain.localToLonLat(drag.dx, drag.dz)
    const dLon = target.lon - origin.lon
    const dLat = target.lat - origin.lat

    if (drag.kind === 'building') {
      this.callbacks.onMoveBuilding(drag.id, dLon, dLat, drag.zoneId)
      const info = this.park.getBuildingInfo(drag.id)
      if (info) {
        this.callbacks.onSelect({
          type: 'building',
          id: info.id,
          name: info.name,
          lon: info.lon,
          lat: info.lat,
          zoneId: info.zoneId,
        })
      }
      return
    }

    const start = this.terrain.lonLatToLocal(drag.facility.lon, drag.facility.lat)
    const { lon, lat } = this.terrain.localToLonLat(start.x + drag.dx, start.z + drag.dz)
    this.callbacks.onMoveFacility(drag.id, lon, lat)
    this.callbacks.onSelect({
      type: 'pv',
      id: drag.id,
      name: drag.facility.name,
      lon,
      lat,
      zoneId: drag.facility.zoneId,
    })
  }

  private onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') this.clearSelection()
  }
}
