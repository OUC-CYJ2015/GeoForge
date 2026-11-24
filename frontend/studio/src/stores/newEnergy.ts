import type { DetailedBuilding } from '@/lib/newenergy/buildingDetail'
import { defineStore } from 'pinia'
import type {
  EnergyConstraints,
  EnergyEnvDataset,
  EnergyEnvKind,
  EnergyMetrics,
  EnergyObjectives,
  EnergyRecognitionResult,
  EnergyScheme,
  EnergyZone,
  Project,
} from '@/types'
import {
  DEFAULT_CONSTRAINTS,
  DEFAULT_OBJECTIVES,
  buildSchemes,
  checkZone,
  computeMetrics,
  localToLonLat,
  lonLatToLocal,
  optimizeLayout,
  recognizeZones,
} from '@/lib/newenergy/engine'

import { SERVICE_AREA_DWG, SERVICE_AREA_ID, SERVICE_AREA_LEGACY_CENTER } from '@/lib/newenergy/serviceArea'

const STORE_KEY = 'geoforge.studio.newenergy.v1'

/** 单个项目的总图设计状态 */
export interface NewEnergyProjectState {
  projectId: string
  datasets: EnergyEnvDataset[]
  zones: EnergyZone[]
  constraints: EnergyConstraints
  objectives: EnergyObjectives
  schemes: EnergyScheme[]
  activeSchemeId: string
  /** 环境识别完成时间 */
  analyzedAt: number | null
  /** 识别进度 0-100 */
  analyzing: boolean
  progress: number
  /** 图纸识别结果 */
  recognition: EnergyRecognitionResult | null
  /** 参数联动：约束/目标调整后即时重排 */
  liveAdjust: boolean
  /** 配套建筑（研发展厅等）手动位置偏移，键为建筑 ID */
  detailedBuildings: Record<string, DetailedBuilding>
  buildingOffsets: Record<string, [number, number]>
}

interface PersistedProject {
  datasets: EnergyEnvDataset[]
  zones: EnergyZone[]
  constraints: EnergyConstraints
  objectives: EnergyObjectives
  schemes?: EnergyScheme[]
  activeSchemeId: string
  analyzedAt: number | null
  recognition: EnergyRecognitionResult | null
  detailedBuildings?: Record<string, DetailedBuilding>
  buildingOffsets?: Record<string, [number, number]>
}

interface PersistedRoot {
  projects: Record<string, PersistedProject>
}

function sleep(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

function seedDatasets(project: Project): EnergyEnvDataset[] {
  if (project.id === SERVICE_AREA_ID) {
    return [
      { id: 'sa-image', name: '服务区底图影像', kind: 'satellite', note: '底图定位与周边环境核对' },
      { id: 'sa-dem', name: '服务区地形样例', kind: 'dem', note: '项目局部高程参考' },
      { id: 'sa-dwg', name: SERVICE_AREA_DWG, kind: 'drawing', note: 'DWG 样例映射：建筑、停车雨棚与储能用地' },
    ].map((dataset) => ({
      ...dataset,
      kind: dataset.kind as EnergyEnvKind,
      coverage: '服务区演示范围',
      resolution: '演示数据',
      status: 'done',
      confidence: 1,
    }))
  }
  const area = project.areaSqKm
  return [
    {
      id: 'env-sat',
      name: '卫星影像',
      kind: 'satellite',
      resolution: '0.5 m/px',
      coverage: `${area.toFixed(1)} km² 全域`,
      status: 'done',
      confidence: 0.91,
      note: '用于建筑轮廓、道路与地类识别',
    },
    {
      id: 'env-aerial',
      name: '无人机航拍',
      kind: 'aerial',
      resolution: '0.1 m/px',
      coverage: `${(area * 0.62).toFixed(1)} km² 核心区`,
      status: 'done',
      confidence: 0.95,
      note: '屋顶结构、女儿墙与设备遮挡复核',
    },
    {
      id: 'env-ground',
      name: '地面采集 / 点云',
      kind: 'ground',
      resolution: '3 cm 点间距',
      coverage: '停车场与厂区道路',
      status: 'done',
      confidence: 0.88,
      note: '充电车位、地面承载力与净空测量',
    },
    {
      id: 'env-dem',
      name: 'DEM 高程',
      kind: 'dem',
      resolution: '2 m 格网',
      coverage: '项目范围',
      status: 'done',
      confidence: 0.93,
      note: '坡度、坡向与地形遮挡分析',
    },
    {
      id: 'env-drawing',
      name: '设计图纸',
      kind: 'drawing',
      resolution: '1:500 总平面',
      coverage: '光储充专项图',
      status: 'done',
      confidence: 0.86,
      note: '识别既有光伏、储能与充电设施',
    },
  ]
}

function buildState(project: Project): NewEnergyProjectState {
  const datasets = seedDatasets(project)
  const constraints = { ...DEFAULT_CONSTRAINTS }
  const objectives = { ...DEFAULT_OBJECTIVES }
  const zones = recognizeZones(project).map((zone) => {
    const check = checkZone(zone, constraints)
    return { ...zone, suitable: check.suitable, excludedReason: check.reason, enabled: check.suitable }
  })
  const schemes = buildSchemes(project, zones, constraints, objectives)
  const recommended = schemes.find((s) => s.recommended) ?? schemes[0]
  return {
    projectId: project.id,
    datasets,
    zones,
    constraints,
    objectives,
    schemes,
    activeSchemeId: recommended?.id ?? '',
    analyzedAt: Date.now(),
    analyzing: false,
    progress: 100,
    recognition: null,
    liveAdjust: false,
    buildingOffsets: {},
    detailedBuildings: {},
  }
}

function loadPersisted(): PersistedRoot {
  try {
    const raw = localStorage.getItem(STORE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && parsed.projects) return parsed as PersistedRoot
    }
  } catch {
    /* ignore */
  }
  return { projects: {} }
}

