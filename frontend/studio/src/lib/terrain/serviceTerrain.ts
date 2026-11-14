import * as THREE from 'three'
import type { Extent, TerrainMeshData } from '@/types'
import { decodeQuantizedMesh, tileBounds, type QuantizedMeshTile } from './quantizedMesh'
import { extentHeightKm, extentWidthKm, lonLatToLocalMeters } from '@/lib/geo'
import { authHeaders } from '@/lib/api'

/**
 * 从 geoforge-service 拉取真实 DEM：quantized-mesh 瓦片 → 单一 Three.js 网格。
 *
 * 流程：
 *   1. GET {base}layer.json，读取 available（各层级的瓦片范围，TMS）；
 *   2. 选「瓦片数 ≤ maxTiles」的最深层级（不够则取瓦片最少的一层）；
 *   3. 并发下载并解码瓦片；
 *   4. 顶点经纬度 → 以项目中心为原点的局部 ENU 米制坐标；UV 用整块范围的经纬度归一化；
 *   5. 合并为一个网格并由 three 计算法线，返回 extent / 原点高程等元数据。
 *
 * 说明：服务端瓦片可能是任意数量、非规则边界；因此合并后不保证规则 grid，
 * 自阴影（依赖规则高程场）暂不适用于服务地形，见 TerrainScene。
 */

interface LayerRange {
  startX: number
  endX: number
  startY: number
  endY: number
}

interface LayerJson {
  format?: string
  maxzoom?: number
  available?: LayerRange[][]
}

export interface ServiceTerrainOptions {
  /** 瓦片根地址，形如 /api/v1/projects/{id}/tiles/ */
  baseUrl: string
  center: [number, number]
  maxTiles?: number
  onProgress?: (loaded: number, total: number) => void
}

export interface ServiceTerrainResult {
  data: TerrainMeshData
  extent: Extent
  /** 局部 ENU 原点的海拔（米），用于拾取换算 */
  originElevation: number
  level: number
  tileCount: number
  minElevation: number
  maxElevation: number
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: authHeaders() })
  if (!res.ok) throw new Error(`HTTP ${res.status} · ${url}`)
  return (await res.json()) as T
}

async function fetchTile(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url, { headers: authHeaders() })
  if (!res.ok) throw new Error(`HTTP ${res.status} · ${url}`)
  return await res.arrayBuffer()
}

function rangeTileCount(ranges: LayerRange[]): number {
  return ranges.reduce((sum, r) => sum + (r.endX - r.startX + 1) * (r.endY - r.startY + 1), 0)
}

