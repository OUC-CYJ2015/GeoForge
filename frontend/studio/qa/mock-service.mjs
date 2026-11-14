/**
 * geoforge-service 的本地 mock（手工联调用）。
 *
 * 实现与 service/api.cpp 相同的接口形状，并按 core/terrain/quantized_mesh 的编码格式
 * 现场生成 quantized-mesh 瓦片，使前端的「服务 DEM」链路可在没有 C++ 构建产物时被完整验证。
 *
 * 用法: node qa/mock-service.mjs   （默认 127.0.0.1:8080，与 vite 代理目标一致）
 *
 * 覆盖：
 *   GET  /api/v1/health
 *   GET  /api/v1/capabilities
 *   GET  /api/v1/projects
 *   POST /api/v1/projects                  （6 秒后 ready，模拟异步作业）
 *   GET  /api/v1/projects/:id
 *   PUT  /api/v1/projects/:id/thumbnail
 *   GET  /api/v1/projects/:id/tiles/layer.json
 *   GET  /api/v1/projects/:id/tiles/:z/:x/:y.terrain
 *
 * 不实现（前端会回退）：/artifacts/imagery.jpg、SSE /events。
 */

import http from 'node:http'

const PORT = Number(process.env.PORT || 8080)
const HOST = process.env.HOST || '127.0.0.1'
const TILE_N = 33
const JOB_MS = 6000

const projects = new Map()
let seq = 0

/* ---------------- DEM：连续高程场（与瓦片层级无关） ---------------- */
function heightAt(lon, lat) {
  // 以青藏高原东缘量级为参考的合成地形（仅用于联调，非真实 DEM）
  const x = (lon - 100.35) * 120
  const y = (lat - 38.42) * 120
  return (
    3000 +
    360 * Math.sin(x * 0.9) * Math.cos(y * 1.1) +
    150 * Math.sin(x * 2.6 + y * 1.7) +
    70 * Math.cos(y * 5.1 + x * 0.6)
  )
}

function tileBounds(x, y, z) {
  const n = 2 ** z
  return {
    west: (360 * x) / n - 180,
    east: (360 * (x + 1)) / n - 180,
    south: (180 * y) / n - 90,
    north: (180 * (y + 1)) / n - 90,
  }
}

/* ---------------- quantized-mesh 编码（对齐 codec.cpp encode） ---------------- */
function encodeTile(z, x, y) {
  const b = tileBounds(x, y, z)
  const count = TILE_N * TILE_N
  const heights = new Float32Array(count)
  let minH = Infinity
  let maxH = -Infinity
  for (let j = 0; j < TILE_N; j++) {
    const lat = b.south + (j / (TILE_N - 1)) * (b.north - b.south)
    for (let i = 0; i < TILE_N; i++) {
      const lon = b.west + (i / (TILE_N - 1)) * (b.east - b.west)
      const h = heightAt(lon, lat)
      heights[j * TILE_N + i] = h
      if (h < minH) minH = h
      if (h > maxH) maxH = h
    }
  }
  if (maxH - minH < 0.01) maxH = minH + 1

  const buf = Buffer.alloc(64 * 1024 + count * 24)
  let pos = 0
  const f64 = (v) => { buf.writeDoubleLE(v, pos); pos += 8 }
  const f32 = (v) => { buf.writeFloatLE(v, pos); pos += 4 }
  const u32 = (v) => { buf.writeUInt32LE(v >>> 0, pos); pos += 4 }
  const u16 = (v) => { buf.writeUInt16LE(v & 0xffff, pos); pos += 2 }

  // 头 88B
  f64(0); f64(0); f64(0)
  f32(minH); f32(maxH)
  f64(0); f64(0); f64(0); f64(0)
  f64(0); f64(0); f64(0)

  u32(count)
  const zigzag = (v) => ((v << 1) ^ (v >> 31)) & 0xffff
  const writeComponent = (values) => {
    let prev = 0
    for (const cur of values) { u16(zigzag(cur - prev)); prev = cur }
  }
  const us = new Uint16Array(count)
  const vs = new Uint16Array(count)
  const hs = new Uint16Array(count)
  for (let j = 0; j < TILE_N; j++) {
    for (let i = 0; i < TILE_N; i++) {
      const idx = j * TILE_N + i
      us[idx] = Math.round((i / (TILE_N - 1)) * 32767)
      vs[idx] = Math.round((j / (TILE_N - 1)) * 32767)
      hs[idx] = Math.round(((heights[idx] - minH) / (maxH - minH)) * 32767)
    }
  }
  writeComponent(us)
  writeComponent(vs)
  writeComponent(hs)

  const indices = []
  for (let j = 0; j < TILE_N - 1; j++) {
    for (let i = 0; i < TILE_N - 1; i++) {
      const a = j * TILE_N + i
      const b2 = a + 1
      const c = a + TILE_N
      const d = c + 1
      indices.push(a, b2, c, b2, d, c)
    }
  }
  u32(indices.length / 3)
  let highest = 0
  for (const idx of indices) { u16(highest - idx); if (idx === highest) ++highest }
  if (indices.length % 2 !== 0) u16(0)

  const edges = [
    Array.from({ length: TILE_N }, (_, j) => j * TILE_N),
    Array.from({ length: TILE_N }, (_, i) => i),
    Array.from({ length: TILE_N }, (_, j) => j * TILE_N + TILE_N - 1),
    Array.from({ length: TILE_N }, (_, i) => (TILE_N - 1) * TILE_N + i),
  ]
  for (const edge of edges) {
    u32(edge.length)
    for (const idx of edge) u16(idx)
  }
  return buf.subarray(0, pos)
}

