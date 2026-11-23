﻿<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { EnergyEnvKind } from '@/types'

interface EnergyDatasetImport {
  kind: EnergyEnvKind
  name: string
  resolution: string
  coverage: string
  note?: string
  confidence: number
  files: File[]
}

const props = defineProps<{
  open: boolean
  projectName: string
}>()

const emit = defineEmits<{
  close: []
  import: [payload: EnergyDatasetImport]
}>()

interface SourceMeta {
  kind: EnergyEnvKind
  label: string
  short: string
  desc: string
  accept: string
  resolution: string
  coverage: string
  hint: string
}

const SOURCES: SourceMeta[] = [
  {
    kind: 'satellite',
    label: '卫星影像',
    short: 'SAT',
    desc: '多光谱正射影像，用于建筑轮廓、道路与地类识别',
    accept: '.tif,.tiff,.img,.png,.jpg,.jpeg',
    resolution: '0.5 m/px',
    coverage: '项目全域',
    hint: '支持 GeoTIFF / IMG / PNG 整幅影像，也可仅登记在线影像服务地址',
  },
  {
    kind: 'aerial',
    label: '无人机航拍',
    short: 'UAV',
    desc: '倾斜摄影与正射影像，复核屋顶结构与遮挡',
    accept: '.jpg,.jpeg,.png,.tif,.osgb,.obj',
    resolution: '0.1 m/px',
    coverage: '核心厂区',
    hint: '支持航拍照片、正射拼接图与 OSGB / OBJ 倾斜模型包',
  },
  {
    kind: 'ground',
    label: '地面采集 / 点云',
    short: 'PLS',
    desc: '激光点云与移动测量，量测车位、净空与承载力',
    accept: '.las,.laz,.ply,.e57,.pcd',
    resolution: '3 cm 点间距',
    coverage: '道路与停车场',
    hint: '支持 LAS / LAZ / PLY / E57 点云，导入后参与净空与遮挡分析',
  },
  {
    kind: 'dem',
    label: 'DEM 高程',
    short: 'DEM',
    desc: '格网高程数据，用于坡度、坡向与地形遮挡分析',
    accept: '.tif,.tiff,.asc,.img,.dem',
    resolution: '2 m 格网',
    coverage: '项目范围',
    hint: '支持 GeoTIFF / ASCII Grid，坐标系需与项目一致（CGCS2000）',
  },
  {
    kind: 'drawing',
    label: '设计图纸',
    short: 'DWG',
    desc: '总平面图与光储充专项图，识别既有设施位置',
    accept: '.pdf,.dwg',
    resolution: '1:500 总平面',
    coverage: '光储充专项图',
    hint: '支持 PDF / DWG，导入后可在「图纸识别」中识别光伏、储能与充电设施',
  },
]

const kind = ref<EnergyEnvKind>('satellite')
const name = ref('')
const resolution = ref('')
const coverage = ref('')
const note = ref('')
const files = ref<File[]>([])
const dragging = ref(false)
const fileInput = ref<HTMLInputElement>()

const meta = computed(() => SOURCES.find((s) => s.kind === kind.value) ?? SOURCES[0])

function applyMeta() {
  name.value = `${meta.value.label} · ${new Date().toLocaleDateString('zh-CN')}`
  resolution.value = meta.value.resolution
  coverage.value = meta.value.coverage
  note.value = ''
  files.value = []
}

watch(kind, applyMeta)

watch(
  () => props.open,
  (open) => {
    if (open) {
      kind.value = 'satellite'
      applyMeta()
    }
  },
)

function pickFiles() {
  fileInput.value?.click()
}

function addFiles(list: FileList | null) {
  if (!list) return
  files.value = [...files.value, ...Array.from(list)]
}

function onDrop(event: DragEvent) {
  dragging.value = false
  addFiles(event.dataTransfer?.files ?? null)
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  addFiles(input.files)
  input.value = ''
}

function removeFile(index: number) {
  files.value = files.value.filter((_, i) => i !== index)
}

