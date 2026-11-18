<script setup lang="ts">
import { computed, ref } from 'vue'
import { useAuthStore, ORG_KIND_META } from '@/stores/auth'
import type { Organization } from '@/types'
import { fmtRelative } from '@/lib/geo'
import { toast } from '@/lib/toast'

const auth = useAuthStore()

const showAddModal = ref(false)
const editingId = ref<string | null>(null)

const kindKeys = Object.keys(ORG_KIND_META) as Organization['kind'][]

const orgUserCount = computed(() => {
  const map: Record<string, number> = {}
  auth.users.forEach((u) => {
    map[u.orgId] = (map[u.orgId] ?? 0) + 1
  })
  return map
})

const stats = computed(() => ({
  total: auth.orgs.length,
  active: auth.orgs.filter((o) => o.active).length,
  users: auth.users.length,
}))

function openEdit(org: Organization) {
  editingId.value = org.id
  Object.assign(form, {
    name: org.name,
    shortName: org.shortName,
    kind: org.kind,
    contact: org.contact ?? '',
    phone: org.phone ?? '',
    note: org.note ?? '',
    active: org.active,
  })
  showAddModal.value = true
}

function openAdd() {
  editingId.value = null
  Object.assign(form, {
    name: '',
    shortName: '',
    kind: 'design' as Organization['kind'],
    contact: '',
    phone: '',
    note: '',
    active: true,
  })
  showAddModal.value = true
}

const form = ref({
  name: '',
  shortName: '',
  kind: 'design' as Organization['kind'],
  contact: '',
  phone: '',
  note: '',
  active: true,
})

function submit() {
  if (!form.value.name.trim()) {
    toast('请输入机构名称', 'warn')
    return
  }
  if (!form.value.shortName.trim()) {
    toast('请输入机构简称', 'warn')
    return
  }
  if (editingId.value) {
    auth.updateOrg(editingId.value, { ...form.value })
    toast('机构已更新', 'ok')
  } else {
    auth.addOrg({ ...form.value })
    toast('机构已创建', 'ok')
  }
  showAddModal.value = false
}

function removeOrg(org: Organization) {
  const count = orgUserCount.value[org.id] ?? 0
  if (count > 0) {
    toast(`该机构下仍有 ${count} 名用户，无法删除`, 'warn')
    return
  }
  if (!window.confirm(`删除机构「${org.name}」？`)) return
  if (auth.removeOrg(org.id)) {
    toast('机构已删除', 'warn')
  }
}

function toggleActive(org: Organization) {
  auth.toggleOrgActive(org.id)
  toast(org.active ? '机构已停用' : '机构已启用', 'ok')
}
</script>

<template>
  <div class="admin-org">
    <div class="page-head">
      <div>
        <span class="eyebrow mono">ORGANIZATION MANAGEMENT</span>
        <h2 class="page-title">机构设置</h2>
        <p class="page-sub">组织机构维护 · 启用停用 · 删除校验</p>
      </div>
      <button class="btn btn--primary" @click="openAdd">＋ 新增机构</button>
    </div>

    <!-- 统计 -->
    <div class="stat-grid">
      <div class="stat-card">
        <span class="stat-card__value mono">{{ stats.total }}</span>
        <span class="stat-card__label">机构总数</span>
      </div>
      <div class="stat-card stat-card--ok">
        <span class="stat-card__value mono">{{ stats.active }}</span>
        <span class="stat-card__label">启用中</span>
      </div>
      <div class="stat-card stat-card--mute">
        <span class="stat-card__value mono">{{ stats.total - stats.active }}</span>
        <span class="stat-card__label">已停用</span>
      </div>
      <div class="stat-card">
        <span class="stat-card__value mono">{{ stats.users }}</span>
        <span class="stat-card__label">关联用户</span>
      </div>
    </div>

    <!-- 机构卡片列表 -->
    <div class="org-grid">
      <div
        v-for="org in auth.orgs"
        :key="org.id"
        class="org-card"
        :class="{ 'is-disabled': !org.active }"
      >
        <div class="org-card__head">
          <div class="org-card__kind" :style="{ color: ORG_KIND_META[org.kind].tone, borderColor: ORG_KIND_META[org.kind].tone }">
            {{ ORG_KIND_META[org.kind].label }}
          </div>
          <span class="org-card__status" :class="org.active ? 'is-on' : 'is-off'">
            {{ org.active ? '启用' : '停用' }}
          </span>
        </div>
        <h3 class="org-card__name">{{ org.name }}</h3>
        <p class="org-card__short muted">简称：{{ org.shortName }}</p>

        <div class="org-card__meta">
          <div v-if="org.contact" class="meta-item">
            <span class="meta-label">联系人</span>
            <span class="meta-value">{{ org.contact }}</span>
          </div>
          <div v-if="org.phone" class="meta-item">
            <span class="meta-label">电话</span>
            <span class="meta-value mono">{{ org.phone }}</span>
          </div>
          <div class="meta-item">
            <span class="meta-label">用户数</span>
            <span class="meta-value mono">{{ orgUserCount[org.id] ?? 0 }}</span>
          </div>
          <div class="meta-item">
            <span class="meta-label">创建</span>
            <span class="meta-value mono">{{ fmtRelative(org.createdAt) }}</span>
          </div>
        </div>

        <p v-if="org.note" class="org-card__note">{{ org.note }}</p>

        <div class="org-card__actions">
          <button class="btn btn--sm" @click="openEdit(org)">编辑</button>
          <button
            class="btn btn--sm btn--ghost"
            @click="toggleActive(org)"
          >{{ org.active ? '停用' : '启用' }}</button>
          <button
            class="btn btn--sm btn--ghost btn--danger"
            :disabled="(orgUserCount[org.id] ?? 0) > 0"
            @click="removeOrg(org)"
          >删除</button>
        </div>
      </div>
    </div>

    <!-- 新增/编辑模态框 -->
    <Teleport to="body">
      <div v-if="showAddModal" class="modal-mask" @click.self="showAddModal = false">
        <div class="modal">
          <div class="modal__head">
            <h3>{{ editingId ? '编辑机构' : '新增机构' }}</h3>
            <button class="modal__close" @click="showAddModal = false">×</button>
          </div>
          <div class="modal__body">
            <div class="form-row">
              <label>机构名称</label>
              <input v-model="form.name" type="text" placeholder="如：嘉兴市交通规划设计研究院" />
            </div>
            <div class="form-row">
              <label>机构简称</label>
              <input v-model="form.shortName" type="text" placeholder="如：交通设计院" />
            </div>
            <div class="form-row">
              <label>机构类型</label>
              <select v-model="form.kind">
                <option v-for="k in kindKeys" :key="k" :value="k">{{ ORG_KIND_META[k].label }}</option>
              </select>
            </div>
            <div class="form-row">
              <label>联系人</label>
              <input v-model="form.contact" type="text" placeholder="可选" />
            </div>
            <div class="form-row">
              <label>联系电话</label>
              <input v-model="form.phone" type="text" placeholder="可选" />
            </div>
            <div class="form-row">
              <label>备注</label>
              <textarea v-model="form.note" rows="3" placeholder="可选"></textarea>
            </div>
            <label class="checkbox-row">
              <input type="checkbox" v-model="form.active" />
              <span>启用该机构（停用后该机构用户无法登录）</span>
            </label>
          </div>
          <div class="modal__foot">
            <button class="btn btn--ghost" @click="showAddModal = false">取消</button>
            <button class="btn btn--primary" @click="submit">{{ editingId ? '保存' : '创建' }}</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.admin-org {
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
.stat-card__value { font-size: 22px; color: var(--text); line-height: 1.1; }
.stat-card__label { font-size: 11px; color: var(--muted); }
.stat-card--ok .stat-card__value { color: var(--ok); }
.stat-card--mute .stat-card__value { color: var(--muted); }

.org-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
  gap: 14px;
}
.org-card {
  padding: 16px;
  border: 1px solid var(--line);
  background: var(--panel);
  display: flex;
  flex-direction: column;
  gap: 10px;
  transition: border-color 0.16s;
}
.org-card:hover { border-color: rgba(148, 178, 208, 0.3); }
.org-card.is-disabled { opacity: 0.55; }

