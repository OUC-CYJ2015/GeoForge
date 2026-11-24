<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useProjectsStore } from '@/stores/projects'
import { APP_CONFIG } from '@/config/app'
import { TerrainScene, type CameraPreset, type ScenePick, type SceneStats } from '@/scene/TerrainScene'
import type { SkyQuality } from '@/lib/sky/WorldSky'
import type { Extent, Project } from '@/types'
import { toast } from '@/lib/toast'
import { artifactUrl } from '@/lib/api'
import { loadServiceTerrain } from '@/lib/terrain/serviceTerrain'
import { fmtDms } from '@/lib/geo'
import { formatDayOfYear } from '@/lib/sky/weather'
import BimModelingPanel from '@/components/scene/BimModelingPanel.vue'
import GisToolsPanel from '@/components/scene/GisToolsPanel.vue'

const route = useRoute()
const router = useRouter()
const store = useProjectsStore()

const id = computed(() => String(route.params.id))
const project = computed(() => store.byId(id.value))

// —— 模型上下文：支持 URL query modelId 指定，无则从当前激活模型推断 ——
const allModels = computed(() => store.modelsFor(id.value))
const modelId = computed(() => {
  const q = route.query.modelId
  if (typeof q === 'string' && q) return q
  // 默认取 projectId 匹配的 seed 第一个模型
  const first = allModels.value[0]
  return first?.id ?? ''
})
const activeModel = computed(() => allModels.value.find((m) => m.id === modelId.value) ?? null)
const selectedModelName = computed(() => activeModel.value?.name ?? '地形底座')

const container = ref<HTMLDivElement>()
const sceneRef = shallowRef<TerrainScene | null>(null)

const day = ref(172)
const time = ref(17.6)
const animateTime = ref(false)
const timeSpeed = ref(0.35)
const cloud = ref(0)
const haze = ref(true)
const quality = ref<SkyQuality>('medium')
const exaggeration = ref(1.15)
const contours = ref(true)
const shadowsOn = ref(true)
const shadowsSupported = ref(true)
const wireframe = ref(false)
const autoRotate = ref(true)
const viewPreset = ref<CameraPreset | null>('drone')
const imageryOn = ref(false)
const imageryState = ref<'idle' | 'loading' | 'ready' | 'failed'>('idle')
const terrainState = ref<'demo' | 'loading' | 'ready' | 'failed'>('demo')
const terrainProgress = ref('')
const terrainMeta = ref<{ level: number; tiles: number; min: number; max: number } | null>(null)

const skyStatus = ref<'loading' | 'ready' | 'error'>('loading')
const skyError = ref('')
const webglError = ref('')

// —— 右侧生产工具面板 ——
type RightTab = 'modeling' | 'gis' | 'fusion' | null
const rightTab = ref<RightTab>(null)
function toggleRightTab(t: Exclude<RightTab, null>) {
  rightTab.value = rightTab.value === t ? null : t
}

// —— 建模产物（叠加在 canvas 上的标记）——
type BimKind = 'road' | 'interchange' | 'bridge' | 'embankment' | 'culvert' | 'tunnel'
interface ModeledShape {
  id: string
  kind: BimKind
  name: string
  left: number
  top: number
}
const modeledShapes = ref<ModeledShape[]>([])

function onModeled(shape: { id: string; kind: BimKind; name: string }) {
  modeledShapes.value.push({
    ...shape,
    left: 18 + Math.random() * 24,
    top: 28 + Math.random() * 36,
  })
}

function removeModeled(id: string) {
  modeledShapes.value = modeledShapes.value.filter((s) => s.id !== id)
}

// —— ③ 多源数据融合 ——
type DataSourceKind = 'dem' | 'imagery' | 'vector' | 'pointcloud' | 'traffic'
interface FusionSource {
  id: string
  name: string
  kind: DataSourceKind
  visible: boolean
  opacity: number
  meta: string
}
const fusionSources = ref<FusionSource[]>([
  { id: 'fs_dem', name: 'DEM 高程瓦片', kind: 'dem', visible: true, opacity: 1, meta: 'geoforge-service Quantized Mesh' },
  { id: 'fs_img', name: '卫星影像（ArcGIS）', kind: 'imagery', visible: true, opacity: 0.85, meta: 'World Imagery RGB 0.5m' },
  { id: 'fs_dwg', name: 'DWG 道路中心线', kind: 'vector', visible: true, opacity: 0.9, meta: 'K128-K144 · 5 图层' },
  { id: 'fs_lidar', name: 'LiDAR 点云（demo）', kind: 'pointcloud', visible: false, opacity: 0.7, meta: '1.2M points · LAS 1.4' },
  { id: 'fs_traffic', name: '交通量 CSV', kind: 'traffic', visible: false, opacity: 0.8, meta: 'OD 调查 2024Q3 · 12 个观测点' },
])

const fusionLoading = ref(false)
function refreshFusion() {
  fusionLoading.value = true
  setTimeout(() => {
    fusionLoading.value = false
    toast('多源数据融合刷新完成', 'ok')
  }, 800)
}

const stats = ref<SceneStats>({
  fps: 0,
  triangles: 0,
  calls: 0,
  metersPerPixel: 10,
  headingDeg: 0,
})
const pick = ref<ScenePick | null>(null)
const sun = ref({ day: 172, time: 17.6, elevation: 19, azimuth: 285 })