function formatSize(bytes: number) {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${bytes} B`
}

function submit() {
  if (!name.value.trim()) return
  emit('import', {
    kind: kind.value,
    name: name.value.trim(),
    resolution: resolution.value.trim() || meta.value.resolution,
    coverage: coverage.value.trim() || meta.value.coverage,
    note: note.value.trim() || meta.value.hint,
    confidence: 0.9,
    files: files.value,
  })
  emit('close')
}
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="imp-mask" @click.self="emit('close')">
      <div class="imp-dialog">
        <header class="imp-head">
          <div>
            <span class="eyebrow">MULTI-SOURCE IMPORT</span>
            <h3 class="display">多源数据导入</h3>
            <p class="mono imp-sub">{{ projectName }} · 卫星 / 航拍 / 点云 / DEM / 图纸统一入库</p>
          </div>
          <button class="imp-close" type="button" @click="emit('close')">×</button>
        </header>

        <div class="imp-body">
          <aside class="imp-sources">
            <div class="imp-sources__head mono">选择数据源类型</div>
            <button
              v-for="source in SOURCES"
              :key="source.kind"
              class="source"
              :class="{ 'is-on': kind === source.kind }"
              type="button"
              @click="kind = source.kind"
            >
              <span class="source__short mono">{{ source.short }}</span>
              <span class="source__main">
                <span class="source__label">{{ source.label }}</span>
                <span class="source__desc">{{ source.desc }}</span>
              </span>
            </button>
          </aside>

          <div class="imp-form scroll-thin">
            <div
              class="drop"
              :class="{ 'is-over': dragging }"
              @click="pickFiles"
              @dragover.prevent="dragging = true"
              @dragleave.prevent="dragging = false"
              @drop.prevent="onDrop"
            >
              <span class="drop__icon mono">＋</span>
              <span class="drop__title">拖入文件或点击选择</span>
              <span class="drop__hint mono">{{ meta.accept.replaceAll(',', ' / ') }}</span>
              <input ref="fileInput" type="file" multiple :accept="meta.accept" hidden @change="onFileChange" />
            </div>

            <ul v-if="files.length" class="file-list">
              <li v-for="(file, index) in files" :key="`${file.name}-${index}`" class="file">
                <span class="file__name">{{ file.name }}</span>
                <span class="file__size mono">{{ formatSize(file.size) }}</span>
                <button class="file__remove" type="button" @click="removeFile(index)">移除</button>
              </li>
            </ul>

            <div class="fields">
              <label class="field">
                <span class="mono">数据源名称</span>
                <input v-model="name" class="input" type="text" placeholder="如：江宁园区无人机航拍 2026-11" />
              </label>
              <div class="fields__row">
                <label class="field">
                  <span class="mono">分辨率</span>
                  <input v-model="resolution" class="input" type="text" />
                </label>
                <label class="field">
                  <span class="mono">覆盖范围</span>
                  <input v-model="coverage" class="input" type="text" />
                </label>
              </div>
              <label class="field">
                <span class="mono">备注 / 服务地址（可选）</span>
                <input v-model="note" class="input" type="text" :placeholder="meta.hint" />
              </label>
            </div>

            <p class="imp-tip mono">
              导入后的数据源将进入左侧「环境数据源」列表，并参与环境识别与三维场景叠加；
              设计图纸可直接进入图纸识别流程。
            </p>
          </div>
        </div>

        <footer class="imp-foot">
          <span class="mono imp-foot__note">当前类型：{{ meta.label }} · {{ files.length }} 个文件</span>
          <div class="imp-foot__actions">
            <button class="btn btn--ghost" type="button" @click="emit('close')">取消</button>
            <button class="btn btn--primary" type="button" :disabled="!name.trim()" @click="submit">导入数据源</button>
          </div>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.imp-mask {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(3, 6, 9, 0.78);
  backdrop-filter: blur(6px);
}
.imp-dialog {
  width: min(980px, 96vw);
  max-height: 90vh;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: #0b1118;
  box-shadow: 0 30px 70px rgba(0, 0, 0, 0.6);
  overflow: hidden;
}
.imp-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  padding: 16px 20px 12px;
  border-bottom: 1px solid var(--line);
}
.imp-head h3 {
  margin: 2px 0 4px;
  font-size: 22px;
}
.imp-sub {
  margin: 0;
  font-size: 10px;
  color: var(--muted-2);
  letter-spacing: 0.06em;
}
.imp-close {
  border: none;
  background: transparent;
  color: var(--muted);
  font-size: 26px;
  line-height: 1;
  cursor: pointer;
}
.imp-close:hover {
  color: var(--text);
}
.imp-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 268px 1fr;
}
.imp-sources {
  padding: 14px;
  border-right: 1px solid var(--line);
  overflow-y: auto;
}
.imp-sources__head {
  font-size: 9px;
  letter-spacing: 0.14em;
  color: var(--muted-2);
  margin-bottom: 8px;
}
.source {
  display: flex;
  gap: 9px;
  width: 100%;
  padding: 9px;
  margin-bottom: 6px;
  border: 1px solid var(--line);
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.02);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.16s, background 0.16s;
}
.source:hover {
  border-color: rgba(242, 163, 60, 0.35);
}
.source.is-on {
  border-color: rgba(242, 163, 60, 0.55);
  background: rgba(242, 163, 60, 0.08);
}
.source__short {
  flex: none;
  height: 20px;
  padding: 2px 5px;
  border: 1px solid var(--line);
  border-radius: 2px;
  font-size: 8px;
  color: var(--muted);
  letter-spacing: 0.08em;
}
.source.is-on .source__short {
  color: var(--accent);
  border-color: rgba(242, 163, 60, 0.4);
}
.source__main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.source__label {
  font-size: 12px;
  color: var(--text);
}
.source__desc {
  font-size: 9px;
  line-height: 1.5;
  color: var(--muted-2);
}
.imp-form {
  padding: 14px 18px;
  overflow-y: auto;
}
.drop {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 20px 12px;
  border: 1px dashed rgba(148, 178, 208, 0.35);
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.015);
  cursor: pointer;
  transition: border-color 0.16s, background 0.16s;
}
.drop:hover,
.drop.is-over {
  border-color: rgba(242, 163, 60, 0.6);
  background: rgba(242, 163, 60, 0.06);
}
.drop__icon {
  font-size: 18px;
  color: var(--accent);
}
.drop__title {
  font-size: 12px;
  color: var(--text-dim);
}
.drop__hint {
  font-size: 9px;
  color: var(--muted-2);
}
.file-list {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.file {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border: 1px solid var(--line);
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.02);
}
.file__name {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  color: var(--text-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.file__size {
  font-size: 9px;
  color: var(--muted-2);
}
.file__remove {
  border: none;
  background: transparent;
  color: var(--muted);
  font-size: 9.5px;
  cursor: pointer;
}
.file__remove:hover {
  color: #f87171;
}
.fields {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 14px;
}
.fields__row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.field .mono {
  font-size: 9px;
  letter-spacing: 0.06em;
  color: var(--muted-2);
}
.field .input {
  font-size: 11px;
}
.imp-tip {
  margin: 14px 0 0;
  padding-top: 10px;
  border-top: 1px dashed var(--line);
  font-size: 9px;
  line-height: 1.7;
  color: var(--muted-2);
}
.imp-foot {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 12px 20px;
  border-top: 1px solid var(--line);
}
.imp-foot__note {
  font-size: 9.5px;
  color: var(--muted-2);
}
.imp-foot__actions {
  margin-left: auto;
  display: flex;
  gap: 8px;
}
@media (max-width: 720px) {
  .imp-body {
    grid-template-columns: 1fr;
  }
  .imp-sources {
    display: flex;
    gap: 6px;
    padding: 8px;
    overflow-x: auto;
    border-right: none;
    border-bottom: 1px solid var(--line);
  }
  .imp-sources__head {
    display: none;
  }
  .source {
    min-width: 178px;
    margin-bottom: 0;
  }
}
</style>
