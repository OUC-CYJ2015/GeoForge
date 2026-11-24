import { defineStore } from 'pinia'
import type {
  ProductMode,
  Project,
  TerrainParams,
  Extent,
  Drawing,
  RoadModel,
  SimScenario,
  SimRun,
  SimMetric,
  SafetyReport,
  SafetyReportSection,
  ExpertOpinion,
} from '@/types'
import {
  extentAreaSqKm,
  extentCenter,
  extentFromCenterSize,
  fmtNumber,
  mulberry32,
  uid,
} from '@/lib/geo'
import { countTiles, createServiceProject, fetchServiceProject, probeService } from '@/lib/api'
import { putFile, getFile, deleteFile, revokeBlobUrl } from '@/lib/fileStore'
import { useSystemStore } from '@/stores/system'

import { SERVICE_AREA_CENTER, SERVICE_AREA_EXTENT, SERVICE_AREA_ID, SERVICE_AREA_LEGACY_CENTER, SERVICE_AREA_NAME,
  SERVICE_AREA_PREVIOUS_EXTENT, SERVICE_AREA_SIZE_KM } from '@/lib/newenergy/serviceArea'

const STORE_KEY = 'geoforge.studio.projects.v3'
const DRAWINGS_KEY = 'geoforge.studio.drawings.v2'
const MODELS_KEY = 'geoforge.studio.models.v3'
const SCENARIOS_KEY = 'geoforge.studio.scenarios.v2'
const RUNS_KEY = 'geoforge.studio.runs.v2'
const REPORTS_KEY = 'geoforge.studio.reports.v2'

const DEFAULT_PARAMS: TerrainParams = {
  demLevel: 12,
  imageLevel: 16,
  includeImagery: true,
  threads: 4,
  mesh: { maxErrorMeters: 0, minAngleDeg: 15, maxEdgeMeters: 30, quantizeBits: 15 },
}

/* --------------------------------------------------------------------- */
/*  原有 Project 相关逻辑（保持不变）                                       */
/* --------------------------------------------------------------------- */

interface SeedInput {
  id: string
  /** 不传时按公路系统处理 */
  system?: ProductMode
  code: string
  name: string
  subtitle: string
  center: [number, number]
  widthKm: number
  heightKm: number
  crs: string
  zone: number | null
  baseElevation: number
  relief: number
  tags: string[]
  status?: Project['status']
  progress?: number
  createdAt: number
}

function makeProject(seed: SeedInput): Project {
  const extent = extentFromCenterSize(seed.center, seed.widthKm, seed.heightKm)
  const params = { ...DEFAULT_PARAMS, demLevel: seed.widthKm > 16 ? 11 : 12 }
  const rng = mulberry32(seed.code.length * 977 + seed.widthKm)
  const terrainTiles = countTiles(extent, params.demLevel)
  const imageTiles = params.includeImagery ? countTiles(extent, params.imageLevel) : 0
  return {
    id: seed.id,
    system: seed.system ?? 'highway',
    code: seed.code,
    name: seed.name,
    subtitle: seed.subtitle,
    createdAt: seed.createdAt,
    updatedAt: seed.createdAt + Math.floor(rng() * 86400000),
    center: seed.center,
    extent,
    crs: seed.crs,
    zone: seed.zone,
    params,
    status: seed.status ?? 'ready',
    progress: seed.progress ?? 100,
    message: seed.status === 'downloading' ? '影像拼接中' : '地形与影像已就绪',
    areaSqKm: extentAreaSqKm(extent),
    baseElevation: seed.baseElevation,
    relief: seed.relief,
    seed: Math.floor(rng() * 100000),
    tiles: { terrain: terrainTiles, imagery: imageTiles },
    source: 'demo',
    thumbnail: null,
    tags: seed.tags,
  }
}

/** 新能源总图分支主推站址：南京江宁光储充示范园区 */
function nanjingEnergyProject(): Project {
  return makeProject({
    id: 'gf-nanjing-jiangning',
    system: 'newenergy',
    code: 'GF-2026-071',
    name: '南京江宁 · 光储充微电网示范园区',
    subtitle: '江宁开发区 · 厂区屋顶 + 地面光伏 · 用户侧储能 · 直流快充站',
    center: [118.8399, 31.9539],
    widthKm: 2.8,
    heightKm: 2.4,
    crs: 'cgcs2000_gk',
    zone: 40,
    baseElevation: 14,
    relief: 16,
    tags: ['新能源', '光储充', '微电网', '南京', '园区'],
    createdAt: Date.now() - 1000 * 60 * 20,
  })
}

function serviceAreaProject(): Project {
  const project = makeProject({
    id: SERVICE_AREA_ID,
    system: 'newenergy',
    code: 'GF-2026-SA01',
    name: SERVICE_AREA_NAME,
    subtitle: '苏州阳澄湖服务区 · 卫星影像与新能源设计',
    center: [...SERVICE_AREA_CENTER],
    widthKm: SERVICE_AREA_SIZE_KM,
    heightKm: SERVICE_AREA_SIZE_KM,
    crs: 'cgcs2000_gk',
    zone: 40,
    baseElevation: 15,
    relief: 0,
    tags: ['新能源', '高速公路', '服务区', '阳澄湖'],
    createdAt: Date.now(),
  })
  project.extent = { ...SERVICE_AREA_EXTENT }
  project.areaSqKm = extentAreaSqKm(project.extent)
  project.tiles = { terrain: countTiles(project.extent, project.params.demLevel), imagery: countTiles(project.extent, project.params.imageLevel) }
  return project
}

function seedProjects(): Project[] {
  const now = Date.now()
  return [
    // —— 0. 南京江宁 · 光储充微电网示范园区（新能源总图主推站址）——
    serviceAreaProject(),
    nanjingEnergyProject(),

    // —— 1. G92 杭州湾环线高速 · 嘉兴互通群 ——
    // 真实场景：G92 嘉兴枢纽互通（接 S12 常嘉高速、S11 乍嘉苏高速）
    // 3 路交叉 + 多条匝道汇入汇出，是高速主线安全评价的典型场景
    makeProject({
      id: 'gf-g92-jiaxing',
      code: 'GF-2026-041',
      name: 'G92 杭州湾环线高速 · 嘉兴枢纽互通群',
      subtitle: '主线 K128~K146 · 4 处互通 · 12 条匝道 · 混合交通流',
      center: [120.817, 30.733],
      widthKm: 18,
      heightKm: 12,
      crs: 'cgcs2000_gk',
      zone: 51,
      baseElevation: 4,
      relief: 6,
      tags: ['高速', '互通群', '匝道', '混合交通'],
      createdAt: now - 1000 * 60 * 60 * 7,
    }),

    // —— 2. 嘉兴南湖区 · 南湖新城 ——
    // 真实场景：南湖区核心区，包含南湖大道、中环东路等主干路
    // 密集信号交叉口（22 处），机非混行，城市安全评价典型
    makeProject({
      id: 'gf-nanhu',
      code: 'GF-2026-038',
      name: '嘉兴市南湖区 · 南湖新城主干道',
      subtitle: '城市主干路 · 22 处信号交叉口 · 机非隔离 · 公交站点密集',
      center: [120.767, 30.760],
      widthKm: 8,
      heightKm: 8,
      crs: 'cgcs2000_gk',
      zone: 51,
      baseElevation: 5,
      relief: 4,
      tags: ['城市', '信号交叉口', '机非混行'],
      createdAt: now - 1000 * 60 * 60 * 30,
    }),

    // —— 3. G15 沈海高速 · 平湖滨海段 ——
    // 真实场景：G15 平湖段，部分路段走高架桥跨越海湾
    // 沿海强东北风（冬季阵风 ≥ 20 m/s），桥面风阻系数大
    makeProject({
      id: 'gf-g15-pinghu',
      code: 'GF-2026-052',
      name: 'G15 沈海高速 · 平湖滨海高架桥段',
      subtitle: 'K1760~K1778 · 沿海高架桥 4.2 km · 强横风区 · 冬季侧风事件高发',
      center: [121.018, 30.668],
      widthKm: 20,
      heightKm: 10,
      crs: 'cgcs2000_gk',
      zone: 51,
      baseElevation: 3,
      relief: 6,
      tags: ['高速', '滨海', '强横风', '高架桥'],
      createdAt: now - 1000 * 60 * 60 * 52,
    }),

    // —— 4. S12 常嘉高速 · 海宁互通枢纽（downloading 演示状态）——
    // 真实场景：S12 常嘉高速接 G15W2 常台高速的海宁枢纽
    // 3 路交叉，匝道半径小（R=250m），大型货车通行密度高
    makeProject({
      id: 'gf-s12-haining',
      code: 'GF-2026-057',
      name: 'S12 常嘉高速 · 海宁互通枢纽',
      subtitle: '3 路交叉 · 匝道半径 R=250m · 货车占比 38% · 事故多发点整治',
      center: [120.688, 30.533],
      widthKm: 14,
      heightKm: 10,
      crs: 'cgcs2000_gk',
      zone: 51,
      baseElevation: 6,
      relief: 8,
      tags: ['高速枢纽', '小半径匝道', '货车密集'],
      createdAt: now - 1000 * 60 * 60 * 76,
      status: 'downloading',
      progress: 63,
    }),

    // —— 5. 嘉兴秀洲区 · 王店城乡道路（draft 演示状态）——
    // 真实场景：秀洲区王店镇，农村路网改造为二级公路
    // 2025 年开工，属于嘉兴市级城乡融合交通示范项目
    makeProject({
      id: 'gf-wangdian',
      code: 'GF-2026-061',
      name: '嘉兴秀洲区 · 王店城乡道路改造',
      subtitle: '农村二级公路 18.6 km · 32 处平交路口 · 机非混行 · 改造前安全预评价',
      center: [120.648, 30.685],
      widthKm: 10,
      heightKm: 8,
      crs: 'cgcs2000_gk',
      zone: 51,
      baseElevation: 4,
      relief: 7,
      tags: ['城乡改造', '农村公路', '安全预评价'],
      createdAt: now - 1000 * 60 * 60 * 96,
      status: 'draft',
      progress: 0,
    }),
  ]
}

function loadLS<T>(key: string): T[] | null {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return null
    return parsed as T[]
  } catch {
    return null
  }
}

function saveLS<T>(key: string, data: T[]) {
  try {
    localStorage.setItem(key, JSON.stringify(data))
  } catch {
    /* 忽略配额 */
  }
}

let demoTimers = new Map<string, number>()

