import type { Point } from './siteDesign'
import type { Control } from './siteRegistration'
import type { CadLayerObject } from './cadLayers'

export const categories = { building: '建筑', obstacle: '障碍物', parking: '车位' } as const
export type Category = keyof typeof categories
export type Geometry = { type: 'Point'; coordinates: Point } |
  { type: 'LineString'; coordinates: Point[] } | { type: 'Polygon'; coordinates: Point[][] }
export type SiteFeature = {
  id: string; sourceId: string; sourceKey: string; category: Category | ''; geometry: Geometry
  issue?: string; reviewed: boolean; attributes?: Record<string, unknown>
}
export type SiteSource = {
  id: string; name: string; kind: 'satellite' | 'aerial' | 'survey' | 'cad'
  data?: string; epsg?: number; controls?: Control[]; residuals?: number[]; tolerance?: number
  verticalDatum?: string; preview?: string; bounds?: number[]; reference?: string
  rasterKind?: 'dem' | 'dom'
  cadObjects?: CadLayerObject[]
}

export function mapGeometry(geometry: Geometry, transform: (point: Point) => Point): Geometry {
  switch (geometry.type) {
    case 'Point': return { type: 'Point', coordinates: transform(geometry.coordinates) }
    case 'LineString': return { type: 'LineString', coordinates: geometry.coordinates.map(transform) }
    case 'Polygon': return { type: 'Polygon', coordinates: geometry.coordinates.map((ring) => ring.map(transform)) }
  }
}

export function importSurvey(text: string, csv: boolean): Array<{ key: string; geometry: Geometry; attributes: Record<string, unknown> }> {
  if (csv) {
    const [header, ...rows] = text.replace(/^\uFEFF/, '').trim().split(/\r?\n/)
    if (header?.trim() !== 'id,x,y,z,category' || !rows.length) throw new Error('测点 CSV 表头应为 id,x,y,z,category')
    return rows.map((row, index) => {
      const [id, x, y, z, category, ...extra] = row.split(',').map((part) => part.trim())
      if (!id || !x || !y || category === undefined || extra.length ||
        ![x, y, ...(z ? [z] : [])].every((value) => Number.isFinite(Number(value)))) {
        throw new Error(`测点 CSV 第 ${index + 2} 行格式无效`)
      }
      return { key: id, geometry: { type: 'Point', coordinates: [Number(x), Number(y)] } as Geometry,
        attributes: { category, ...(z ? { elevation: Number(z) } : {}) } }
    })
  }
  const collection = JSON.parse(text.replace(/^\uFEFF/, ''))
  if (collection?.type !== 'FeatureCollection' || !Array.isArray(collection.features) || !collection.features.length) {
    throw new Error('请导入非空 GeoJSON FeatureCollection')
  }
  return collection.features.map((item: { id?: string; geometry?: Geometry; properties?: Record<string, unknown> }, index: number) => {
    const geometry = item?.geometry
    if (!geometry || !['Point', 'LineString', 'Polygon'].includes(geometry.type)) {
      throw new Error(`第 ${index + 1} 个测绘要素须为 Point、LineString 或 Polygon`)
    }
    const coordinates = geometry.coordinates
    const validPoint = (p: unknown) => Array.isArray(p) && p.length >= 2 && p.every(Number.isFinite)
    const valid = Array.isArray(coordinates) && (geometry.type === 'Point' ? validPoint(coordinates) :
      geometry.type === 'LineString' ? coordinates.length >= 2 && coordinates.every(validPoint) :
        geometry.coordinates.length > 0 && geometry.coordinates.every((ring) =>
          Array.isArray(ring) && ring.length >= 4 && ring.every(validPoint) &&
          ring[0][0] === ring.at(-1)?.[0] && ring[0][1] === ring.at(-1)?.[1]))
    if (!valid) {
      throw new Error(`第 ${index + 1} 个测绘要素坐标无效`)
    }
    const points = geometry.type === 'Point' ? [geometry.coordinates] :
      geometry.type === 'LineString' ? geometry.coordinates : geometry.coordinates.flat()
    return { key: String(item.id ?? index + 1), geometry,
      attributes: { ...item.properties, ...(points.some((p) => (p as number[]).length > 2) ? { sourceGeometry: geometry } : {}) } }
  })
}

export function featureCollection(features: SiteFeature[], sources: SiteSource[], version: number, toLonLat: (point: Point) => Point) {
  const reviewed = features.filter(({ reviewed }) => reviewed)
  const ids = new Set(reviewed.map(({ sourceId }) => sourceId))
  const latest = new Map(sources.filter(({ id }) => ids.has(id)).map((source) => [`${source.kind}/${source.name}`, source]))
  const publishedIds = new Set([...latest.values()].map(({ id }) => id))
  return { type: 'FeatureCollection', version,
    sources: [...latest.values()].map(({ data, preview, ...source }) => source),
    features: reviewed.filter(({ sourceId }) => publishedIds.has(sourceId)).map((feature) => ({
    type: 'Feature', id: feature.id, geometry: mapGeometry(feature.geometry, toLonLat),
    properties: { ...feature.attributes, category: feature.category, sourceId: feature.sourceId, sourceKey: feature.sourceKey },
  })) }
}
