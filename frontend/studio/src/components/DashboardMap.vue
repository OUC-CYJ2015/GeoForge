<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import type { Project } from '@/types'
import { clamp, fmtArea } from '@/lib/geo'
import { crsById } from '@/lib/crs'

/**
 * 项目分布图（仪表盘首页专用）。
 *
 * 与 EIPower 首页的 Map2D 思路一致：Web 墨卡托瓦片用 <img> 绝对定位拼贴，
 * 项目标记用 DOM 元素（便于 hover / 点击 / 无障碍），选中项目的场址范围用 SVG 绘制。
 * 支持拖拽平移、滚轮缩放、flyTo 动画、fitProjects 自适应。
 */
const props = defineProps<{
  projects: Project[]
  selectedId: string | null
  activeId: string | null
  showRoads?: boolean
  searchHit?: { lon: number; lat: number; label: string } | null
}>()

const emit = defineEmits<{
  (e: 'select', id: string): void
  (e: 'open', id: string): void
  (e: 'clear-search'): void
  (e: 'view', info: { zoom: number; lon: number; lat: number }): void
}>()

const TILE = 256
const MIN_ZOOM = 3
const MAX_ZOOM = 16

const host = ref<HTMLDivElement>()
const size = reactive({ w: 1, h: 1 })
const view = reactive({ lon: 105, lat: 36, zoom: 5 })
const showExtent = ref(true)

const z = computed(() => Math.round(view.zoom))
const scale = computed(() => 2 ** (view.zoom - z.value))

function worldSize(zz: number) {
  return TILE * 2 ** zz
}
function lonToWorld(lon: number, zz: number) {
  return ((lon + 180) / 360) * worldSize(zz)
}
function latToWorld(lat: number, zz: number) {
  const r = clamp(lat, -85.05, 85.05) * (Math.PI / 180)
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * worldSize(zz)
}
function worldToLon(x: number, zz: number) {
  return (x / worldSize(zz)) * 360 - 180
}
function worldToLat(y: number, zz: number) {
  const n = Math.PI - (2 * Math.PI * y) / worldSize(zz)
  return Math.atan(Math.sinh(n)) * (180 / Math.PI)
}

const center = computed(() => ({
  x: lonToWorld(view.lon, z.value),
  y: latToWorld(view.lat, z.value),
}))

function toScreen(lon: number, lat: number) {
  const wx = lonToWorld(lon, z.value)
  const wy = latToWorld(lat, z.value)
  return {
    x: (wx - center.value.x) * scale.value + size.w / 2,
    y: (wy - center.value.y) * scale.value + size.h / 2,
  }
}

function fromScreen(sx: number, sy: number) {
  const wx = center.value.x + (sx - size.w / 2) / scale.value
  const wy = center.value.y + (sy - size.h / 2) / scale.value
  return { lon: worldToLon(wx, z.value), lat: worldToLat(wy, z.value) }
}

/* ---------------- 瓦片 ---------------- */
const tiles = computed(() => {
  const zz = z.value
  const sc = scale.value
  const halfW = size.w / 2 / sc
  const halfH = size.h / 2 / sc
  const left = center.value.x - halfW
  const top = center.value.y - halfH
  const x0 = Math.floor(left / TILE)
  const x1 = Math.floor((left + 2 * halfW) / TILE)
  const y0 = Math.floor(top / TILE)
  const y1 = Math.floor((top + 2 * halfH) / TILE)
  const max = 2 ** zz
  const out: Array<{ key: string; src: string; x: number; y: number; z: number; left: number; top: number; size: number }> = []
  for (let ty = y0; ty <= y1; ty++) {
    if (ty < 0 || ty >= max) continue
    for (let tx = x0; tx <= x1; tx++) {
      if (tx < 0 || tx >= max) continue
      out.push({
        key: `${zz}/${tx}/${ty}`,
        src: `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${zz}/${ty}/${tx}`,
        x: tx,
        y: ty,
        z: zz,
        left: (tx * TILE - left) * sc,
        top: (ty * TILE - top) * sc,
        size: TILE * sc + 0.5,
      })
    }
  }
  return out
})