const dataSourceLabel = computed(() => {
  if (terrainState.value === 'loading') {
    return terrainProgress.value ? `服务 DEM ${terrainProgress.value}` : '服务 DEM 载入中'
  }
  if (terrainState.value === 'ready' && terrainMeta.value) {
    return `服务 DEM Z${terrainMeta.value.level}`
  }
  return '本地演示高程'
})

onMounted(() => {
  store.init()
  const p = project.value
  if (!p) {
    toast('项目不存在或已删除', 'error')
    router.replace({ name: 'library' })
    return
  }
  if (!container.value) return
  try {
    const scene = new TerrainScene(container.value, {
      center: p.center,
      extent: p.extent,
      baseElevation: p.baseElevation,
      relief: p.relief,
      seed: p.seed,
      grid: 288,
      callbacks: {
        onStats: (s) => (stats.value = s),
        onPick: (v) => (pick.value = v),
        onSun: (v) => (sun.value = v),
        onSkyReady: () => {
          skyStatus.value = 'ready'
        },
        onSkyError: (message) => {
          skyStatus.value = 'error'
          skyError.value = message
        },
        onInteract: () => {
          autoRotate.value = false
          viewPreset.value = null
        },
      },
    })
    sceneRef.value = scene
    if (import.meta.env.DEV) {
      ;(window as unknown as Record<string, unknown>).__geoforgeScene = scene
    }
    scene.setDate(day.value, time.value)
    scene.setCloudCoverage(cloud.value)
    scene.setExaggeration(exaggeration.value)
    scene.setHaze(haze.value)
    scene.setSkyQuality(quality.value)
    scene.setContours(contours.value)

    void hydrate(scene, p)
  } catch (err) {
    webglError.value = err instanceof Error ? err.message : String(err)
  }
})

/**
 * 异步装载真实数据：服务端 DEM 瓦片优先，失败回退演示高程；
 * 影像优先用服务端拼图，失败再用本地镶嵌。
 */
async function hydrate(scene: TerrainScene, p: Project) {
  let extent = p.extent
  let usedService = false

  if (p.source === 'service' && p.serviceProjectId) {
    // 下载未完成时服务端还没有瓦片：先等作业就绪，避免刚进场景就回退演示高程
    if (p.status !== 'ready') {
      terrainState.value = 'loading'
      const ok = await waitForReady(p.id)
      if (!ok) {
        terrainState.value = 'failed'
        toast('地形任务未完成，已先展示演示高程；完成后重新进入场景即可加载真实 DEM', 'warn', 6000)
      }
    }
  }

  if (p.source === 'service' && p.serviceProjectId && terrainState.value !== 'failed') {
    terrainState.value = 'loading'
    try {
      const result = await loadServiceTerrain({
        baseUrl: `/api/v1/projects/${p.serviceProjectId}/tiles/`,
        projection: scene.projectGrid,
        maxTiles: 48,
        onProgress: (done, total) => {
          terrainProgress.value = `${done}/${total}`
        },
      })
      scene.setTerrain(result.data, result.originElevation, result.extent)
      extent = result.extent
      shadowsSupported.value = scene.shadowsSupported
      terrainMeta.value = {
        level: result.level,
        tiles: result.tileCount,
        min: Math.round(result.minElevation),
        max: Math.round(result.maxElevation),
      }
      terrainState.value = 'ready'
      usedService = true
    } catch (err) {
      terrainState.value = 'failed'
      const message = err instanceof Error ? err.message : String(err)
      toast(`服务 DEM 不可用（${message}），已回退演示高程`, 'warn', 5000)
    }
  }

  if (usedService && p.serviceProjectId) {
    const url = artifactUrl(`/api/v1/projects/${p.serviceProjectId}/artifacts/imagery.jpg`)
    if (url) {
      imageryState.value = 'loading'
      scene.setImagery(url, () => {
        void loadMosaic(scene, extent)
      })
      imageryOn.value = true
      imageryState.value = 'ready'
      return
    }
  }
  await loadMosaic(scene, extent)
}

async function loadMosaic(scene: TerrainScene, extent: Extent) {
  imageryState.value = 'loading'
  try {
    const ok = await scene.showExtentImagery(extent)
    imageryState.value = ok ? 'ready' : 'failed'
    imageryOn.value = ok
    if (!ok) toast('卫星影像瓦片不可用，已回退地形配色', 'warn')
  } catch {
    imageryState.value = 'failed'
    imageryOn.value = false
  }
}

/** 轮询项目状态直到 ready/failed */
async function waitForReady(projectId: string, timeoutMs = 180000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const current = store.byId(projectId)
    if (!current) return false
    if (current.status === 'ready') return true
    if (current.status === 'failed') return false
    await new Promise((resolve) => window.setTimeout(resolve, 700))
  }
  return false
}

onBeforeUnmount(() => {
  const scene = sceneRef.value
  sceneRef.value = null
  if (!scene) return
  try {
    scene.destroy()
  } catch (err) {
    // 卸载阶段不能让异常冒泡，否则路由会卡在旧页面上
    console.warn('[scene] dispose failed:', err)
  }
})