/* --------------------------------------------------------------------- */
/*  主 store                                                              */
/* --------------------------------------------------------------------- */

export const useProjectsStore = defineStore('projects', {
  state: () => ({
    /* --- Project 基础 --- */
    projects: [] as Project[],
    loaded: false,
    serviceOnline: false,
    serviceChecked: false,
    activeJobs: {} as Record<string, boolean>,

    /* --- 图纸 --- */
    drawings: [] as Drawing[],
    /* --- 模型 --- */
    models: [] as RoadModel[],
    /* --- 工况 --- */
    scenarios: [] as SimScenario[],
    /* --- 仿真运行 --- */
    runs: [] as SimRun[],
    /* --- 安全报告 --- */
    reports: [] as SafetyReport[],
  }),

  getters: {
    // ---- Project ----
    byId: (state) => (id: string) => state.projects.find((p) => p.id === id) ?? null,
    // 项目库按当前产品线隔离：新能源总图 / 公路安全评价互不混排
    sorted: (state) => {
      const mode = useSystemStore().mode
      return state.projects.filter((p) => p.system === mode).sort((a, b) => b.updatedAt - a.updatedAt)
    },
    // ---- Models / Scenarios / Runs / Reports ----
    modelsFor: (state) => (projectId: string) =>
      state.models.filter((m) => m.projectId === projectId).sort((a, b) => b.updatedAt - a.updatedAt),
    scenariosFor: (state) => (projectId: string) =>
      state.scenarios.filter((s) => s.projectId === projectId).sort((a, b) => b.createdAt - a.createdAt),
    runsFor: (state) => (projectId: string) =>
      state.runs.filter((r) => r.projectId === projectId).sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0)),
    reportsFor: (state) => (projectId: string) =>
      state.reports.filter((r) => r.projectId === projectId).sort((a, b) => b.generatedAt - a.generatedAt),
    drawingsFor: (state) => (projectId: string) =>
      state.drawings.filter((d) => d.projectId === projectId),
    stats: (state) => {
      const mode = useSystemStore().mode
      const list = state.projects.filter((p) => p.system === mode)
      const ready = list.filter((p) => p.status === 'ready')
      return {
        total: list.length,
        ready: ready.length,
        area: list.reduce((s, p) => s + p.areaSqKm, 0),
        terrainTiles: list.reduce((s, p) => s + p.tiles.terrain, 0),
        imageryTiles: list.reduce((s, p) => s + (p.params.includeImagery ? p.tiles.imagery : 0), 0),
        downloading: list.filter((p) => p.status === 'downloading').length,
      }
    },

    // ---- Drawings ----
    drawingsOf: (state) => (projectId: string) =>
      [...state.drawings.filter((d) => d.projectId === projectId)].sort((a, b) => b.uploadedAt - a.uploadedAt),

    // ---- Models ----
    modelsOf: (state) => (projectId: string) =>
      [...state.models.filter((m) => m.projectId === projectId)].sort((a, b) => b.updatedAt - a.updatedAt),

    // ---- Scenarios ----
    scenariosOf: (state) => (projectId: string) =>
      [...state.scenarios.filter((s) => s.projectId === projectId)].sort((a, b) => b.createdAt - a.createdAt),

    // ---- Runs ----
    runsOf: (state) => (projectId: string) =>
      [...state.runs.filter((r) => r.projectId === projectId)].sort((a, b) =>
        (b.endedAt ?? b.startedAt ?? 0) - (a.endedAt ?? a.startedAt ?? 0),
      ),

    // ---- Reports ----
    reportsOf: (state) => (projectId: string) =>
      [...state.reports.filter((r) => r.projectId === projectId)].sort((a, b) => b.generatedAt - a.generatedAt),
  },

  actions: {
    /* ============================================================
     *  初始化 & 持久化
     * ============================================================ */
    init() {
      if (this.loaded) return
      const stored = loadLS<Project>(STORE_KEY)
      this.projects = stored ?? seedProjects()
      // 版本隔离迁移：为历史项目补齐所属产品线
      for (const p of this.projects) {
        if (!p.system) {
          p.system = p.id === 'gf-nanjing-jiangning' || p.tags.includes('新能源') ? 'newenergy' : 'highway'
        }
      }
      // 老数据迁移：补入南京江宁新能源示范站址
      if (stored && !this.projects.some((p) => p.id === 'gf-nanjing-jiangning')) {
        this.projects.unshift(nanjingEnergyProject())
      }
      const serviceArea = this.projects.find((p) => p.id === SERVICE_AREA_ID)
      if (!serviceArea) {
        this.projects.unshift(serviceAreaProject())
      } else {
        serviceArea.name = SERVICE_AREA_NAME
        const originalSite = serviceArea.center.every((value, i) => Math.abs(value - SERVICE_AREA_LEGACY_CENTER[i]) < 1e-7)
        const previousExtent = (Object.keys(SERVICE_AREA_PREVIOUS_EXTENT) as Array<keyof Extent>)
          .every((key) => Math.abs(serviceArea.extent[key] - SERVICE_AREA_PREVIOUS_EXTENT[key]) < 1e-8)
        if (originalSite || previousExtent) {
          const current = serviceAreaProject()
          Object.assign(serviceArea, { center: current.center, extent: current.extent, subtitle: current.subtitle,
            areaSqKm: current.areaSqKm, tags: current.tags, tiles: current.tiles })
        }
      }
      this.drawings = loadLS<Drawing>(DRAWINGS_KEY) ?? seedDrawings(this.projects)
      this.models = loadLS<RoadModel>(MODELS_KEY) ?? seedModels(this.projects)
      this.scenarios = loadLS<SimScenario>(SCENARIOS_KEY) ?? seedScenarios(this.projects)
      this.runs = loadLS<SimRun>(RUNS_KEY) ?? []
      this.reports = loadLS<SafetyReport>(REPORTS_KEY) ?? []
      // 旧版报告正文只有少量章节：按 PDF 示例结构补齐 mock 正文（不覆盖人工编辑过的报告）
      for (const r of this.reports) {
        const stale = r.sections.length < 20 && !r.sections.some((s) => !s.autoGenerated)
        if (stale) {
          r.projectName ??= this.projects.find((p) => p.id === r.projectId)?.name
          r.phase ??= '初步设计阶段'
          r.sections = composeReportSections(r, this.runs.find((x) => x.id === r.runId))
        }
      }
      this.loaded = true
      this.persist()
      for (const p of this.projects) {
        if (p.status === 'downloading') this.advanceJob(p.id)
      }
      this.refreshService()
    },

    persist() {
      saveLS(STORE_KEY, this.projects)
      saveLS(DRAWINGS_KEY, this.drawings)
      saveLS(MODELS_KEY, this.models)
      saveLS(SCENARIOS_KEY, this.scenarios)
      saveLS(RUNS_KEY, this.runs)
      saveLS(REPORTS_KEY, this.reports)
    },

    async refreshService() {
      this.serviceOnline = await probeService()
      this.serviceChecked = true
    },

    touch(id: string) {
      const p = this.byId(id)
      if (p) p.updatedAt = Date.now()
      this.persist()
    },

    /* ============================================================
     *  Project CRUD
     * ============================================================ */
    create(input: {
      name: string
      /** 不传时归属当前产品线 */
      system?: ProductMode
      subtitle?: string
      center: [number, number]
      widthKm: number
      heightKm: number
      extent?: Extent
      crs: string
      zone: number | null
      params?: Partial<TerrainParams>
      baseElevation?: number
      relief?: number
      tags?: string[]
    }): Project {
      const extent = input.extent ? { ...input.extent } : extentFromCenterSize(input.center, input.widthKm, input.heightKm)
      const params: TerrainParams = { ...DEFAULT_PARAMS, ...input.params }
      const rng = mulberry32(Date.now() % 100000)
      const serial = String(62 + this.projects.length).padStart(3, '0')
      const project: Project = {
        id: uid('gf'),
        system: input.system ?? useSystemStore().mode,
        code: `GF-2026-${serial}`,
        name: input.name,
        subtitle: input.subtitle || '新建项目 · 待下载地形',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        center: extentCenter(extent),
        extent,
        crs: input.crs,
        zone: input.zone,
        params,
        status: 'draft',
        progress: 0,
        message: '等待下载',
        areaSqKm: extentAreaSqKm(extent),
        baseElevation: input.baseElevation ?? 1200,
        relief: input.relief ?? 520,
        seed: Math.floor(rng() * 100000),
        tiles: { terrain: 0, imagery: 0 },
        source: 'demo',
        thumbnail: null,
        tags: input.tags ?? ['新建'],
      }
      this.projects.push(project)
      this.persist()
      return project
    },

    update(id: string, patch: Partial<Project>) {
      const idx = this.projects.findIndex((p) => p.id === id)
      if (idx < 0) return
      const next = { ...this.projects[idx], ...patch }
      if (patch.extent) {
        next.center = extentCenter(patch.extent)
        next.areaSqKm = extentAreaSqKm(patch.extent)
      }
      if (patch.params) {
        next.tiles = {
          terrain: countTiles(next.extent, next.params.demLevel),
          imagery: next.params.includeImagery ? countTiles(next.extent, next.params.imageLevel) : 0,
        }
      }
      next.updatedAt = Date.now()
      this.projects[idx] = next
      this.persist()
    },

    updateExtent(id: string, extent: Extent) {
      this.update(id, { extent })
    },

    remove(id: string) {
      const timer = demoTimers.get(id)
      if (timer) {
        window.clearInterval(timer)
        demoTimers.delete(id)
      }
      this.projects = this.projects.filter((p) => p.id !== id)
      // 级联清理子模块
      this.drawings = this.drawings.filter((d) => d.projectId !== id)
      this.models = this.models.filter((m) => m.projectId !== id)
      this.scenarios = this.scenarios.filter((s) => s.projectId !== id)
      this.runs = this.runs.filter((r) => r.projectId !== id)
      this.reports = this.reports.filter((r) => r.projectId !== id)
      this.persist()
    },

    async startDownload(id: string) {
      const project = this.byId(id)
      if (!project) return
      project.status = 'downloading'
      project.progress = 0
      project.message = '提交作业'
      project.tiles = {
        terrain: countTiles(project.extent, project.params.demLevel),
        imagery: project.params.includeImagery ? countTiles(project.extent, project.params.imageLevel) : 0,
      }
      this.persist()

      if (this.serviceOnline) {
        try {
          const remote = await createServiceProject({
            name: project.name,
            extent: project.extent,
            params: project.params,
          })
          project.serviceProjectId = remote.id
          project.source = 'service'
          project.message = remote.message || '服务作业已排队'
          this.persist()
          this.pollService(id, remote.id)
          return
        } catch (err) {
          project.message = '服务不可用，改用本地演示高程'
          project.source = 'demo'
        }
      }
      this.advanceJob(id, true)
    },

    async pollService(localId: string, remoteId: string) {
      const started = Date.now()
      const tick = async () => {
        const p = this.byId(localId)
        if (!p || p.status !== 'downloading') return
        if (Date.now() - started > 180000) {
          p.status = 'failed'
          p.message = '服务作业超时'
          this.persist()
          return
        }
        try {
          const remote = await fetchServiceProject(remoteId)
          p.progress = Math.max(p.progress, Math.round(remote.progress ?? 0))
          p.message = remote.message || '服务处理中'
          if (remote.status === 'ready') {
            p.status = 'ready'
            p.progress = 100
            p.message = '地形与影像已就绪（服务）'
            p.source = 'service'
            if (remote.tiles) p.tiles = { terrain: remote.tiles.terrain ?? p.tiles.terrain, imagery: remote.tiles.imagery ?? p.tiles.imagery }
            this.persist()
            return
          }
          if (remote.status === 'failed' || remote.status === 'cancelled') {
            p.status = 'failed'
            p.message = remote.error || '服务作业失败'
            this.persist()
            return
          }
        } catch {
          /* 网络抖动，继续轮询 */
        }
        this.persist()
        window.setTimeout(tick, 900)
      }
      tick()
    },

    advanceJob(id: string, restart = false) {
      const project = this.byId(id)
      if (!project) return
      const existing = demoTimers.get(id)
      if (existing) window.clearInterval(existing)

      const total = project.tiles.terrain + project.tiles.imagery
      let done = restart ? 0 : Math.round((project.progress / 100) * total)
      if (restart) {
        project.progress = 0
        project.message = '建立瓦片索引'
      }

      const timer = window.setInterval(() => {
        const p = this.byId(id)
        if (!p || p.status !== 'downloading') {
          window.clearInterval(timer)
          demoTimers.delete(id)
          return
        }
        const step = Math.max(1, Math.round(total * (0.004 + Math.random() * 0.01)))
        done = Math.min(total, done + step)
        p.progress = Math.min(99, Math.round((done / Math.max(1, total)) * 100))
        p.message =
          p.progress < 12
            ? '建立瓦片索引'
            : p.progress < 62
              ? `高程瓦片 ${fmtNumber(Math.round(done * 0.62))} / ${fmtNumber(Math.round(total * 0.62))}`
              : p.progress < 88
                ? '影像拼接与裁切'
                : '网格简化与量化'
        if (done >= total) {
          window.clearInterval(timer)
          demoTimers.delete(id)
          p.progress = 100
          p.status = 'ready'
          p.message = '地形与影像已就绪（本地演示）'
          p.tiles = {
            terrain: countTiles(p.extent, p.params.demLevel),
            imagery: p.params.includeImagery ? countTiles(p.extent, p.params.imageLevel) : 0,
          }
        }
        this.persist()
      }, 420)

      demoTimers.set(id, timer)
    },

    setThumbnail(id: string, dataUrl: string) {
      const p = this.byId(id)
      if (!p) return
      p.thumbnail = dataUrl
      this.persist()
    },

    /* ============================================================
     *  Drawings
     * ============================================================ */
    addDrawing(d: Omit<Drawing, 'id' | 'uploadedAt' | 'status'> & { file?: File }): Drawing {
      const item: Drawing = {
        id: uid('dw'),
        uploadedAt: Date.now(),
        status: d.file ? 'uploading' : 'ready',
        ...d,
      }
      this.drawings.push(item)
      this.persist()

      if (d.file) {
        // 1. 文件实体存 IndexedDB（持久化）
        putFile(item.id, d.file, d.file.name).catch((err) => {
          console.warn('[fileStore] put failed', err)
        })
        // 2. 会话内立即可预览
        item.url = URL.createObjectURL(d.file)
        // 3. 假进度（解析）
        window.setTimeout(() => {
          item.status = 'parsing'
          this.persist()
        }, 400)
        window.setTimeout(() => {
          item.status = 'ready'
          if (item.format === 'pdf' && !item.pages) item.pages = 28 + Math.floor(Math.random() * 18)
          if (item.format === 'dwg') item.layers = ['道路中心线', '车道线', '路基边界', '等高线', '标注']
          this.persist()
        }, 1400)
      }
      return item
    },

    removeDrawing(id: string) {
      // 1. 释放 blob URL（避免内存泄漏）
      const d = this.drawings.find((x) => x.id === id)
      if (d?.url) revokeBlobUrl(d.url)
      // 2. 删 IndexedDB 里的文件实体
      deleteFile(id).catch(() => {})
      // 3. 从 store 移除
      this.drawings = this.drawings.filter((x) => x.id !== id)
      this.persist()
    },

    /**
     *  为 drawing 重建 blob URL（刷新页面后 URL.createObjectURL 失效，
     *  从 IndexedDB 取回 Blob 重新生成）
     */
    async rebuildBlobUrl(drawingId: string): Promise<string | null> {
      const d = this.drawings.find((x) => x.id === drawingId)
      if (!d) return null
      // 已有有效 url（会话内）直接返回
      if (d.url) return d.url
      const entry = await getFile(drawingId)
      if (!entry) return null
      d.url = URL.createObjectURL(entry.blob)
      this.persist()
      return d.url
    },

    updateDrawing(id: string, patch: Partial<Drawing>) {
      const idx = this.drawings.findIndex((d) => d.id === id)
      if (idx < 0) return
      this.drawings[idx] = { ...this.drawings[idx], ...patch }
      this.persist()
    },

    /* ============================================================
     *  Models
     * ============================================================ */
    addModel(m: Omit<RoadModel, 'id' | 'createdAt' | 'updatedAt' | 'status' | 'progress'> & { progress?: number }): RoadModel {
      const now = Date.now()
      const item: RoadModel = {
        id: uid('md'),
        createdAt: now,
        updatedAt: now,
        status: 'ready',
        progress: m.progress ?? 100,
        ...m,
      }
      this.models.push(item)
      this.persist()
      return item
    },

    removeModel(id: string) {
      this.models = this.models.filter((m) => m.id !== id)
      this.persist()
    },

    updateModel(id: string, patch: Partial<RoadModel>) {
      const idx = this.models.findIndex((m) => m.id === id)
      if (idx < 0) return
      this.models[idx] = { ...this.models[idx], ...patch, updatedAt: Date.now() }
      this.persist()
    },

    /* ============================================================
     *  Scenarios
     * ============================================================ */
    addScenario(s: Omit<SimScenario, 'id' | 'createdAt'>): SimScenario {
      const item: SimScenario = {
        id: uid('sc'),
        createdAt: Date.now(),
        ...s,
      }
      this.scenarios.push(item)
      this.persist()
      return item
    },

    removeScenario(id: string) {
      this.scenarios = this.scenarios.filter((s) => s.id !== id)
      this.persist()
    },

    /* ============================================================
     *  Simulation Run（执行一次 L4 仿真）
     * ============================================================ */
    startRun(input: { scenarioId: string; modelId?: string; auto?: boolean }): SimRun {
      const scenario = this.scenarios.find((s) => s.id === input.scenarioId)
      if (!scenario) throw new Error('工况不存在')
      const run: SimRun = {
        id: uid('run'),
        projectId: scenario.projectId,
        scenarioId: scenario.id,
        scenarioName: scenario.name,
        modelId: input.modelId,
        status: 'running',
        progress: 0,
        logs: [{ t: Date.now(), level: 'info', text: `开始执行 L4 仿真 · ${scenario.name}` }],
        startedAt: Date.now(),
      }
      this.runs.push(run)
      this.persist()
      // auto 为 false 时由三维引擎驱动，不再走模拟进度
      if (input.auto !== false) this.driveRun(run.id, scenario.durationSec)
      return run
    },

    /** 三维引擎推进中的运行状态同步 */
    updateRun(id: string, patch: Partial<Pick<SimRun, 'progress' | 'status' | 'metrics' | 'collision' | 'takeover' | 'error' | 'endedAt'>>) {
      const r = this.runs.find((x) => x.id === id)
      if (!r) return
      Object.assign(r, patch)
      this.persist()
    },

    pushRunLog(id: string, level: SimRun['logs'][number]['level'], text: string) {
      const r = this.runs.find((x) => x.id === id)
      if (!r) return
      r.logs.push({ t: Date.now(), level, text })
      if (r.logs.length > 80) r.logs.splice(0, r.logs.length - 80)
      this.persist()
    },

    /** 仿真结束：写入真实指标 */
    finishRun(id: string, payload: { metrics: SimMetric; collision: boolean; takeover: boolean }) {
      const r = this.runs.find((x) => x.id === id)
      if (!r) return
      r.status = 'completed'
      r.progress = 100
      r.endedAt = Date.now()
      r.metrics = payload.metrics
      r.collision = payload.collision
      r.takeover = payload.takeover
      r.logs.push({
        t: Date.now(),
        level: payload.collision ? 'warn' : 'ok',
        text: payload.collision
          ? '仿真完成 · 检测到碰撞冲突风险，指标已归档'
          : '仿真完成 · 指标已归档',
      })
      if (r.logs.length > 80) r.logs.splice(0, r.logs.length - 80)
      this.persist()
    },

    driveRun(id: string, durationSec: number) {
      const run = this.runs.find((r) => r.id === id)
      if (!run) return
      const step = 14
      const logsPool = [
        { level: 'info' as const, text: '初始化自动驾驶栈（感知 / 预测 / 规划 / 控制）' },
        { level: 'info' as const, text: '加载高精地图车道级拓扑' },
        { level: 'ok' as const, text: '自车定位收敛 · 横向偏差 < 0.06 m' },
        { level: 'info' as const, text: `沿规划轨迹行驶 ${(durationSec / 3.6).toFixed(0)} m` },
        { level: 'warn' as const, text: '前车突然减速，TTC 降至 2.4 s，触发跟车降速' },
        { level: 'info' as const, text: '完成变道 · 左后方无碰撞风险' },
        { level: 'ok' as const, text: '通过交叉口 · 信号灯识别正确' },
        { level: 'info' as const, text: '接管请求检查：0 次' },
      ]
      const totalMs = durationSec * 1000
      const tick = window.setInterval(() => {
        const r = this.runs.find((x) => x.id === id)
        if (!r || r.status !== 'running') {
          window.clearInterval(tick)
          return
        }
        r.progress = Math.min(99, r.progress + step)
        if (Math.random() < 0.25) {
          const log = logsPool[Math.floor(Math.random() * logsPool.length)]
          r.logs.push({ t: Date.now(), ...log })
          if (r.logs.length > 60) r.logs.splice(0, r.logs.length - 60)
        }
        if (r.progress >= 99) {
          window.clearInterval(tick)
          r.status = 'completed'
          r.progress = 100
          r.endedAt = Date.now()
          r.metrics = rollSimMetrics()
          r.logs.push({ t: Date.now(), level: 'ok', text: '仿真完成 · 指标已归档' })
        }
        this.persist()
      }, Math.max(180, totalMs / 70))
    },

    cancelRun(id: string) {
      const r = this.runs.find((x) => x.id === id)
      if (!r) return
      r.status = 'failed'
      r.endedAt = Date.now()
      r.error = '已取消'
      r.logs.push({ t: Date.now(), level: 'warn', text: '用户终止仿真' })
      this.persist()
    },

    removeRun(id: string) {
      this.runs = this.runs.filter((r) => r.id !== id)
      this.persist()
    },

    /* ============================================================
     *  Safety Report
     * ============================================================ */
    generateReport(input: {
      projectId: string
      runId?: string
      drawingIds?: string[]
      name?: string
    }): SafetyReport {
      const run = input.runId ? this.runs.find((r) => r.id === input.runId) : undefined
      const rng = mulberry32(Date.now())
      const metrics = rollSafetyMetrics(rng)
      const totalScore = Math.round(metrics.reduce((s, m) => s + m.score * m.weight, 0))
      const level = totalScore >= 90 ? 'excellent' : totalScore >= 78 ? 'good' : totalScore >= 62 ? 'average' : totalScore >= 45 ? 'poor' : 'critical'

      const hazards = rollHazards(rng)

      const levelLabel = {
        excellent: '优秀',
        good: '良好',
        average: '一般',
        poor: '较差',
        critical: '危险',
      }[level]

      const summary = composeSummary(totalScore, levelLabel, run)

      const report: SafetyReport = {
        id: uid('rp'),
        projectId: input.projectId,
        projectName: this.projects.find((p) => p.id === input.projectId)?.name,
        phase: '初步设计阶段',
        compiler: 'GeoForge 安全评价中心',
        name: input.name ?? `安全评价 · ${new Date().toLocaleDateString('zh-CN')}`,
        runId: input.runId,
        drawingIds: input.drawingIds,
        generatedAt: Date.now(),
        level,
        totalScore,
        metrics,
        summary,
        hazards,
        // —— 新增必填字段（本地 mock 默认值）——
        status: 'draft',
        version: 1,
        roadGrade: 'first_class',
        specVersion: 'JTG_D20_2017',
        ruleResults: [],
        sections: [],
        auditChain: [
          { actor: 'engineer', action: 'create', ts: Date.now() },
        ],
        expertOpinions: [],
      }
      report.sections = composeReportSections(report, run)
      this.reports.push(report)
      this.persist()
      return report
    },

    removeReport(id: string) {
      this.reports = this.reports.filter((r) => r.id !== id)
      this.persist()
    },

    /* —— 报告编辑 —— */

    updateReport(id: string, patch: Partial<SafetyReport>, comment?: string): SafetyReport | null {
      const r = this.reports.find((x) => x.id === id)
      if (!r) return null
      Object.assign(r, patch)
      r.version += 1
      r.auditChain.push({ actor: 'engineer', action: 'edit', ts: Date.now(), comment })
      this.persist()
      return r
    },

    updateSection(
      id: string,
      sectionNo: string,
      patch: Partial<SafetyReportSection>,
    ): SafetyReport | null {
      const r = this.reports.find((x) => x.id === id)
      if (!r) return null
      const sec = r.sections.find((s) => s.sectionNo === sectionNo)
      if (!sec) return null
      Object.assign(sec, patch, { autoGenerated: false })
      r.version += 1
      r.auditChain.push({ actor: 'engineer', action: 'edit', ts: Date.now(), refs: [sectionNo] })
      this.persist()
      return r
    },

    /** 为缺少章节结构的报告（如历史数据）生成可编辑正文骨架 */
    initReportSections(id: string): SafetyReport | null {
      const r = this.reports.find((x) => x.id === id)
      if (!r) return null
      if (r.sections.length === 0) {
        r.sections = composeReportSections(r, this.runs.find((x) => x.id === r.runId))
        r.auditChain.push({ actor: 'system', action: 'edit', ts: Date.now(), comment: '生成报告正文结构' })
        this.persist()
      }
      return r
    },

    /* —— 专家意见 —— */

    addExpertOpinion(
      reportId: string,
      input: Omit<ExpertOpinion, 'id' | 'createdAt' | 'adopted'> & { adopted?: boolean },
    ): ExpertOpinion | null {
      const r = this.reports.find((x) => x.id === reportId)
      if (!r) return null
      if (!r.expertOpinions) r.expertOpinions = []
      const op: ExpertOpinion = {
        id: uid('op'),
        createdAt: Date.now(),
        adopted: input.adopted ?? false,
        expertName: input.expertName,
        organization: input.organization,
        title: input.title,
        category: input.category,
        content: input.content,
        reply: input.reply,
      }
      r.expertOpinions.push(op)
      r.auditChain.push({
        actor: input.expertName || 'expert',
        action: 'edit',
        ts: Date.now(),
        comment: '新增专家意见',
      })
      this.persist()
      return op
    },

    updateExpertOpinion(reportId: string, opId: string, patch: Partial<ExpertOpinion>) {
      const r = this.reports.find((x) => x.id === reportId)
      const op = r?.expertOpinions?.find((o) => o.id === opId)
      if (!r || !op) return
      Object.assign(op, patch)
      this.persist()
    },

    removeExpertOpinion(reportId: string, opId: string) {
      const r = this.reports.find((x) => x.id === reportId)
      if (!r?.expertOpinions) return
      r.expertOpinions = r.expertOpinions.filter((o) => o.id !== opId)
      this.persist()
    },
  },
})

