import { chromium } from 'playwright-core'

/**
 * quantized-mesh 端到端冒烟测试（无需 C++ 服务）。
 *
 * 用与 core/terrain/quantized_mesh/src/codec.cpp 完全一致的编码方式现场生成 2×2 瓦片，
 * 通过 Playwright 路由拦截 /tiles/*，验证：
 *   前端解码器 → ENU 转换 → 合并网格 → 场景渲染 → 数据源标签切换。
 */

const out = 'F:/GeoForge/frontend/studio/qa'
const Z = 12
const X0 = 3189
const Y0 = 2922
const N = 17

function tileBytes(z, x, y) {
  const buf = new ArrayBuffer(1 << 20)
  const view = new DataView(buf)
  let pos = 0
  const f64 = (v) => {
    view.setFloat64(pos, v, true)
    pos += 8
  }
  const f32 = (v) => {
    view.setFloat32(pos, v, true)
    pos += 4
  }
  const u32 = (v) => {
    view.setUint32(pos, v, true)
    pos += 4
  }
  const u16 = (v) => {
    view.setUint16(pos, v & 0xffff, true)
    pos += 2
  }

  // header 88B
  f64(0)
  f64(0)
  f64(0)

  // 用全局瓦片坐标生成连续高程，保证相邻瓦片接边连续（真实 DEM 亦如此）
  const heights = []
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const gx = x + i / (N - 1)
      const gy = y + j / (N - 1)
      heights.push(3200 + 260 * Math.sin((gx - X0) * 1.3) + 180 * Math.cos((gy - Y0) * 1.1))
    }
  }
  const minH = Math.min(...heights)
  const maxH = Math.max(...heights)
  f32(minH)
  f32(maxH)
  f64(0)
  f64(0)
  f64(0)
  f64(0)
  f64(0)
  f64(0)
  f64(0)

  const count = N * N
  u32(count)

  const uArr = []
  const vArr = []
  const hArr = []
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      uArr.push(Math.round((i / (N - 1)) * 32767))
      vArr.push(Math.round((j / (N - 1)) * 32767))
      const h = heights[j * N + i]
      hArr.push(Math.round(((h - minH) / (maxH - minH)) * 32767))
    }
  }
  const zigzag = (v) => ((v << 1) ^ (v >> 31)) & 0xffff
  for (const arr of [uArr, vArr, hArr]) {
    let prev = 0
    for (const cur of arr) {
      u16(zigzag(cur - prev))
      prev = cur
    }
  }

  // 三角网（CCW，法线朝上）
  const indices = []
  for (let j = 0; j < N - 1; j++) {
    for (let i = 0; i < N - 1; i++) {
      const a = j * N + i
      const b = a + 1
      const c = a + N
      const d = c + 1
      indices.push(a, b, c, b, d, c)
    }
  }
  u32(indices.length / 3)
  let highest = 0
  for (const index of indices) {
    u16(highest - index)
    if (index === highest) ++highest
  }
  if (indices.length % 2 !== 0) u16(0)

  // 四边索引（u32 count + u16）
  const edges = [
    Array.from({ length: N }, (_, j) => j * N + 0),
    Array.from({ length: N }, (_, i) => 0 * N + i),
    Array.from({ length: N }, (_, j) => j * N + (N - 1)),
    Array.from({ length: N }, (_, i) => (N - 1) * N + i),
  ]
  for (const edge of edges) {
    u32(edge.length)
    for (const idx of edge) u16(idx)
  }

  return buf.slice(0, pos)
}

const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => {
  if (m.type() === 'error' && !m.text().includes('500')) errors.push(m.text().slice(0, 200))
})

// 预置一个「服务数据源」项目
await page.addInitScript(
  ({ Z, X0, Y0 }) => {
    const now = Date.now()
    const project = {
      id: 'mock-svc',
      code: 'GF-2026-099',
      name: '服务 DEM 冒烟测试',
      subtitle: 'quantized-mesh 2×2 瓦片 · 海拔 3000–3600 m',
      createdAt: now,
      updatedAt: now,
      center: [100.33, 38.43],
      extent: { west: 100.2832, south: 38.4082, east: 100.3711, north: 38.4521 },
      crs: 'cgcs2000',
      zone: null,
      params: {
        demLevel: 12,
        imageLevel: 16,
        includeImagery: false,
        threads: 4,
        mesh: { maxErrorMeters: 0, minAngleDeg: 15, maxEdgeMeters: 30, quantizeBits: 15 },
      },
      status: 'ready',
      progress: 100,
      message: 'ready',
      areaSqKm: 20,
      baseElevation: 3300,
      relief: 600,
      seed: 42,
      tiles: { terrain: 4, imagery: 0 },
      source: 'service',
      serviceProjectId: 'mock-svc',
      thumbnail: null,
      tags: ['测试'],
    }
    localStorage.setItem('geoforge.studio.projects.v2', JSON.stringify([project]))
    void Z
    void X0
    void Y0
  },
  { Z, X0, Y0 },
)

await page.route('**/api/v1/projects/mock-svc/tiles/**', async (route) => {
  const url = new URL(route.request().url())
  if (url.pathname.endsWith('layer.json')) {
    const available = Array.from({ length: Z + 1 }, () => [])
    available[Z] = [{ startX: X0, endX: X0 + 1, startY: Y0, endY: Y0 + 1 }]
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        tilejson: '2.0.0',
        format: 'quantized-mesh-1.0',
        scheme: 'tms',
        minzoom: 0,
        maxzoom: Z,
        available,
      }),
    })
    return
  }
  const m = url.pathname.match(/tiles\/(\d+)\/(\d+)\/(\d+)\.terrain$/)
  if (!m) {
    await route.fulfill({ status: 404, body: 'not found' })
    return
  }
  const [, z, x, y] = m.map(Number)
  const body = tileBytes(z, x, y)
  await route.fulfill({
    status: 200,
    headers: { 'Content-Type': 'application/vnd.quantized-mesh' },
    body: Buffer.from(body),
  })
})

await page.goto('http://localhost:5183/#/projects/mock-svc/scene', { waitUntil: 'networkidle' })
await page.waitForTimeout(16000)

const info = await page.evaluate(() => {
  const s = window.__geoforgeScene
  const chip = [...document.querySelectorAll('.chip')].map((c) => c.textContent?.trim())
  return {
    terrainKind: s?.terrainKind,
    vertices: s?.terrainVertexCount,
    range: s?.terrainElevationRange,
    chips: chip,
  }
})
console.log(JSON.stringify(info, null, 2))
await page.screenshot({ path: `${out}/11-service-dem.png` })

console.log('errors:', errors.length ? errors.join('\n') : '(none)')
await browser.close()
