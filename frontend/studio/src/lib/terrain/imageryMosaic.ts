import * as THREE from 'three'
import type { Extent } from '@/types'
import { clamp, lonLatToTile } from '@/lib/geo'

/**
 * 卫星影像镶嵌（浏览器端）。
 *
 * 按项目范围抓取 XYZ 影像瓦片，拼进一张等经纬度画布，作为地形贴图。
 * UV 与地形完全一致：u = 经度归一化，v = 纬度归一化（贴图 flipY 后北在上）。
 *
 * 数据源与项目设置页底图一致（ArcGIS World Imagery，免密钥；失败回退 OSM）。
 * 这条链路是「服务端影像下载」的本地替身：服务在线时改用 /artifacts/imagery.jpg。
 */

const TILE = 256
const MAX_TILES = 64

function esri(z: number, x: number, y: number) {
  return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`
}
function osm(z: number, x: number, y: number) {
  return `https://tile.openstreetmap.org/${z}/${x}/${y}.png`
}

export interface MosaicOptions {
  extent: Extent
  /** 输出贴图边长（像素，2 的幂更佳） */
  size?: number
  /** 最大瓦片层级 */
  maxZoom?: number
  satelliteOnly?: boolean
  signal?: AbortSignal
  onProgress?: (loaded: number, total: number) => void
}

/** Web 墨卡托世界像素（与瓦片一致） */
function worldX(lon: number, z: number) {
  return ((lon + 180) / 360) * TILE * 2 ** z
}
function worldY(lat: number, z: number) {
  const r = clamp(lat, -85.05, 85.05) * (Math.PI / 180)
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * TILE * 2 ** z
}

function loadImage(url: string, crossOrigin: boolean, signal?: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return }
    const img = new Image()
    if (crossOrigin) img.crossOrigin = 'anonymous'
    const finish = () => {
      signal?.removeEventListener('abort', abort)
      img.onload = img.onerror = null
    }
    const abort = () => { finish(); img.removeAttribute('src'); reject(signal?.reason) }
    img.onload = () => { finish(); resolve(img) }
    img.onerror = () => { finish(); reject(new Error(`tile load failed: ${url}`)) }
    signal?.addEventListener('abort', abort, { once: true })
    img.src = url
  })
}

async function loadTileWithFallback(z: number, x: number, y: number) {
  try {
    return await loadImage(esri(z, x, y), true)
  } catch {
    return await loadImage(osm(z, x, y), true)
  }
}

/** 选出「覆盖范围所需瓦片数不超过上限」的最大层级 */
export function pickMosaicZoom(ext: Extent, maxZoom = 15): number {
  for (let z = maxZoom; z >= 1; z--) {
    const a = lonLatToTile(ext.west, ext.north, z)
    const b = lonLatToTile(ext.east, ext.south, z)
    const count = (Math.abs(b.x - a.x) + 1) * (Math.abs(b.y - a.y) + 1)
    if (count <= MAX_TILES) return z
  }
  return 2
}

export async function buildImageryMosaic(options: MosaicOptions): Promise<THREE.CanvasTexture | null> {
  const maxZoom = pickMosaicZoom(options.extent, options.maxZoom ?? 15)
  for (let zoom = maxZoom; zoom >= (options.satelliteOnly ? Math.min(15, maxZoom) : maxZoom); zoom--) {
    if (options.signal?.aborted) return null
    const texture = await mosaicAtZoom(options, zoom)
    if (texture) return texture
  }
  return null
}

async function mosaicAtZoom(options: MosaicOptions, z: number): Promise<THREE.CanvasTexture | null> {
  const { extent, satelliteOnly, signal } = options

  const px0 = worldX(extent.west, z)
  const px1 = worldX(extent.east, z)
  const py0 = worldY(extent.north, z)
  const py1 = worldY(extent.south, z)
  const spanX = Math.max(1e-6, px1 - px0)
  const spanY = Math.max(1e-6, py1 - py0)
  const size = options.size ?? 2048
  const scale = Math.min(1, size / Math.max(spanX, spanY))
  const width = satelliteOnly ? Math.max(1, Math.ceil(spanX * scale)) : size
  const height = satelliteOnly ? Math.max(1, Math.ceil(spanY * scale)) : size

  const t0 = lonLatToTile(extent.west, extent.north, z)
  const t1 = lonLatToTile(extent.east, extent.south, z)
  const max = 2 ** z

  const jobs: Array<{ x: number; y: number; sx: number; sy: number; sw: number; sh: number }> = []
  for (let ty = t0.y; ty <= t1.y; ty++) {
    if (ty < 0 || ty >= max) continue
    for (let tx = t0.x; tx <= t1.x; tx++) {
      if (tx < 0 || tx >= max) continue
      // 瓦片在「范围像素坐标系」中的位置，再换算到画布像素
      const sx = ((tx * TILE - px0) / spanX) * width
      const sy = ((ty * TILE - py0) / spanY) * height
      const sw = (TILE / spanX) * width
      const sh = (TILE / spanY) * height
      jobs.push({ x: tx, y: ty, sx, sy, sw, sh })
    }
  }
  if (!jobs.length) return null

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = '#0b1017'
  ctx.fillRect(0, 0, width, height)

  let loaded = 0
  let failed = 0
  const total = jobs.length

  // 简单并发控制
  const concurrency = 6
  let cursor = 0
  async function worker() {
    while (cursor < jobs.length && !signal?.aborted && !(satelliteOnly && failed)) {
      const job = jobs[cursor++]
      try {
        const img = satelliteOnly
          ? await loadImage(`${esri(z, job.x, job.y)}?blankTile=false`, true, AbortSignal.any([AbortSignal.timeout(7000), ...(signal ? [signal] : [])]))
          : await loadTileWithFallback(z, job.x, job.y)
        // 轻微提亮/去饱和，贴近地图制图的观感
        ctx!.globalAlpha = 1
        ctx!.drawImage(img, job.sx, job.sy, job.sw + 0.6, job.sh + 0.6)
        loaded++
      } catch {
        failed++
      }
      options.onProgress?.(loaded + failed, total)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker))

  if (signal?.aborted || (satelliteOnly ? failed > 0 : failed > total * 0.6)) return null

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping
  texture.needsUpdate = true
  texture.userData.zoom = z
  return texture
}
