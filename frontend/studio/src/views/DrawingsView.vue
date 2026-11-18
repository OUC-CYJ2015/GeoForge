<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import { useProjectsStore } from '@/stores/projects'
import type { Drawing } from '@/types'
import { toast } from '@/lib/toast'

const route = useRoute()
const store = useProjectsStore()
store.init()

const id = computed(() => String(route.params.id))
const drawings = computed(() => store.drawingsOf(id.value))

const uploading = ref(false)
const filter = ref<'all' | 'pdf' | 'dwg'>('all')
const preview = ref<Drawing | null>(null)
const previewSrc = ref<string>('')
const previewLoading = ref(false)

const filtered = computed(() =>
  filter.value === 'all' ? drawings.value : drawings.value.filter((d) => d.format === filter.value),
)

function humanSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function onFiles(files: FileList | null) {
  if (!files || files.length === 0) return
  for (const f of Array.from(files)) {
    const lower = f.name.toLowerCase()
    if (!lower.endsWith('.pdf') && !lower.endsWith('.dwg')) {
      toast(`仅支持 PDF / DWG，跳过 ${f.name}`, 'warn')
      continue
    }
    store.addDrawing({
      projectId: id.value,
      name: f.name.replace(/\.[^.]+$/, ''),
      originalName: f.name,
      format: lower.endsWith('.pdf') ? 'pdf' : 'dwg',
      sizeBytes: f.size,
      category: '未分类',
      file: f,
    })
    toast(`已上传 ${f.name}`, 'ok')
  }
}

function onInput(e: Event) {
  onFiles((e.target as HTMLInputElement).files)
  ;(e.target as HTMLInputElement).value = ''
}

function remove(d: Drawing) {
  store.removeDrawing(d.id)
  if (preview.value?.id === d.id) preview.value = null
  toast('已删除图纸', 'ok')
}

async function openPreview(d: Drawing) {
  preview.value = d
  previewLoading.value = true
  // 优先：真实上传的 PDF（IndexedDB → blob URL → 原生 iframe）
  if (d.format === 'pdf') {
    let src: string | null = d.url ?? null
    if (!src) {
      // 刷新页面后 blob URL 失效，从 IndexedDB 重建
      src = await store.rebuildBlobUrl(d.id)
    }
    if (src) {
      previewSrc.value = src
    } else if (d.previewUrl) {
      // seed demo：canvas data URL
      previewSrc.value = d.previewUrl
    } else {
      previewSrc.value = ''
    }
  } else {
    // DWG：显示图层元数据占位
    previewSrc.value = ''
  }
  previewLoading.value = false
}

function closePreview() {
  preview.value = null
  previewSrc.value = ''
}

function downloadPreview() {
  if (!previewSrc.value || !preview.value) return
  const a = document.createElement('a')
  a.href = previewSrc.value
  a.download = preview.value.originalName || preview.value.name
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
}
</script>

