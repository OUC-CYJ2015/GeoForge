<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useProjectsStore } from '@/stores/projects'
import { useAuthStore } from '@/stores/auth'
import { MODE_HOME_ROUTE, useSystemStore } from '@/stores/system'
import type { Project, ProjectStatus } from '@/types'
import { fmtArea, fmtRelative } from '@/lib/geo'
import { crsById } from '@/lib/crs'
import { toast } from '@/lib/toast'

const router = useRouter()
const store = useProjectsStore()
const auth = useAuthStore()
const system = useSystemStore()
store.init()
system.init()

const query = ref('')
const statusFilter = ref<ProjectStatus | 'all'>('all')

const STATUS_META: Record<ProjectStatus, { label: string; cls: string }> = {
  ready: { label: '就绪', cls: 'is-ok' },
  downloading: { label: '下载中', cls: 'is-warn' },
  draft: { label: '草稿', cls: 'is-mute' },
  failed: { label: '失败', cls: 'is-error' },
}

const projects = computed(() => store.sorted)
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  return projects.value.filter((p) => {
    if (statusFilter.value !== 'all' && p.status !== statusFilter.value) return false
    if (!q) return true
    return (
      p.name.toLowerCase().includes(q) ||
      p.code.toLowerCase().includes(q) ||
      p.subtitle.toLowerCase().includes(q) ||
      p.tags.some((t) => t.toLowerCase().includes(q))
    )
  })
})

const stats = computed(() => {
  const list = projects.value
  return {
    total: list.length,
    ready: list.filter((p) => p.status === 'ready').length,
    downloading: list.filter((p) => p.status === 'downloading').length,
    draft: list.filter((p) => p.status === 'draft').length,
    failed: list.filter((p) => p.status === 'failed').length,
    area: list.reduce((s, p) => s + p.areaSqKm, 0),
    terrainTiles: list.reduce((s, p) => s + p.tiles.terrain, 0),
  }
})

function openProject(id: string) {
  router.push({ name: MODE_HOME_ROUTE[system.mode], params: { id } })
}

function removeProject(p: Project) {
  if (!window.confirm(`删除项目「${p.name}」？该操作不可恢复，关联的图纸、模型、仿真、报告将一并清除。`)) return
  store.remove(p.id)
  toast('项目已删除', 'warn')
}

function restartDownload(p: Project) {
  if (p.status === 'downloading') {
    toast('项目正在下载中', 'warn')
    return
  }
  store.startDownload(p.id)
  toast(`已重新提交下载：${p.name}`, 'ok')
}
</script>

<template>
  <div class="admin-projects">
    <div class="page-head">
      <div>
        <span class="eyebrow mono">PROJECT ADMINISTRATION</span>
        <h2 class="page-title">项目列表</h2>
        <p class="page-sub">全平台项目索引 · 状态监控 · 快速删除与重下</p>
      </div>
    </div>

    <!-- 统计卡片 -->
    <div class="stat-grid">
      <div class="stat-card">
        <span class="stat-card__value mono">{{ stats.total }}</span>
        <span class="stat-card__label">项目总数</span>
      </div>
      <div class="stat-card stat-card--ok">
        <span class="stat-card__value mono">{{ stats.ready }}</span>
        <span class="stat-card__label">就绪</span>
      </div>
      <div class="stat-card stat-card--warn">
        <span class="stat-card__value mono">{{ stats.downloading }}</span>
        <span class="stat-card__label">下载中</span>
      </div>
      <div class="stat-card stat-card--mute">
        <span class="stat-card__value mono">{{ stats.draft }}</span>
        <span class="stat-card__label">草稿</span>
      </div>
      <div class="stat-card stat-card--error">
        <span class="stat-card__value mono">{{ stats.failed }}</span>
        <span class="stat-card__label">失败</span>
      </div>
      <div class="stat-card">
        <span class="stat-card__value mono">{{ stats.area.toFixed(0) }}</span>
        <span class="stat-card__label">km² 覆盖</span>
      </div>
      <div class="stat-card">
        <span class="stat-card__value mono">{{ stats.terrainTiles.toLocaleString() }}</span>
        <span class="stat-card__label">地形瓦片</span>
      </div>
    </div>

    <!-- 工具栏 -->
    <div class="toolbar">
      <label class="search">
        <span aria-hidden="true">⌕</span>
        <input v-model="query" type="search" placeholder="搜索项目名称 / 编号 / 标签" />
      </label>
      <div class="filter-group">
        <button
          v-for="opt in (['all', 'ready', 'downloading', 'draft', 'failed'] as const)"
          :key="opt"
          class="filter-btn"
          :class="{ 'is-on': statusFilter === opt }"
          @click="statusFilter = opt"
        >
          {{ opt === 'all' ? '全部' : STATUS_META[opt].label }}
        </button>
      </div>
    </div>

    <!-- 项目表格 -->
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th style="width: 56px">#</th>
            <th>项目编号</th>
            <th>项目名称</th>
            <th>状态</th>
            <th>坐标系</th>
            <th>面积</th>
            <th>地形瓦片</th>
            <th>更新时间</th>
            <th style="width: 200px">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(p, i) in filtered" :key="p.id">
            <td class="mono muted">{{ String(i + 1).padStart(2, '0') }}</td>
            <td class="mono">{{ p.code }}</td>
            <td>
              <div class="cell-primary">{{ p.name }}</div>
              <div class="cell-sub muted">{{ p.subtitle }}</div>
            </td>
            <td>
              <span class="status" :class="STATUS_META[p.status].cls">
                {{ STATUS_META[p.status].label }}
                <template v-if="p.status === 'downloading'"> {{ p.progress }}%</template>
              </span>
            </td>
            <td class="mono">{{ crsById(p.crs).short }}</td>
            <td class="mono">{{ fmtArea(p.areaSqKm) }}</td>
            <td class="mono">{{ p.tiles.terrain.toLocaleString() }}</td>
            <td class="mono muted">{{ fmtRelative(p.updatedAt) }}</td>
            <td>
              <div class="row-actions">
                <button class="btn btn--sm" @click="openProject(p.id)">进入</button>
                <button
                  class="btn btn--sm btn--ghost"
                  :disabled="p.status === 'downloading'"
                  @click="restartDownload(p)"
                >
                  重下
                </button>
                <button class="btn btn--sm btn--ghost btn--danger" @click="removeProject(p)">删除</button>
              </div>
            </td>
          </tr>
          <tr v-if="!filtered.length">
            <td colspan="9" class="empty-row">没有匹配的项目</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.admin-projects {
  display: flex;
  flex-direction: column;
  gap: 20px;
}
.page-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
}
.page-title {
  font-family: var(--font-display);
  font-size: 26px;
  font-weight: 600;
  margin: 4px 0 2px;
}
.page-sub {
  margin: 0;
  font-size: 12px;
  color: var(--muted);
}

