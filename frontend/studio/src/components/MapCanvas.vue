<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Extent } from '@/types'
import { clamp, extentHeightKm, extentWidthKm } from '@/lib/geo'

/**
 * 范围编辑器（Canvas 2D 切片地图）。
 *
 * - 底图：ArcGIS World Imagery（免密钥）→ 失败时回退 OSM → 再失败退化为经纬网格；
 * - 拖拽范围框移动，拖拽 8 个控制点改变四至；
 * - 滚轮缩放，框外拖拽平移视野；
 * - 输出 WGS84 经纬度范围，与坐标系设置解耦。
 */
const props = withDefaults(
  defineProps<{
    extent: Extent
    interactive?: boolean
    drawing?: boolean
    showHandles?: boolean
    compact?: boolean
    accent?: string
  }>(),
  { interactive: false, showHandles: true, compact: false, accent: '#f2a33c' },
)

const emit = defineEmits<{
  (e: 'update:extent', v: Extent): void
  (e: 'draw:extent', v: Extent): void
}>()

const host = ref<HTMLDivElement>()
const canvas = ref<HTMLCanvasElement>()
const offline = ref(false)

const TILE = 256
const DEG = Math.PI / 180

let ctx: CanvasRenderingContext2D | null = null
let W = 0
let H = 0
let dpr = 1
let raf = 0

const view = { cx: 0, cy: 0, zoom: 6 }
const tiles = new Map<string, { img: HTMLImageElement; state: 'loading' | 'ok' | 'fail' }>()
let attempts = 0
let successes = 0

type DragMode =
  | { kind: 'none' }
  | { kind: 'draw'; start: ReturnType<typeof cursorToWorld> }
  | { kind: 'pan'; sx: number; sy: number; cx: number; cy: number }
  | { kind: 'move'; lon: number; lat: number; ext: Extent }
  | { kind: 'handle'; edge: string; ext: Extent }

let drag: DragMode = { kind: 'none' }
let drawnExtent: Extent | null = null
let fitted = false

function worldSize(z: number) {
  return TILE * 2 ** z
}
function lonToWorldX(lon: number, z: number) {
  return ((lon + 180) / 360) * worldSize(z)
}
function latToWorldY(lat: number, z: number) {
  const r = clamp(lat, -85.05, 85.05) * DEG
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * worldSize(z)
}
function worldXToLon(x: number, z: number) {
  return (x / worldSize(z)) * 360 - 180
}
function worldYToLat(y: number, z: number) {
  const n = Math.PI - (2 * Math.PI * y) / worldSize(z)
  return Math.atan(Math.sinh(n)) / DEG
}

function extWidthDeg() {
  return props.extent.east >= props.extent.west
    ? props.extent.east - props.extent.west
    : props.extent.east + 360 - props.extent.west
}

function extentIsValid() {
  const e = props.extent
  return e.east > e.west && e.north > e.south && Math.abs(e.west) <= 180 && Math.abs(e.north) <= 90
}

function fit() {
  if (!extentIsValid() || W < 2) return
  const ext = props.extent
  const z0W = Math.abs(lonToWorldX(ext.east, 0) - lonToWorldX(ext.west, 0))
  const z0H = Math.abs(latToWorldY(ext.south, 0) - latToWorldY(ext.north, 0))
  const padX = Math.max(120, W * 0.86)
  const padY = Math.max(90, H * 0.84)
  const zW = Math.log2(padX / Math.max(1e-6, z0W))
  const zH = Math.log2(padY / Math.max(1e-6, z0H))
  // 部分区域底图最高只到 Z12，适配时不超过该层级，避免出现「Map data not yet available」
  view.zoom = clamp(Math.min(zW, zH), 1, 12.4)
  const z = Math.round(view.zoom)
  const lonC = (ext.west + ext.east) / 2
  const latC = (ext.south + ext.north) / 2
  view.cx = lonToWorldX(lonC, z)
  view.cy = latToWorldY(latC, z)
  fitted = true
  requestDraw()
}

function loadTile(z: number, x: number, y: number) {
  const key = `${z}/${x}/${y}`
  if (tiles.has(key)) return
  attempts++
  const img = new Image()
  const entry = { img, state: 'loading' as 'loading' | 'ok' | 'fail' }
  tiles.set(key, entry)
  img.crossOrigin = 'anonymous'
  const esri = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`
  const osm = `https://tile.openstreetmap.org/${z}/${x}/${y}.png`
  let stage = 0
  img.onload = () => {
    entry.state = 'ok'
    successes++
    offline.value = false
    requestDraw()
  }
  img.onerror = () => {
    stage++
    if (stage === 1) img.src = osm
    else {
      entry.state = 'fail'
      if (successes === 0 && attempts > 4) offline.value = true
      requestDraw()
    }
  }
  img.src = esri
}

