<script setup lang="ts">
import { computed, ref } from 'vue'
import { useAuthStore, ROLE_META } from '@/stores/auth'
import { useProjectsStore } from '@/stores/projects'
import type { DataScope, RoleKey, StudioUser } from '@/types'
import { toast } from '@/lib/toast'

const auth = useAuthStore()
const projectsStore = useProjectsStore()
projectsStore.init()

const query = ref('')
const roleFilter = ref<RoleKey | 'all'>('all')
const showAddModal = ref(false)

const roleKeys = Object.keys(ROLE_META) as RoleKey[]
const projects = computed(() => projectsStore.sorted)

const DATA_SCOPE_META: Record<DataScope, { label: string; hint: string }> = {
  all: { label: '全平台', hint: '可访问所有机构与项目数据' },
  org: { label: '本机构', hint: '仅可访问所属机构的数据' },
  project: { label: '指定项目', hint: '仅可访问已授权项目的数据' },
  self: { label: '仅本人', hint: '仅可访问本人创建的数据' },
}
const scopeKeys = Object.keys(DATA_SCOPE_META) as DataScope[]

const filteredUsers = computed(() => {
  const q = query.value.trim().toLowerCase()
  return auth.users.filter((u) => {
    if (roleFilter.value !== 'all' && u.primaryRole !== roleFilter.value) return false
    if (!q) return true
    return (
      u.name.toLowerCase().includes(q) ||
      u.title.toLowerCase().includes(q) ||
      (u.username ?? '').toLowerCase().includes(q)
    )
  })
})

const roleCount = computed(() => {
  const map: Record<string, number> = {}
  auth.users.forEach((u) => {
    map[u.primaryRole] = (map[u.primaryRole] ?? 0) + 1
  })
  return map
})

function changeRole(userId: string, role: RoleKey) {
  auth.setUserRole(userId, role)
  toast('角色已更新', 'ok')
}

function changeOrg(userId: string, orgId: string) {
  auth.setUserOrg(userId, orgId)
  toast('所属机构已更新', 'ok')
}

function removeUser(userId: string, name: string) {
  if (userId === auth.currentUserId) {
    toast('不能删除当前登录用户', 'warn')
    return
  }
  if (!window.confirm(`删除用户「${name}」？该操作不可恢复。`)) return
  if (auth.removeUser(userId)) {
    toast('用户已删除', 'warn')
  }
}

function changeProjectRole(userId: string, projectId: string, role: RoleKey) {
  auth.setUserProjectRole(userId, projectId, role)
  toast('项目权限已更新', 'ok')
}

function removeProjectRole(userId: string, projectId: string) {
  auth.removeUserProjectRole(userId, projectId)
  toast('已移除该项目权限', 'ok')
}

function scopeLabel(u: StudioUser) {
  return DATA_SCOPE_META[u.dataScope ?? 'project'].label
}

/* —— 新增用户表单 —— */
const form = ref({
  name: '',
  title: '',
  avatar: '👤',
  primaryRole: 'engineer' as RoleKey,
  orgId: auth.orgs[0]?.id ?? '',
  dataScope: 'project' as DataScope,
})

function resetForm() {
  form.value = {
    name: '',
    title: '',
    avatar: '👤',
    primaryRole: 'engineer',
    orgId: auth.orgs[0]?.id ?? '',
    dataScope: 'project',
  }
}

function submitAdd() {
  if (!form.value.name.trim()) {
    toast('请输入用户名', 'warn')
    return
  }
  if (!form.value.orgId) {
    toast('请选择所属机构', 'warn')
    return
  }
  const u = auth.addUser({
    name: form.value.name,
    title: form.value.title,
    avatar: form.value.avatar,
    primaryRole: form.value.primaryRole,
    orgId: form.value.orgId,
  })
  auth.setUserDataScope(u.id, form.value.dataScope)
  toast(`用户 ${form.value.name} 已创建`, 'ok')
  showAddModal.value = false
  resetForm()
}