.stat-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: 10px;
}
.stat-card {
  padding: 14px 16px;
  border: 1px solid var(--line);
  background: var(--panel);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.stat-card__value {
  font-size: 22px;
  color: var(--text);
  line-height: 1.1;
}
.stat-card__label {
  font-size: 11px;
  color: var(--muted);
}
.stat-card--ok .stat-card__value { color: var(--ok); }
.stat-card--warn .stat-card__value { color: var(--accent); }
.stat-card--mute .stat-card__value { color: var(--muted); }
.stat-card--error .stat-card__value { color: var(--danger); }

.toolbar {
  display: flex;
  gap: 12px;
  align-items: center;
  flex-wrap: wrap;
}
.search {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  height: 34px;
  width: 280px;
  border: 1px solid var(--line);
  color: var(--muted);
  background: var(--panel);
}
.search:focus-within {
  border-color: var(--accent);
  color: var(--accent);
}
.search input {
  flex: 1;
  border: none;
  background: none;
  outline: none;
  font-size: 12px;
  color: var(--text);
}
.search input::placeholder { color: var(--muted-2); }

.filter-group {
  display: flex;
  gap: 2px;
  border: 1px solid var(--line);
  background: var(--panel);
}
.filter-btn {
  padding: 7px 14px;
  font-size: 11px;
  letter-spacing: 0.06em;
  color: var(--muted);
  transition: all 0.15s;
}
.filter-btn:hover { color: var(--text); }
.filter-btn.is-on {
  color: var(--accent);
  background: var(--accent-soft);
}

.table-wrap {
  border: 1px solid var(--line);
  background: var(--panel);
  overflow-x: auto;
}
.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.data-table th {
  text-align: left;
  padding: 10px 14px;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  color: var(--muted-2);
  text-transform: uppercase;
  border-bottom: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.015);
  white-space: nowrap;
}
.data-table td {
  padding: 10px 14px;
  border-bottom: 1px solid var(--line-soft);
  vertical-align: middle;
}
.data-table tbody tr:hover {
  background: rgba(255, 255, 255, 0.02);
}
.data-table tbody tr:last-child td {
  border-bottom: none;
}
.cell-primary {
  color: var(--text);
  font-weight: 500;
}
.cell-sub {
  font-size: 11px;
  margin-top: 2px;
}
.muted { color: var(--muted); }

.status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 8px;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.06em;
  border: 1px solid currentColor;
  color: var(--muted);
}
.status::before {
  content: '';
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: currentColor;
}
.status.is-ok { color: var(--ok); }
.status.is-warn { color: var(--accent); }
.status.is-error { color: var(--danger); }
.status.is-mute { color: var(--muted); }

.row-actions {
  display: flex;
  gap: 6px;
}
.btn--danger { color: var(--danger) !important; }
.btn--danger:hover { border-color: rgba(248, 113, 113, 0.5) !important; }
.btn:disabled { opacity: 0.4; cursor: not-allowed; }

.empty-row {
  text-align: center;
  padding: 40px;
  color: var(--muted);
  font-size: 13px;
}
</style>