function requestDraw() {
  if (raf) return
  raf = requestAnimationFrame(() => {
    raf = 0
    draw()
  })
}

function handlePositions(ext = props.extent) {
  const z = Math.round(view.zoom)
  const scale = 2 ** (view.zoom - z)
  const left = view.cx - W / 2 / scale
  const top = view.cy - H / 2 / scale
  const toScreen = (lon: number, lat: number) => ({
    x: (lonToWorldX(lon, z) - left) * scale,
    y: (latToWorldY(lat, z) - top) * scale,
  })
  const nw = toScreen(ext.west, ext.north)
  const ne = toScreen(ext.east, ext.north)
  const se = toScreen(ext.east, ext.south)
  const sw = toScreen(ext.west, ext.south)
  return {
    nw,
    n: { x: (nw.x + ne.x) / 2, y: nw.y },
    ne,
    e: { x: ne.x, y: (ne.y + se.y) / 2 },
    se,
    s: { x: (sw.x + se.x) / 2, y: sw.y },
    sw,
    w: { x: sw.x, y: (sw.y + nw.y) / 2 },
    scale,
    left,
    top,
    z,
  }
}

function draw() {
  if (!ctx) return
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.fillStyle = '#0a0f14'
  ctx.fillRect(0, 0, W, H)

  const z = Math.round(view.zoom)
  const scale = 2 ** (view.zoom - z)
  const left = view.cx - W / 2 / scale
  const top = view.cy - H / 2 / scale
  const x0 = Math.floor(left / TILE)
  const x1 = Math.floor((left + W / scale) / TILE)
  const y0 = Math.floor(top / TILE)
  const y1 = Math.floor((top + H / scale) / TILE)
  const max = 2 ** z

  ctx.save()
  ctx.filter = 'saturate(0.85) brightness(0.78) contrast(1.05)'
  for (let ty = y0; ty <= y1; ty++) {
    if (ty < 0 || ty >= max) continue
    for (let tx = x0; tx <= x1; tx++) {
      if (tx < 0 || tx >= max) continue
      loadTile(z, tx, ty)
      const entry = tiles.get(`${z}/${tx}/${ty}`)
      if (entry?.state === 'ok') {
        const sx = (tx * TILE - left) * scale
        const sy = (ty * TILE - top) * scale
        ctx.drawImage(entry.img, sx, sy, TILE * scale + 0.6, TILE * scale + 0.6)
      }
    }
  }
  ctx.restore()

  // 压暗 + 暗角，保证前景信息可读
  const gradient = ctx.createLinearGradient(0, 0, 0, H)
  gradient.addColorStop(0, 'rgba(8, 12, 16,0.62)')
  gradient.addColorStop(0.45, 'rgba(8, 12, 16,0.18)')
  gradient.addColorStop(1, 'rgba(8, 12, 16,0.72)')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, W, H)

  // 经纬网
  const ext = props.extent
  const lonSpan = Math.max(0.02, extWidthDeg())
  const step = lonSpan > 20 ? 10 : lonSpan > 8 ? 5 : lonSpan > 3 ? 1 : lonSpan > 0.8 ? 0.5 : 0.1
  ctx.lineWidth = 1
  ctx.strokeStyle = 'rgba(148, 178, 208,0.10)'
  ctx.beginPath()
  const latTop = worldYToLat(top, z)
  const latBottom = worldYToLat(top + H / scale, z)
  const lonLeft = worldXToLon(left, z)
  const lonRight = worldXToLon(left + W / scale, z)
  const startLon = Math.floor(lonLeft / step) * step
  for (let lon = startLon; lon <= lonRight; lon += step) {
    const x = (lonToWorldX(lon, z) - left) * scale
    if (x < -2 || x > W + 2) continue
    ctx.moveTo(x, 0)
    ctx.lineTo(x, H)
  }
  const startLat = Math.floor(latBottom / step) * step
  for (let lat = startLat; lat <= latTop; lat += step) {
    const y = (latToWorldY(lat, z) - top) * scale
    if (y < -2 || y > H + 2) continue
    ctx.moveTo(0, y)
    ctx.lineTo(W, y)
  }
  ctx.stroke()

  const { nw, ne, se, sw } = handlePositions(drawnExtent ?? props.extent)
  const accent = props.accent

  // 范围框
  ctx.beginPath()
  ctx.moveTo(nw.x, nw.y)
  ctx.lineTo(ne.x, ne.y)
  ctx.lineTo(se.x, se.y)
  ctx.lineTo(sw.x, sw.y)
  ctx.closePath()
  ctx.fillStyle = hexToRgba(accent, 0.1)
  ctx.fill()
  ctx.strokeStyle = hexToRgba(accent, 0.95)
  ctx.lineWidth = 1.6
  ctx.setLineDash([])
  ctx.stroke()

  // 内部十字刻度
  if (!props.compact) {
    ctx.strokeStyle = hexToRgba(accent, 0.28)
    ctx.lineWidth = 1
    ctx.beginPath()
    const midX = (nw.x + ne.x) / 2
    const midY = (nw.y + sw.y) / 2
    ctx.moveTo(midX - 10, midY)
    ctx.lineTo(midX + 10, midY)
    ctx.moveTo(midX, midY - 10)
    ctx.lineTo(midX, midY + 10)
    ctx.stroke()
  }

  // 控制点
  if (props.showHandles && props.interactive && !props.drawing) {
    const handles = handlePositions()
    const points = [handles.nw, handles.ne, handles.se, handles.sw, handles.n, handles.e, handles.s, handles.w]
    for (const p of points) {
      ctx.beginPath()
      ctx.arc(p.x, p.y, 4.6, 0, Math.PI * 2)
      ctx.fillStyle = '#0b1017'
      ctx.fill()
      ctx.strokeStyle = accent
      ctx.lineWidth = 1.6
      ctx.stroke()
    }
  }

  // 尺寸标注
  if (!props.compact) {
    const wKm = extentWidthKm(ext)
    const hKm = extentHeightKm(ext)
    const label = `${wKm.toFixed(2)} km × ${hKm.toFixed(2)} km`
    const cx = (nw.x + ne.x) / 2
    const cy = se.y + 18
    drawPill(label, clamp(cx, 90, W - 90), clamp(cy, 20, H - 10))
  }
}