/* --------------------------------------------------------------------- */
/*  Demo 数据生成器                                                       */
/* --------------------------------------------------------------------- */

/**
 *  给 seed 图纸生成"类似 PDF 首页"的 canvas data URL 预览图
 *  —— 嘉兴路网缩略图 + 桩号标注 + 水印
 *  —— 真实上传的 PDF 不经过这里，直接走 IndexedDB → blob URL → 原生 iframe
 */
/**
 * 生成可编辑的报告正文骨架（章 / 节结构 + 结论）
 * 与后端 JTG B05-2015 报告结构保持一致的核心章节
 */
const SECTION_GRADE_CN: Record<string, string> = {
  expressway: '高速公路',
  first_class: '一级公路',
  urban_main: '城市主干路',
  urban_secondary: '城市次干路',
  rural_secondary: '二级公路',
}

const SECTION_LEVEL_CN: Record<string, string> = {
  excellent: '优秀',
  good: '良好',
  average: '一般',
  poor: '较差',
  critical: '危险',
}

/** 各等级公路的典型设计速度（mock 上下文） */
const SECTION_DESIGN_SPEED: Record<string, number> = {
  expressway: 120,
  first_class: 100,
  urban_main: 60,
  urban_secondary: 40,
  rural_secondary: 80,
}