function onTileError(event: Event, tile: { z: number; x: number; y: number }) {
  const img = event.target as HTMLImageElement
  if (img.dataset.fallback === '1') {
    img.style.visibility = 'hidden'
    return
  }
  img.dataset.fallback = '1'
  img.src = `https://tile.openstreetmap.org/${tile.z}/${tile.x}/${tile.y}.png`
}

/* ---------------- 路网（Esri World Transportation，透明 PNG 叠加） ---------------- */
const roadTiles = computed(() => {
  if (!props.showRoads || view.zoom < 6) return []
  return tiles.value.map((t) => ({
    key: `road-${t.key}`,
    src: `https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/${t.z}/${t.y}/${t.x}`,
    left: t.left,
    top: t.top,
    size: t.size,
  }))
})

const searchMarker = computed(() => {
  const hit = props.searchHit
  if (!hit) return null
  const pt = toScreen(hit.lon, hit.lat)
  return { x: pt.x, y: pt.y, label: hit.label }
})

/* ---------------- 标记 / 范围 ---------------- */
const markers = computed(() =>
  props.projects.map((p) => {
    const pt = toScreen(p.center[0], p.center[1])
    return {
      project: p,
      x: pt.x,
      y: pt.y,
      selected: p.id === props.selectedId,
      active: p.id === props.activeId,
      label: `${p.name}`,
      meta: `${fmtArea(p.areaSqKm)} · ${crsById(p.crs).short}`,
    }
  }),
)

const selectedProject = computed(() => props.projects.find((p) => p.id === props.selectedId) ?? null)

const selectionBox = computed(() => {
  const p = selectedProject.value
  if (!showExtent.value || !p) return null
  const nw = toScreen(p.extent.west, p.extent.north)
  const se = toScreen(p.extent.east, p.extent.south)
  return {
    x: Math.min(nw.x, se.x),
    y: Math.min(nw.y, se.y),
    w: Math.abs(se.x - nw.x),
    h: Math.abs(se.y - nw.y),
  }
})

/* ---------------- 比例尺 ---------------- */
const metersPerPixel = computed(
  () => (156543.03392 * Math.cos((view.lat * Math.PI) / 180)) / 2 ** view.zoom,
)
const scaleBar = computed(() => {
  const mpp = Math.max(0.01, metersPerPixel.value)
  const raw = mpp * 92
  const pow = 10 ** Math.floor(Math.log10(raw))
  const nice = [1, 2, 5, 10].map((m) => m * pow).reduce((a, b) => (Math.abs(b - raw) < Math.abs(a - raw) ? b : a), pow)
  const px = clamp(nice / mpp, 24, 220)
  return {
    px,
    label: nice >= 1000 ? `${(nice / 1000).toFixed(nice >= 10000 ? 0 : 1)} km` : `${Math.round(nice)} m`,
  }
})

/* ---------------- 交互 ---------------- */
let drag: { sx: number; sy: number; lon: number; lat: number } | null = null

function emitView() {
  emit('view', { zoom: Math.round(view.zoom * 10) / 10, lon: view.lon, lat: view.lat })
}

/** 直接定位（不做缩放动画：动画会连续切换层级并瞬间打出大量瓦片请求） */
function flyTo(lon: number, lat: number, zoom?: number) {
  view.lon = lon
  view.lat = lat
  if (zoom !== undefined) view.zoom = clamp(zoom, MIN_ZOOM, MAX_ZOOM)
  emitView()
}

