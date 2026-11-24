/**
 * 坐标系注册表与投影换算。
 *
 * 说明（重要）：
 * - 地理坐标 CRS（WGS84 / CGCS2000）为存储基准，项目范围与瓦片下载统一使用 WGS84 经纬度。
 * - 投影坐标 CRS 用于出图、工程量与施工放样；UTM / 高斯-克吕格 由本文件解析换算。
 * - 北京54 / 西安80 属不同椭球与大地基准，需项目级七参数才能严谨换算。
 *   此处仅按同椭球 GK 球面近似换算（界面上标注「需七参数」），成果不得直接用于施工。
 */

const DEG = Math.PI / 180

interface Ellipsoid {
  a: number
  f: number
}

const ELLIPSOID: Record<string, Ellipsoid> = {
  WGS84: { a: 6378137, f: 1 / 298.257223563 },
  CGCS2000: { a: 6378137, f: 1 / 298.257222101 },
  KRASOVSKY: { a: 6378245, f: 1 / 298.3 },
  IAG75: { a: 6378140, f: 1 / 298.257 },
}

export type CrsKind = 'geographic' | 'projected'

export interface CrsOption {
  id: string
  name: string
  short: string
  kind: CrsKind
  epsg?: string
  /** 需要用户提供分带号 */
  needsZone?: boolean
  /** 换算所需的椭球 */
  ellipsoid: keyof typeof ELLIPSOID | string
  /** 投影参数（k0 / 假东 / 假北），地理坐标留空 */
  projection?: { k0: number; falseEasting: number; falseNorthing: number; zoneWidth: number }
  note?: string
  /** 需要七参数等外部资料，界面必须提示 */
  requiresHelmert?: boolean
}

export const CRS_LIST: CrsOption[] = [
  {
    id: 'wgs84',
    name: 'WGS84 地理坐标',
    short: 'WGS84',
    kind: 'geographic',
    epsg: 'EPSG:4326',
    ellipsoid: 'WGS84',
    note: 'GPS / 影像瓦片基准，全球通用',
  },
  {
    id: 'cgcs2000',
    name: 'CGCS2000 地理坐标',
    short: 'CGCS2000',
    kind: 'geographic',
    epsg: 'EPSG:4490',
    ellipsoid: 'CGCS2000',
    note: '国家大地坐标系 2000，国内项目常用',
  },
  {
    id: 'cgcs2000_gk',
    name: 'CGCS2000 3° 高斯-克吕格',
    short: 'CGCS2000 GK',
    kind: 'projected',
    epsg: 'EPSG:4513-4533',
    needsZone: true,
    ellipsoid: 'CGCS2000',
    projection: { k0: 1, falseEasting: 500000, falseNorthing: 0, zoneWidth: 3 },
    note: '中央子午线 = 带号 × 3°，单位米',
  },
  {
    id: 'wgs84_utm',
    name: 'WGS84 UTM',
    short: 'UTM',
    kind: 'projected',
    epsg: 'EPSG:326xx / 327xx',
    needsZone: true,
    ellipsoid: 'WGS84',
    projection: { k0: 0.9996, falseEasting: 500000, falseNorthing: 0, zoneWidth: 6 },
    note: '6° 分带，k₀ = 0.9996',
  },
  {
    id: 'beijing54_gk',
    name: '北京 54 3° 高斯-克吕格',
    short: 'BJ54 GK',
    kind: 'projected',
    needsZone: true,
    ellipsoid: 'KRASOVSKY',
    projection: { k0: 1, falseEasting: 500000, falseNorthing: 0, zoneWidth: 3 },
    note: '克拉索夫斯基椭球，需七参数',
    requiresHelmert: true,
  },
  {
    id: 'xian80_gk',
    name: '西安 80 3° 高斯-克吕格',
    short: 'XA80 GK',
    kind: 'projected',
    needsZone: true,
    ellipsoid: 'IAG75',
    projection: { k0: 1, falseEasting: 500000, falseNorthing: 0, zoneWidth: 3 },
    note: 'IAG75 椭球，需七参数',
    requiresHelmert: true,
  },
]

export function crsById(id: string): CrsOption {
  return CRS_LIST.find((c) => c.id === id) ?? CRS_LIST[0]
}

/** 由经度推算分带号 */
export function zoneForLon(lon: number, crs: CrsOption): number {
  if (crs.id === 'wgs84_utm') return Math.floor((lon + 180) / 6) + 1
  return Math.round(lon / 3)
}