/* —— 数据权限面板 —— */
const detailUserId = ref<string | null>(null)
const detailUser = computed(() => auth.users.find((u) => u.id === detailUserId.value))

function changeDetailScope(scope: DataScope) {
  if (!detailUser.value) return
  auth.setUserDataScope(detailUser.value.id, scope)
  toast(`数据权限已设为「${DATA_SCOPE_META[scope].label}」`, 'ok')
}

/* —— 编辑用户信息 —— */
const AVATAR_PRESETS = [
  '🛰', '🖥', '📐', '🧊', '🚗', '🛡', '🎯', '🏛',
  '⚖', '👁', '👤', '🧑‍💻', '🏗', '📊', '🔧', '🧭',
]
const editUserId = ref<string | null>(null)
const editForm = ref({
  name: '',
  username: '',
  title: '',
  avatar: '👤',
  dataScope: 'project' as DataScope,
  newPassword: '',
})

function openEdit(u: StudioUser) {
  editUserId.value = u.id
  editForm.value = {
    name: u.name,
    username: u.username ?? u.id,
    title: u.title,
    avatar: u.avatar,
    dataScope: u.dataScope ?? 'project',
    newPassword: '',
  }
}

function submitEdit() {
  if (!editUserId.value) return
  if (editForm.value.newPassword && editForm.value.newPassword.length < 6) {
    toast('新密码至少 6 位', 'warn')
    return
  }
  const res = auth.updateUserProfile(editUserId.value, {
    name: editForm.value.name,
    username: editForm.value.username,
    title: editForm.value.title,
    avatar: editForm.value.avatar,
  })
  if (!res.ok) {
    toast(res.error ?? '保存失败', 'warn')
    return
  }
  auth.setUserDataScope(editUserId.value, editForm.value.dataScope)
  if (editForm.value.newPassword) {
    const pwd = auth.resetUserPassword(editUserId.value, editForm.value.newPassword)
    if (!pwd.ok) {
      toast(pwd.error ?? '密码重置失败', 'warn')
      return
    }
  }
  toast(editForm.value.newPassword ? '用户信息与密码已更新' : '用户信息已更新', 'ok')
  editUserId.value = null
}
</script>