.org-card__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.org-card__kind {
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.06em;
  padding: 2px 8px;
  border: 1px solid;
}
.org-card__status {
  font-size: 10px;
  padding: 2px 8px;
  border: 1px solid var(--line);
  color: var(--muted);
}
.org-card__status.is-on { color: var(--ok); border-color: rgba(74, 222, 128, 0.4); }
.org-card__status.is-off { color: var(--muted-2); }

.org-card__name {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
}
.org-card__short {
  margin: 0;
  font-size: 11px;
}
.muted { color: var(--muted); }

.org-card__meta {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px dashed var(--line);
}
.meta-item {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.meta-label {
  font-size: 9px;
  letter-spacing: 0.08em;
  color: var(--muted-2);
  text-transform: uppercase;
}
.meta-value {
  font-size: 12px;
  color: var(--text-dim);
}

.org-card__note {
  margin: 0;
  font-size: 11px;
  color: var(--muted);
  line-height: 1.5;
  padding: 8px 10px;
  background: rgba(255, 255, 255, 0.02);
  border-left: 2px solid var(--line);
}

.org-card__actions {
  display: flex;
  gap: 6px;
  margin-top: auto;
}
.btn--danger { color: var(--danger) !important; }
.btn--danger:hover { border-color: rgba(248, 113, 113, 0.5) !important; }
.btn:disabled { opacity: 0.4; cursor: not-allowed; }

/* 模态框 */
.modal-mask {
  position: fixed;
  inset: 0;
  background: rgba(2, 5, 8, 0.65);
  backdrop-filter: blur(4px);
  z-index: 2000;
  display: grid;
  place-items: center;
  padding: 20px;
}
.modal {
  width: min(480px, 100%);
  background: var(--panel-2);
  border: 1px solid var(--line);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.6);
  display: flex;
  flex-direction: column;
  max-height: 90vh;
}
.modal__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px 20px;
  border-bottom: 1px solid var(--line);
}
.modal__head h3 { margin: 0; font-size: 16px; font-weight: 600; }
.modal__close { width: 28px; height: 28px; font-size: 18px; color: var(--muted); }
.modal__close:hover { color: var(--text); }
.modal__body {
  padding: 18px 20px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.modal__foot {
  padding: 14px 20px;
  border-top: 1px solid var(--line);
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.form-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.form-row label {
  font-size: 11px;
  color: var(--muted);
  letter-spacing: 0.04em;
}
.form-row input,
.form-row select,
.form-row textarea {
  padding: 8px 10px;
  border: 1px solid var(--line);
  background: var(--bg-2);
  color: var(--text);
  font-size: 13px;
  outline: none;
  resize: vertical;
}
.form-row input:focus,
.form-row select:focus,
.form-row textarea:focus { border-color: var(--accent); }

.checkbox-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-dim);
  cursor: pointer;
}
.checkbox-row input { accent-color: var(--accent); }
</style>
