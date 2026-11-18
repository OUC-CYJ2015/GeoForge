import { defineStore } from 'pinia'
import type {
  Project,
  TerrainParams,
  Extent,
  Drawing,
  RoadModel,
  SimScenario,
  SimRun,
  SafetyReport,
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

function seedProjects(): Project[] {
  const now = Date.now()
  return [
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
    sorted: (state) => [...state.projects].sort((a, b) => b.updatedAt - a.updatedAt),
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
      const list = state.projects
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
      this.projects = loadLS<Project>(STORE_KEY) ?? seedProjects()
      this.drawings = loadLS<Drawing>(DRAWINGS_KEY) ?? seedDrawings(this.projects)
      this.models = loadLS<RoadModel>(MODELS_KEY) ?? seedModels(this.projects)
      this.scenarios = loadLS<SimScenario>(SCENARIOS_KEY) ?? seedScenarios(this.projects)
      this.runs = loadLS<SimRun>(RUNS_KEY) ?? []
      this.reports = loadLS<SafetyReport>(REPORTS_KEY) ?? []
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
      subtitle?: string
      center: [number, number]
      widthKm: number
      heightKm: number
      crs: string
      zone: number | null
      params?: Partial<TerrainParams>
      baseElevation?: number
      relief?: number
      tags?: string[]
    }): Project {
      const extent = extentFromCenterSize(input.center, input.widthKm, input.heightKm)
      const params: TerrainParams = { ...DEFAULT_PARAMS, ...input.params }
      const rng = mulberry32(Date.now() % 100000)
      const serial = String(62 + this.projects.length).padStart(3, '0')
      const project: Project = {
        id: uid('gf'),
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
    startRun(input: { scenarioId: string; modelId?: string }): SimRun {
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
      this.driveRun(run.id, scenario.durationSec)
      return run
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
      }
      this.reports.push(report)
      this.persist()
      return report
    },

    removeReport(id: string) {
      this.reports = this.reports.filter((r) => r.id !== id)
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