/* ---------------- 项目/作业 ---------------- */
function bboxOf(region) {
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity
  for (const [lon, lat] of region) {
    west = Math.min(west, lon); east = Math.max(east, lon)
    south = Math.min(south, lat); north = Math.max(north, lat)
  }
  return { west, east, south, north }
}

function pickLevel(bbox) {
  for (let z = 14; z >= 6; z--) {
    const n = 2 ** z
    const x0 = Math.floor(((bbox.west + 180) / 360) * n)
    const x1 = Math.floor(((bbox.east + 180) / 360) * n)
    const y0 = Math.floor(((bbox.south + 90) / 180) * n)
    const y1 = Math.floor(((bbox.north + 90) / 180) * n)
    if ((x1 - x0 + 1) * (y1 - y0 + 1) <= 6) {
      return { z, x0, x1, y0, y1 }
    }
  }
  return null
}

function progressOf(p) {
  if (p.status === 'ready') return 100
  return Math.min(99, Math.round(((Date.now() - p.createdAt) / JOB_MS) * 100))
}

function projectJson(p) {
  const lv = pickLevel(p.bbox)
  const tiles = lv ? (lv.x1 - lv.x0 + 1) * (lv.y1 - lv.y0 + 1) : 0
  const area =
    ((p.bbox.east - p.bbox.west) * 111.32 * Math.cos((p.bbox.north + p.bbox.south) / 2 * Math.PI / 180)) *
    ((p.bbox.north - p.bbox.south) * 110.57)
  return {
    id: p.id,
    name: p.name,
    status: p.status,
    phase: p.status,
    progress: progressOf(p),
    message: p.status === 'ready' ? '地形与影像已就绪（mock）' : `高程瓦片下载 ${progressOf(p)}%`,
    areaSqKm: Number(area.toFixed(2)),
    tiles: { terrain: tiles, imagery: 0 },
    terrainUrl: `/api/v1/projects/${p.id}/tiles/`,
    imageryUrl: `/api/v1/projects/${p.id}/artifacts/imagery.jpg`,
    terrainMeshUrl: null,
    createdAt: p.createdAt,
    params: p.params,
  }
}

/* ---------------- HTTP ---------------- */
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { ...cors, 'Content-Type': type })
  res.end(body)
}

