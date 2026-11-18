<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import { useProjectsStore } from '@/stores/projects'
import ProjectShell from '@/components/ProjectShell.vue'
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

function openPreview(d: Drawing) {
  preview.value = d
}
</script>

<template>
  <ProjectShell>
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

      <aside v-if="preview" class="preview scroll-thin">
        <header class="preview__head">
          <h3>{{ preview.name }}</h3>
          <button class="btn btn--sm" @click="preview = null">关闭</button>
        </header>
        <div class="preview__frame">
          <iframe
            v-if="preview.url"
            :src="preview.format === 'pdf' ? preview.url : 'about:blank'"
            :title="preview.name"
          />
          <div v-else class="preview__empty mono">无本地预览</div>
          <div
            v-if="preview.format === 'dwg' && !preview.previewUrl"
            class="preview__dwg-note"
          >
            <p class="display">DWG 在线预览</p>
            <p>DWG 文件已解析图层，但当前浏览器环境尚未内置在线渲染器。可导出为 PDF 后预览，或由后端服务转换。</p>
            <p class="mono">图层：{{ preview.layers?.join('、') ?? '—' }}</p>
          </div>
        </div>
      </aside>
    </div>
  </ProjectShell>
</template>

<style scoped>
.drawings {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 0;
  height: 100%;
  transition: grid-template-columns 0.24s ease;
}
.drawings:has(.preview) {
  grid-template-columns: minmax(0, 1fr) 420px;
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

.preview {
  border-left: 1px solid var(--line);
  background: rgba(8, 12, 16, 0.6);
  display: flex;
  flex-direction: column;
}
.preview__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 18px;
  border-bottom: 1px solid var(--line);
}
.preview__head h3 {
  margin: 0;
  font-size: 14px;
}
.preview__frame {
  flex: 1;
  min-height: 0;
  position: relative;
  overflow: hidden;
}
.preview__frame iframe {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: none;
  background: #fff;
}
.preview__empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: var(--muted-2);
}
.preview__dwg-note {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 30px;
  text-align: center;
  gap: 8px;
  color: var(--text-dim);
}
.preview__dwg-note .display {
  font-size: 22px;
}
.preview__dwg-note .mono {
  font-size: 10px;
  color: var(--muted);
}
</style>
