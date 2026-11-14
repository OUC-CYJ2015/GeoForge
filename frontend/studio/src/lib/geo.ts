import type { Extent } from '@/types'

export const DEG = Math.PI / 180
export const R_EARTH = 6371008.8

export function clamp(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v
}

export function wrapLon(lon: number) {
  return ((((lon + 180) % 360) + 360) % 360) - 180
}

/** 球面（WGS84 平均半径）经纬度矩形面积，km² */
export function extentAreaSqKm(ext: Extent): number {
  const phi1 = clamp(ext.south, -89.9, 89.9) * DEG
  const phi2 = clamp(ext.north, -89.9, 89.9) * DEG
  let dLon = ext.east - ext.west
  if (dLon < 0) dLon += 360
  const area = R_EARTH * R_EARTH * dLon * DEG * Math.abs(Math.sin(phi2) - Math.sin(phi1))
  return area / 1e6
}

/** 以中心点与尺寸（km）生成经纬度范围 */
export function extentFromCenterSize(center: [number, number], widthKm: number, heightKm: number): Extent {
  const [lon, lat] = center
  const dLat = heightKm * 1000 / 2 / 110574
  const cosLat = Math.max(0.05, Math.cos(lat * DEG))
  const dLon = widthKm * 1000 / 2 / (111320 * cosLat)
  return {
    west: wrapLon(lon - dLon),
    east: wrapLon(lon + dLon),
    south: clamp(lat - dLat, -85, 85),
    north: clamp(lat + dLat, -85, 85),
  }
}

export function extentCenter(ext: Extent): [number, number] {
  const [w, e] = [ext.west, ext.east]
  const cross = e < w
  const lon = cross ? wrapLon((w + (e + 360)) / 2) : (w + e) / 2
  return [lon, (ext.south + ext.north) / 2]
}

export function extentWidthKm(ext: Extent): number {
  const lat = (ext.south + ext.north) / 2
  const dLon = ext.east >= ext.west ? ext.east - ext.west : ext.east + 360 - ext.west
  return (dLon * DEG * R_EARTH * Math.cos(lat * DEG)) / 1000
}

export function extentHeightKm(ext: Extent): number {
  return ((ext.north - ext.south) * DEG * R_EARTH) / 1000
}

/** 规范化：保证 west < east、south < north 且不越界 */
export function normalizeExtent(ext: Extent): Extent {
  let { west, south, east, north } = ext
  south = clamp(Math.min(south, north), -85, 85)
  north = clamp(Math.max(ext.south, ext.north), -85, 85)
  west = wrapLon(west)
  east = wrapLon(east)
  if (east <= west) east = west + 0.0001
  return { west, south, east, north }
}

export function extentContains(ext: Extent, lon: number, lat: number): boolean {
  if (lat < ext.south || lat > ext.north) return false
  if (ext.east >= ext.west) return lon >= ext.west && lon <= ext.east
  return lon >= ext.west || lon <= ext.east
}

/** WGS84 椭球 */
const WGS84 = { a: 6378137, f: 1 / 298.257223563 }

export function geodeticToEcef(lonDeg: number, latDeg: number, h = 0) {
  const { a, f } = WGS84
  const e2 = 2 * f - f * f
  const lon = lonDeg * DEG
  const lat = latDeg * DEG
  const sinLat = Math.sin(lat)
  const cosLat = Math.cos(lat)
  const N = a / Math.sqrt(1 - e2 * sinLat * sinLat)
  return {
    x: (N + h) * cosLat * Math.cos(lon),
    y: (N + h) * cosLat * Math.sin(lon),
    z: (N * (1 - e2) + h) * sinLat,
  }
}