function onTimeInput() {
  sceneRef.value?.setDate(day.value, time.value)
}

function onDayInput() {
  sceneRef.value?.setDate(day.value, time.value)
}

function toggleAnimate() {
  animateTime.value = !animateTime.value
  sceneRef.value?.setAnimateTime(animateTime.value)
}

function onSpeedInput() {
  sceneRef.value?.setTimeSpeed(timeSpeed.value)
}

function onCloudInput() {
  sceneRef.value?.setCloudCoverage(cloud.value)
}

function toggleHaze() {
  haze.value = !haze.value
  sceneRef.value?.setHaze(haze.value)
}

function onQualityChange() {
  sceneRef.value?.setSkyQuality(quality.value)
}

function onExaggerationInput() {
  sceneRef.value?.setExaggeration(exaggeration.value)
}

function toggleContours() {
  contours.value = !contours.value
  sceneRef.value?.setContours(contours.value)
}

function toggleShadows() {
  shadowsOn.value = !shadowsOn.value
  sceneRef.value?.setShadows(shadowsOn.value)
}

function toggleWireframe() {
  wireframe.value = !wireframe.value
  sceneRef.value?.setWireframe(wireframe.value)
}

function toggleAutoRotate() {
  autoRotate.value = !autoRotate.value
  sceneRef.value?.setAutoRotate(autoRotate.value)
}

function toggleImagery() {
  const scene = sceneRef.value
  if (!scene) return
  if (!scene.hasImagery) {
    toast('影像尚未就绪或不可用', 'warn')
    return
  }
  imageryOn.value = !imageryOn.value
  scene.setImageryVisible(imageryOn.value)
}

function resetCamera() {
  viewPreset.value = 'drone'
  sceneRef.value?.resetCamera()
}

function setView(preset: CameraPreset) {
  viewPreset.value = preset
  sceneRef.value?.setCameraPreset(preset)
}

function capture() {
  const scene = sceneRef.value
  const p = project.value
  if (!scene || !p) return
  try {
    const dataUrl = scene.capture()
    store.setThumbnail(p.id, dataUrl)
    toast('已保存场景截图到项目封面', 'ok')
  } catch {
    toast('截图失败：画布不可导出', 'error')
  }
}

function openSetup() {
  router.push({ name: 'models', params: { id: id.value } })
}

const scaleBar = computed(() => {
  const mpp = Math.max(0.0001, stats.value.metersPerPixel)
  const target = 118
  const raw = mpp * target
  const pow = Math.pow(10, Math.floor(Math.log10(raw)))
  const candidates = [1, 2, 5, 10].map((m) => m * pow)
  const nice = candidates.reduce((best, c) => (Math.abs(c - raw) < Math.abs(best - raw) ? c : best), candidates[0])
  return {
    width: Math.max(24, Math.min(240, nice / mpp)),
    label: nice >= 1000 ? `${(nice / 1000).toFixed(nice >= 10000 ? 0 : 1)} km` : `${Math.round(nice)} m`,
  }
})

const dayLabel = computed(() => formatDayOfYear(day.value))
const timeLabel = computed(() => {
  const h = Math.floor(time.value)
  const m = Math.round((time.value - h) * 60)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
})

const sunLabel = computed(
  () => `太阳高度 ${sun.value.elevation.toFixed(1)}° · 方位 ${sun.value.azimuth.toFixed(0)}°`,
)

const coordLabel = computed(() => {
  if (!pick.value) return '经度 — / 纬度 — / 高程 —'
  const p = pick.value
  return `${fmtDms(p.lon, false)}  ${fmtDms(p.lat, true)}  ·  ${Math.round(p.elev)} m`
})
</script>