function fitProjects(projects: readonly Project[] = props.projects) {
  if (!projects.length || size.w < 10) return
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity
  for (const p of projects) {
    west = Math.min(west, p.center[0])
    east = Math.max(east, p.center[0])
    south = Math.min(south, p.center[1])
    north = Math.max(north, p.center[1])
  }
  const lon = (west + east) / 2
  const lat = (south + north) / 2
  const dx = Math.max(0.02, Math.abs(lonToWorld(east, 0) - lonToWorld(west, 0)))
  const dy = Math.max(0.02, Math.abs(latToWorld(south, 0) - latToWorld(north, 0)))
  view.lon = lon
  view.lat = lat
  view.zoom = clamp(
    Math.min(Math.log2((size.w * 0.72) / dx), Math.log2((size.h * 0.62) / dy)),
    MIN_ZOOM,
    13,
  )
  emitView()
}

function zoomAt(delta: number, ax = size.w / 2, ay = size.h / 2) {
  const before = fromScreen(ax, ay)
  view.zoom = clamp(view.zoom + delta, MIN_ZOOM, MAX_ZOOM)
  const after = fromScreen(ax, ay)
  view.lon += before.lon - after.lon
  view.lat += before.lat - after.lat
  emitView()
}

function onWheel(event: WheelEvent) {
  event.preventDefault()
  const rect = host.value!.getBoundingClientRect()
  zoomAt(-event.deltaY * 0.0018, event.clientX - rect.left, event.clientY - rect.top)
}

function onPointerDown(event: PointerEvent) {
  if (event.button !== 0) return
  const target = event.target as HTMLElement
  if (target.closest('.marker')) return
  drag = { sx: event.clientX, sy: event.clientY, lon: view.lon, lat: view.lat }
  host.value?.setPointerCapture(event.pointerId)
  host.value?.classList.add('is-dragging')
}

function onPointerMove(event: PointerEvent) {
  if (!drag) return
  const dx = event.clientX - drag.sx
  const dy = event.clientY - drag.sy
  const zz = z.value
  const sc = scale.value
  view.lon = worldToLon(lonToWorld(drag.lon, zz) - dx / sc, zz)
  view.lat = worldToLat(latToWorld(drag.lat, zz) - dy / sc, zz)
  emitView()
}

function onPointerUp(event: PointerEvent) {
  if (!drag) return
  drag = null
  host.value?.releasePointerCapture(event.pointerId)
  host.value?.classList.remove('is-dragging')
}

function onDblClick(event: MouseEvent) {
  const rect = host.value!.getBoundingClientRect()
  zoomAt(1, event.clientX - rect.left, event.clientY - rect.top)
}

/* ---------------- 尺寸 ---------------- */
let observer: ResizeObserver | null = null

onMounted(() => {
  const rect = host.value?.getBoundingClientRect()
  if (rect) { size.w = Math.max(1, rect.width); size.h = Math.max(1, rect.height) }
  observer = new ResizeObserver(() => {
    const r = host.value?.getBoundingClientRect()
    if (!r) return
    size.w = Math.max(1, r.width)
    size.h = Math.max(1, r.height)
  })
  if (host.value) observer.observe(host.value)
  setTimeout(() => fitProjects(), 60)
})

onBeforeUnmount(() => {
  observer?.disconnect()
})

defineExpose({ flyTo, fitProjects, zoomAt, getView: () => ({ ...view }) })
</script>

