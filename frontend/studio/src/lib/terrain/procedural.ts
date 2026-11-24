import * as THREE from 'three'
import type { Extent, TerrainMeshData } from '@/types'
import { extentWidthKm, extentHeightKm } from '@/lib/geo'
import type { ProjectGrid } from '@/lib/projectGrid'

/**
 * 本地演示高程：确定性程序化地形。
 *
 * 用途：在没有 geoforge-service（或尚未下载真实 DEM）时，让三维场景仍然具备
 * 真实经纬度配准、真实高程量级与可复现的地貌形态。
 * 数据性质：程序生成，不代表真实地形，界面必须标注「演示高程」。真实高程
 * 需接入服务端 quantized-mesh 瓦片（见 README 的「后续接入」）。
 */

function hash2(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 362437)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295
}

function smooth(t: number) {
  return t * t * (3 - 2 * t)
}

function valueNoise(x: number, y: number, seed: number): number {
  const xi = Math.floor(x)
  const yi = Math.floor(y)
  const u = smooth(x - xi)
  const v = smooth(y - yi)
  const a = hash2(xi, yi, seed)
  const b = hash2(xi + 1, yi, seed)
  const c = hash2(xi, yi + 1, seed)
  const d = hash2(xi + 1, yi + 1, seed)
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v
}

function fbm(x: number, y: number, seed: number, octaves = 5, lacunarity = 2.05, gain = 0.5) {
  let amp = 1
  let freq = 1
  let sum = 0
  let norm = 0
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise(x * freq, y * freq, seed + i * 131)
    norm += amp
    amp *= gain
    freq *= lacunarity
  }
  return sum / norm
}

function ridged(x: number, y: number, seed: number, octaves = 4) {
  let amp = 1
  let freq = 1
  let sum = 0
  let norm = 0
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(valueNoise(x * freq, y * freq, seed + i * 197) * 2 - 1)
    sum += amp * n * n
    norm += amp
    amp *= 0.5
    freq *= 2.1
  }
  return sum / norm
}

export interface DemoTerrainOptions {
  extent: Extent
  seed: number
  baseElevation: number
  relief: number
  /** 每边顶点数（建议 128–384） */
  grid?: number
}

export function buildDemoTerrain(options: DemoTerrainOptions, projection: ProjectGrid): TerrainMeshData {
  const { extent, seed, baseElevation, relief } = options
  const grid = Math.max(32, Math.min(512, options.grid ?? 256))
  const widthM = Math.max(200, extentWidthKm(extent) * 1000)
  const heightM = Math.max(200, extentHeightKm(extent) * 1000)

  const count = grid * grid
  const positions = new Float32Array(count * 3)
  const uvs = new Float32Array(count * 2)
  const elevations = new Float32Array(count)

  let minElev = Infinity
  let maxElev = -Infinity

  for (let j = 0; j < grid; j++) {
    const tz = j / (grid - 1)
    const lat = extent.north - tz * (extent.north - extent.south)
    for (let i = 0; i < grid; i++) {
      const tx = i / (grid - 1)
      const lon = extent.west + tx * (extent.east - extent.west)
      const { x, z } = projection.toLocal(lon, lat)
      const idx = j * grid + i

      // 大地形：低频起伏 + 山脊
      const nx = tx * 3.4
      const ny = tz * 3.4
      const base = fbm(nx, ny, seed, 5)
      const ridge = ridged(nx * 1.35 + 11.2, ny * 1.35 + 4.7, seed + 911, 4)
      let h = base * 0.55 + ridge * 0.45
      // 高程向北抬高（山麓 → 山脊）
      h += (0.5 - tz) * 0.22
      // 河道下切（曲流）
      const riverX = 0.5 + Math.sin(tz * 5.2 + 0.6) * 0.11
      const d = Math.abs(tx - riverX)
      h -= Math.exp(-(d * d) / 0.0022) * 0.16
      // 细节
      h += (fbm(nx * 7.5, ny * 7.5, seed + 33, 3) - 0.5) * 0.045

      const elev = baseElevation + (h - 0.5) * relief
      const y = elev - baseElevation

      positions[idx * 3] = x
      positions[idx * 3 + 1] = y
      positions[idx * 3 + 2] = z
      uvs[idx * 2] = (lon - extent.west) / (extent.east - extent.west)
      uvs[idx * 2 + 1] = (lat - extent.south) / (extent.north - extent.south)
      elevations[idx] = elev
      if (elev < minElev) minElev = elev
      if (elev > maxElev) maxElev = elev
    }
  }

  const indices = new Uint32Array((grid - 1) * (grid - 1) * 6)
  let k = 0
  for (let j = 0; j < grid - 1; j++) {
    for (let i = 0; i < grid - 1; i++) {
      const a = j * grid + i
      const b = a + 1
      const c = a + grid
      const d = c + 1
      indices[k++] = a
      indices[k++] = c
      indices[k++] = b
      indices[k++] = b
      indices[k++] = c
      indices[k++] = d
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  geometry.computeVertexNormals()
  const normals = new Float32Array(geometry.getAttribute('normal').array as Float32Array)
  geometry.dispose()

  return {
    positions,
    normals,
    uvs,
    indices,
    elevations,
    minElev,
    maxElev,
    widthM,
    heightM,
    kind: 'demo',
  }
}