<template>
  <div class="scene-view">
    <div ref="container" class="scene-view__canvas" />

    <div v-if="webglError" class="scene-view__fail">
      <p class="display">无法初始化三维渲染</p>
      <p class="mono">{{ webglError }}</p>
      <router-link class="btn" :to="{ name: 'library' }">返回项目库</router-link>
    </div>

    <template v-if="project && !webglError">
      <aside class="panel-left scroll-thin">
        <!-- 场景模型切换（合并进左侧面板，避免重叠） -->
        <div class="section-title">场景模型</div>
        <div class="model-switch">
          <div v-if="allModels.length <= 1" class="model-switch__single mono">
            {{ activeModel?.name ?? '地形底座' }}
          </div>
          <div v-else class="model-switch__list">
            <button
              v-for="m in allModels"
              :key="m.id"
              type="button"
              class="model-switch__item"
              :class="{ 'is-on': m.id === modelId }"
              @click="router.push({ name: 'scene', params: { id }, query: { modelId: m.id } })"
            >
              <span class="model-switch__kind mono">{{ m.kind }}</span>
              <span class="model-switch__name">{{ m.name }}</span>
            </button>
          </div>
        </div>

        <div class="section-title section-title--gap">时间与光照</div>
        <div class="ctrl">
          <div class="ctrl__head">
            <span>日期</span>
            <span class="mono ctrl__val">{{ dayLabel }}</span>
          </div>
          <input v-model.number="day" class="range" type="range" min="1" max="365" step="1" @input="onDayInput" />
        </div>
        <div class="ctrl">
          <div class="ctrl__head">
            <span>时刻（当地太阳时）</span>
            <span class="mono ctrl__val">{{ timeLabel }}</span>
          </div>
          <input v-model.number="time" class="range" type="range" min="0" max="24" step="0.1" @input="onTimeInput" />
        </div>
        <p class="ctrl__note mono">{{ sunLabel }}</p>
        <div class="ctrl-row">
          <span>时间流动</span>
          <button class="switch" :class="{ 'is-on': animateTime }" @click="toggleAnimate" />
        </div>
        <div v-if="animateTime" class="ctrl">
          <div class="ctrl__head">
            <span>流速（小时 / 秒）</span>
            <span class="mono ctrl__val">{{ timeSpeed.toFixed(2) }}</span>
          </div>
          <input v-model.number="timeSpeed" class="range" type="range" min="0.05" max="1.5" step="0.05" @input="onSpeedInput" />
        </div>

        <div class="section-title section-title--gap">大气与体积云</div>
        <div class="ctrl">
          <div class="ctrl__head">
            <span>云量覆盖</span>
            <span class="mono ctrl__val">{{ Math.round(cloud * 100) }}%</span>
          </div>
          <input v-model.number="cloud" class="range" type="range" min="0" max="1" step="0.01" @input="onCloudInput" />
        </div>
        <div class="ctrl-row">
          <span>大气薄雾</span>
          <button class="switch" :class="{ 'is-on': haze }" @click="toggleHaze" />
        </div>
        <div class="ctrl">
          <div class="ctrl__head"><span>云层精度</span></div>
          <select v-model="quality" class="input" @change="onQualityChange">
            <option value="low">低 · 快速</option>
            <option value="medium">中 · 平衡</option>
            <option value="high">高 · 精细</option>
          </select>
        </div>

        <div class="section-title section-title--gap">地形</div>
        <div class="ctrl">
          <div class="ctrl__head">
            <span>高程夸张</span>
            <span class="mono ctrl__val">{{ exaggeration.toFixed(2) }} ×</span>
          </div>
          <input v-model.number="exaggeration" class="range" type="range" min="0.5" max="2.6" step="0.05" @input="onExaggerationInput" />
        </div>
        <div class="ctrl-row">
          <span>等高线</span>
          <button class="switch" :class="{ 'is-on': contours }" @click="toggleContours" />
        </div>
        <div class="ctrl-row">
          <span :class="{ 'is-dim': !shadowsSupported }">地形自阴影</span>
          <button
            class="switch"
            :class="{ 'is-on': shadowsOn && shadowsSupported, 'is-disabled': !shadowsSupported }"
            :title="shadowsSupported ? '' : '服务 DEM 为非规则网格，暂不支持烘焙自阴影'"
            @click="toggleShadows"
          />
        </div>
        <div class="ctrl-row">
          <span>线框</span>
          <button class="switch" :class="{ 'is-on': wireframe }" @click="toggleWireframe" />
        </div>
        <div class="ctrl-row">
          <span>卫星影像</span>
          <span v-if="imageryState === 'loading'" class="mono ctrl__val">镶嵌中…</span>
          <span v-else-if="imageryState === 'failed'" class="mono ctrl__val">不可用</span>
          <button class="switch" :class="{ 'is-on': imageryOn }" @click="toggleImagery" />
        </div>

        <div class="section-title section-title--gap">视图</div>
        <div class="ctrl-row">
          <span>自动环绕</span>
          <button class="switch" :class="{ 'is-on': autoRotate }" @click="toggleAutoRotate" />
        </div>
        <div class="seg view-presets">
          <button class="seg__btn" :class="{ 'is-on': viewPreset === 'overview' }" @click="setView('overview')">全景</button>
          <button class="seg__btn" :class="{ 'is-on': viewPreset === 'drone' }" @click="setView('drone')">无人机</button>
          <button class="seg__btn" :class="{ 'is-on': viewPreset === 'human' }" @click="setView('human')">人高</button>
          <button class="seg__btn" :class="{ 'is-on': viewPreset === 'top' }" @click="setView('top')">俯视</button>
        </div>
        <button class="btn btn--sm btn--block" @click="resetCamera">复位视角</button>

        <div class="panel-note">
          <p class="eyebrow">数据说明</p>
          <p v-if="terrainState === 'ready' && terrainMeta">
            高程来自 geoforge-service quantized-mesh 瓦片：Z{{ terrainMeta.level }} · {{ terrainMeta.tiles }} 片 ·
            海拔 {{ terrainMeta.min }}–{{ terrainMeta.max }} m。卫星影像按范围镶嵌（服务在线时用服务端拼图）。
          </p>
          <p v-else-if="terrainState === 'loading'">
            正在从 geoforge-service 解码 quantized-mesh 瓦片（{{ terrainProgress || '准备中' }}）…
          </p>
          <p v-else>
            高程为本地程序化生成（种子 {{ project.seed }}，基准 {{ project.baseElevation }} m，起伏
            {{ project.relief }} m），仅用于方案预览；卫星影像按范围抓取 ArcGIS World Imagery 瓦片并拼成镶嵌图。
            服务端 DEM 瓦片不可用时会回退到演示高程。
          </p>
        </div>
      </aside>

      <div v-if="skyStatus === 'loading'" class="sky-loading">
        <span class="sky-loading__dot" />
        正在装载大气散射与体积云纹理
      </div>
      <div v-else-if="skyStatus === 'error'" class="sky-error mono">大气降级：{{ skyError }}</div>

      <footer class="bottom">
        <div class="bottom__coords mono">{{ coordLabel }}</div>
        <div class="bottom__spacer" />
        <div class="bottom__scale">
          <div class="bottom__scale-bar" :style="{ width: `${scaleBar.width}px` }">
            <span /><span />
          </div>
          <span class="mono">{{ scaleBar.label }}</span>
        </div>
        <div class="bottom__compass" :title="`朝向 ${stats.headingDeg.toFixed(0)}°`">
          <svg viewBox="0 0 24 24" :style="{ transform: `rotate(${-stats.headingDeg}deg)` }">
            <path d="M12 2.6 15 12l-3 9.4L9 12Z" fill="currentColor" opacity=".9" />
            <path d="M12 2.6 9 12h6Z" fill="var(--accent)" />
          </svg>
          <span class="mono">N</span>
        </div>
        <div class="bottom__stats mono">
          <span>{{ stats.fps > 0 ? stats.fps : '—' }} FPS</span>
          <span>{{ (stats.triangles / 1000).toFixed(0) }}k 三角面</span>
          <span>{{ stats.calls }} draw</span>
        </div>
      </footer>

      <!-- 右上控件组（生产工具 + 场景工具统一一排） -->
      <div class="scene-toolbar">
        <button
          class="scene-toolbar__btn"
          :class="{ 'is-on': rightTab === 'modeling' }"
          type="button"
          title="BIM 建模（图纸 / 参数化）"
          @click="toggleRightTab('modeling')"
        >建模</button>
        <button
          class="scene-toolbar__btn"
          :class="{ 'is-on': rightTab === 'gis' }"
          type="button"
          title="GIS 功能"
          @click="toggleRightTab('gis')"
        >GIS</button>
        <button
          class="scene-toolbar__btn"
          :class="{ 'is-on': rightTab === 'fusion' }"
          type="button"
          title="多源数据融合"
          @click="toggleRightTab('fusion')"
        >融合</button>
        <span class="scene-toolbar__sep" />
        <button class="scene-toolbar__btn" type="button" @click="capture" title="保存截图">截图</button>
        <button class="scene-toolbar__btn" type="button" @click="resetCamera" title="复位视角">复位</button>
        <button class="scene-toolbar__btn" type="button" @click="openSetup" title="打开三维模型">模型</button>
      </div>

      <!-- ① BIM 建模面板 -->
      <BimModelingPanel
        v-if="rightTab === 'modeling'"
        :project-id="id"
        :project-name="project.name"
        :active-model-name="activeModel?.name ?? '地形底座'"
        :shapes="modeledShapes"
        @close="rightTab = null"
        @generated="onModeled"
        @remove="removeModeled"
      />

      <!-- ② GIS 工具面板 -->
      <GisToolsPanel
        v-if="rightTab === 'gis'"
        :project="project"
        :pick="pick"
        :contours="contours"
        :imagery-on="imageryOn"
        :imagery-state="imageryState"
        @close="rightTab = null"
        @toggle-contours="toggleContours"
        @toggle-imagery="toggleImagery"
        @reset-camera="resetCamera"
      />

      <!-- ③ 多源数据融合面板 -->
      <aside v-if="rightTab === 'fusion'" class="panel-right scroll-thin">
        <div class="panel-right__head">
          <span class="mono">多源数据融合</span>
          <button class="panel-right__close" @click="rightTab = null">×</button>
        </div>

        <button class="btn btn--primary btn--block" :disabled="fusionLoading" @click="refreshFusion">
          {{ fusionLoading ? '融合中…' : '刷新融合' }}
        </button>

        <div class="section-title section-title--gap">数据源（{{ fusionSources.length }}）</div>
        <div class="fusion-list">
          <div v-for="s in fusionSources" :key="s.id" class="fusion-item">
            <div class="fusion-item__head">
              <span class="fusion-item__kind mono" :class="`fusion-item__kind--${s.kind}`">{{ s.kind }}</span>
              <span class="fusion-item__name">{{ s.name }}</span>
              <button class="switch" :class="{ 'is-on': s.visible }" @click="s.visible = !s.visible" />
            </div>
            <div v-if="s.visible" class="fusion-item__body">
              <div class="ctrl">
                <div class="ctrl__head"><span>透明度</span><span class="mono ctrl__val">{{ Math.round(s.opacity * 100) }}%</span></div>
                <input v-model.number="s.opacity" class="range" type="range" min="0" max="1" step="0.05" />
              </div>
              <p class="mono fusion-item__meta">{{ s.meta }}</p>
            </div>
          </div>
        </div>

        <button class="btn btn--ghost btn--sm btn--block" style="margin-top: 10px">+ 添加数据源（CSV / GeoJSON / LAZ）</button>
      </aside>

      <!-- canvas 上的建模占位覆盖物（半透明棱柱 + 标注） -->
      <div v-if="modeledShapes.length" class="model-overlay">
        <div
          v-for="s in modeledShapes.slice(-6)"
          :key="s.id"
          class="model-prism"
          :class="`model-prism--${s.kind}`"
          :style="{ left: `${s.left}%`, top: `${s.top}%` }"
        >
          <span class="model-prism__tag mono">{{ s.name }}</span>
        </div>
      </div>

      <!-- 融合数据源叠加指示条（底部状态栏） -->
      <div v-if="fusionSources.some((s) => s.visible)" class="fusion-status mono">
        {{ fusionSources.filter((s) => s.visible).length }} / {{ fusionSources.length }} 源 ·
        {{ fusionSources.filter((s) => s.visible).map((s) => s.kind.toUpperCase()).join(' · ') }}
      </div>
    </template>
  </div>