function json(res, status, data) {
  send(res, status, JSON.stringify(data))
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => resolve(raw))
  })
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  const path = decodeURIComponent(url.pathname)
  console.log(`[mock] ${req.method} ${path}`)

  if (req.method === 'OPTIONS') return send(res, 204, '')

  if (req.method === 'GET' && (path === '/api/v1/health' || path === '/api/health')) {
    return json(res, 200, { ok: true, version: 'mock-0.1.0' })
  }

  if (req.method === 'GET' && path === '/api/v1/capabilities') {
    return json(res, 200, {
      ok: true,
      capabilities: {
        version: 'mock-0.1.0',
        terrainDemLevelRange: [1, 23],
        imageLevelRange: [1, 22],
        imagerySources: ['ArcGIS', 'OSM'],
        maxTiles: 4096,
        defaultParams: { demLevel: 12, includeImagery: true, imageLevel: 16, mapSource: 'ArcGIS', threads: 4 },
      },
    })
  }

  if (req.method === 'GET' && path === '/api/v1/projects') {
    return json(res, 200, { ok: true, projects: [...projects.values()].map(projectJson) })
  }

  if (req.method === 'POST' && path === '/api/v1/projects') {
    let body = {}
    try { body = JSON.parse(await readBody(req)) } catch { /* ignore */ }
    if (!Array.isArray(body.region) || body.region.length < 3) {
      return json(res, 400, { ok: false, error: { code: 'INVALID_REGION', message: 'region 点数不足 3' } })
    }
    const p = {
      id: `mock${++seq}`,
      name: (body.name || '未命名项目').slice(0, 40),
      region: body.region,
      bbox: bboxOf(body.region),
      params: body.params || {},
      createdAt: Date.now(),
      status: 'queued',
      thumbnail: null,
    }
    projects.set(p.id, p)
    setTimeout(() => { p.status = 'ready' }, JOB_MS)
    return json(res, 201, { ok: true, project: projectJson(p) })
  }

  let m = path.match(/^\/api\/v1\/projects\/([^/]+)$/)
  if (req.method === 'GET' && m) {
    const p = projects.get(m[1])
    if (!p) return json(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '项目不存在' } })
    return json(res, 200, { ok: true, project: projectJson(p) })
  }

  m = path.match(/^\/api\/v1\/projects\/([^/]+)\/thumbnail$/)
  if (req.method === 'PUT' && m) {
    await readBody(req)
    return send(res, 204, '')
  }

  m = path.match(/^\/api\/v1\/projects\/([^/]+)\/tiles\/layer\.json$/)
  if (req.method === 'GET' && m) {
    const p = projects.get(m[1])
    if (!p) return json(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '项目不存在' } })
    // 模拟真实服务：作业完成前瓦片尚未落盘
    if (p.status !== 'ready') {
      return json(res, 404, { ok: false, error: { code: 'NOT_READY', message: '瓦片尚未生成' } })
    }
    const lv = pickLevel(p.bbox)
    const available = []
    if (lv) {
      for (let z = 0; z < lv.z; z++) available.push([])
      available[lv.z] = [{ startX: lv.x0, endX: lv.x1, startY: lv.y0, endY: lv.y1 }]
    }
    return json(res, 200, {
      tilejson: '2.0.0',
      format: 'quantized-mesh-1.0',
      version: '1.0',
      scheme: 'tms',
      tiles: ['{z}/{x}/{y}.terrain'],
      minzoom: 0,
      maxzoom: lv ? lv.z : 0,
      extensions: ['quantized-mesh-1.0'],
      bounds: [-180, -90, 180, 90],
      available,
    })
  }

  m = path.match(/^\/api\/v1\/projects\/([^/]+)\/tiles\/(\d+)\/(\d+)\/(\d+)\.terrain$/)
  if (req.method === 'GET' && m) {
    const p = projects.get(m[1])
    if (!p) return json(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '项目不存在' } })
    if (p.status !== 'ready') {
      return json(res, 404, { ok: false, error: { code: 'NOT_READY', message: '瓦片尚未生成' } })
    }
    const z = Number(m[2])
    const x = Number(m[3])
    const y = Number(m[4])
    const lv = pickLevel(p.bbox)
    if (!lv || z !== lv.z || x < lv.x0 || x > lv.x1 || y < lv.y0 || y > lv.y1) {
      return json(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '瓦片不存在' } })
    }
    const tile = encodeTile(z, x, y)
    return send(res, 200, tile, 'application/vnd.quantized-mesh')
  }

  json(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: `no route ${req.method} ${path}` } })
})

server.listen(PORT, HOST, () => {
  console.log(`[mock] geoforge-service mock listening on http://${HOST}:${PORT}`)
})