export async function loadServiceTerrain(options: ServiceTerrainOptions): Promise<ServiceTerrainResult> {
  const base = options.baseUrl.endsWith('/') ? options.baseUrl : `${options.baseUrl}/`
  const layer = await fetchJson<LayerJson>(`${base}layer.json`)
  const available = layer.available ?? []
  const levels = available
    .map((ranges, z) => ({ z, ranges: ranges ?? [] }))
    .filter((l) => l.ranges.length > 0)
  if (!levels.length) throw new Error('服务端尚未生成地形瓦片（layer.json 无 available）')

  const maxTiles = Math.max(1, options.maxTiles ?? 48)
  const deepestFirst = [...levels].sort((a, b) => b.z - a.z)
  const chosen =
    deepestFirst.find((l) => rangeTileCount(l.ranges) <= maxTiles) ??
    levels.reduce((best, l) => (rangeTileCount(l.ranges) < rangeTileCount(best.ranges) ? l : best), levels[0])

  const coords: Array<{ x: number; y: number; z: number }> = []
  const seen = new Set<string>()
  for (const range of chosen.ranges) {
    for (let y = range.startY; y <= range.endY; y++) {
      for (let x = range.startX; x <= range.endX; x++) {
        const key = `${chosen.z}/${x}/${y}`
        if (seen.has(key)) continue
        seen.add(key)
        coords.push({ x, y, z: chosen.z })
      }
    }
  }
  if (!coords.length) throw new Error('服务端瓦片范围为空')

  const decoded: Array<{ tile: QuantizedMeshTile; coord: { x: number; y: number; z: number } }> = []
  let loaded = 0
  let cursor = 0
  const concurrency = 4

  async function worker() {
    while (cursor < coords.length) {
      const coord = coords[cursor++]
      const url = `${base}${coord.z}/${coord.x}/${coord.y}.terrain`
      const buffer = await fetchTile(url)
      const tile = decodeQuantizedMesh(buffer, coord)
      decoded.push({ tile, coord })
      loaded++
      options.onProgress?.(loaded, coords.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, coords.length) }, worker))

  // ---- 合并 ----
  let vertexTotal = 0
  let indexTotal = 0
  for (const { tile } of decoded) {
    vertexTotal += tile.u.length
    indexTotal += tile.indices.length
  }

  let west = Infinity
  let east = -Infinity
  let south = Infinity
  let north = -Infinity
  let minElevation = Infinity
  let maxElevation = -Infinity
  for (const { tile, coord } of decoded) {
    const b = tileBounds(coord.x, coord.y, coord.z)
    west = Math.min(west, b.west)
    east = Math.max(east, b.east)
    south = Math.min(south, b.south)
    north = Math.max(north, b.north)
    minElevation = Math.min(minElevation, tile.minHeight)
    maxElevation = Math.max(maxElevation, tile.maxHeight)
  }
  const extent: Extent = { west, south, east, north }
  const originElevation = Math.round((minElevation + maxElevation) / 2)

  const positions = new Float32Array(vertexTotal * 3)
  const uvs = new Float32Array(vertexTotal * 2)
  const elevations = new Float32Array(vertexTotal)
  const indices = new Uint32Array(indexTotal)

  let vertexOffset = 0
  let indexOffset = 0
  for (const { tile, coord } of decoded) {
    const b = tileBounds(coord.x, coord.y, coord.z)
    const count = tile.u.length
    for (let i = 0; i < count; i++) {
      const lon = b.west + (tile.u[i] / 32767) * (b.east - b.west)
      const lat = b.south + (tile.v[i] / 32767) * (b.north - b.south)
      const h = tile.heights[i]
      const enu = lonLatToLocalMeters(lon, lat, h, options.center[0], options.center[1], originElevation)
      const vi = vertexOffset + i
      positions[vi * 3] = enu.east
      positions[vi * 3 + 1] = enu.up
      positions[vi * 3 + 2] = -enu.north
      uvs[vi * 2] = (lon - west) / Math.max(1e-9, east - west)
      uvs[vi * 2 + 1] = (lat - south) / Math.max(1e-9, north - south)
      elevations[vi] = h
    }
    for (let i = 0; i < tile.indices.length; i++) {
      indices[indexOffset + i] = tile.indices[i] + vertexOffset
    }
    vertexOffset += count
    indexOffset += tile.indices.length
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  geometry.computeVertexNormals()
  const normals = new Float32Array(geometry.getAttribute('normal').array as Float32Array)
  geometry.dispose()

  // 不同编码器可能给出相反绕序：若整体法线朝下则翻转法线与索引绕序，保证朝上受光
  let normalY = 0
  for (let i = 1; i < normals.length; i += 3) normalY += normals[i]
  if (normalY < 0) {
    for (let i = 0; i < normals.length; i++) normals[i] = -normals[i]
    for (let i = 0; i < indices.length; i += 3) {
      const tmp = indices[i + 1]
      indices[i + 1] = indices[i + 2]
      indices[i + 2] = tmp
    }
  }

  const widthM = Math.max(1, extentWidthKm(extent) * 1000)
  const heightM = Math.max(1, extentHeightKm(extent) * 1000)

  return {
    data: {
      positions,
      normals,
      uvs,
      indices,
      elevations,
      minElev: minElevation,
      maxElev: maxElevation,
      widthM,
      heightM,
      kind: 'service',
    },
    extent,
    originElevation,
    level: chosen.z,
    tileCount: coords.length,
    minElevation,
    maxElevation,
  }
}