<template>
  <div
    ref="host"
    class="dmap"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @dblclick="onDblClick"
    @wheel="onWheel"
  >
    <div class="dmap__tiles">
      <img
        v-for="t in tiles"
        :key="t.key"
        class="dmap__tile"
        :src="t.src"
        :style="{ left: `${t.left}px`, top: `${t.top}px`, width: `${t.size}px`, height: `${t.size}px` }"
        alt=""
        draggable="false"
        loading="eager"
        @error="onTileError($event, t)"
      />
    </div>

    <div class="dmap__shade" />

    <div v-if="roadTiles.length" class="dmap__roads">
      <img
        v-for="t in roadTiles"
        :key="t.key"
        class="dmap__tile dmap__tile--roads"
        :src="t.src"
        :style="{ left: `${t.left}px`, top: `${t.top}px`, width: `${t.size}px`, height: `${t.size}px` }"
        alt=""
        draggable="false"
      />
    </div>

    <svg class="dmap__overlay" aria-hidden="true">
      <rect
        v-if="selectionBox"
        :x="selectionBox.x"
        :y="selectionBox.y"
        :width="selectionBox.w"
        :height="selectionBox.h"
        class="dmap__extent"
      />
    </svg>

    <button
      v-for="m in markers"
      :key="m.project.id"
      type="button"
      class="marker"
      :class="{ 'is-selected': m.selected, 'is-active': m.active }"
      :style="{ left: `${m.x}px`, top: `${m.y}px` }"
      :title="m.project.name"
      @pointerdown.stop
      @click.stop="emit('select', m.project.id)"
      @dblclick.stop="emit('open', m.project.id)"
    >
      <span class="marker__dot" />
      <span class="marker__label">
        <span class="marker__name">{{ m.label }}</span>
        <span class="marker__meta">{{ m.meta }}</span>
      </span>
    </button>

    <button
      v-if="searchMarker"
      type="button"
      class="marker marker--search"
      :style="{ left: `${searchMarker.x}px`, top: `${searchMarker.y}px` }"
      :title="`${searchMarker.label}（点击清除）`"
      @pointerdown.stop
      @click.stop="emit('clear-search')"
    >
      <span class="marker__dot" />
      <span class="marker__label">
        <span class="marker__name">{{ searchMarker.label }}</span>
        <span class="marker__meta">搜索结果 · 点击清除</span>
      </span>
    </button>

    <div class="dmap__hud">
      <span class="mono">Z{{ Math.round(view.zoom) }}</span>
      <span class="dmap__scale" :style="{ width: `${scaleBar.px}px` }" />
      <span class="mono">{{ scaleBar.label }}</span>
    </div>

    <div class="dmap__zoom">
      <button type="button" title="放大" @click="zoomAt(1)">＋</button>
      <button type="button" title="缩小" @click="zoomAt(-1)">－</button>
      <button type="button" title="全部项目" @click="fitProjects()">◎</button>
      <button
        type="button"
        title="范围框"
        class="dmap__extent-toggle"
        :class="{ 'is-on': showExtent }"
        @click="showExtent = !showExtent"
      >▢</button>
    </div>
  </div>
</template>

<style scoped>
.dmap {
  position: absolute;
  inset: 0;
  overflow: hidden;
  cursor: grab;
  background: #0a0f14;
  user-select: none;
  touch-action: none;
}
.dmap.is-dragging {
  cursor: grabbing;
}

.dmap__tiles {
  position: absolute;
  inset: 0;
}
.dmap__tile {
  position: absolute;
  display: block;
  pointer-events: none;
  filter: saturate(0.9) brightness(0.82) contrast(1.04);
  -webkit-user-drag: none;
}

.dmap__shade {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background:
    radial-gradient(120% 90% at 50% 45%, transparent 42%, rgba(4, 8, 12, 0.55) 100%),
    linear-gradient(180deg, rgba(6, 10, 14, 0.55), transparent 22%, transparent 78%, rgba(6, 10, 14, 0.6));
}

