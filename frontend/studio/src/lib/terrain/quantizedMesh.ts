/**
 * GeoForge quantized-mesh 解码器（与 core/terrain/quantized_mesh/src/codec.cpp 逐字段对齐）。
 *
 * 布局（小端）：
 *   header 88 B：centerX/Y/Z(f64×3)、minimumHeight/maximumHeight(f32×2)、
 *                boundingSphereCenter(f64×3)、boundingSphereRadius(f64)、
 *                horizonOcclusionPoint(f64×3)
 *   vertexCount(u32)
 *   u[]、v[]、h[]：各 vertexCount 个 u16，zigzag 解码后按 32 位累加（0..32767）
 *   triangleCount(u32) → indexCount = triangleCount×3
 *   索引：vertexCount ≤ 65536 用 u16（奇数额外补 2 字节），否则 u32；
 *         高水位编码 code = highest - index，code==0 时 highest 自增
 *   四边索引：west、south、east、north，各为 u32 count + count×u16
 *   扩展段：u8 id + u32 length + payload（id=1 为法线）
 *
 * 瓦片坐标：TMS（y 自南起算），经纬度范围按 360°/180° 全球分块。
 */

export interface TileCoord {
  x: number
  y: number
  z: number
}

export interface QuantizedMeshBounds {
  west: number
  south: number
  east: number
  north: number
}

export interface QuantizedMeshTile {
  /** 绝对量化坐标 0..32767 */
  u: Uint16Array
  v: Uint16Array
  /** 真实高程（米） */
  heights: Float32Array
  indices: Uint32Array
  minHeight: number
  maxHeight: number
  bounds: QuantizedMeshBounds | null
  /** 法线扩展（原始 ECEF 浮点），可能为 null */
  normals: Float32Array | null
  /** 四边顶点索引（用于接边），可能为空 */
  edges: { west: Uint16Array; south: Uint16Array; east: Uint16Array; north: Uint16Array }
}

const HEADER_BYTES = 88

export function tileBounds(x: number, y: number, z: number): QuantizedMeshBounds {
  const n = 2 ** z
  return {
    west: (360 * x) / n - 180,
    east: (360 * (x + 1)) / n - 180,
    south: (180 * y) / n - 90,
    north: (180 * (y + 1)) / n - 90,
  }
}

export function decodeQuantizedMesh(buffer: ArrayBuffer, tile?: TileCoord): QuantizedMeshTile {
  if (buffer.byteLength < HEADER_BYTES + 8) {
    throw new Error('quantized-mesh: 数据过短')
  }
  const view = new DataView(buffer)
  let pos = 0

  const f64 = () => {
    const v = view.getFloat64(pos, true)
    pos += 8
    return v
  }
  const f32 = () => {
    const v = view.getFloat32(pos, true)
    pos += 4
    return v
  }
  const u32 = () => {
    const v = view.getUint32(pos, true)
    pos += 4
    return v
  }
  const u16 = () => {
    const v = view.getUint16(pos, true)
    pos += 2
    return v
  }

  f64() // centerX
  f64() // centerY
  f64() // centerZ
  const minHeight = f32()
  const maxHeight = f32()
  f64()
  f64()
  f64() // boundingSphereCenter
  f64() // boundingSphereRadius
  f64()
  f64()
  f64() // horizonOcclusionPoint

  const vertexCount = u32()
  if (vertexCount === 0) throw new Error('quantized-mesh: 顶点数为 0')
  if (pos + vertexCount * 6 > view.byteLength) throw new Error('quantized-mesh: 顶点数据截断')

  const readComponent = () => {
    const out = new Uint16Array(vertexCount)
    let acc = 0
    for (let i = 0; i < vertexCount; i++) {
      const raw = u16()
      acc += (raw >>> 1) ^ -(raw & 1)
      out[i] = acc & 0xffff
    }
    return out
  }

  const u = readComponent()
  const v = readComponent()
  const hQuant = readComponent()

  const span = maxHeight - minHeight
  const heights = new Float32Array(vertexCount)
  for (let i = 0; i < vertexCount; i++) {
    heights[i] = minHeight + (hQuant[i] / 32767) * span
  }

  const triangleCount = u32()
  const indexCount = triangleCount * 3
  const wide = vertexCount > 65536
  const indices = new Uint32Array(indexCount)
  let highest = 0
  for (let i = 0; i < indexCount; i++) {
    const code = wide ? u32() : u16()
    if (wide) {
      indices[i] = (highest - code) >>> 0
    } else {
      indices[i] = (highest - code) & 0xffff
    }
    if (code === 0) highest++
  }
  // u16 索引数为奇数时编码端补 2 字节对齐
  if (!wide && (indexCount & 1) !== 0) pos += 2

  // 四边索引：u32 count + count×u16
  const readEdge = () => {
    if (pos + 4 > view.byteLength) return new Uint16Array(0)
    const count = u32()
    if (count === 0 || count > vertexCount || pos + count * 2 > view.byteLength) {
      return new Uint16Array(0)
    }
    const arr = new Uint16Array(count)
    for (let i = 0; i < count; i++) arr[i] = u16()
    return arr
  }
  const edges = { west: readEdge(), south: readEdge(), east: readEdge(), north: readEdge() }

  // ---- 扩展段 ----
  let normals: Float32Array | null = null
  while (pos + 5 <= view.byteLength) {
    const id = view.getUint8(pos)
    const len = view.getUint32(pos + 1, true)
    pos += 5
    if (pos + len > view.byteLength) break
    if (id === 1 && len >= vertexCount * 12) {
      normals = new Float32Array(vertexCount * 3)
      for (let i = 0; i < vertexCount * 3; i++) {
        normals[i] = view.getFloat32(pos + i * 4, true)
      }
    }
    pos += len
  }

  return {
    u,
    v,
    heights,
    indices,
    minHeight,
    maxHeight,
    bounds: tile ? tileBounds(tile.x, tile.y, tile.z) : null,
    normals,
    edges,
  }
}