</template>

<style scoped>
.scene-view {
  position: relative;
  height: 100%;
  overflow: hidden;
  background: #070a0e;
}
.scene-view__canvas {
  position: absolute;
  inset: 0;
}
.scene-toolbar {
  position: absolute;
  top: 14px;
  right: 14px;
  z-index: 20;
  display: flex;
  gap: 6px;
  padding: 6px;
  border: 1px solid rgba(148, 178, 208, 0.18);
  border-radius: 4px;
  background: rgba(8, 12, 16, 0.65);
  backdrop-filter: blur(8px);
}
.scene-toolbar__btn {
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.12em;
  padding: 5px 10px;
  color: var(--muted);
  border: 1px solid transparent;
  border-radius: 2px;
  background: transparent;
  cursor: pointer;
  transition: color 0.16s, border-color 0.16s, background 0.16s;
}
.scene-toolbar__btn:hover {
  color: var(--accent);
  border-color: rgba(242, 163, 60, 0.35);
  background: rgba(242, 163, 60, 0.08);
}
.scene-toolbar__btn.is-on {
  color: var(--accent);
  border-color: rgba(242, 163, 60, 0.45);
  background: rgba(242, 163, 60, 0.12);
}
.scene-toolbar__sep {
  width: 1px;
  height: 14px;
  background: var(--line);
  margin: 0 2px;
}
/* 场景模型切换（合并进 panel-left，避免独立浮动） */
.model-switch { padding: 4px 14px 12px; }
.model-switch__single {
  font-size: 11px;
  color: var(--accent);
  padding: 6px 10px;
  border: 1px dashed rgba(242, 163, 60, 0.35);
  border-radius: 2px;
  background: rgba(242, 163, 60, 0.05);
}
.model-switch__list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 200px;
  overflow-y: auto;
}
.model-switch__item {
  width: 100%;
  text-align: left;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.02);
  cursor: pointer;
  transition: color 0.16s, border-color 0.16s, background 0.16s;
}
.model-switch__item:hover {
  border-color: rgba(242, 163, 60, 0.35);
  background: rgba(255, 255, 255, 0.04);
}
.model-switch__item.is-on {
  border-color: rgba(242, 163, 60, 0.5);
  background: rgba(242, 163, 60, 0.1);
}
.model-switch__kind {
  font-size: 8px;
  letter-spacing: 0.12em;
  color: var(--muted-2);
  padding: 1px 5px;
  border: 1px solid var(--line);
  border-radius: 2px;
  flex-shrink: 0;
}
.model-switch__item.is-on .model-switch__kind {
  color: rgba(242, 163, 60, 0.9);
  border-color: rgba(242, 163, 60, 0.5);
}
.model-switch__name {
  font-size: 11px;
  color: var(--text-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.model-switch__item.is-on .model-switch__name { color: var(--text); }


/* ═══════════════════════════════════════════════════════ */
/* 右侧生产工具面板（建模 / GIS / 融合）                     */
/* ═══════════════════════════════════════════════════════ */
.panel-right {
  position: absolute;
  top: 54px;
  right: 14px;
  bottom: 14px;
  z-index: 19;
  width: 300px;
  display: flex;
  flex-direction: column;
  border: 1px solid rgba(148, 178, 208, 0.18);
  border-radius: 4px;
  background: rgba(8, 12, 16, 0.92);
  backdrop-filter: blur(10px);
  overflow-y: auto;
}
.panel-right__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px;
  border-bottom: 1px solid var(--line);
  font-size: 11px;
  color: var(--accent);
}
.panel-right__close {
  color: var(--muted);
  background: transparent;
  border: none;
  font-size: 18px;
  cursor: pointer;
  line-height: 1;
}
.panel-right__close:hover { color: var(--text); }

.section-title {
  padding: 12px 14px 6px;
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.2em;
  color: var(--muted-2);
}
.section-title--gap { margin-top: 6px; }

.ctrl { padding: 4px 14px 10px; }
.ctrl__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 4px;
  font-size: 11px;
  color: var(--text-dim);
}
.ctrl__val { color: var(--accent); }
.range { width: 100%; accent-color: var(--accent); }
.input, select.input {
  width: 100%;
  padding: 5px 8px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text);
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid var(--line);
  border-radius: 2px;
}