<template>
  <div class="admin-users">
    <div class="page-head">
      <div>
        <span class="eyebrow mono">USER MANAGEMENT</span>
        <h2 class="page-title">用户设置</h2>
        <p class="page-sub">账号 · 角色绑定 · 数据权限范围</p>
      </div>
      <button class="btn btn--primary" @click="showAddModal = true">＋ 新增用户</button>
    </div>

    <!-- 角色分布统计 -->
    <div class="stat-grid">
      <div
        v-for="rk in roleKeys"
        :key="rk"
        class="stat-card"
        :style="{ borderLeftColor: ROLE_META[rk].tone }"
      >
        <span class="stat-card__value mono" :style="{ color: ROLE_META[rk].tone }">{{ roleCount[rk] ?? 0 }}</span>
        <span class="stat-card__label">{{ ROLE_META[rk].label }}</span>
      </div>
    </div>

    <!-- 工具栏 -->
    <div class="toolbar">
      <label class="search">
        <span aria-hidden="true">⌕</span>
        <input v-model="query" type="search" placeholder="搜索姓名 / 账号 / 职位" />
      </label>
      <div class="filter-group">
        <button
          class="filter-btn"
          :class="{ 'is-on': roleFilter === 'all' }"
          @click="roleFilter = 'all'"
        >全部</button>
        <button
          v-for="rk in roleKeys"
          :key="rk"
          class="filter-btn"
          :class="{ 'is-on': roleFilter === rk }"
          @click="roleFilter = rk"
        >{{ ROLE_META[rk].label }}</button>
      </div>
    </div>

    <!-- 用户表格 -->
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th style="width: 48px"></th>
            <th>用户</th>
            <th>所属机构</th>
            <th>全局角色</th>
            <th>数据权限</th>
            <th>参与项目</th>
            <th style="width: 200px">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="u in filteredUsers" :key="u.id">
            <td>
              <span class="avatar">{{ u.avatar }}</span>
            </td>
            <td>
              <div class="cell-primary">{{ u.name }}</div>
              <div class="cell-sub muted">{{ u.title }}</div>
              <div class="cell-sub mono muted">@{{ u.username ?? u.id }}</div>
            </td>
            <td>
              <select class="mini-select" :value="u.orgId" @change="changeOrg(u.id, ($event.target as HTMLSelectElement).value)">
                <option v-for="o in auth.orgs" :key="o.id" :value="o.id">{{ o.shortName }}</option>
              </select>
            </td>
            <td>
              <select
                class="mini-select"
                :value="u.primaryRole"
                @change="changeRole(u.id, ($event.target as HTMLSelectElement).value as RoleKey)"
              >
                <option v-for="rk in roleKeys" :key="rk" :value="rk">{{ ROLE_META[rk].label }}</option>
              </select>
            </td>
            <td>
              <span class="chip" :class="{ 'chip--accent': (u.dataScope ?? 'project') === 'all' }">
                {{ scopeLabel(u) }}
              </span>
            </td>
            <td>
              <span class="chip">{{ u.projectRoles.length }} 个项目</span>
            </td>
            <td>
              <div class="row-actions">
                <button class="btn btn--sm" @click="openEdit(u)">编辑</button>
                <button class="btn btn--sm btn--ghost" @click="detailUserId = u.id">数据授权</button>
                <button
                  class="btn btn--sm btn--ghost btn--danger"
                  :disabled="u.id === auth.currentUserId"
                  @click="removeUser(u.id, u.name)"
                >删除</button>
              </div>
            </td>
          </tr>
          <tr v-if="!filteredUsers.length">
            <td colspan="7" class="empty-row">没有匹配的用户</td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- 新增用户模态框 -->
    <Teleport to="body">
      <div v-if="showAddModal" class="modal-mask" @click.self="showAddModal = false">
        <div class="modal">
          <div class="modal__head">
            <h3>新增用户</h3>
            <button class="modal__close" @click="showAddModal = false">×</button>
          </div>
          <div class="modal__body">
            <div class="form-row">
              <label>用户名</label>
              <input v-model="form.name" type="text" placeholder="如：李工" />
            </div>
            <div class="form-row">
              <label>职位 / 身份</label>
              <input v-model="form.title" type="text" placeholder="如：交通设计院 · 工程师" />
            </div>
            <div class="form-row">
              <label>头像 emoji</label>
              <input v-model="form.avatar" type="text" maxlength="2" placeholder="👤" />
            </div>
            <div class="form-row">
              <label>全局角色</label>
              <select v-model="form.primaryRole">
                <option v-for="rk in roleKeys" :key="rk" :value="rk">{{ ROLE_META[rk].label }}</option>
              </select>
            </div>
            <div class="form-row">
              <label>所属机构</label>
              <select v-model="form.orgId">
                <option v-for="o in auth.orgs" :key="o.id" :value="o.id">{{ o.name }}</option>
              </select>
            </div>
            <div class="form-row">
              <label>数据权限</label>
              <select v-model="form.dataScope">
                <option v-for="s in scopeKeys" :key="s" :value="s">{{ DATA_SCOPE_META[s].label }}</option>
              </select>
              <span class="field-hint">{{ DATA_SCOPE_META[form.dataScope].hint }}</span>
            </div>
          </div>
          <div class="modal__foot">
            <button class="btn btn--ghost" @click="showAddModal = false">取消</button>
            <button class="btn btn--primary" @click="submitAdd">创建</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 编辑用户信息模态框 -->
    <Teleport to="body">
      <div v-if="editUserId" class="modal-mask" @click.self="editUserId = null">
        <div class="modal">
          <div class="modal__head">
            <h3>编辑用户信息</h3>
            <button class="modal__close" @click="editUserId = null">×</button>
          </div>
          <div class="modal__body">
            <div class="form-row">
              <label>姓名</label>
              <input v-model="editForm.name" type="text" maxlength="20" placeholder="请输入姓名" />
            </div>
            <div class="form-row">
              <label>登录账号</label>
              <input v-model="editForm.username" type="text" maxlength="20" placeholder="3-20 位字母、数字或 _ . -" />
            </div>
            <div class="form-row">
              <label>职位 / 身份</label>
              <input v-model="editForm.title" type="text" maxlength="40" placeholder="如：交通设计院 · 工程师" />
            </div>
            <div class="form-row">
              <label>头像</label>
              <div class="avatar-grid">
                <button
                  v-for="a in AVATAR_PRESETS"
                  :key="a"
                  class="avatar-option"
                  :class="{ 'is-on': editForm.avatar === a }"
                  @click="editForm.avatar = a"
                >{{ a }}</button>
              </div>
              <input v-model="editForm.avatar" type="text" maxlength="4" placeholder="或输入自定义 emoji" />
            </div>
            <div class="form-row">
              <label>数据权限</label>
              <select v-model="editForm.dataScope">
                <option v-for="s in scopeKeys" :key="s" :value="s">{{ DATA_SCOPE_META[s].label }}</option>
              </select>
              <span class="field-hint">{{ DATA_SCOPE_META[editForm.dataScope].hint }}</span>
            </div>
            <div class="form-row">
              <label>重置密码</label>
              <input
                v-model="editForm.newPassword"
                type="password"
                autocomplete="new-password"
                placeholder="留空则不修改，至少 6 位"
              />
              <span class="field-hint">管理员重置无需旧密码，用户下次登录使用新密码</span>
            </div>
          </div>
          <div class="modal__foot">
            <button class="btn btn--ghost" @click="editUserId = null">取消</button>
            <button class="btn btn--primary" @click="submitEdit">保存</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 数据权限面板 -->
    <Teleport to="body">
      <div v-if="detailUser" class="modal-mask" @click.self="detailUserId = null">
        <div class="modal modal--wide">
          <div class="modal__head">
            <h3>数据权限 · {{ detailUser.name }}</h3>
            <button class="modal__close" @click="detailUserId = null">×</button>
          </div>
          <div class="modal__body">
            <div class="form-row">
              <label>数据范围</label>
              <select
                class="scope-select"
                :value="detailUser.dataScope ?? 'project'"
                @change="changeDetailScope(($event.target as HTMLSelectElement).value as DataScope)"
              >
                <option v-for="s in scopeKeys" :key="s" :value="s">{{ DATA_SCOPE_META[s].label }}</option>
              </select>
              <span class="field-hint">{{ DATA_SCOPE_META[detailUser.dataScope ?? 'project'].hint }}</span>
            </div>

            <template v-if="(detailUser.dataScope ?? 'project') === 'project'">
              <p class="hint">在「指定项目」范围内，为该用户分配可访问的项目及项目内角色。未列出的项目不可访问。</p>
              <div class="project-role-list">
                <div v-for="p in projects" :key="p.id" class="project-role-row">
                  <div class="pr-info">
                    <span class="pr-name">{{ p.name }}</span>
                    <span class="pr-code mono">{{ p.code }}</span>
                  </div>
                  <select
                    class="mini-select"
                    :value="detailUser.projectRoles.find(pr => pr.projectId === p.id)?.role ?? 'none'"
                    @change="(e) => {
                      const v = (e.target as HTMLSelectElement).value
                      if (v === 'none') removeProjectRole(detailUser!.id, p.id)
                      else changeProjectRole(detailUser!.id, p.id, v as RoleKey)
                    }"
                  >
                    <option value="none">— 未授权 —</option>
                    <option v-for="rk in roleKeys" :key="rk" :value="rk">{{ ROLE_META[rk].label }}</option>
                  </select>
                </div>
              </div>
            </template>
            <p v-else class="hint">
              当前范围为「{{ DATA_SCOPE_META[detailUser.dataScope ?? 'project'].label }}」，无需逐项目授权。
            </p>
          </div>
          <div class="modal__foot">
            <button class="btn btn--primary" @click="detailUserId = null">完成</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.admin-users {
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
  grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
  gap: 10px;
}
.stat-card {
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-left: 3px solid var(--line);
  background: var(--panel);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.stat-card__value {
  font-size: 22px;
  line-height: 1.1;
}
.stat-card__label {
  font-size: 11px;
  color: var(--muted);
}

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
  width: 260px;
  border: 1px solid var(--line);
  color: var(--muted);
  background: var(--panel);
}
.search:focus-within { border-color: var(--accent); color: var(--accent); }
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
  flex-wrap: wrap;
}
.filter-btn {
  padding: 7px 12px;
  font-size: 11px;
  color: var(--muted);
  transition: all 0.15s;
}
.filter-btn:hover { color: var(--text); }
.filter-btn.is-on { color: var(--accent); background: var(--accent-soft); }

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
.data-table tbody tr:hover { background: rgba(255, 255, 255, 0.02); }
.data-table tbody tr:last-child td { border-bottom: none; }

