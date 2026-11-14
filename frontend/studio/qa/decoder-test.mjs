import { chromium } from 'playwright-core'

/**
 * quantized-mesh 解码器往返校验（在浏览器里跑，通过 Vite 直接 import TS 模块）。
 * 写入逻辑与 core/terrain/quantized_mesh/src/codec.cpp 的 encode() 一致。
 */
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const page = await browser.newPage()
await page.goto('http://localhost:5183/', { waitUntil: 'domcontentloaded' })

const result = await page.evaluate(async () => {
  const { decodeQuantizedMesh } = await import('/src/lib/terrain/quantizedMesh.ts')

  const N = 17
  const encode = () => {
    const buf = new ArrayBuffer(1 << 20)
    const view = new DataView(buf)
    let pos = 0
    const f64 = (v) => { view.setFloat64(pos, v, true); pos += 8 }
    const f32 = (v) => { view.setFloat32(pos, v, true); pos += 4 }
    const u32 = (v) => { view.setUint32(pos, v, true); pos += 4 }
    const u16 = (v) => { view.setUint16(pos, v & 0xffff, true); pos += 2 }
    const heights = []
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        heights.push(3200 + 260 * Math.sin(i * 0.7) + 180 * Math.cos(j * 0.55))
      }
    }
    const MIN_H = Math.min(...heights)
    const MAX_H = Math.max(...heights)
    f64(0); f64(0); f64(0); f32(MIN_H); f32(MAX_H)
    f64(0); f64(0); f64(0); f64(0); f64(0); f64(0); f64(0)
    u32(N * N)
    const u = [], v = [], h = []
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        u.push(Math.round((i / (N - 1)) * 32767))
        v.push(Math.round((j / (N - 1)) * 32767))
        h.push(Math.round(((heights[j * N + i] - MIN_H) / (MAX_H - MIN_H)) * 32767))
      }
    }
    const zigzag = (x) => ((x << 1) ^ (x >> 31)) & 0xffff
    for (const arr of [u, v, h]) {
      let prev = 0
      for (const cur of arr) { u16(zigzag(cur - prev)); prev = cur }
    }
    const indices = []
    for (let j = 0; j < N - 1; j++) {
      for (let i = 0; i < N - 1; i++) {
        const a = j * N + i, b = a + 1, c = a + N, d = c + 1
        indices.push(a, b, c, b, d, c)
      }
    }
    u32(indices.length / 3)
    let highest = 0
    for (const idx of indices) { u16(highest - idx); if (idx === highest) ++highest }
    if (indices.length % 2 !== 0) u16(0)
    for (const edge of [[], []]) u32(edge.length)
    return { buffer: buf.slice(0, pos), u, v, h, indices, heightsRaw: heights }
  }

  const src = encode()
  const tile = decodeQuantizedMesh(src.buffer, { x: 3189, y: 2922, z: 12 })
  const failures = []
  if (tile.u.length !== N * N) failures.push(`顶点数 ${tile.u.length}`)
  for (let i = 0; i < src.u.length; i++) if (tile.u[i] !== src.u[i]) { failures.push(`u[${i}]`); break }
  for (let i = 0; i < src.v.length; i++) if (tile.v[i] !== src.v[i]) { failures.push(`v[${i}]`); break }
  for (let i = 0; i < src.indices.length; i++) if (tile.indices[i] !== src.indices[i]) { failures.push(`index[${i}] ${tile.indices[i]} != ${src.indices[i]}`); break }
  const minH = Math.min(...src.heightsRaw)
  const maxH = Math.max(...src.heightsRaw)
  const expectedH = src.h.map((q) => minH + (q / 32767) * (maxH - minH))
  for (let i = 0; i < expectedH.length; i++) {
    if (Math.abs(tile.heights[i] - expectedH[i]) > 0.05) { failures.push(`height[${i}]`); break }
  }
  if (Math.abs(tile.minHeight - minH) > 1e-3) failures.push('minHeight')
  if (Math.abs(tile.maxHeight - maxH) > 1e-3) failures.push('maxHeight')
  const b = tile.bounds
  if (!b || Math.abs(b.west - 100.2832) > 1e-3 || Math.abs(b.north - 38.4521) > 1e-3) failures.push('bounds')
  return {
    vertices: tile.u.length,
    indices: tile.indices.length,
    min: tile.minHeight,
    max: tile.maxHeight,
    bounds: b,
    failures,
  }
})

console.log(JSON.stringify(result, null, 2))
console.log(result.failures.length ? 'FAIL' : 'PASS: 顶点/索引/高程/范围与写入完全互逆')
await browser.close()