.ctrl-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 6px 14px;
  font-size: 11px;
  color: var(--text-dim);
}

.switch {
  width: 28px;
  height: 14px;
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.08);
  border: none;
  cursor: pointer;
  position: relative;
  transition: background 0.16s;
}
.switch::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #556;
  transition: left 0.16s, background 0.16s;
}
.switch.is-on { background: rgba(242, 163, 60, 0.35); }
.switch.is-on::after { left: 16px; background: var(--accent); }

.seg { display: flex; gap: 2px; }
.seg__btn {
  flex: 1;
  font-family: var(--font-mono);
  font-size: 10px;
  padding: 4px 0;
  color: var(--muted);
  background: rgba(255, 255, 255, 0.02);
  border: 1px solid var(--line);
  cursor: pointer;
}
.seg__btn:first-child { border-radius: 2px 0 0 2px; }
.seg__btn:last-child { border-radius: 0 2px 2px 0; }
.seg__btn.is-on {
  color: var(--accent);
  background: rgba(242, 163, 60, 0.08);
  border-color: rgba(242, 163, 60, 0.4);
}

.view-presets { margin: 4px 14px 8px; }

.btn--block { width: 100%; margin: 8px 0 0; }
.panel-right .btn--block { width: calc(100% - 28px); margin: 8px 14px 12px; }