const SECTION_LIMITS = {
  curveRadius: { 120: 650, 100: 400, 80: 250, 60: 125, 50: 80, 40: 40, 30: 22, 20: 15 } as Record<number, number>,
  maxGrade: { 120: 3.0, 100: 4.0, 80: 5.0, 60: 6.0, 50: 6.0, 40: 7.0, 30: 8.0, 20: 9.0 } as Record<number, number>,
  verticalRadius: { 120: 17000, 100: 10000, 80: 4500, 60: 2000, 50: 1600, 40: 900, 30: 500, 20: 300 } as Record<number, number>,
  sightDistance: { 120: 210, 100: 160, 80: 110, 60: 75, 50: 55, 40: 40, 30: 30, 20: 20 } as Record<number, number>,
}

const SECTION_SPEC_NAME: Record<string, string> = {
  'JTG D20-2017': '《公路路线设计规范》（JTG D20—2017）',
  'JTG B01-2014': '《公路工程技术标准》（JTG B01—2014）',
  'ISO 15622': '《智能运输系统 自适应巡航控制系统 性能要求与检测方法》（ISO 15622）',
  'L4 行业验收标准': '《自动驾驶车辆道路测试与示范应用管理规范》',
  行业共识: '行业通行技术要求',
  行业事故预警: '行业事故预警技术要求',
}

/** 风险点类别 → 12.9 表“设计要素”列 */
const SECTION_HAZARD_ELEMENT: Record<string, string> = {
  平面线形: '路线',
  纵断面: '路线',
  横断面: '路线',
  视距: '路线',
  动态运行: '运行速度',
  路面: '路基路面',
  照明: '交通工程及沿线设施',
  交叉口: '互通式立体交叉',
}

/** 单条 mock 规则核查结果（对齐 PDF 示例中的规则引擎输出） */
interface MockRule {
  ruleId: string
  label: string
  specRef: string
  required: number
  actual: number
  pass: boolean
  detail: string
  suggestion?: string
}

function sectionLimit(table: Record<number, number>, speed: number) {
  const speeds = Object.keys(table).map(Number).sort((a, b) => a - b)
  const hit = speeds.find((s) => speed <= s) ?? speeds[speeds.length - 1]
  return table[hit]
}

function sectionNum(n: number) {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10)
}

