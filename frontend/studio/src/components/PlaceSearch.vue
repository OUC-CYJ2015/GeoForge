<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { PlaceResult, Project } from '@/types'

/**
 * 地点 / 项目搜索。
 *
 * - 本地：项目名称、副标题、编号（即时匹配，选中后跳到项目并选中标记）
 * - 远程：Photon（komoot，OSM 数据，免密钥、支持 CORS）地名检索，300 ms 防抖
 * - 键盘：↑/↓ 选择、Enter 确认、Esc 关闭
 */
const props = defineProps<{ projects: Project[] }>()
const emit = defineEmits<{ (e: 'select', r: PlaceResult): void; (e: 'clear'): void }>()

const root = ref<HTMLDivElement>()
const query = ref('')
const open = ref(false)
const loading = ref(false)
const remote = ref<PlaceResult[]>([])
const activeIndex = ref(0)

let timer = 0
let controller: AbortController | null = null

const local = computed<PlaceResult[]>(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return []
  return props.projects
    .filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.subtitle.toLowerCase().includes(q) ||
        p.code.toLowerCase().includes(q),
    )
    .slice(0, 4)
    .map((p) => ({
      id: `project-${p.id}`,
      kind: 'project' as const,
      label: p.name,
      sub: `项目 · ${p.code} · ${p.areaSqKm.toFixed(1)} km²`,
      lon: p.center[0],
      lat: p.center[1],
      projectId: p.id,
    }))
})

const results = computed<PlaceResult[]>(() => [...local.value, ...remote.value])
const showPanel = computed(
  () => open.value && (results.value.length > 0 || loading.value || query.value.trim().length >= 2),
)

watch(query, (value) => {
  activeIndex.value = 0
  if (!value.trim()) {
    emit('clear')
  }
  window.clearTimeout(timer)
  controller?.abort()
  if (value.trim().length < 2) {
    remote.value = []
    loading.value = false
    return
  }
  loading.value = true
  timer = window.setTimeout(() => {
    void searchRemote(value.trim())
  }, 320)
})

async function searchRemote(text: string) {
  controller = new AbortController()
  const current = controller
  try {
    const res = await fetch(
      `https://photon.komoot.io/api/?q=${encodeURIComponent(text)}&limit=6`,
      { signal: current.signal },
    )
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json()
    const seen = new Set<string>()
    const list: PlaceResult[] = []
    for (const [i, f] of (data.features ?? []).entries()) {
      const p = f?.properties ?? {}
      const label = p.name || p.street || p.city || text
      if (!label || seen.has(label)) continue
      seen.add(label)
      const coords = f?.geometry?.coordinates
      if (!Array.isArray(coords) || coords.length < 2) continue
      list.push({
        id: `photon-${i}-${p.osm_id ?? ''}`,
        kind: 'place',
        label,
        sub: [p.city, p.state, p.country, p.osm_value].filter(Boolean).join(' · '),
        lon: Number(coords[0]),
        lat: Number(coords[1]),
      })
    }
    remote.value = list
  } catch (err) {
    if ((err as Error).name !== 'AbortError') remote.value = []
  } finally {
    if (!current.signal.aborted) loading.value = false
  }
}

function choose(result: PlaceResult) {
  emit('select', result)
  open.value = false
  query.value = result.label
}

function reset() {
  query.value = ''
  remote.value = []
  open.value = false
  emit('clear')
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    open.value = false
    return
  }
  if (!showPanel.value) return
  const count = results.value.length
  if (event.key === 'ArrowDown' && count) {
    event.preventDefault()
    activeIndex.value = (activeIndex.value + 1) % count
  } else if (event.key === 'ArrowUp' && count) {
    event.preventDefault()
    activeIndex.value = (activeIndex.value - 1 + count) % count
  } else if (event.key === 'Enter' && count) {
    event.preventDefault()
    choose(results.value[Math.min(activeIndex.value, count - 1)])
  }
}

function onDocumentPointerDown(event: PointerEvent) {
  if (root.value && !root.value.contains(event.target as Node)) open.value = false
}