<template>
  <div class="drawings">
    <section class="drawings__main scroll-thin">
      <div class="toolbar">
          <div class="toolbar__left">
            <h2 class="display">图纸库</h2>
            <span class="mono">{{ filtered.length }} / {{ drawings.length }} 份</span>
          </div>
          <div class="toolbar__right">
            <div class="seg">
              <button
                v-for="opt in [{ k: 'all', l: '全部' }, { k: 'pdf', l: 'PDF' }, { k: 'dwg', l: 'DWG' }]"
                :key="opt.k"
                class="seg__btn"
                :class="{ 'is-on': filter === opt.k }"
                @click="filter = opt.k as typeof filter"
              >
                {{ opt.l }}
              </button>
            </div>
            <button class="btn btn--primary" @click="($refs.fileInput as HTMLInputElement).click()" v-permission="'drawings.upload'">
              上传图纸
            </button>
            <input
              ref="fileInput"
              type="file"
              multiple
              accept=".pdf,.dwg"
              hidden
              @change="onInput"
            />
          </div>
        </div>

        <div
          class="dropzone"
          :class="{ 'is-active': uploading }"
          @dragover.prevent="uploading = true"
          @dragleave="uploading = false"
          @drop.prevent="uploading = false; onFiles(($event.dataTransfer as DataTransfer).files)"
          v-permission="'drawings.upload'"
        >
          <div class="dropzone__inner">
            <span class="dropzone__icon">📎</span>
            <p class="dropzone__title">拖拽 PDF / DWG 文件到此处</p>
            <p class="mono dropzone__hint">或点击右上角 “上传图纸” 按钮 · 多文件批量 · 单文件 ≤ 200 MB</p>
          </div>
        </div>

        <div v-if="filtered.length === 0" class="empty">
          <p class="display">暂无图纸</p>
          <p class="mono">上传第一份 PDF 或 DWG 图纸开始管理</p>
        </div>

        <div v-else class="grid">
          <article
            v-for="d in filtered"
            :key="d.id"
            class="card"
            :class="{ 'card--pdf': d.format === 'pdf', 'card--dwg': d.format === 'dwg' }"
            @click="openPreview(d)"
          >
            <div class="card__format">{{ d.format.toUpperCase() }}</div>
            <div class="card__body">
              <div class="card__head">
                <h3>{{ d.name }}</h3>
                <span
                  class="chip"
                  :class="
                    d.status === 'ready'
                      ? 'chip--ok'
                      : d.status === 'failed'
                        ? 'chip--warn'
                        : 'chip--muted'
                  "
                >
                  {{
                    d.status === 'ready'
                      ? '就绪'
                      : d.status === 'uploading'
                        ? '上传中'
                        : d.status === 'parsing'
                          ? '解析中'
                          : '失败'
                  }}
                </span>
              </div>
              <p class="mono card__sub">{{ d.originalName }} · {{ humanSize(d.sizeBytes) }}</p>
              <div class="card__meta mono">
                <span v-if="d.format === 'pdf'">
                  {{ d.pages ? `${d.pages} 页` : '— 页' }}
                </span>
                <span v-else-if="d.format === 'dwg'">
                  {{ d.layers ? `${d.layers.length} 图层` : '— 图层' }}
                </span>
                <span v-if="d.category">· {{ d.category }}</span>
                <span v-if="d.roadName">· {{ d.roadName }}</span>
              </div>
              <p v-if="d.notes" class="card__notes">{{ d.notes }}</p>
            </div>
            <div class="card__actions" @click.stop>
              <button class="btn btn--sm" @click="openPreview(d)">查看</button>
              <button class="btn btn--sm btn--ghost" @click="remove(d)" v-permission="'drawings.delete'">删除</button>
            </div>
          </article>
        </div>
      </section>

      <!-- 全屏居中预览模态 -->
      <Teleport to="body">
        <div v-if="preview" class="pv-overlay" @click.self="closePreview">
          <div class="pv-dialog">
            <header class="pv-head">
              <div class="pv-title">
                <span class="pv-format mono">{{ preview.format.toUpperCase() }}</span>
                <h3>{{ preview.name }}</h3>
              </div>
              <div class="pv-actions">
                <button
                  v-if="preview.format === 'pdf' && previewSrc"
                  class="btn btn--sm btn--ghost"
                  @click="downloadPreview"
                >下载</button>
                <button class="btn btn--sm" @click="closePreview">关闭</button>
              </div>
            </header>

            <div class="pv-body">
              <!-- PDF：真实 blob URL → 浏览器原生渲染（带工具栏/缩放/翻页） -->
              <iframe
                v-if="preview.format === 'pdf' && previewSrc && !previewSrc.startsWith('data:image')"
                :src="previewSrc"
                :title="preview.name"
                class="pv-iframe"
              />
              <!-- seed demo / canvas data URL：直接 img，居中显示 -->
              <div
                v-else-if="preview.format === 'pdf' && previewSrc.startsWith('data:image')"
                class="pv-img-wrap"
              >
                <img
                  :src="previewSrc"
                  :alt="preview.name"
                  class="pv-img"
                />
              </div>
              <!-- 加载中 -->
              <div v-else-if="previewLoading" class="pv-empty mono">加载中…</div>
              <!-- DWG 占位 -->
              <div v-else-if="preview.format === 'dwg'" class="pv-dwg">
                <p class="display">DWG 在线预览 · 待接入后端解析</p>
                <p class="pv-dwg-desc">
                  DWG 文件已解析图层元数据，但浏览器端暂无 CAD 在线渲染器。下一步接入 LibreDWG SDK 将矢量图层
                  渲染为 Canvas 叠加显示（道路中心线 / 车道线 / 路基边界）。
                </p>
                <div class="pv-dwg-layers mono">
                  <span v-for="(l, i) in (preview.layers ?? [])" :key="i">{{ l }}</span>
                  <span v-if="!preview.layers?.length">— 图层数据待解析 —</span>
                </div>
                <button
                  v-if="preview.url"
                  class="btn btn--ghost"
                  @click="downloadPreview"
                >下载原始文件</button>
              </div>
              <!-- 都没有 -->
              <div v-else class="pv-empty mono">暂无预览</div>
            </div>
          </div>
        </div>
      </Teleport>
    </div>
</template>

