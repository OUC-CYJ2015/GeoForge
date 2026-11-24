/**
 * GeoForge 服务客户端。
 *
 * 与 geoforge-service（C++ HTTP）的项目 API 对齐：
 *   GET  /api/v1/health                         健康检查
 *   GET  /api/v1/capabilities                   能力与层级范围
 *   POST /api/v1/projects                       {name, region[[lon,lat]], params}
 *   GET  /api/v1/projects/:id                   项目详情（含 terrainUrl / imageryUrl / progress）
 *   GET  /api/v1/projects/:id/events            SSE 进度
 *   PUT  /api/v1/projects/:id/thumbnail         缩略图（text/plain dataURL）
 *
 * 服务默认监听 127.0.0.1:8848，由 vite 的 /api 代理转发；服务可带访问令牌（Bearer）。
 * 服务不可达时由调用方降级为本地演示高程，不阻塞界面。
 */

import type { Extent, TerrainParams } from '@/types'
import { lonLatToTile } from '@/lib/geo'

const TOKEN_KEY = 'geoforge.token'

export function getToken(): string {
  try {
    const url = new URL(window.location.href)
    const fromQuery = url.searchParams.get('token')
    if (fromQuery) {
      localStorage.setItem(TOKEN_KEY, fromQuery)
      url.searchParams.delete('token')
      window.history.replaceState(null, '', url.toString())
      return fromQuery
    }
    return localStorage.getItem(TOKEN_KEY) || ''
  } catch {
    return ''
  }
}

let token = getToken()

export function setToken(v: string) {
  token = v
  try {
    localStorage.setItem(TOKEN_KEY, v)
  } catch {
    /* ignore */
  }
}

/** 瓦片、产物等非 JSON 请求复用同一套鉴权头 */
export function authHeaders(): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {}
}

function headers(extra: Record<string, string> = {}) {
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  }
}

async function request<T>(path: string, init: RequestInit = {}, timeoutMs = 6000): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(path, { ...init, headers: headers(init.headers as Record<string, string>), signal: controller.signal })
    const text = await res.text()
    let data: any = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = null
    }
    if (!res.ok || (data && data.ok === false)) {
      const err = new Error(data?.error?.message || `HTTP ${res.status}`)
      ;(err as any).status = res.status
      ;(err as any).code = data?.error?.code
      throw err
    }
    return data as T
  } finally {
    clearTimeout(timer)
  }
}

export interface ServiceHealth {
  ok: boolean
  version?: string
}

export async function probeService(): Promise<boolean> {
  try {
    const data = await request<{ ok?: boolean }>('/api/v1/health', {}, 2500)
    return !!data?.ok
  } catch {
    return false
  }
}

export async function getCapabilities(): Promise<any | null> {
  try {
    const data = await request<any>('/api/v1/capabilities', {}, 4000)
    return data?.capabilities ?? null
  } catch {
    return null
  }
}

/** 范围矩形 → 服务端 region 多边形（[lon, lat] 闭环，逆时针） */
export function extentToRegion(ext: Extent): [number, number][] {
  return [
    [ext.west, ext.south],
    [ext.east, ext.south],
    [ext.east, ext.north],
    [ext.west, ext.north],
    [ext.west, ext.south],
  ]
}

export interface ServiceProject {
  id: string
  name?: string
  status?: string
  phase?: string
  progress?: number
  message?: string
  areaSqKm?: number
  tiles?: { terrain?: number; imagery?: number }
  terrainUrl?: string
  imageryUrl?: string
  terrainMeshUrl?: string
  thumbnailUrl?: string
  error?: string
}

export async function createServiceProject(input: {
  name: string
  extent: Extent
  params: TerrainParams
}): Promise<ServiceProject> {
  const body = {
    name: input.name,
    region: extentToRegion(input.extent),
    params: {
      demLevel: input.params.demLevel,
      includeImagery: input.params.includeImagery,
      imageLevel: input.params.imageLevel,
      mapSource: input.params.mapSource,
      threads: input.params.threads,
      mesh: input.params.mesh,
    },
  }
  const data = await request<{ project: ServiceProject }>('/api/v1/projects', {
    method: 'POST',
    body: JSON.stringify(body),
  })
  return data.project
}

export async function fetchServiceProject(id: string): Promise<ServiceProject> {
  const data = await request<{ project: ServiceProject }>(`/api/v1/projects/${id}`)
  return data.project
}

export async function cancelServiceProject(id: string): Promise<void> {
  await request(`/api/v1/projects/${id}/cancel`, { method: 'POST' })
}

export async function saveServiceThumbnail(id: string, dataUrl: string): Promise<void> {
  const res = await fetch(`/api/v1/projects/${id}/thumbnail`, {
    method: 'PUT',
    headers: headers({ 'Content-Type': 'text/plain' }),
    body: dataUrl,
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
}

export function artifactUrl(path: string | undefined | null): string | null {
  if (!path) return null
  if (!token) return path
  return `${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`
}

/** 估算某层级覆盖范围的瓦片数量（用于演示任务进度与信息展示） */
export function countTiles(ext: Extent, level: number): number {
  const a = lonLatToTile(ext.west, ext.north, level)
  const b = lonLatToTile(ext.east, ext.south, level)
  return (Math.abs(b.x - a.x) + 1) * (Math.abs(b.y - a.y) + 1)
}