function drawPill(text: string, x: number, y: number) {
  if (!ctx) return
  ctx.font = '500 11px "IBM Plex Mono", ui-monospace, monospace'
  const w = ctx.measureText(text).width + 16
  ctx.fillStyle = 'rgba(10, 15, 20,0.86)'
  roundRect(x - w / 2, y - 10, w, 20, 3)
  ctx.fill()
  ctx.strokeStyle = 'rgba(148, 178, 208,0.22)'
  ctx.lineWidth = 1
  ctx.stroke()
  ctx.fillStyle = '#c4d2e2'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, x, y + 0.5)
  ctx.textAlign = 'left'
}

function roundRect(x: number, y: number, w: number, h: number, r: number) {
  if (!ctx) return
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function hexToRgba(hex: string, alpha: number) {
  const h = hex.replace('#', '')
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  return `rgba(${r},${g},${b},${alpha})`
}

function cursorToWorld(event: PointerEvent) {
  const rect = canvas.value!.getBoundingClientRect()
  const sx = event.clientX - rect.left
  const sy = event.clientY - rect.top
  const z = Math.round(view.zoom)
  const scale = 2 ** (view.zoom - z)
  const left = view.cx - W / 2 / scale
  const top = view.cy - H / 2 / scale
  return {
    sx,
    sy,
    lon: worldXToLon(left + sx / scale, z),
    lat: worldYToLat(top + sy / scale, z),
  }
}

function onPointerDown(event: PointerEvent) {
  if (!props.interactive || event.button !== 0 || !event.isPrimary) return
  const p = cursorToWorld(event)
  if (props.drawing) {
    drag = { kind: 'draw', start: p }
    canvas.value?.setPointerCapture(event.pointerId)
    return
  }
  const handles = handlePositions()
  const points: Array<[string, { x: number; y: number }]> = [
    ['nw', handles.nw],
    ['ne', handles.ne],
    ['se', handles.se],
    ['sw', handles.sw],
    ['n', handles.n],
    ['e', handles.e],
    ['s', handles.s],
    ['w', handles.w],
  ]
  const hit = points.find(([, pt]) => Math.hypot(pt.x - p.sx, pt.y - p.sy) < 11)
  if (hit) {
    drag = { kind: 'handle', edge: hit[0], ext: { ...props.extent } }
  } else if (
    p.sx >= Math.min(handles.nw.x, handles.ne.x) &&
    p.sx <= Math.max(handles.nw.x, handles.ne.x) &&
    p.sy >= Math.min(handles.nw.y, handles.sw.y) &&
    p.sy <= Math.max(handles.nw.y, handles.sw.y)
  ) {
    drag = { kind: 'move', lon: p.lon, lat: p.lat, ext: { ...props.extent } }
  } else {
    drag = { kind: 'pan', sx: p.sx, sy: p.sy, cx: view.cx, cy: view.cy }
  }
  canvas.value?.setPointerCapture(event.pointerId)
}

function onPointerMove(event: PointerEvent) {
  if (drag.kind === 'none') return
  const p = cursorToWorld(event)
  if (drag.kind === 'draw') {
    const start = drag.start
    drawnExtent = {
      west: clamp(Math.min(start.lon, p.lon), -180, 180),
      east: clamp(Math.max(start.lon, p.lon), -180, 180),
      south: clamp(Math.min(start.lat, p.lat), -85, 85),
      north: clamp(Math.max(start.lat, p.lat), -85, 85),
    }
    requestDraw()
    return
  }
  if (drag.kind === 'pan') {
    const scale = 2 ** (view.zoom - Math.round(view.zoom))
    view.cx = drag.cx - (p.sx - drag.sx) / scale
    view.cy = drag.cy - (p.sy - drag.sy) / scale
    requestDraw()
    return
  }
  if (drag.kind === 'move') {
    const dLon = p.lon - drag.lon
    const dLat = p.lat - drag.lat
    const next: Extent = {
      west: drag.ext.west + dLon,
      east: drag.ext.east + dLon,
      south: drag.ext.south + dLat,
      north: drag.ext.north + dLat,
    }
    emit('update:extent', next)
    return
  }
  const ext = { ...drag.ext }
  const edge = drag.edge
  const minSpan = 0.0008
  if (edge.includes('w')) ext.west = Math.min(p.lon, ext.east - minSpan)
  if (edge.includes('e')) ext.east = Math.max(p.lon, ext.west + minSpan)
  if (edge.includes('n')) ext.north = Math.max(p.lat, ext.south + minSpan)
  if (edge.includes('s')) ext.south = Math.min(p.lat, ext.north - minSpan)
  emit('update:extent', ext)
}

function cancelDrag() {
  drag = { kind: 'none' }
  drawnExtent = null
  requestDraw()
}

function onPointerUp(event: PointerEvent) {
  if (!event.isPrimary) return
  if (drag.kind === 'draw') {
    const end = cursorToWorld(event)
    if (Math.abs(end.sx - drag.start.sx) >= 4 && Math.abs(end.sy - drag.start.sy) >= 4) {
      onPointerMove(event)
      if (drawnExtent) emit('draw:extent', drawnExtent)
    }
  }
  cancelDrag()
}

function onWheel(event: WheelEvent) {
  if (!props.interactive) return
  event.preventDefault()
  if (drag.kind === 'draw') return
  const before = cursorToWorld(event as unknown as PointerEvent)
  const nextZoom = clamp(view.zoom - event.deltaY * 0.0022, 1.4, 15)
  const z = Math.round(nextZoom)
  const scale = 2 ** (nextZoom - z)
  view.zoom = nextZoom
  view.cx = lonToWorldX(before.lon, z) - (before.sx - W / 2) / scale
  view.cy = latToWorldY(before.lat, z) - (before.sy - H / 2) / scale
  requestDraw()
}

function resize() {
  const rect = host.value?.getBoundingClientRect()
  if (!rect) return
  dpr = Math.min(2, window.devicePixelRatio || 1)
  W = Math.max(1, rect.width)
  H = Math.max(1, rect.height)
  if (canvas.value) {
    canvas.value.width = Math.round(W * dpr)
    canvas.value.height = Math.round(H * dpr)
    canvas.value.style.width = `${W}px`
    canvas.value.style.height = `${H}px`
  }
  requestDraw()
}

let observer: ResizeObserver | null = null

onMounted(() => {
  ctx = canvas.value?.getContext('2d') ?? null
  resize()
  fit()
  observer = new ResizeObserver(() => {
    resize()
  })
  if (host.value) observer.observe(host.value)
  if (import.meta.env.DEV) {
    ;(window as unknown as Record<string, unknown>).__geoforgeMap = { tiles, view, requestDraw, fit }
  }
})

onBeforeUnmount(() => {
  observer?.disconnect()
  cancelAnimationFrame(raf)
})

watch(
  () => props.extent,
  () => {
    // 父组件可能在子组件挂载后才填入范围，这时补一次适配
    if (!fitted && extentIsValid()) fit()
    requestDraw()
  },
  { deep: true },
)

defineExpose({ fit })
watch(() => props.drawing, cancelDrag)
</script>

<template>
  <div ref="host" class="mapcanvas" :class="{ 'mapcanvas--compact': compact && !interactive }">
    <canvas
      ref="canvas"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="cancelDrag"
      @lostpointercapture="cancelDrag"
      @wheel="onWheel"
    />
    <div v-if="offline" class="mapcanvas__badge">底图离线 · 仅经纬网</div>
    <slot />
  </div>
</template>

<style scoped>
.mapcanvas {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: #0a0f14;
  touch-action: none;
}
.mapcanvas canvas {
  display: block;
  cursor: crosshair;
}
.mapcanvas--compact canvas {
  cursor: default;
}
.mapcanvas__badge {
  position: absolute;
  left: 10px;
  bottom: 10px;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  color: var(--muted);
  background: rgba(8, 12, 16, 0.8);
  border: 1px solid var(--line);
  padding: 3px 7px;
  border-radius: 2px;
}
</style>