<style scoped>
.drawings {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.drawings__main {
  padding: 22px 30px 30px;
  overflow-y: auto;
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 18px;
  gap: 16px;
}
.toolbar__left {
  display: flex;
  align-items: baseline;
  gap: 14px;
}
.toolbar__left .display {
  font-size: 22px;
}
.toolbar__left .mono {
  color: var(--muted-2);
  font-size: 11px;
}
.toolbar__right {
  display: flex;
  align-items: center;
  gap: 10px;
}
.seg {
  display: inline-flex;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow: hidden;
}
.seg__btn {
  padding: 7px 14px;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  color: var(--muted);
  border-right: 1px solid var(--line);
}
.seg__btn:last-child {
  border-right: none;
}
.seg__btn:hover {
  color: var(--text);
}
.seg__btn.is-on {
  color: var(--accent);
  background: var(--accent-soft);
}

.dropzone {
  border: 1px dashed rgba(242, 163, 60, 0.35);
  border-radius: var(--radius);
  background: rgba(242, 163, 60, 0.04);
  margin-bottom: 22px;
  transition: border-color 0.16s, background 0.16s;
}
.dropzone.is-active {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.dropzone__inner {
  padding: 22px;
  text-align: center;
}
.dropzone__icon {
  font-size: 22px;
  color: var(--accent);
}
.dropzone__title {
  font-size: 14px;
  color: var(--text-dim);
  margin: 6px 0 4px;
}
.dropzone__hint {
  font-size: 10px;
  color: var(--muted-2);
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
  gap: 14px;
}
.card {
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: linear-gradient(180deg, rgba(14, 20, 28, 0.6), rgba(10, 15, 20, 0.6));
  display: grid;
  grid-template-columns: 46px 1fr auto;
  grid-template-rows: auto auto;
  gap: 10px 12px;
  padding: 14px 14px 12px;
  cursor: pointer;
  transition: border-color 0.16s, transform 0.16s;
}
.card:hover {
  border-color: rgba(242, 163, 60, 0.35);
  transform: translateY(-1px);
}
.card__format {
  grid-row: 1 / 3;
  display: grid;
  place-items: center;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.14em;
  border: 1px solid var(--line);
  border-radius: 2px;
  color: var(--muted);
  background: rgba(255, 255, 255, 0.02);
}
.card--pdf .card__format {
  color: #f87171;
  border-color: rgba(248, 113, 113, 0.3);
}
.card--dwg .card__format {
  color: #7fb7c9;
  border-color: rgba(127, 183, 201, 0.3);
}
.card__body {
  min-width: 0;
  grid-column: 2 / 4;
}
.card__head {
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: space-between;
}
.card__head h3 {
  margin: 0;
  font-size: 14px;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.card__sub {
  margin: 3px 0 4px;
  font-size: 10px;
  color: var(--muted-2);
}
.card__meta {
  font-size: 10px;
  color: var(--muted);
  letter-spacing: 0.04em;
}
.card__notes {
  margin: 6px 0 0;
  font-size: 11px;
  color: var(--text-dim);
  font-style: italic;
}
.card__actions {
  grid-column: 2 / 4;
  display: flex;
  gap: 6px;
  justify-content: flex-end;
  border-top: 1px dashed var(--line);
  padding-top: 10px;
}

.empty {
  padding: 80px 30px;
  text-align: center;
  color: var(--muted);
}
.empty .display {
  font-size: 22px;
  color: var(--muted);
}
.empty .mono {
  font-size: 10px;
  margin-top: 6px;
}

/* ===== 全屏居中预览模态 ===== */
.pv-overlay {
  position: fixed;
  inset: 0;
  z-index: 9000;
  display: grid;
  place-items: center;
  padding: 28px;
  background: rgba(4, 7, 11, 0.82);
  backdrop-filter: blur(12px);
}
.pv-dialog {
  width: 100%;
  max-width: 1280px;
  height: 100%;
  max-height: calc(100vh - 56px);
  display: flex;
  flex-direction: column;
  border: 1px solid rgba(148, 178, 208, 0.22);
  border-radius: 6px;
  background: rgba(10, 15, 20, 0.96);
  box-shadow: 0 32px 80px rgba(0, 0, 0, 0.7);
  overflow: hidden;
}
.pv-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 20px;
  border-bottom: 1px solid var(--line);
  gap: 12px;
  flex-shrink: 0;
}
.pv-title {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.pv-format {
  font-size: 10px;
  letter-spacing: 0.14em;
  padding: 3px 10px;
  border: 1px solid var(--line);
  border-radius: 2px;
  color: var(--muted);
}
.pv-title h3 {
  margin: 0;
  font-size: 14px;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pv-actions {
  display: flex;
  gap: 6px;
  flex-shrink: 0;
}
.pv-body {
  flex: 1;
  min-height: 0;
  position: relative;
  background: #0e141a;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.pv-iframe {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: none;
  background: #fff;
}
.pv-img-wrap {
  width: 100%;
  height: 100%;
  padding: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: auto;
}
.pv-img {
  display: block;
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  margin: auto;
  box-shadow: 0 4px 24px rgba(0, 0, 0, 0.45);
  border-radius: 2px;
}
.pv-empty {
  color: var(--muted-2);
  background: transparent;
}
.pv-dwg {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 40px;
  text-align: center;
  color: var(--text-dim);
  max-width: 480px;
}
.pv-dwg .display {
  font-size: 20px;
  color: var(--text);
}
.pv-dwg-desc {
  font-size: 12px;
  line-height: 1.7;
  color: var(--muted);
}
.pv-dwg-layers {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  justify-content: center;
  font-size: 10px;
  color: var(--accent);
  padding: 10px 16px;
  border-top: 1px dashed var(--line);
  border-bottom: 1px dashed var(--line);
  margin: 6px 0;
}
.pv-dwg-layers span {
  padding: 3px 8px;
  border: 1px solid rgba(242, 163, 60, 0.3);
  border-radius: 2px;
  background: rgba(242, 163, 60, 0.06);
}
</style>