/** 分带中央子午线（度） */
export function centralMeridian(crs: CrsOption, zone: number): number {
  if (!crs.projection) return 0
  if (crs.id === 'wgs84_utm') return zone * 6 - 183
  return zone * crs.projection.zoneWidth
}

interface MercatorResult {
  x: number
  y: number
}

function meridionalArc(lat: number, e: Ellipsoid, e2: number): number {
  const { a } = e
  const e4 = e2 * e2
  const e6 = e4 * e2
  return (
    a *
    ((1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * lat -
      ((3 * e2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * lat) +
      ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * lat) -
      ((35 * e6) / 3072) * Math.sin(6 * lat))
  )
}

/** 横轴墨卡托正算（经纬度 → 投影米） */
export function projectToMeters(lon: number, lat: number, crs: CrsOption, zone: number): MercatorResult {
  if (!crs.projection) return { x: lon, y: lat }
  const e = ELLIPSOID[crs.ellipsoid] ?? ELLIPSOID.WGS84
  const { a, f } = e
  const e2 = 2 * f - f * f
  const ep2 = e2 / (1 - e2)
  const { k0, falseEasting, falseNorthing } = crs.projection
  const lon0 = centralMeridian(crs, zone)

  const phi = lat * DEG
  const lam = (lon - lon0) * DEG
  const sinPhi = Math.sin(phi)
  const cosPhi = Math.cos(phi)
  const tanPhi = Math.tan(phi)
  const N = a / Math.sqrt(1 - e2 * sinPhi * sinPhi)
  const T = tanPhi * tanPhi
  const C = ep2 * cosPhi * cosPhi
  const A = lam * cosPhi
  const M = meridionalArc(phi, e, e2)

  const x =
    k0 *
      N *
      (A +
        ((1 - T + C) * A ** 3) / 6 +
        ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5) / 120) +
    falseEasting
  const y =
    k0 *
      (M +
        N *
          tanPhi *
          (A ** 2 / 2 +
            ((5 - T + 9 * C + 4 * C * C) * A ** 4) / 24 +
            ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6) / 720)) +
    (falseNorthing || 0)
  return { x, y }
}

/** 横轴墨卡托反算（投影米 → 经纬度） */
export function unprojectFromMeters(x: number, y: number, crs: CrsOption, zone: number) {
  if (!crs.projection) return { lon: x, lat: y }
  const e = ELLIPSOID[crs.ellipsoid] ?? ELLIPSOID.WGS84
  const { a, f } = e
  const e2 = 2 * f - f * f
  const ep2 = e2 / (1 - e2)
  const { k0, falseEasting, falseNorthing } = crs.projection
  const lon0 = centralMeridian(crs, zone)
  const e4 = e2 * e2
  const e6 = e4 * e2

  const M = (y - (falseNorthing || 0)) / k0
  const mu = M / (a * (1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256))
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2))
  const phi1 =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 ** 2) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu)

  const sinPhi1 = Math.sin(phi1)
  const cosPhi1 = Math.cos(phi1)
  const tanPhi1 = Math.tan(phi1)
  const N1 = a / Math.sqrt(1 - e2 * sinPhi1 * sinPhi1)
  const T1 = tanPhi1 * tanPhi1
  const C1 = ep2 * cosPhi1 * cosPhi1
  const R1 = (a * (1 - e2)) / Math.pow(1 - e2 * sinPhi1 * sinPhi1, 1.5)
  const D = (x - falseEasting) / (N1 * k0)

  const lat =
    phi1 -
    ((N1 * tanPhi1) / R1) *
      (D ** 2 / 2 -
        ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * D ** 4) / 24 +
        ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * D ** 6) / 720)
  const deltaLon =
    (D -
      ((1 + 2 * T1 + C1) * D ** 3) / 6 +
      ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * D ** 5) / 120) /
      cosPhi1
  return { lon: lon0 + deltaLon / DEG, lat: lat / DEG }
}

export function formatProjected(
  lon: number,
  lat: number,
  crs: CrsOption,
  zone: number,
  digits = 2,
): string {
  const p = projectToMeters(lon, lat, crs, zone)
  if (!crs.projection) {
    return `${lon.toFixed(5)}°, ${lat.toFixed(5)}°`
  }
  return `E ${p.x.toFixed(digits)} / N ${p.y.toFixed(digits)} m`
}
