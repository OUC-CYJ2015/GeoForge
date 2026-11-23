import type { Point } from './siteDesign'
import { SERVICE_AREA_EXTENT } from './serviceArea'

// Visually traced on a review crop of the local Esri raster. These are roof projections.
const traces: Array<{ id: string; name: string; style: string; evidence: string; outline: Point[] }> = [
  { id: 'central-west', name: '中区西侧建筑', style: '疑似平屋顶', evidence: '矩形浅色顶面，可见顶部设备，未辨出连续屋脊。',
    outline: [[1034,270],[1093,267],[1096,302],[1104,306],[1102,325],[1036,326]] },
  { id: 'white-canopy', name: '中区白色异形顶盖', style: '异形屋顶或顶盖', evidence: '白色边缘呈多瓣轮廓，可见顶盖形状，需确认是否为独立建筑。',
    outline: [[1107,260],[1120,252],[1130,254],[1143,247],[1152,251],[1160,260],[1174,265],[1164,271],[1157,278],[1144,275],[1136,290],[1120,295],[1110,284]] },
  { id: 'central-court', name: '中区方形建筑', style: '疑似平屋顶', evidence: '近矩形外边缘和内部平行条带，中央部分需复核。',
    outline: [[1120,310],[1136,300],[1171,300],[1182,309],[1183,336],[1172,349],[1136,349],[1121,336]] },
  { id: 'north-round', name: '北侧圆形顶', style: '圆形屋顶，坡度待核', evidence: '圆形亮色顶面与环形边缘可辨，顶面起伏待确认。',
    outline: [[1238,200],[1244,195],[1254,194],[1264,198],[1268,208],[1263,218],[1252,222],[1242,217],[1237,209]] },
  { id: 'south-west', name: '中区南侧西栋', style: '疑似平屋顶', evidence: '浅色大面积屋面边线可辨，屋脊不明显。',
    outline: [[1091,362],[1138,361],[1138,378],[1181,376],[1183,419],[1092,423]] },
  { id: 'south-east', name: '中区南侧东栋', style: '疑似平屋顶', evidence: '浅色分块屋面及边缘可辨，坡向待确认。',
    outline: [[1254,367],[1283,365],[1281,356],[1333,354],[1339,411],[1258,418]] },
  { id: 'east-gray', name: '东区西侧灰瓦顶', style: '疑似坡屋顶', evidence: '灰色顶面带连续的深浅分界，可能对应屋脊和坡面。',
    outline: [[1598,254],[1630,249],[1660,252],[1662,269],[1599,273]] },
  { id: 'east-round', name: '东区圆形顶', style: '疑似圆形隆起屋顶', evidence: '可见环形色带和局部遮蔽，曲率与高度待复核。',
    outline: [[1725,289],[1739,286],[1754,291],[1762,301],[1763,312],[1753,321],[1738,325],[1724,320],[1718,308],[1720,296]] },
]

function toLonLat([x, y]: Point): Point {
  const { west, south, east, north } = SERVICE_AREA_EXTENT
  const pixelX = 1920 + x * 2680 / 2010
  const pixelY = 2170 + y * 770 / 578
  return [west + pixelX / 6144 * (east - west), north - pixelY / 5280 * (north - south)]
}

export const yangchenghuRoofCandidates = traces.map(({ outline, ...item }) => ({
  ...item,
  ring: outline.map(toLonLat),
}))