onMounted(() => document.addEventListener('pointerdown', onDocumentPointerDown))
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  controller?.abort()
  window.clearTimeout(timer)
})
</script>

<template>
  <div ref="root" class="psearch">
    <span class="psearch__icon" aria-hidden="true">⌕</span>
    <input
      v-model="query"
      type="search"
      class="psearch__input"
      placeholder="搜索地点 / 项目（如：洱海、祁连山）"
      aria-label="搜索地点或项目"
      @focus="open = true"
      @keydown="onKeydown"
    />
    <button v-if="query" class="psearch__clear" type="button" title="清除" @click="reset">×</button>

    <div v-if="showPanel" class="psearch__panel">
      <template v-if="local.length">
        <p class="psearch__group mono">项目</p>
        <button
          v-for="(r, i) in local"
          :key="r.id"
          type="button"
          class="psearch__item"
          :class="{ 'is-active': activeIndex === i }"
          @mousedown.prevent="choose(r)"
        >
          <span class="psearch__dot psearch__dot--project" />
          <span class="psearch__text">
            <span class="psearch__label">{{ r.label }}</span>
            <span class="psearch__sub">{{ r.sub }}</span>
          </span>
        </button>
      </template>

      <template v-if="remote.length">
        <p class="psearch__group mono">地点</p>
        <button
          v-for="(r, i) in remote"
          :key="r.id"
          type="button"
          class="psearch__item"
          :class="{ 'is-active': activeIndex === local.length + i }"
          @mousedown.prevent="choose(r)"
        >
          <span class="psearch__dot" />
          <span class="psearch__text">
            <span class="psearch__label">{{ r.label }}</span>
            <span class="psearch__sub">{{ r.sub || '地点' }}</span>
          </span>
        </button>
      </template>

      <p v-if="loading" class="psearch__hint mono">检索中…</p>
      <p v-else-if="!local.length && !remote.length && query.trim().length >= 2" class="psearch__hint mono">
        没有匹配结果
      </p>
    </div>
  </div>
</template>

<style scoped>
.psearch {
  position: relative;
  width: 100%;
}
.psearch__icon {
  position: absolute;
  left: 10px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--muted-2);
  font-size: 13px;
  pointer-events: none;
}
.psearch__input {
  width: 100%;
  height: 32px;
  padding: 0 26px 0 28px;
  font-size: 12px;
  color: var(--text);
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid var(--line);
  border-radius: 2px;
  outline: none;
  transition: border-color 0.16s, background 0.16s;
}
.psearch__input::placeholder {
  color: var(--muted-2);
}
.psearch__input:focus {
  border-color: rgba(242, 163, 60, 0.55);
  background: rgba(242, 163, 60, 0.05);
}
.psearch__clear {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  width: 18px;
  height: 18px;
  line-height: 1;
  font-size: 13px;
  color: var(--muted-2);
}
.psearch__clear:hover {
  color: var(--accent);
}
.psearch__panel {
  position: absolute;
  left: 0;
  right: 0;
  top: 38px;
  z-index: 60;
  max-height: 380px;
  overflow-y: auto;
  padding: 6px;
  background: rgba(10, 15, 20, 0.98);
  border: 1px solid var(--line);
  box-shadow: 0 20px 44px rgba(0, 0, 0, 0.55);
  scrollbar-width: thin;
}
.psearch__group {
  margin: 6px 8px 4px;
  font-size: 8.5px;
  letter-spacing: 0.16em;
  color: var(--muted-2);
}
.psearch__item {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 7px 8px;
  text-align: left;
  border-radius: 2px;
}
.psearch__item:hover,
.psearch__item.is-active {
  background: rgba(242, 163, 60, 0.1);
}
.psearch__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--muted);
  flex: none;
}
.psearch__dot--project {
  background: var(--accent);
}
.psearch__text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.psearch__label {
  font-size: 12px;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.psearch__sub {
  font-size: 9.5px;
  color: var(--muted-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.psearch__hint {
  padding: 10px;
  font-size: 9.5px;
  color: var(--muted-2);
  text-align: center;
}
</style>