.panel-note {
  padding: 0 14px 12px;
  font-size: 10px;
  color: var(--muted-2);
  line-height: 1.7;
}

/* 建模占位覆盖物（canvas 上） */
.model-overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 5;
}
.model-prism {
  position: absolute;
  width: 60px;
  height: 30px;
  border: 1.5px solid rgba(242, 163, 60, 0.7);
  border-radius: 2px;
  background: rgba(242, 163, 60, 0.1);
  box-shadow: 0 0 18px rgba(242, 163, 60, 0.25), inset 0 0 12px rgba(242, 163, 60, 0.15);
}
.model-prism--road {
  width: 120px; height: 18px;
  background: rgba(74, 144, 226, 0.12);
  border-color: rgba(74, 144, 226, 0.7);
}
.model-prism--bridge {
  width: 100px; height: 14px;
  background: rgba(217, 119, 6, 0.15);
  border-color: rgba(217, 119, 6, 0.7);
}
.model-prism--interchange {
  width: 70px; height: 70px; border-radius: 50%;
  background: rgba(155, 108, 220, 0.12);
  border-color: rgba(155, 108, 220, 0.7);
}
.model-prism--embankment {
  width: 110px; height: 16px;
  background: rgba(216, 161, 90, 0.14);
  border-color: rgba(216, 161, 90, 0.7);
}
.model-prism--culvert {
  width: 34px; height: 34px; border-radius: 50%;
  background: rgba(74, 144, 226, 0.12);
  border-color: rgba(74, 144, 226, 0.7);
}
.model-prism--tunnel {
  width: 90px; height: 24px;
  background: rgba(82, 196, 26, 0.12);
  border-color: rgba(82, 196, 26, 0.7);
}
.model-prism__tag {
  position: absolute;
  top: -16px;
  left: 0;
  max-width: 210px;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 9px;
  color: var(--accent);
  white-space: nowrap;
  text-shadow: 0 0 6px rgba(0, 0, 0, 0.9);
}