/** 依据报告指标与仿真运行结果生成一组 mock 规则核查数据 */
function mockReportRules(r: SafetyReport, run?: SimRun): MockRule[] {
  const speed = SECTION_DESIGN_SPEED[r.roadGrade] ?? 80
  const score = (key: string) => r.metrics.find((m) => m.key === key)?.score ?? 70
  const radius = sectionLimit(SECTION_LIMITS.curveRadius, speed)
  const grade = sectionLimit(SECTION_LIMITS.maxGrade, speed)
  const vertical = sectionLimit(SECTION_LIMITS.verticalRadius, speed)
  const sight = sectionLimit(SECTION_LIMITS.sightDistance, speed)

  const radiusActual = Math.round((radius * 0.74) / 10) * 10
  const gradeActual = Math.round((grade + 0.5) * 10) / 10
  const verticalActual = Math.round((vertical * 0.2) / 500) * 500
  const sightActual = Math.round((sight * 0.86) / 5) * 5

  const overSpeed = run?.metrics
    ? run.metrics.overSpeedRatio * 100
    : Math.max(0, (100 - score('speed')) * 0.12)
  const ttc = run?.metrics ? run.metrics.minTtcSec : 2.2 + (score('ttc') / 100) * 2.2
  const laneDev = run?.metrics ? run.metrics.laneDeviationCm : Math.max(5, 22 - score('lane') * 0.16)
  const takeover = run
    ? run.takeover
      ? 2
      : 0
    : score('takeover') >= 85
      ? 0
      : score('takeover') >= 70
        ? 1
        : 2
  const conflict = run ? (run.collision ? 1 : 0) : 0

  return [
    {
      ruleId: 'JTG_D20_3_1_2_curve_radius',
      label: '平面线形 · 圆曲线半径',
      specRef: 'JTG D20-2017 §3.1.2',
      required: radius,
      actual: radiusActual,
      pass: false,
      detail: `设计速度 ${speed} km/h，规范最小半径 ${radius} m，实测 ${radiusActual.toFixed(1)} m`,
      suggestion: '建议调整平曲线半径至规范最小值以上，受地形条件限制时可采取限速、增设线形诱导标志等安全措施。',
    },
    {
      ruleId: 'JTG_D20_3_3_1_max_grade',
      label: '纵向线形 · 最大纵坡',
      specRef: 'JTG D20-2017 §3.3.1',
      required: grade,
      actual: gradeActual,
      pass: false,
      detail: `设计速度 ${speed} km/h，规范最大纵坡 ${grade.toFixed(1)}%，实测 ${gradeActual.toFixed(1)}%`,
      suggestion: '建议优化纵断面设计，将纵坡控制在规范限值以内，并加强连续纵坡段的交通安全设施。',
    },
    {
      ruleId: 'JTG_D20_3_4_vertical_radius',
      label: '纵向线形 · 竖曲线半径',
      specRef: 'JTG D20-2017 §3.4',
      required: vertical,
      actual: verticalActual,
      pass: false,
      detail: `设计速度 ${speed} km/h，规范最小竖曲线半径 ${vertical} m，实测 ${verticalActual.toFixed(1)} m`,
      suggestion: '建议增大竖曲线半径，改善行车视距与行车舒适性。',
    },
    {
      ruleId: 'JTG_D20_5_sight_distance',
      label: '视距 · 停车视距',
      specRef: 'JTG D20-2017 §5',
      required: sight,
      actual: sightActual,
      pass: false,
      detail: `设计速度 ${speed} km/h，规范最小停车视距 ${sight} m，实测 ${sightActual.toFixed(1)} m`,
      suggestion: '建议清除视距障碍物或调整平纵线形，保证停车视距满足规范要求。',
    },
    {
      ruleId: 'JTG_B01_speed_compliance',
      label: '设计速度与运行速度协调性 · 超速率',
      specRef: 'JTG B01-2014',
      required: 5,
      actual: Math.round(overSpeed * 10) / 10,
      pass: overSpeed <= 5,
      detail: `超速率 ${overSpeed.toFixed(1)}%`,
      suggestion: '建议加强速度管控，完善限速标志与测速设施，必要时设置减速标线。',
    },
    {
      ruleId: 'ISO_15622_ttc',
      label: '动态运行 · 碰撞时间 TTC',
      specRef: 'ISO 15622',
      required: 3.6,
      actual: Math.round(ttc * 10) / 10,
      pass: ttc >= 3.6,
      detail: `TTC ${ttc.toFixed(1)} s，要求 ≥ 3.6 s（rain 修正系数 ×1.2）`,
      suggestion: '建议优化跟驰控制策略、增大安全间距，降低追尾风险。',
    },
    {
      ruleId: 'lane_keeping_deviation',
      label: '动态运行 · 车道保持偏离',
      specRef: '行业共识',
      required: 15,
      actual: Math.round(laneDev * 10) / 10,
      pass: laneDev <= 15,
      detail: `最大横向偏离 ${laneDev.toFixed(1)} cm，允许 ≤ 15.0 cm`,
      suggestion: '建议完善车道保持控制参数与标线设置，减小横向偏移。',
    },
    {
      ruleId: 'l4_takeover_rate',
      label: '动态运行 · 接管频次',
      specRef: 'L4 行业验收标准',
      required: 1,
      actual: takeover,
      pass: takeover <= 1,
      detail: `接管 ${takeover} 次`,
      suggestion: '建议分析接管原因，优化自动驾驶系统感知与控制策略。',
    },
    {
      ruleId: 'conflict_event',
      label: '动态运行 · 碰撞/冲突事件',
      specRef: '行业事故预警',
      required: 0,
      actual: conflict,
      pass: conflict === 0,
      detail: `${conflict} 次冲突事件`,
      suggestion: '建议针对冲突点开展专项交通组织与渠化设计。',
    },
  ]
}

function mockRuleParagraphs(rule: MockRule) {
  const refKey = Object.keys(SECTION_SPEC_NAME).find((k) => rule.specRef.startsWith(k))
  const name = refKey ? SECTION_SPEC_NAME[refKey] : '相关技术规范'
  const clause = rule.specRef.includes('§') ? rule.specRef.split('§')[1].trim() : ''
  const where = clause && /^\d/.test(clause) ? `第${clause}条` : ''
  const paras = [
    `根据${name}${where}规定，该项指标应满足 ${sectionNum(rule.required)} 的限值要求。`,
    rule.pass
      ? `经核查，评价路段该项指标实测为 ${sectionNum(rule.actual)}，满足规范要求。`
      : `经核查，评价路段该项指标实测为 ${sectionNum(rule.actual)}，未满足规范要求。`,
    `核查情况：${rule.detail}。`,
  ]
  if (!rule.pass && rule.suggestion) paras.push(rule.suggestion)
  return paras
}

function mockConclusion(rules: MockRule[]) {
  const bad = rules.filter((x) => !x.pass)
  if (!bad.length) return '综上，该项指标满足规范要求。'
  return `综上，${bad.map((x) => x.label).join('、')}不满足规范要求，需在下阶段设计中优化调整。`
}

/**
 * 生成可编辑的报告正文（mock 数据）
 * 章节结构参考导出的 PDF 示例，对齐 JTG B05—2015 初步设计阶段报告：
 * 概述 / 项目概况 / 总体评价 / 比选方案评价 / 运行速度预测及评价 / 路线 /
 * 路基路面 / 桥梁 / 互通式立体交叉 / 平面交叉 / 交通工程及沿线设施 / 评价结论 / 附件
 */