export const useNewEnergyStore = defineStore('newEnergy', {
  state: () => ({
    records: {} as Record<string, NewEnergyProjectState>,
    loaded: false,
  }),

  getters: {
    of: (state) => (projectId: string): NewEnergyProjectState | null =>
      state.records[projectId] ?? null,
  },

  actions: {
    init() {
      if (this.loaded) return
      this.loaded = true
      const persisted = loadPersisted()
      // 记录仅做懒加载：首次进入项目时用 project 数据重建
      ;(this as unknown as { _persisted: PersistedRoot })._persisted = persisted
    },

    persistedFor(projectId: string): PersistedProject | null {
      const data = (this as unknown as { _persisted?: PersistedRoot })._persisted
      return data?.projects?.[projectId] ?? null
    },

    /** 首次进入项目时初始化（含示例环境识别与均衡方案） */
    ensure(project: Project): NewEnergyProjectState {
      const existing = this.records[project.id]
      if (existing) return existing
      const persisted = this.persistedFor(project.id)
      let record: NewEnergyProjectState
      if (persisted) {
        const legacyProject = project.id === SERVICE_AREA_ID ? { ...project, center: SERVICE_AREA_LEGACY_CENTER } : null
        const zones = persisted.zones.map((saved) => {
          let zone = saved
          if (legacyProject && Math.abs(saved.center[0] - SERVICE_AREA_LEGACY_CENTER[0]) < 0.02 && Math.abs(project.center[0] - saved.center[0]) > 0.1) {
            const rebase = ([lon, lat]: [number, number]) => {
              const { x, z } = lonLatToLocal(legacyProject, lon, lat)
              return localToLonLat(project, x, z)
            }
            zone = { ...saved, center: rebase(saved.center), boundary: saved.boundary.map(rebase) }
          }
          const check = checkZone(zone, persisted.constraints)
          return { ...zone, suitable: check.suitable, excludedReason: check.reason }
        })
        const schemes = persisted.schemes ?? buildSchemes(
          project,
          zones,
          persisted.constraints,
          persisted.objectives,
        )
        const active =
          schemes.find((s) => s.id === persisted.activeSchemeId) ??
          schemes.find((s) => s.recommended) ??
          schemes[0]
        record = {
          projectId: project.id,
          datasets: persisted.datasets,
          zones,
          constraints: persisted.constraints,
          objectives: persisted.objectives,
          schemes,
          activeSchemeId: active?.id ?? '',
          analyzedAt: persisted.analyzedAt,
          analyzing: false,
          progress: 100,
          recognition: persisted.recognition,
          liveAdjust: false,
          detailedBuildings: persisted.detailedBuildings ?? {},
          buildingOffsets: persisted.buildingOffsets ?? {},
        }
      } else {
        record = buildState(project)
      }
      this.records[project.id] = record
      return record
    },

    persist(projectId: string) {
      const record = this.records[projectId]
      if (!record) return
      const root = loadPersisted()
      root.projects[projectId] = {
        datasets: record.datasets.map((d) => ({ ...d })),
        zones: record.zones.map((z) => ({ ...z })),
        constraints: { ...record.constraints },
        objectives: { ...record.objectives },
        schemes: record.schemes,
        activeSchemeId: record.activeSchemeId,
        analyzedAt: record.analyzedAt,
        recognition: record.recognition,
        detailedBuildings: record.detailedBuildings,
        buildingOffsets: { ...record.buildingOffsets },
      }
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify(root))
        return true
      } catch {
        return false
      }
    },

    saveScheme(project: Project, details: Pick<EnergyScheme, 'name' | 'strategy'>, schemeId?: string): boolean {
      const name = details.name.trim()
      if (!name) return false
      this.ensure(project)
      const record = this.records[project.id]!
      const strategy = details.strategy.trim()
      const previous = record.schemes
      const previousActive = record.activeSchemeId
      if (schemeId) {
        if (!previous.some((scheme) => scheme.id === schemeId)) return false
        record.schemes = previous.map((scheme) => scheme.id === schemeId ? { ...scheme, name, strategy } : scheme)
      } else {
        let seed = project.seed + 104
        while (previous.some((scheme) => scheme.id === `custom-scheme-${seed}`)) seed++
        const scheme = optimizeLayout({
          project,
          zones: record.zones,
          constraints: record.constraints,
          objectives: record.objectives,
          seed,
          name,
          strategy,
        })
        scheme.id = `custom-scheme-${seed}`
        record.schemes = [...previous, scheme]
        record.activeSchemeId = scheme.id
      }
      if (this.persist(project.id)) return true
      record.schemes = previous
      record.activeSchemeId = previousActive
      return false
    },

    saveShadowScheme(projectId: string, source: EnergyScheme, facilities: EnergyFacility[], metrics: EnergyScheme['metrics']) {
      const record = this.records[projectId]
      if (!record || record.activeSchemeId !== source.id) return false
      const previous = record.schemes
      const next: EnergyScheme = { ...source, id: `custom-shadow-${crypto.randomUUID()}`,
        name: `${source.name} · 阴影优化`, strategy: '保持装机量，降低模拟时段的直射光遮挡',
        shadowRoofLayout: true, facilities, metrics, createdAt: Date.now(), recommended: false }
      record.schemes = [...previous, next]
      record.activeSchemeId = next.id
      if (this.persist(projectId)) return true
      record.schemes = previous
      record.activeSchemeId = source.id
      return false
    },

    deleteScheme(projectId: string, schemeId: string): boolean {
      const record = this.records[projectId]
      if (!record?.schemes.some((scheme) => scheme.id === schemeId)) return false
      const previous = record.schemes
      const previousActive = record.activeSchemeId
      record.schemes = previous.filter((scheme) => scheme.id !== schemeId)
      if (previousActive === schemeId) {
        record.activeSchemeId = (record.schemes.find((scheme) => scheme.recommended) ?? record.schemes[0])?.id ?? ''
      }
      if (this.persist(projectId)) return true
      record.schemes = previous
      record.activeSchemeId = previousActive
      return false
    },

    saveDetailedBuilding(project: Project, building: DetailedBuilding) {
      const record = this.ensure(project)
      const previous = record.detailedBuildings[building.id]
      record.detailedBuildings[building.id] = building
      if (this.persist(project.id)) return true
      if (previous) record.detailedBuildings[building.id] = previous
      else delete record.detailedBuildings[building.id]
      return false
    },

    activeScheme(projectId: string): EnergyScheme | null {
      const record = this.records[projectId]
      if (!record) return null
      return record.schemes.find((s) => s.id === record.activeSchemeId) ?? record.schemes[0] ?? null
    },

    setActiveScheme(projectId: string, schemeId: string) {
      const record = this.records[projectId]
      if (!record) return
      record.activeSchemeId = schemeId
      this.persist(projectId)
    },

    /** 登记外部导入的环境数据源（卫星 / 航拍 / 点云 / DEM / 图纸） */
    importDataset(
      project: Project,
      input: {
        kind: EnergyEnvKind
        name: string
        resolution: string
        coverage: string
        note?: string
        confidence?: number
      },
    ): EnergyEnvDataset {
      const record = this.ensure(project)
      const dataset: EnergyEnvDataset = {
        id: `env-import-${Date.now()}-${record.datasets.length}`,
        name: input.name,
        kind: input.kind,
        resolution: input.resolution,
        coverage: input.coverage,
        status: 'done',
        confidence: input.confidence ?? 0.9,
        note: input.note,
      }
      record.datasets = [...record.datasets, dataset]
      this.persist(project.id)
      return dataset
    },

    /** 环境自动识别：模拟多源数据解析进度并重新生成候选区域 */
    async analyze(project: Project): Promise<EnergyZone[]> {
      const record = this.ensure(project)
      if (record.analyzing) return record.zones
      record.analyzing = true
      record.progress = 0
      const stages = [
        { at: 12, status: 'analyzing' as const },
        { at: 38, status: 'analyzing' as const },
        { at: 62, status: 'analyzing' as const },
        { at: 84, status: 'analyzing' as const },
      ]
      for (let i = 0; i < stages.length; i++) {
        await sleep(220)
        record.progress = stages[i].at
        const dataset = record.datasets[i]
        if (dataset) dataset.status = stages[i].status
        if (i === 3) {
          record.zones = recognizeZones(project, project.seed + Math.floor(Date.now() / 1000) % 997)
        }
      }
      await sleep(260)
      record.progress = 100
      record.datasets.forEach((d) => {
        d.status = 'done'
        d.confidence = Math.min(0.99, Number((d.confidence + 0.01).toFixed(2)))
      })
      record.zones = record.zones.map((zone) => {
        const check = checkZone(zone, record.constraints)
        return { ...zone, suitable: check.suitable, excludedReason: check.reason, enabled: check.suitable }
      })
      record.analyzedAt = Date.now()
      record.analyzing = false
      this.persist(project.id)
      return record.zones
    },

    /** 按当前约束与目标生成四套策略方案 */
    generateSchemes(project: Project): EnergyScheme[] {
      const record = this.ensure(project)
      record.zones = record.zones.map((zone) => {
        const check = checkZone(zone, record.constraints)
        return { ...zone, suitable: check.suitable, excludedReason: check.reason }
      })
      const generated = buildSchemes(project, record.zones, record.constraints, record.objectives)
      const previous = new Map(record.schemes.map((scheme) => [scheme.id, scheme]))
      for (const scheme of generated) {
        const saved = previous.get(scheme.id)
        previous.set(scheme.id, saved ? { ...scheme, name: saved.name, strategy: saved.strategy } : scheme)
      }
      record.schemes = [...previous.values()]
      record.activeSchemeId ||= (generated.find((s) => s.recommended) ?? generated[0])?.id ?? ''
      this.persist(project.id)
      return generated
    },

    updateConstraints(project: Project, patch: Partial<EnergyConstraints>) {
      const record = this.ensure(project)
      record.constraints = { ...record.constraints, ...patch }
      this.revalidateZones(project)
      if (record.liveAdjust) this.reoptimize(project)
      this.persist(project.id)
    },

    updateObjectives(project: Project, patch: Partial<EnergyObjectives>) {
      const record = this.ensure(project)
      record.objectives = { ...record.objectives, ...patch }
      if (record.liveAdjust) this.reoptimize(project)
      this.persist(project.id)
    },

    setLiveAdjust(project: Project, on: boolean) {
      const record = this.ensure(project)
      record.liveAdjust = on
    },

    revalidateZones(project: Project) {
      const record = this.ensure(project)
      record.zones = record.zones.map((zone) => {
        const check = checkZone(zone, record.constraints)
        return { ...zone, suitable: check.suitable, excludedReason: check.reason }
      })
    },

    /** 实时重排当前激活方案（保留方案名称与策略） */
    reoptimize(project: Project) {
      const record = this.ensure(project)
      const current = this.activeScheme(project.id)
      if (!current) return
      const seed = Number(current.id.replace(/^(?:custom-)?scheme-/, '')) || project.seed + 100
      const next = optimizeLayout({
        project,
        zones: record.zones,
        constraints: record.constraints,
        objectives: record.objectives,
        seed,
        name: current.name,
        strategy: current.strategy,
      })
      next.id = current.id
      next.recommended = true
      record.schemes = record.schemes.map((s) =>
        s.id === record.activeSchemeId ? next : { ...s, recommended: false },
      )
    },

    toggleZone(project: Project, zoneId: string) {
      const record = this.ensure(project)
      record.zones = record.zones.map((zone) =>
        zone.id === zoneId ? { ...zone, enabled: !zone.enabled } : zone,
      )
      this.revalidateZones(project)
      this.reoptimize(project)
      this.persist(project.id)
    },

    /** 手动平移候选区域（区域内的光储充设施同步位移） */
    moveZone(project: Project, zoneId: string, dLon: number, dLat: number) {
      const record = this.ensure(project)
      record.zones = record.zones.map((zone) =>
        zone.id === zoneId
          ? {
              ...zone,
              center: [zone.center[0] + dLon, zone.center[1] + dLat] as [number, number],
              boundary: zone.boundary.map(
                ([lon, lat]) => [lon + dLon, lat + dLat] as [number, number],
              ),
            }
          : zone,
      )
      record.schemes = record.schemes.map((scheme) => ({
        ...scheme,
        facilities: scheme.facilities.map((facility) =>
          facility.zoneId === zoneId
            ? { ...facility, lon: facility.lon + dLon, lat: facility.lat + dLat }
            : facility,
        ),
      }))
      this.persist(project.id)
    },

    /** 手动移动单个光伏组件 */
    moveFacility(project: Project, facilityId: string, lon: number, lat: number) {
      const record = this.ensure(project)
      record.schemes = record.schemes.map((scheme) => ({
        ...scheme,
        facilities: scheme.facilities.map((facility) =>
          facility.id === facilityId ? { ...facility, lon, lat } : facility,
        ),
      }))
      this.persist(project.id)
    },

    /** 记录配套建筑的手动位置偏移 */
    offsetBuilding(project: Project, buildingId: string, dLon: number, dLat: number) {
      const record = this.ensure(project)
      const current = record.buildingOffsets[buildingId] ?? [0, 0]
      record.buildingOffsets = {
        ...record.buildingOffsets,
        [buildingId]: [current[0] + dLon, current[1] + dLat],
      }
      this.persist(project.id)
    },

    /** 图纸识别结果写回当前方案（作为已识别设施参与指标） */
    applyRecognition(project: Project, result: EnergyRecognitionResult, importIntoLayout = false) {
      const record = this.ensure(project)
      record.recognition = result
      if (importIntoLayout) {
        const scheme = this.activeScheme(project.id)
        if (scheme) {
          const zoneOf = (kind: 'pv' | 'storage' | 'charger') => {
            const target = record.zones.find((z) =>
              kind === 'charger' ? z.kind === 'parking' || z.kind === 'carport' : z.kind === 'ground' || z.kind === 'roof',
            )
            return target ?? record.zones[0]
          }
          const facilities = scheme.facilities.filter((f) => f.status !== 'recognized')
          for (const item of result.items) {
            const zone = zoneOf(item.kind)
            if (!zone) continue
            const count = Math.min(item.kind === 'pv' ? 36 : 6, item.count)
            const center = lonLatToLocal(project, zone.center[0], zone.center[1])
            for (let i = 0; i < count; i++) {
              const angle = (i / Math.max(1, count)) * Math.PI * 2
              const radius = 6 + (i % 4) * 3.2
              const [lon, lat] = localToLonLat(
                project,
                center.x + Math.cos(angle) * radius,
                center.z + Math.sin(angle) * radius,
              )
              const capacity = item.kind === 'pv' ? 0.58 : 0
              facilities.push({
                id: `recognized-${item.kind}-${i}-${result.scannedAt}`,
                kind: item.kind,
                name: `${item.label} · 图纸识别 ${String(i + 1).padStart(2, '0')}`,
                zoneId: zone.id,
                lon,
                lat,
                rotationDeg: 0,
                tiltDeg: item.kind === 'pv' ? record.constraints.tiltDeg : undefined,
                capacityKw: item.kind === 'pv' ? capacity : undefined,
                energyKwh: item.kind === 'storage' ? 215 : undefined,
                powerKw: item.kind === 'charger' ? 120 : undefined,
                costWan: item.kind === 'pv' ? 0.19 : item.kind === 'storage' ? 22 : 3.5,
                annualMwh: item.kind === 'pv' ? 0.62 : undefined,
                status: 'recognized',
              })
            }
          }
          const enabledArea = record.zones.filter((z) => z.enabled && z.suitable).reduce((s, z) => s + z.areaM2, 0)
          const metrics: EnergyMetrics = computeMetrics(
            facilities,
            record.zones.filter((z) => z.enabled && z.suitable),
            record.constraints,
            record.objectives,
            enabledArea,
          )
          const updated: EnergyScheme = { ...scheme, facilities, metrics, createdAt: Date.now() }
          record.schemes = record.schemes.map((s) => (s.id === scheme.id ? updated : s))
        }
      }
      this.persist(project.id)
    },

    resetProject(project: Project) {
      this.records[project.id] = buildState(project)
      this.persist(project.id)
    },
  },
})