/** 局部 ENU（东、北、天）相对原点的米制偏移 */
export function lonLatToLocalMeters(lonDeg: number, latDeg: number, h: number, originLon: number, originLat: number, originH = 0) {
  const p = geodeticToEcef(lonDeg, latDeg, h)
  const o = geodeticToEcef(originLon, originLat, originH)
  const lon = originLon * DEG
  const lat = originLat * DEG
  const dx = p.x - o.x
  const dy = p.y - o.y
  const dz = p.z - o.z
  const east = -Math.sin(lon) * dx + Math.cos(lon) * dy
  const north = -Math.sin(lat) * Math.cos(lon) * dx - Math.sin(lat) * Math.sin(lon) * dy + Math.cos(lat) * dz
  const up = Math.cos(lat) * Math.cos(lon) * dx + Math.cos(lat) * Math.sin(lon) * dy + Math.sin(lat) * dz
  return { east, north, up }
}

/** 局部米制偏移 → 经纬度（ENU 逆变换，忽略高程耦合） */
export function localMetersToLonLat(east: number, north: number, originLon: number, originLat: number) {
  const lat = originLat + north / 110574
  const lon = originLon + east / (111320 * Math.max(0.05, Math.cos(originLat * DEG)))
  return { lon, lat }
}

/* ---------------- 瓦片（XYZ / slippy） ---------------- */

export function lonLatToTile(lon: number, lat: number, z: number) {
  const n = 2 ** z
  const x = Math.floor(((lon + 180) / 360) * n)
  const latRad = clamp(lat, -85.05112878, 85.05112878) * DEG
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n)
  return { x: clamp(x, 0, n - 1), y: clamp(y, 0, n - 1), z }
}

export function tileToLonLat(x: number, y: number, z: number) {
  const n = 2 ** z
  const lon = (x / n) * 360 - 180
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n)))
  return { lon, lat: latRad / DEG }
}

/** 适合范围的瓦片层级（保证至少 n×n 覆盖） */
export function pickTileZoom(ext: Extent, targetTiles = 3): number {
  for (let z = 12; z >= 1; z--) {
    const a = lonLatToTile(ext.west, ext.north, z)
    const b = lonLatToTile(ext.east, ext.south, z)
    const count = Math.abs(b.x - a.x) + Math.abs(b.y - a.y)
    if (count <= targetTiles) return z
  }
  return 2
}

/* ---------------- 格式化 ---------------- */

export function fmtNumber(v: number, digits = 0) {
  return v.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

export function fmtArea(sqKm: number) {
  if (sqKm < 1) return `${fmtNumber(sqKm * 100, 1)} 公顷`
  return `${fmtNumber(sqKm, sqKm < 10 ? 2 : 1)} km²`
}

export function fmtLength(km: number) {
  return km < 1 ? `${fmtNumber(km * 1000, 0)} m` : `${fmtNumber(km, km < 10 ? 2 : 1)} km`
}

export function fmtDms(value: number, isLat: boolean) {
  const suffix = isLat ? (value >= 0 ? 'N' : 'S') : value >= 0 ? 'E' : 'W'
  const abs = Math.abs(value)
  const d = Math.floor(abs)
  const mFloat = (abs - d) * 60
  const m = Math.floor(mFloat)
  const s = Math.round((mFloat - m) * 60)
  return `${d}°${String(m).padStart(2, '0')}′${String(s).padStart(2, '0')}″${suffix}`
}

export function fmtCoord(lon: number, lat: number) {
  return `${lon.toFixed(5)}°, ${lat.toFixed(5)}°`
}

export function fmtDate(ts: number) {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function fmtRelative(ts: number) {
  const diff = Date.now() - ts
  const min = Math.round(diff / 60000)
  if (min < 1) return '刚刚'
  if (min < 60) return `${min} 分钟前`
  const h = Math.round(min / 60)
  if (h < 24) return `${h} 小时前`
  const d = Math.round(h / 24)
  if (d < 30) return `${d} 天前`
  return fmtDate(ts)
}

export function uid(prefix = 'p') {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
}

/** 确定性伪随机（mulberry32） */
export function mulberry32(seed: number) {
  let a = seed >>> 0
  return function () {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