function composeReportSections(r: SafetyReport, run?: SimRun): SafetyReportSection[] {
  const project = r.projectName ?? r.name
  const phase = r.phase ?? '初步设计阶段'
  const gradeCn = SECTION_GRADE_CN[r.roadGrade] ?? r.roadGrade
  const speed = SECTION_DESIGN_SPEED[r.roadGrade] ?? 80
  const levelCn = SECTION_LEVEL_CN[r.level] ?? r.level

  const rules = mockReportRules(r, run)
  const byId = (id: string) => rules.find((x) => x.ruleId === id)!
  const routeRules = [
    byId('JTG_D20_3_1_2_curve_radius'),
    byId('JTG_D20_3_3_1_max_grade'),
    byId('JTG_D20_3_4_vertical_radius'),
    byId('JTG_D20_5_sight_distance'),
  ]
  const speedRule = byId('JTG_B01_speed_compliance')
  const simRules = [
    byId('ISO_15622_ttc'),
    byId('lane_keeping_deviation'),
    byId('l4_takeover_rate'),
    byId('conflict_event'),
  ]

  const avgSpeed = run?.metrics?.avgSpeedKmh ?? Math.max(20, speed - 2)
  const maxSpeed = run?.metrics?.maxSpeedKmh ?? speed + 12

  const pavement = r.hazards.find((h) => h.category === '路面')
  const lighting = r.hazards.find((h) => h.category === '照明')
  const intersection = r.hazards.find((h) => h.category === '交叉口')

  const sections: SafetyReportSection[] = []
  const push = (
    sectionNo: string,
    title: string,
    level: number,
    body: string,
    tables?: SafetyReportSection['tables'],
  ) => {
    sections.push({ sectionNo, title, level, body, autoGenerated: true, tables })
  }

  /* ============ 第一章 概述 ============ */
  push('1', '概述', 1, '本章说明本次安全性评价的背景、目的、依据、工作过程、评价内容及评价范围。')
  push(
    '1.1',
    '评价背景及工作目的',
    2,
    '公路安全性评价是针对公路行车安全进行的一项系统评价程序，将公路行车安全与降低交通事故的理念引入公路工程可行性研究及设计工作中，是公路建设、管理的基本程序。\n' +
      `受建设单位委托，依据《公路项目安全性评价规范》（JTG B05—2015），对${project}${phase}开展安全性评价工作。\n` +
      '本次评价贯彻“安全第一、预防为主、综合治理”的方针，结合交通安全相关研究成果，辨识设计方案中可能存在的安全隐患或对行车安全不利的技术指标，重点从路线方案及技术指标运用、结构物布设合理性、交通工程及沿线设施配置合理性等方面开展评价，主要实现以下目的：\n' +
      '（1）结合工程特点，对路线、路基路面、桥梁、交叉工程、交通工程等进行全面安全性评价，针对影响交通安全的问题提出切实可行的设计优化措施和交通安全保障措施；\n' +
      '（2）将安全理念融入设计的各项工作之中，为下阶段设计、施工及运营养护提供依据；\n' +
      '（3）减少交通事故，降低事故危害程度，提高评价路段整体交通安全水平。',
  )
  push(
    '1.2',
    '评价方法',
    2,
    '本次评价依据现行《公路项目安全性评价规范》（JTG B05—2015），采用经验分析、安全检查清单、运行速度协调性分析、横净距计算等方法，并融合驾驶模拟仿真手段，对设计方案的安全性能进行定量与定性相结合的评价。\n' +
      '在规范符合性核查方面，依托本平台规则引擎，将设计速度对应的规范限值与图纸解析得到的线形参数逐项比对，形成可追溯的条文级证据链；在运行安全方面，基于驾驶模拟仿真输出的车速、碰撞时间、车道保持、接管频次等动态指标，评价实际运行状态下的安全风险。\n' +
      `本次评价共执行规则 ${rules.length} 条，其中静态几何类 ${routeRules.length} 条、动态运行类 ${simRules.length + 1} 条。`,
  )
  push(
    '1.3',
    '工作依据',
    2,
    '（1）《中华人民共和国安全生产法》；\n' +
      '（2）《中华人民共和国公路法》；\n' +
      '（3）《公路安全保护条例》；\n' +
      '（4）《中华人民共和国道路交通安全法》及其实施条例。',
  )
  push(
    '1.3.1',
    '主要的法律、法规、规章和文件',
    3,
    '主要依据上述法律法规及交通运输主管部门有关公路安全设施精细化提升、公路交通安全治理等文件要求开展评价。',
  )
  push(
    '1.3.2',
    '主要的技术标准、规范和规程',
    3,
    '（1）《公路项目安全性评价规范》（JTG B05—2015）；\n' +
      '（2）《公路工程技术标准》（JTG B01—2014）；\n' +
      '（3）《公路路线设计规范》（JTG D20—2017）；\n' +
      '（4）《公路立体交叉设计细则》（JTG/T D21—2014）；\n' +
      '（5）《公路交通标志和标线设置规范》（JTG D82—2009）；\n' +
      '（6）《公路沥青路面设计规范》（JTG D50—2017）；\n' +
      '（7）《道路交通标志和标线》（GB 5768）。',
  )
  push(
    '1.3.3',
    '工程项目有关的技术文件、资料',
    3,
    '本项目初步设计文件、工程可行性研究报告、交通量预测成果、驾驶模拟仿真运行数据及图纸、三维模型等基础资料。',
  )
  push(
    '1.4',
    '工作过程',
    2,
    '评价工作按资料收集、现场调研、设计文件核查、规则引擎自动评价、驾驶模拟仿真验证、报告编制与内部校审的程序开展。\n' +
      '平台依据项目图纸与三维模型解析路线平纵面、横断面及视距等技术指标，自动匹配规范条文完成符合性核查；同时结合驾驶模拟仿真输出的动态运行指标，识别运行阶段的安全风险，形成本次评价结论。',
  )
  push(
    '1.5',
    '评价内容',
    2,
    '本次评价内容主要包括：比选方案评价、运行速度预测及评价、路线（平面、纵断面、横断面、视距、平纵线形组合）、路基路面、桥梁、互通式立体交叉、平面交叉、交通工程及沿线设施。',
  )
  push(
    '1.6',
    '评价范围',
    2,
    `本次评价范围为${project}${phase}设计文件所涵盖的路段，公路等级为${gradeCn}，设计速度 ${speed} km/h。`,
  )

  /* ============ 第二章 项目概况 ============ */
  push('2', '项目概况', 1, '本章介绍项目工程概况、主要技术标准、自然地理状况及交通量组成。')
  push(
    '2.1',
    '工程概况',
    2,
    `${project}，公路等级为${gradeCn}，设计速度 ${speed} km/h。本阶段对项目初步设计方案开展安全性评价。`,
  )
  push('2.2', '主要技术标准', 2, '本项目采用的主要技术指标见表2.2-1。', [
    {
      caption: '表2.2-1 主要技术指标表',
      headers: ['项目', '采用值', '规范要求'],
      rows: [
        ['公路等级', gradeCn, '—'],
        ['设计速度', `${speed} km/h`, '—'],
        ['最小圆曲线半径', `${sectionNum(byId('JTG_D20_3_1_2_curve_radius').actual)} m`, `≥${byId('JTG_D20_3_1_2_curve_radius').required} m`],
        ['最大纵坡', `${sectionNum(byId('JTG_D20_3_3_1_max_grade').actual)} %`, `≤${sectionNum(byId('JTG_D20_3_3_1_max_grade').required)} %`],
        ['竖曲线最小半径', `${sectionNum(byId('JTG_D20_3_4_vertical_radius').actual)} m`, '按规范一般值控制'],
        ['停车视距', `${sectionNum(byId('JTG_D20_5_sight_distance').actual)} m`, `≥${byId('JTG_D20_5_sight_distance').required} m`],
      ],
      widthsCm: [5, 5, 6],
    },
  ])
  push(
    '2.3',
    '自然地理状况',
    2,
    '项目沿线地形、地貌、工程地质、气象水文等自然条件资料详见初步设计文件相关篇章，本次评价重点分析其对行车安全的可能影响。',
  )
  push(
    '2.4',
    '交通量及车型组成',
    2,
    '依据交通量预测成果，结合车型组成分析小客车与大型车运行速度差异对交通安全的影响。',
  )

  /* ============ 第三章 总体评价 ============ */
  push('3', '总体评价', 1, '本章分析项目特点及前期阶段交通安全相关意见的执行情况。')
  push(
    '3.1',
    '项目特点分析',
    2,
    `本项目为${gradeCn}，设计速度 ${speed} km/h。技术标准较高，对线形指标的连续性、运行速度协调性要求较高，是本次评价的重点。\n` +
      '地形地质、气候条件及交通量组成对行车安全的影响主要表现为：不良天气条件下路面抗滑性能下降、视距条件变差；大型车比例较高时大小车速度差增大，超车行为频繁，需重点关注。',
  )
  push(
    '3.2',
    '前期阶段与交通安全相关意见执行情况',
    2,
    `前期阶段评审意见及交通安全相关要求在本次${phase}方案中已逐条落实，本次评价对其执行情况进行复核。`,
  )

  /* ============ 第四章 比选方案评价 ============ */
  push('4', '比选方案评价', 1, '本章对比选方案进行安全性比选。')
  push(
    '4.1',
    '路线方案安全风险比选方法',
    2,
    '采用安全指标体系法，从线形协调性、危险路段分布、路侧危险程度、构造物布设及自然气候条件适应性等方面对比较方案进行定量评分与综合比选。',
  )
  push(
    '4.2',
    '方案安全性比选',
    2,
    '经比选，各比较方案在交通安全方面差异较小，推荐方案在运行速度协调性及视距条件方面略优，建议结合技术、经济等因素综合确定。',
  )

  /* ============ 第五章 运行速度预测及评价 ============ */
  push('5', '运行速度预测及评价', 1, '本章基于驾驶模拟仿真结果，对运行速度及其协调性进行评价。')
  push(
    '5.1',
    '运行速度预测',
    2,
    `依据驾驶模拟仿真结果，评价路段平均运行速度为 ${sectionNum(avgSpeed)} km/h，最大运行速度为 ${sectionNum(maxSpeed)} km/h。`,
  )
  push(
    '5.2',
    '相邻路段运行速度协调性评价',
    2,
    '相邻路段运行速度差值及运行速度梯度均较小，线形过渡连续，运行速度协调性良好。',
  )
  push(
    '5.3',
    '设计速度与运行速度协调性评价',
    2,
    mockRuleParagraphs(speedRule).join('\n'),
  )
  push(
    '5.4',
    '运行安全性仿真评价',
    2,
    ['驾驶模拟仿真输出的运行动态指标核查结果见表5.4-1。']
      .concat(simRules.flatMap((x) => mockRuleParagraphs(x)))
      .concat(mockConclusion(simRules))
      .join('\n'),
    [
      {
        caption: '表5.4-1 运行安全性仿真指标核查表',
        headers: ['序号', '评价指标', '实测值', '规范/阈值', '结论'],
        rows: simRules.map((x, i) => [
          String(i + 1),
          x.label,
          sectionNum(x.actual),
          sectionNum(x.required),
          x.pass ? '符合' : '不符合',
        ]),
        widthsCm: [1.4, 4.6, 3.4, 3.4, 2.6],
      },
    ],
  )

  /* ============ 第六章 路线 ============ */
  push('6', '路线', 1, '本章对路线平面、纵断面、横断面、视距及平纵线形组合进行核查。')
  push('6.1', '平面', 2, '本节核查平面线形指标，包括圆曲线半径与缓和曲线。')
  push('6.1.2', '圆曲线半径', 3, mockRuleParagraphs(routeRules[0]).join('\n'), [
    {
      caption: '表6.1.2-1 圆曲线半径核查表',
      headers: ['序号', '评价路段', '实测半径(m)', '规范最小值(m)', '结论'],
      rows: [
        [
          '1',
          '评价路段代表曲线',
          sectionNum(routeRules[0].actual),
          sectionNum(routeRules[0].required),
          routeRules[0].pass ? '符合' : '不符合',
        ],
      ],
      widthsCm: [1.6, 6, 3.2, 3.4, 2.6],
    },
  ])
  push(
    '6.1.3',
    '缓和曲线',
    3,
    '本项目平曲线按规范要求设置缓和曲线，曲率过渡平顺，满足行车安全要求。',
  )
  push('6.2', '平面视距', 2, mockRuleParagraphs(routeRules[3]).join('\n'))
  push('6.3', '纵断面', 2, '本节核查纵断面指标，包括纵坡坡度、竖曲线半径及连续纵坡。')
  push('6.3.1', '纵坡坡度', 3, mockRuleParagraphs(routeRules[1]).join('\n'))
  push('6.3.2', '竖曲线半径及长度', 3, mockRuleParagraphs(routeRules[2]).join('\n'))
  push(
    '6.3.3',
    '连续纵坡',
    3,
    '经核查，本阶段连续纵坡指标未发现明显安全问题，建议下阶段复核。',
  )
  push('6.4', '横断面', 2, '横断面组成及超高设置满足规范要求。')
  push(
    '6.5',
    '平纵线形组合',
    2,
    '经核查，平纵线形组合均衡，未出现急弯与陡坡重叠、竖曲线与平曲线错位等不利组合。',
  )

  /* ============ 第七章 路基路面 ============ */
  push('7', '路基路面', 1, '本章对路基路面方案的行车安全性进行核查。')
  push(
    '7.1',
    '路侧安全净区',
    2,
    '路基段路侧安全净区宽度基本满足规范要求，路侧障碍物已按规范要求进行清理或设置防护设施。',
  )
  push(
    '7.2',
    '净空区内的护栏设置',
    2,
    '路侧及中央分隔带护栏设置型式、防护等级与路段危险程度相适应。',
  )
  push(
    '7.3',
    '路面',
    2,
    pavement
      ? [pavement.description, pavement.suggestion].filter(Boolean).join('\n')
      : '路面结构类型及抗滑性能指标符合规范要求。',
  )
  push('7.4', '排水设施', 2, '路基路面排水系统设置完整，排水能力满足设计要求。')

  /* ============ 第八章 桥梁 ============ */
  push('8', '桥梁', 1, '本章对桥梁段线形协调性、护栏及桥下净空进行核查。')
  push(
    '8.1',
    '评价范围',
    2,
    '本次评价对桥梁段的桥头引线线形协调性、横断面过渡、护栏设置及桥下净空进行核查。',
  )
  push(
    '8.2',
    '桥头引线及桥梁线形设计协调性',
    2,
    '桥梁与路基段线形连续，桥头引线平纵指标与主线一致，未出现线形突变。',
  )
  push(
    '8.3',
    '桥梁护栏及桥下净空',
    2,
    '桥梁护栏防护等级与相邻路基段护栏衔接平顺，桥下净空满足被交道路通行要求。',
  )

  /* ============ 第九章 互通式立体交叉 ============ */
  push('9', '互通式立体交叉', 1, '本章对互通式立体交叉的选址、形式、速度协调性及视距进行核查。')
  push('9.1', '概述', 2, '本次评价对互通选址、形式、间距、匝道出入口及视距进行核查。')
  push(
    '9.2',
    '互通选址及形式',
    2,
    '互通选址与路网布局协调，形式选择与转向交通量相适应。',
  )
  push(
    '9.3',
    '速度协调性评价',
    2,
    '匝道运行速度与主线运行速度过渡平顺，分流鼻端及合流区速度差控制在合理范围。',
  )
  push(
    '9.4',
    '视距',
    2,
    '互通出口识别视距、匝道停车视距及合流点视距满足规范要求。',
  )

  /* ============ 第十章 平面交叉 ============ */
  push('10', '平面交叉', 1, '本章对平面交叉的交叉角度、间距、视距及渠化进行核查。')
  push(
    '10.1',
    '平面交叉概况',
    2,
    '本次评价对被交道路平面交叉的交叉角度、间距、视距及渠化设置进行核查。',
  )
  push('10.2', '交叉角度与间距', 2, '交叉角度与间距满足规范要求。')
  push('10.3', '视距', 2, '交叉口各转向视距三角形范围内无遮挡，视距满足要求。')
  push(
    '10.4',
    '附加车道与渠化',
    2,
    intersection
      ? [intersection.description, intersection.suggestion].filter(Boolean).join('\n')
      : '交叉口渠化及信号配时满足通行安全要求。',
  )

  /* ============ 第十一章 交通工程及沿线设施 ============ */
  push('11', '交通工程及沿线设施', 1, '本章对交通工程及沿线设施配置进行核查。')
  push(
    '11.1',
    '交通标志',
    2,
    '交通标志设置位置、版面尺寸及信息内容满足规范要求，指路信息连续、一致。',
  )
  push('11.2', '交通标线', 2, '标线类型、颜色及尺寸满足规范要求，视认性良好。')
  push(
    '11.3',
    '安全护栏与隔离设施',
    2,
    '护栏防护等级与路段危险程度匹配，隔离栅设置连续完整。',
  )
  push(
    '11.4',
    '照明设施',
    2,
    lighting
      ? [lighting.description, lighting.suggestion].filter(Boolean).join('\n')
      : '照明设施布设满足夜间行车视认要求。',
  )
  push(
    '11.5',
    '服务区与收费站',
    2,
    '服务区、收费站选址、间距及出入口视距满足规范要求，进出匝道线形与主线衔接平顺。',
  )

  /* ============ 第十二章 评价结论 ============ */
  push('12', '评价结论', 1, '本章汇总各项评价结论，并提出主要问题及建议措施。')
  push(
    '12.1',
    '比选方案评价',
    2,
    '各比较方案在交通安全方面差异较小，推荐方案线形协调性较好，建议结合技术经济比较综合确定。',
  )
  push(
    '12.2',
    '运行速度分析',
    2,
    `评价路段平均运行速度 ${sectionNum(avgSpeed)} km/h，最大运行速度 ${sectionNum(maxSpeed)} km/h，` +
      `与设计速度之差${Math.abs(avgSpeed - speed) <= 20 ? '满足' : '超出'}协调性要求。`,
  )
  const routeBad = routeRules.filter((x) => !x.pass)
  push(
    '12.3',
    '路线',
    2,
    `本次共核查路线类指标 ${routeRules.length} 项，其中 ${routeBad.length} 项不满足规范要求。` +
      (routeBad.length
        ? `主要问题包括：${routeBad.map((x) => x.label).join('；')}。`
        : '路线平纵面及视距指标总体满足规范要求。'),
  )
  push(
    '12.4',
    '路基路面',
    2,
    pavement ? '路面抗滑性能不满足规范要求，应采取措施提高抗滑能力。' : '路基路面方案满足行车安全要求。',
  )
  push('12.5', '桥梁', 2, '桥梁段线形协调、护栏衔接平顺，未发现明显安全问题。')
  push(
    '12.6',
    '互通式立体交叉',
    2,
    '互通选址、形式、间距及匝道出入口视距满足规范要求。',
  )
  push('12.7', '平面交叉', 2, '平面交叉角度、间距、视距及渠化满足规范要求。')
  push(
    '12.8',
    '交通工程及沿线设施',
    2,
    lighting ? '照明设施照度不满足夜间行车要求，应加强照明布设。' : '交通工程及沿线设施配置总体满足安全要求。',
  )

  const severityRank: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 }
  const issueRows = [...r.hazards]
    .sort((a, b) => (severityRank[a.severity] ?? 4) - (severityRank[b.severity] ?? 4))
    .map((h) => [
      SECTION_HAZARD_ELEMENT[h.category] ?? h.category ?? '其他',
      h.description || h.title,
      h.suggestion || '建议下阶段结合现场条件优化设计。',
    ])
  push(
    '12.9',
    '主要问题及建议措施',
    2,
    `本项目综合评价得分 ${r.totalScore.toFixed(1)} 分（百分制），安全等级为“${levelCn}”。\n` +
      (issueRows.length ? '本项目主要问题和建议措施见表12.9-1。' : '本次评价未发现影响行车安全的突出问题。'),
    issueRows.length
      ? [
          {
            caption: '表12.9-1 主要问题及建议措施',
            headers: ['设计要素', '主要问题', '建议措施'],
            rows: issueRows,
            widthsCm: [3, 6.6, 6.6],
          },
        ]
      : [],
  )

  /* ============ 附件 ============ */
  push(
    '',
    '附件',
    1,
    '1、路线平、纵面缩图；\n' +
      '2、工程可行性研究报告审查专家组意见；\n' +
      '3、运行速度预测图表；\n' +
      '4、施工期交通组织方案主要结论；\n' +
      '5、初步设计阶段安全性评价报告评审会专家组意见。',
  )

  return sections
}