.avatar {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.06);
  font-size: 15px;
}
.cell-primary { color: var(--text); font-weight: 500; }
.cell-sub { font-size: 11px; margin-top: 2px; }
.muted { color: var(--muted); }

.mini-select {
  padding: 4px 8px;
  border: 1px solid var(--line);
  background: var(--bg-2);
  color: var(--text);
  font-size: 11px;
  border-radius: 2px;
  outline: none;
  cursor: pointer;
}
.mini-select:focus { border-color: var(--accent); }

.chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  font-family: var(--font-mono);
  font-size: 10px;
  border: 1px solid var(--line);
  color: var(--muted);
}
.chip--accent {
  color: var(--accent);
  border-color: rgba(242, 163, 60, 0.45);
  background: var(--accent-soft);
}

.row-actions { display: flex; gap: 6px; }
.btn--danger { color: var(--danger) !important; }
.btn--danger:hover { border-color: rgba(248, 113, 113, 0.5) !important; }
.btn:disabled { opacity: 0.4; cursor: not-allowed; }

.empty-row {
  text-align: center;
  padding: 40px;
  color: var(--muted);
  font-size: 13px;
}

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
.modal--wide { width: min(640px, 100%); }
.modal__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px 20px;
  border-bottom: 1px solid var(--line);
}
.modal__head h3 { margin: 0; font-size: 16px; font-weight: 600; }
.modal__close {
  width: 28px; height: 28px;
  font-size: 18px;
  color: var(--muted);
}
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
.form-row select {
  padding: 8px 10px;
  border: 1px solid var(--line);
  background: var(--bg-2);
  color: var(--text);
  font-size: 13px;
  outline: none;
}
.form-row input:focus,
.form-row select:focus { border-color: var(--accent); }

.avatar-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(40px, 1fr));
  gap: 6px;
  margin-bottom: 6px;
}
.avatar-option {
  height: 40px;
  display: grid;
  place-items: center;
  font-size: 18px;
  border: 1px solid var(--line);
  background: var(--bg-2);
  transition: border-color 0.15s, background 0.15s;
}
.avatar-option:hover {
  border-color: rgba(242, 163, 60, 0.4);
}
.avatar-option.is-on {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.field-hint {
  font-size: 10px;
  color: var(--muted-2);
}

.hint {
  margin: 0;
  font-size: 12px;
  color: var(--muted);
  line-height: 1.6;
}

.project-role-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 50vh;
  overflow-y: auto;
}
.project-role-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--line-soft);
}
.pr-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.pr-name {
  font-size: 12px;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pr-code {
  font-size: 10px;
  color: var(--muted-2);
}
</style>
