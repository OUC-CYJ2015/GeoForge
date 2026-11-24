import type { Extent } from '@/types'

export function extentFromKml(xml: string): Extent {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  if (doc.documentElement.localName !== 'kml' || doc.getElementsByTagNameNS('*', 'parsererror').length) {
    throw new Error('KML 文件格式无效')
  }

  const extent = { west: Infinity, south: Infinity, east: -Infinity, north: -Infinity }
  for (const node of doc.getElementsByTagNameNS('*', 'coordinates')) {
    const parent = node.parentElement?.localName
    if (parent !== 'LinearRing' && parent !== 'LineString') continue
    const content = node.textContent?.trim()
    if (!content) continue
    for (const tuple of content.split(/\s+/)) {
      const [x, y] = tuple.split(',')
      const lon = Number(x)
      const lat = Number(y)
      if (!x || !y || !Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 85) {
        throw new Error('KML 包含超出地图范围或无效的经纬度')
      }
      extent.west = Math.min(extent.west, lon)
      extent.east = Math.max(extent.east, lon)
      extent.south = Math.min(extent.south, lat)
      extent.north = Math.max(extent.north, lat)
    }
  }

  if (extent.west >= extent.east || extent.south >= extent.north) {
    throw new Error('KML 中没有可确定范围的面或线')
  }
  return extent
}