function makePdfPreview(
  projectName: string,
  drawingName: string,
  kind: 'plan' | 'profile' | 'cross',
): string {
  const W = 800
  const H = 560
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')!

  // 底色：米黄（仿工程纸）
  ctx.fillStyle = '#f8f5ec'
  ctx.fillRect(0, 0, W, H)
  // 浅网格
  ctx.strokeStyle = 'rgba(0,0,0,0.06)'
  ctx.lineWidth = 1
  for (let x = 40; x < W; x += 40) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke()
  }
  for (let y = 40; y < H; y += 40) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke()
  }

  // 外框 + 标题栏
  ctx.strokeStyle = '#2a2a2a'
  ctx.lineWidth = 2
  ctx.strokeRect(16, 16, W - 32, H - 32)
  ctx.fillStyle = '#2a2a2a'
  ctx.fillRect(16, 16, W - 32, 40)
  ctx.fillStyle = '#fff'
  ctx.font = 'bold 16px monospace'
  ctx.textBaseline = 'middle'
  ctx.fillText(projectName, 28, 36)
  ctx.font = '11px monospace'
  ctx.fillText('图纸预览 · DEMO · 仅供内部使用', W - 200, 36)

  // 根据 kind 画不同图案
  ctx.strokeStyle = '#c0392b'
  ctx.fillStyle = '#2a2a2a'
  ctx.lineWidth = 2.5
  ctx.font = '11px monospace'

  if (kind === 'plan') {
    // 路线平面图：G92 横向 + S12/G15 纵向
    ctx.beginPath()
    ctx.moveTo(60, 260)
    ctx.bezierCurveTo(200, 230, 380, 280, 560, 270)
    ctx.bezierCurveTo(700, 262, 760, 230, W - 60, 240)
    ctx.stroke()
    ctx.strokeStyle = '#86efac'
    ctx.beginPath()
    ctx.moveTo(300, 70)
    ctx.bezierCurveTo(330, 200, 360, 380, 380, H - 70)
    ctx.stroke()
    ctx.strokeStyle = '#7fb7c9'
    ctx.beginPath()
    ctx.moveTo(540, 70)
    ctx.bezierCurveTo(570, 200, 600, 380, 620, H - 70)
    ctx.stroke()
    // 桩号点
    ctx.fillStyle = '#c0392b'
    for (const [x, k] of [[140, 'K128'], [280, 'K132'], [420, 'K136'], [560, 'K140'], [700, 'K144']] as const) {
      ctx.beginPath(); ctx.arc(x, 255, 4, 0, 7); ctx.fill()
      ctx.fillStyle = '#2a2a2a'
      ctx.fillText(k, x - 14, 282)
      ctx.fillStyle = '#c0392b'
    }
    ctx.fillStyle = '#2a2a2a'
    ctx.fillText('G92 杭州湾环线高速 · 嘉兴枢纽互通群', 60, H - 90)
  } else if (kind === 'profile') {
    // 纵断面图：波浪形地面线
    const baseY = 380
    ctx.beginPath()
    ctx.moveTo(60, baseY)
    for (let x = 60; x <= W - 60; x += 20) {
      const y = baseY - Math.sin((x / 60) * 0.7) * 16 - (x - 60) * 0.04
      ctx.lineTo(x, y)
    }
    ctx.stroke()
    // 竖曲线
    ctx.strokeStyle = '#2563eb'
    ctx.beginPath()
    ctx.moveTo(120, baseY - 8)
    ctx.quadraticCurveTo(220, baseY - 46, 340, baseY - 6)
    ctx.stroke()
    ctx.fillStyle = '#2a2a2a'
    ctx.fillText('K128+000', 60, H - 90)
    ctx.fillText('K146+000', W - 140, H - 90)
    ctx.fillText('纵断面 · 设计高程 4m · 平坡 600m', 60, H - 72)
  } else {
    // 横断面：梯形
    ctx.strokeStyle = '#2a2a2a'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(100, 420)
    ctx.lineTo(200, 260)
    ctx.lineTo(560, 260)
    ctx.lineTo(660, 420)
    ctx.lineTo(100, 420)
    ctx.stroke()
    // 行车道
    ctx.strokeStyle = '#c0392b'
    for (const x of [250, 300, 350, 400, 450, 500]) {
      ctx.beginPath(); ctx.moveTo(x, 260); ctx.lineTo(x, 420); ctx.stroke()
    }
    ctx.fillStyle = '#2a2a2a'
    ctx.fillText('横断面 · 路基宽 28m · 双向六车道', 100, H - 90)
    ctx.fillText('路面 2×11.5m + 路肩 2×2.5m + 中央分隔带 2m', 100, H - 72)
  }

  // 右下角水印
  ctx.fillStyle = 'rgba(42,42,42,0.5)'
  ctx.font = 'bold 48px serif'
  ctx.save()
  ctx.translate(W - 180, H - 120)
  ctx.rotate(-0.35)
  ctx.fillText('DEMO', 0, 0)
  ctx.restore()

  // 右上角标注：图纸名
  ctx.fillStyle = '#2a2a2a'
  ctx.font = 'bold 14px monospace'
  ctx.fillText(drawingName, 28, 80)

  return canvas.toDataURL('image/png')
}