/* 融合 */
.fusion-list { padding: 0 14px; display: flex; flex-direction: column; gap: 8px; }
.fusion-item {
  border: 1px solid var(--line);
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.02);
}
.fusion-item__head {
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
}
.fusion-item__kind {
  font-size: 9px;
  padding: 2px 6px;
  border-radius: 2px;
  border: 1px solid var(--line);
  color: var(--muted);
}
.fusion-item__kind--dem { color: #4a90e2; border-color: rgba(74, 144, 226, 0.5); }
.fusion-item__kind--imagery { color: #52c41a; border-color: rgba(82, 196, 26, 0.5); }
.fusion-item__kind--vector { color: #f2a33c; border-color: rgba(242, 163, 60, 0.5); }
.fusion-item__kind--pointcloud { color: #9b6cdc; border-color: rgba(155, 108, 220, 0.5); }
.fusion-item__kind--traffic { color: #e54d42; border-color: rgba(229, 77, 66, 0.5); }
.fusion-item__name { font-size: 11px; color: var(--text-dim); }
.fusion-item__body {
  padding: 0 8px 8px;
  border-top: 1px dashed var(--line);
}
.fusion-item__meta {
  margin: 0;
  font-size: 9px;
  color: var(--muted-2);
}

/* 融合状态栏 */
.fusion-status {
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  z-index: 17;
  padding: 4px 14px;
  font-size: 10px;
  color: rgba(82, 196, 26, 0.85);
  background: rgba(8, 12, 16, 0.8);
  border: 1px solid rgba(82, 196, 26, 0.35);
  border-radius: 2px;
  backdrop-filter: blur(6px);
}

.scene-view__fail {
  position: absolute;
  inset: 0;
  display: grid;
  place-content: center;
  gap: 10px;
  text-align: center;
  background: radial-gradient(circle at 50% 40%, #0d131a, #070a0e 70%);
}
.scene-view__fail .display {
  font-size: 34px;
  margin: 0;
}
.scene-view__fail .mono {
  color: var(--muted);
  font-size: 11px;
  max-width: 520px;
}

/* 顶栏 */
.top {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 22px;
  padding: 14px 22px;
  background: linear-gradient(180deg, rgba(6, 10, 14, 0.92), rgba(6, 10, 14, 0));
}
.top__back {
  display: inline-flex;
  gap: 7px;
  align-items: center;
  font-family: var(--font-mono);
  font-size: 9.5px;
  letter-spacing: 0.14em;
  color: var(--muted);
  text-transform: uppercase;
  transition: color 0.16s;
}
.top__back:hover {
  color: var(--text);
}
.top__ident {
  min-width: 0;
}
.top__title {
  font-size: 24px;
  margin: 2px 0 0;
  line-height: 1.1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.top__chips {
  display: flex;
  gap: 6px;
  flex: 1;
  flex-wrap: wrap;
}
.top__chips .chip {
  background: rgba(8, 12, 16, 0.55);
  backdrop-filter: blur(6px);
}
.top__actions {
  display: flex;
  gap: 6px;
}
.top__actions .btn {
  background: rgba(8, 12, 16, 0.6);
  backdrop-filter: blur(6px);
}
.top__nav {
  display: flex;
  gap: 4px;
}
.top__nav-link {
  padding: 6px 12px;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--muted);
  border: 1px solid var(--line);
  border-radius: 2px;
  transition: color 0.16s, border-color 0.16s, background 0.16s;
}
.top__nav-link:hover {
  color: var(--accent);
  border-color: rgba(242, 163, 60, 0.4);
  background: var(--accent-soft);
}

/* 左侧控制面板 */
.panel-left {
  position: absolute;
  top: 78px;
  left: 20px;
  bottom: 66px;
  width: 268px;
  z-index: 15;
  padding: 16px 16px 20px;
  overflow-y: auto;
  background: rgba(10, 15, 20, 0.78);
  backdrop-filter: blur(14px);
  border: 1px solid var(--line);
  border-radius: 2px;
}
.section-title--gap {
  margin-top: 20px;
}
.ctrl {
  margin-bottom: 12px;
}
.ctrl__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  font-size: 11.5px;
  color: var(--text-dim);
  margin-bottom: 2px;
}
.ctrl__val {
  font-size: 10px;
  color: var(--muted);
  letter-spacing: 0.04em;
}
.ctrl__note {
  font-size: 9px;
  letter-spacing: 0.05em;
  color: var(--muted-2);
  margin: 0 0 12px;
}
.ctrl-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11.5px;
  color: var(--text-dim);
  padding: 6px 0;
}
.ctrl-row + .ctrl-row {
  border-top: 1px dashed rgba(148, 178, 208, 0.08);
}
.switch.is-disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.ctrl-row span.is-dim {
  color: var(--muted-2);
}
.btn--block {
  width: 100%;
  margin-top: 8px;
}
.panel-note {
  margin-top: 18px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
  font-size: 10.5px;
  line-height: 1.65;
  color: var(--muted-2);
}
.panel-note p:last-child {
  margin: 6px 0 0;
}

/* 天空装载 */
.sky-loading {
  position: absolute;
  top: 82px;
  right: 22px;
  z-index: 18;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 12px;
  background: rgba(8, 12, 16, 0.72);
  border: 1px solid var(--line);
  font-family: var(--font-mono);
  font-size: 9.5px;
  letter-spacing: 0.1em;
  color: var(--muted);
  backdrop-filter: blur(8px);
}
.sky-loading__dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--accent);
  animation: pulse 1.2s ease-in-out infinite;
}
@keyframes pulse {
  0%, 100% { opacity: 0.25; }
  50% { opacity: 1; }
}
.sky-error {
  position: absolute;
  top: 82px;
  right: 22px;
  z-index: 18;
  max-width: 320px;
  padding: 7px 12px;
  background: rgba(8, 12, 16, 0.72);
  border: 1px solid rgba(242, 163, 60, 0.35);
  font-size: 9.5px;
  color: #f2a33c;
}

/* 底栏 */
.bottom {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 20px;
  padding: 11px 22px;
  background: linear-gradient(0deg, rgba(6, 10, 14, 0.92), rgba(6, 10, 14, 0));
  font-size: 10px;
}
.bottom__coords {
  font-size: 10.5px;
  color: var(--text-dim);
  letter-spacing: 0.04em;
}
.bottom__spacer {
  flex: 1;
}
.bottom__scale {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--muted);
}
.bottom__scale-bar {
  position: relative;
  height: 8px;
  border-bottom: 1px solid rgba(230, 238, 247, 0.55);
}
.bottom__scale-bar span {
  position: absolute;
  bottom: 0;
  width: 1px;
  height: 6px;
  background: rgba(230, 238, 247, 0.55);
}
.bottom__scale-bar span:first-child {
  left: 0;
}
.bottom__scale-bar span:last-child {
  right: 0;
}
.bottom__compass {
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--text-dim);
}
.bottom__compass svg {
  width: 18px;
  height: 18px;
  transition: transform 0.2s linear;
}
.bottom__compass .mono {
  font-size: 9px;
  letter-spacing: 0.1em;
}
.bottom__stats {
  display: flex;
  gap: 14px;
  color: var(--muted-2);
  font-size: 9.5px;
  letter-spacing: 0.06em;
}

@media (max-width: 1180px) {
  .panel-left {
    width: 236px;
  }
  .top__chips {
    display: none;
  }
}
@media (max-width: 900px) {
  .panel-left {
    display: none;
  }
  .bottom__stats {
    display: none;
  }
}
</style>
