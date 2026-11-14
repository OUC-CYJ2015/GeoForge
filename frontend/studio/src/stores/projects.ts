import { defineStore } from 'pinia'
import type { Project, TerrainParams, Extent } from '@/types'
import {
  extentAreaSqKm,
  extentCenter,
  extentFromCenterSize,
  fmtNumber,
  mulberry32,
  uid,
} from '@/lib/geo'
import { countTiles, createServiceProject, fetchServiceProject, probeService } from '@/lib/api'

const STORE_KEY = 'geoforge.studio.projects.v2'
const DEFAULT_PARAMS: TerrainParams = {
  demLevel: 12,
  imageLevel: 16,
  includeImagery: true,
  threads: 4,
  mesh: { maxErrorMeters: 0, minAngleDeg: 15, maxEdgeMeters: 30, quantizeBits: 15 },
}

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
    makeProject({
      id: 'gf-qilian',
      code: 'GF-2026-041',
      name: '祁连山北麓 · 黑河源区',
      subtitle: '高山峡谷 · 高差 1 800 m · 高程与影像双源',
      center: [100.352, 38.421],
      widthKm: 18,
      heightKm: 13,
      crs: 'cgcs2000_gk',
      zone: 33,
      baseElevation: 3180,
      relief: 1180,
      tags: ['山地', '高差大'],
      createdAt: now - 1000 * 60 * 60 * 7,
    }),
    makeProject({
      id: 'gf-erhai',
      code: 'GF-2026-038',
      name: '洱海西岸 · 苍山缓坡',
      subtitle: '湖岸阶地 · 平均坡度 11°',
      center: [100.121, 25.812],
      widthKm: 14,
      heightKm: 11,
      crs: 'cgcs2000_gk',
      zone: 34,
      baseElevation: 1990,
      relief: 640,
      tags: ['湖岸', '缓坡'],
      createdAt: now - 1000 * 60 * 60 * 30,
    }),
    makeProject({
      id: 'gf-alashan',
      code: 'GF-2026-052',
      name: '阿拉善沙丘试验场',
      subtitle: '沙丘链 · 起伏 90 m',
      center: [105.062, 38.834],
      widthKm: 24,
      heightKm: 16,
      crs: 'wgs84_utm',
      zone: 48,
      baseElevation: 1320,
      relief: 120,
      tags: ['沙地', '低起伏'],
      createdAt: now - 1000 * 60 * 60 * 52,
    }),
    makeProject({
      id: 'gf-wuyi',
      code: 'GF-2026-057',
      name: '武夷山北段 · 桐木关',
      subtitle: '中低山 · 影像层级 17',
      center: [117.721, 27.784],
      widthKm: 12,
      heightKm: 9,
      crs: 'cgcs2000',
      zone: null,
      baseElevation: 860,
      relief: 720,
      tags: ['中山', '林地'],
      createdAt: now - 1000 * 60 * 60 * 76,
      status: 'downloading',
      progress: 63,
    }),
    makeProject({
      id: 'gf-dunhuang',
      code: 'GF-2026-061',
      name: '敦煌雅丹 · 风蚀台地',
      subtitle: '戈壁台地 · 影像待下载',
      center: [93.512, 40.487],
      widthKm: 16,
      heightKm: 12,
      crs: 'cgcs2000_gk',
      zone: 31,
      baseElevation: 1060,
      relief: 210,
      tags: ['戈壁', '示范'],
      createdAt: now - 1000 * 60 * 60 * 96,
      status: 'draft',
      progress: 0,
    }),
  ]
}

function loadFromStorage(): Project[] | null {
  try {
    const raw = localStorage.getItem(STORE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed) || parsed.length === 0) return null
    return parsed as Project[]
  } catch {
    return null
  }
}

let demoTimers = new Map<string, number>()

export const useProjectsStore = defineStore('projects', {
  state: () => ({
    projects: [] as Project[],
    loaded: false,
    serviceOnline: false,
    serviceChecked: false,
    /** 演示数据源时任务在本地推进；服务在线时走 SSE 轮询 */
    activeJobs: {} as Record<string, boolean>,
  }),

  getters: {
    byId: (state) => (id: string) => state.projects.find((p) => p.id === id) ?? null,
    sorted: (state) => [...state.projects].sort((a, b) => b.updatedAt - a.updatedAt),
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
  },

  actions: {
    init() {
      if (this.loaded) return
      const stored = loadFromStorage()
      this.projects = stored ?? seedProjects()
      this.loaded = true
      this.persist()
      // 恢复进行中的任务
      for (const p of this.projects) {
        if (p.status === 'downloading') this.advanceJob(p.id)
      }
      this.refreshService()
    },

    async refreshService() {
      this.serviceOnline = await probeService()
      this.serviceChecked = true
    },

    persist() {
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify(this.projects))
      } catch {
        /* 配额不足时忽略 */
      }
    },

    touch(id: string) {
      const p = this.byId(id)
      if (p) p.updatedAt = Date.now()
      this.persist()
    },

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

    /** 本地演示管线：按阶段推进，任务可复现、可取消 */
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
  },
})