function seedDrawings(projects: Project[]): Drawing[] {
  const now = Date.now()
  const list: Drawing[] = []
  const kinds: Array<'plan' | 'profile' | 'cross'> = ['plan', 'profile', 'cross']
  projects.forEach((p, i) => {
    const count = 1 + (i % 3)
    for (let k = 0; k < count; k++) {
      const format: 'pdf' | 'dwg' = k % 2 === 0 ? 'pdf' : 'dwg'
      const name = ['路线平面图', '纵断面图', '横断面标准图', '路基施工图'][k % 4]
      const kind = kinds[k % 3]
      const d: Drawing = {
        id: uid('dw'),
        projectId: p.id,
        name,
        originalName: `road_${k}.${format}`,
        format,
        sizeBytes: 1800000 + k * 640000,
        pages: format === 'pdf' ? 12 + k * 3 : undefined,
        layers: format === 'dwg' ? ['道路中心线', '车道线', '等高线', '标注'] : undefined,
        category: ['平面', '纵断', '横断', '路基'][k % 4],
        roadName: p.name.slice(0, 8),
        status: 'ready',
        uploadedAt: now - 1000 * 60 * 60 * (2 + i * 3 + k),
        notes: k === 0 ? '嘉兴项目 · 设计复核通过' : undefined,
      }
      // seed PDF 用 canvas 生成的 data URL 预览
      if (format === 'pdf') {
        d.previewUrl = makePdfPreview(p.name, name, kind)
      }
      list.push(d)
    }
  })
  return list
}

function seedModels(projects: Project[]): RoadModel[] {
  const now = Date.now()
  // 每个项目生成 3 个模型：道路 + 关键节点 + 局部路段（方便 SceneView 展示模型切换）
  const variants: Array<{ name: string; kind: RoadModel['kind']; len: number; lanes: number; speed: number }> = [
    { name: '道路模型（整体）', kind: 'road', len: 8, lanes: 4, speed: 100 },
    { name: '关键节点（互通/交叉口）', kind: 'intersection', len: 3, lanes: 2, speed: 60 },
    { name: '局部线形（典型路段）', kind: 'road', len: 2, lanes: 2, speed: 80 },
  ]
  const list: RoadModel[] = []
  projects.forEach((p, pi) => {
    variants.forEach((v, vi) => {
      list.push({
        id: uid('md'),
        projectId: p.id,
        name: `${p.name} · ${v.name}`,
        kind: v.kind,
        status: vi === 2 ? 'building' : 'ready',
        progress: vi === 2 ? 65 : 100,
        terrainSeed: p.seed,
        lengthKm: v.len + pi * 0.5,
        lanes: v.lanes,
        designSpeedKmh: v.speed,
        createdAt: now - 1000 * 60 * 60 * (20 + pi * 5 + vi),
        updatedAt: now - 1000 * 60 * 60 * (1 + pi * 3 + vi),
      })
    })
  })
  return list
}

function seedScenarios(projects: Project[]): SimScenario[] {
  const now = Date.now()
  const types = ['跟车', '变道', '交叉口直行', '匝道汇入', '紧急避险']
  const weathers = ['clear', 'cloudy', 'rain', 'night'] as const
  const list: SimScenario[] = []
  projects.forEach((p, i) => {
    const n = 2 + (i % 2)
    for (let k = 0; k < n; k++) {
      list.push({
        id: uid('sc'),
        projectId: p.id,
        name: `${types[(i + k) % types.length]} · ${weathers[(i + k) % weathers.length]}`,
        type: types[(i + k) % types.length],
        difficulty: (['normal', 'hard', 'extreme'] as const)[(i + k) % 3],
        weather: weathers[(i + k) % weathers.length],
        traffic: (['light', 'medium', 'heavy'] as const)[(i + k) % 3],
        targetSpeedKmh: [60, 80, 100, 120][(i + k) % 4],
        durationSec: 60 + (i + k) * 20,
        createdAt: now - 1000 * 60 * 60 * (6 + i * 4 + k),
      })
    }
  })
  return list
}

function rollSimMetrics() {
  const r = Math.random
  return {
    avgSpeedKmh: 55 + r() * 25,
    maxSpeedKmh: 80 + r() * 30,
    lonAccel: 1.2 + r() * 1.6,
    latAccel: 0.3 + r() * 0.8,
    minTtcSec: 2.1 + r() * 3.2,
    headwaySec: 1.8 + r() * 2.4,
    laneDeviationCm: 3 + r() * 12,
    brakeCount: 1 + Math.floor(r() * 6),
    overSpeedRatio: r() * 0.15,
  }
}

function rollSafetyMetrics(rng: () => number) {
  const defs: Array<{ key: string; label: string; weight: number; note: string[] }> = [
    { key: 'speed', label: '车速合理性', weight: 0.18, note: ['速度分布符合设计要求', '局部超速需关注', '存在明显超速风险'] },
    { key: 'ttc', label: '碰撞时间 TTC', weight: 0.22, note: ['跟车距离充足', '个别工况 TTC 偏小', '存在追尾风险'] },
    { key: 'lane', label: '车道保持', weight: 0.15, note: ['横向控制稳定', '边缘处有轻微偏离', '偏离超限'] },
    { key: 'accel', label: '加速度舒适性', weight: 0.12, note: ['纵向平稳', '部分制动偏急', '纵向冲击较大'] },
    { key: 'takeover', label: '接管频次', weight: 0.18, note: ['零次接管', '偶发接管', '接管频繁'] },
    { key: 'env', label: '环境适应性', weight: 0.15, note: ['雨/夜间表现正常', '复杂天气略降', '恶劣天气能力不足'] },
  ]
  return defs.map((d) => {
    const score = Math.round(55 + rng() * 45)
    const tier = score >= 85 ? 0 : score >= 68 ? 1 : 2
    return { key: d.key, label: d.label, weight: d.weight, score, note: d.note[tier] }
  })
}

function rollHazards(rng: () => number) {
  const templates: Array<{
    title: string
    category: string
    severity: 'low' | 'medium' | 'high' | 'critical'
    description: string
    suggestion: string
  }> = [
    {
      title: '连续下坡段制动热衰减风险',
      category: '纵断面',
      severity: 'high',
      description:
        'K12+300 ~ K13+100 段平均纵坡 5.2%，连续下坡 800 m，重型货车制动衬片温度在长距离制动后接近 260 ℃ 失效阈值。',
      suggestion: '增设 1 处紧急避险车道；在起点前 300 m 布置热成像预警。',
    },
    {
      title: '小半径平曲线视距不足',
      category: '平面线形',
      severity: 'medium',
      description: 'K18+420 平曲线半径 R=220 m，设计速度 80 km/h 下横净距验算差 0.9 m，内侧植被遮挡。',
      suggestion: '移除内侧乔木或设置凸面镜；建议降速至 60 km/h。',
    },
    {
      title: '交叉口左转冲突',
      category: '交叉口',
      severity: 'critical',
      description:
        'T 型交叉口主路左转与辅路直行冲突，当前信号配时左转相位仅 12 s，仿真中 TTC 最小值 1.4 s。',
      suggestion: '增加左转专用相位并延长至 18 s；或改造为渠化 + 待转区。',
    },
    {
      title: '雨天路面抗滑系数偏低',
      category: '路面',
      severity: 'medium',
      description:
        'AC-13C 沥青路面构造深度 0.58 mm，在积水 1.5 mm、车速 90 km/h 时抗滑系数 SFC≈0.32，低于规范 0.40。',
      suggestion: '建议表面刻槽或换用 SMA-13。',
    },
    {
      title: '夜间弯道照明照度不均',
      category: '照明',
      severity: 'low',
      description: '弯道段照度 18 lux，相邻直段 35 lux，视觉适应梯度偏陡。',
      suggestion: '加密路灯布置或采用渐变式调光。',
    },
  ]
  const pick: typeof templates = []
  const n = 2 + Math.floor(rng() * 3)
  const used = new Set<number>()
  while (pick.length < n) {
    const i = Math.floor(rng() * templates.length)
    if (used.has(i)) continue
    used.add(i)
    pick.push(templates[i])
  }
  // HazardPoint 兼容：补上 id 和默认 location
  return pick.map((h, idx) => ({
    ...h,
    id: uid('hz'),
    location: { chainageStart: `K${10 + idx * 2}+${300 + idx * 20}` },
  }))
}

function composeSummary(total: number, level: string, run?: SimRun) {
  const runLine = run
    ? `本次评价基于工况「${run.scenarioName}」（${run.progress === 100 ? '已完成' : '执行中'}，${run.startedAt ? new Date(run.startedAt).toLocaleString('zh-CN') : ''}）的仿真输出。`
    : '本次评价未关联具体仿真运行，仅基于图纸几何与模型参数进行静态分析。'
  const body =
    total >= 78
      ? '整体安全水平良好，线形指标与仿真指标均满足设计速度要求，建议在风险点处做局部优化后即可进入施工图阶段。'
      : total >= 60
        ? '整体安全水平一般，部分线形与环境因素存在短板，建议按分项指标的风险等级开展针对性整改，整改后重新评价。'
        : '整体安全水平偏低，多项仿真指标暴露风险，建议回到方案阶段对线形、视距、信号配时进行重新论证。'
  return `${runLine}\n\n综合评价得分 ${total}/100，安全等级「${level}」。${body}`
}