.dmap__overlay {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.dmap__extent {
  fill: rgba(242, 163, 60, 0.08);
  stroke: rgba(242, 163, 60, 0.85);
  stroke-width: 1.4;
  stroke-dasharray: 5 4;
}

/* 路网叠加 */
.dmap__roads {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.dmap__tile--roads {
  filter: none;
  opacity: 0.55;
}

/* 搜索结果标记 */
.marker--search .marker__dot {
  background: #f2a33c;
  box-shadow: 0 0 0 3px rgba(10, 15, 20, 0.65), 0 0 0 8px rgba(242, 163, 60, 0.18);
  animation: searchPulse 2s ease-out infinite;
}
.marker--search .marker__label {
  opacity: 1;
  transform: none;
  border-left-color: #f2a33c;
}
.marker--search:hover .marker__label {
  border-color: rgba(242, 163, 60, 0.6);
}
@keyframes searchPulse {
  0% {
    box-shadow: 0 0 0 3px rgba(10, 15, 20, 0.65), 0 0 0 4px rgba(242, 163, 60, 0.35);
  }
  100% {
    box-shadow: 0 0 0 3px rgba(10, 15, 20, 0.65), 0 0 0 18px rgba(242, 163, 60, 0);
  }
}

/* 标记 */
.marker {
  position: absolute;
  transform: translate(-50%, -50%);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0;
  border: none;
  background: none;
  cursor: pointer;
  z-index: 5;
}
.marker:hover,
.marker.is-selected {
  z-index: 8;
}
.marker__dot {
  position: relative;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: rgba(230, 238, 247, 0.92);
  box-shadow: 0 0 0 3px rgba(6, 10, 14, 0.55), 0 0 10px rgba(0, 0, 0, 0.6);
  transition: transform 0.15s, background 0.15s;
  flex: none;
}
.marker.is-active .marker__dot {
  background: #f2a33c;
  box-shadow: 0 0 0 3px rgba(6, 10, 14, 0.55), 0 0 0 7px rgba(242, 163, 60, 0.16);
}
.marker.is-selected .marker__dot {
  background: #f2a33c;
  transform: scale(1.25);
  box-shadow: 0 0 0 3px rgba(6, 10, 14, 0.6), 0 0 14px rgba(242, 163, 60, 0.55);
}
.marker__label {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 5px 9px 6px;
  text-align: left;
  background: rgba(8, 12, 16, 0.82);
  border: 1px solid rgba(148, 178, 208, 0.18);
  border-left: 2px solid rgba(242, 163, 60, 0.65);
  backdrop-filter: blur(6px);
  opacity: 1;
  transform: translateX(0);
  transition: border-color 0.16s, box-shadow 0.16s, transform 0.16s;
  pointer-events: none;
  max-width: 220px;
}
.marker:hover .marker__label,
.marker.is-selected .marker__label,
.marker.is-active .marker__label {
  border-left-color: #f2a33c;
  box-shadow: 0 0 0 1px rgba(242, 163, 60, 0.25);
}
.marker__name {
  font-size: 12px;
  color: #e6eef7;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.marker__meta {
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.04em;
  color: #9db0c6;
  white-space: nowrap;
}
.marker:hover .marker__label {
  border-color: rgba(242, 163, 60, 0.55);
}

/* HUD */
.dmap__hud {
  position: absolute;
  right: 18px;
  bottom: 26px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  font-size: 9.5px;
  color: rgba(230, 238, 247, 0.62);
  pointer-events: none;
}
.dmap__scale {
  height: 6px;
  border: 1px solid rgba(230, 238, 247, 0.55);
  border-top: none;
}
.dmap__zoom {
  position: absolute;
  right: 14px;
  bottom: 62px;
  display: flex;
  flex-direction: column;
  border: 1px solid rgba(148, 178, 208, 0.18);
  background: rgba(8, 12, 16, 0.8);
  backdrop-filter: blur(6px);
}
.dmap__zoom button {
  width: 30px;
  height: 30px;
  font-size: 13px;
  color: #9db0c6;
  border-bottom: 1px solid rgba(148, 178, 208, 0.12);
  transition: color 0.15s, background 0.15s;
}
.dmap__zoom button:last-child {
  border-bottom: none;
}
.dmap__zoom button:hover {
  color: #f2a33c;
  background: rgba(242, 163, 60, 0.08);
}
.dmap__extent-toggle.is-on {
  color: #f2a33c !important;
  background: rgba(242, 163, 60, 0.14) !important;
}
</style>
