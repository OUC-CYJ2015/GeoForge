<script setup lang="ts">
import { computed, ref } from 'vue'
import { useAuthStore, ROLE_META } from '@/stores/auth'
import { useSystemStore } from '@/stores/system'
import { PERMS } from '@/types'
import type { PermissionKey, ProductMode, RoleKey } from '@/types'
import { toast } from '@/lib/toast'

const auth = useAuthStore()
const system = useSystemStore()
system.init()

const roleKeys = Object.keys(ROLE_META) as RoleKey[]
const selectedRole = ref<RoleKey>('system_admin')

const roleUserCount = computed(() => {
  const map: Record<string, number> = {}
  auth.users.forEach((u) => {
    map[u.primaryRole] = (map[u.primaryRole] ?? 0) + 1
  })
  return map
})

interface PermGroup {
  key: string
  label: string
  hint: string
  perms: PermissionKey[]
  /** 仅在这些产品线展示；不填表示两个系统通用 */
  modes?: ProductMode[]
}

const HIGHWAY_ONLY: ProductMode[] = ['highway']

/** 功能模块 → 权限项 */
const PERM_GROUPS: PermGroup[] = [
  {
    key: 'drawings',
    label: '图纸管理',
    hint: '图纸上传、解析与分类维护',
    modes: HIGHWAY_ONLY,
    perms: ['drawings.view', 'drawings.upload', 'drawings.parse', 'drawings.edit_category', 'drawings.delete'],
  },
  {
    key: 'models',
    label: '三维模型',
    hint: '建模、参数编辑与场景同步',
    modes: HIGHWAY_ONLY,
    perms: ['models.view', 'models.create', 'models.edit', 'models.delete', 'models.sync_scene'],
  },
  {
    key: 'simulation',
    label: '驾驶仿真',
    hint: '工况生成与 L4 仿真运行',
    modes: HIGHWAY_ONLY,
    perms: [
      'simulation.view',
      'simulation.generate_scenario',
      'simulation.run',
      'simulation.cancel',
      'simulation.delete',
    ],
  },
  {
    key: 'safety',
    label: '安全评价',
    hint: '报告生成、编辑与导出',
    modes: HIGHWAY_ONLY,
    perms: [
      'safety.view',
      'safety.generate_report',
      'safety.edit_report',
      'safety.delete_report',
      'safety.export_pdf',
      'safety.export_json',
    ],
  },
  {
    key: 'newenergy',
    label: '新能源总图',
    hint: '环境识别、智能布局、图纸识别与方案导出',
    modes: ['newenergy'],
    perms: [
      'newenergy.view',
      'newenergy.analyze_env',
      'newenergy.generate_layout',
      'newenergy.edit_layout',
      'newenergy.import_drawing',
      'newenergy.export_scheme',
    ],
  },
  {
    key: 'project',
    label: '项目基础',
    hint: '项目信息、地形下载与成员管理',
    perms: ['project.view', 'project.download_terrain', 'project.manage_members', 'project.manage_config'],
  },
  {
    key: 'approval',
    label: '审批流程',
    hint: '图纸合规、模型就绪与报告闭环审批',
    modes: HIGHWAY_ONLY,
    perms: ['approval.drawings_compliance', 'approval.model_readiness', 'approval.safety_report'],
  },
  {
    key: 'platform',
    label: '平台管理',
    hint: '租户配置、审计日志、API Key 与监管权限',
    perms: [
      'platform.tenant_config',
      'platform.audit_log',
      'platform.api_key',
      'regulator.force_review',
      'regulator.audit_trail',
    ],
  },
]

/** 只展示当前产品线相关的权限组 */
const groups = computed(() =>
  PERM_GROUPS.filter((g) => !g.modes || g.modes.includes(system.mode)),
)

const currentPerms = computed(() => new Set(auth.rolePerms[selectedRole.value] ?? []))
const totalPerms = computed(() => groups.value.reduce((s, g) => s + g.perms.length, 0))
const selectedCount = computed(
  () => groups.value.reduce((s, g) => s + g.perms.filter((p) => currentPerms.value.has(p)).length, 0),
)

function isOn(p: PermissionKey) {
  return currentPerms.value.has(p)
}

function toggle(p: PermissionKey, on: boolean) {
  auth.toggleRolePermission(selectedRole.value, p, on)
}

function toggleGroup(group: PermGroup, on: boolean) {
  group.perms.forEach((p) => auth.toggleRolePermission(selectedRole.value, p, on))
}

function groupSelected(group: PermGroup) {
  return group.perms.filter((p) => currentPerms.value.has(p)).length
}

function resetRole() {
  const label = ROLE_META[selectedRole.value].label
  if (!window.confirm(`恢复「${label}」的默认功能权限？当前调整将丢失。`)) return
  auth.resetRolePermissions(selectedRole.value)
  toast(`「${label}」已恢复默认权限`, 'ok')
}
</script>

<template>
  <div class="admin-roles">
    <div class="page-head">
      <div>
        <span class="eyebrow mono">ROLE PERMISSIONS</span>
        <h2 class="page-title">角色设置</h2>
        <p class="page-sub">按功能模块配置角色权限 · 用户的数据可见范围请在「用户设置」中配置</p>
      </div>
    </div>

    <div class="role-layout">
      <!-- 角色列表 -->
      <aside class="role-list">
        <span class="role-list__kicker mono">ROLES</span>
        <button
          v-for="rk in roleKeys"
          :key="rk"
          class="role-item"
          :class="{ 'is-on': selectedRole === rk }"
          :style="{ borderLeftColor: selectedRole === rk ? ROLE_META[rk].tone : 'transparent' }"
          @click="selectedRole = rk"
        >
          <span class="role-item__dot" :style="{ background: ROLE_META[rk].tone }" />
          <span class="role-item__text">
            <span class="role-item__label">{{ ROLE_META[rk].label }}</span>
            <span class="role-item__hint">{{ ROLE_META[rk].hint }}</span>
          </span>
          <span class="role-item__count mono">{{ roleUserCount[rk] ?? 0 }}</span>
        </button>
      </aside>

      <!-- 权限矩阵 -->
      <section class="perm-panel">
        <div class="perm-panel__head">
          <div>
            <h3 class="perm-panel__title" :style="{ color: ROLE_META[selectedRole].tone }">
              {{ ROLE_META[selectedRole].label }}
            </h3>
            <p class="perm-panel__sub">
              已勾选 {{ selectedCount }} / {{ totalPerms }} 项功能权限
              <template v-if="selectedRole === 'engineer'">
                · 工程师的项目业务域还会按项目授权进一步裁剪
              </template>
            </p>
          </div>
          <button class="btn btn--sm btn--ghost" @click="resetRole">恢复默认权限</button>
        </div>

        <div class="perm-groups">
          <div v-for="g in groups" :key="g.key" class="perm-group">
            <div class="perm-group__head">
              <div>
                <h4 class="perm-group__title">{{ g.label }}</h4>
                <p class="perm-group__hint">{{ g.hint }}</p>
              </div>
              <div class="perm-group__actions">
                <span class="perm-group__count mono">{{ groupSelected(g) }} / {{ g.perms.length }}</span>
                <button class="link-btn" @click="toggleGroup(g, true)">全选</button>
                <button class="link-btn" @click="toggleGroup(g, false)">清空</button>
              </div>
            </div>
            <div class="perm-group__items">
              <label
                v-for="p in g.perms"
                :key="p"
                class="perm-item"
                :class="{ 'is-on': isOn(p) }"
              >
                <input
                  type="checkbox"
                  :checked="isOn(p)"
                  @change="toggle(p, ($event.target as HTMLInputElement).checked)"
                />
                <span class="perm-item__text">
                  <span class="perm-item__label">{{ PERMS[p] }}</span>
                  <span class="perm-item__key mono">{{ p }}</span>
                </span>
              </label>
            </div>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.admin-roles {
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

.role-layout {
  display: grid;
  grid-template-columns: 230px minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}

/* 角色列表 */
.role-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  border: 1px solid var(--line);
  background: var(--panel);
  padding: 12px 8px;
  position: sticky;
  top: 0;
}
.role-list__kicker {
  font-size: 9px;
  letter-spacing: 0.18em;
  color: var(--muted-2);
  padding: 0 8px 8px;
}
.role-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 10px;
  text-align: left;
  border: 1px solid transparent;
  border-left: 2px solid transparent;
  transition: background 0.15s, border-color 0.15s;
}
.role-item:hover {
  background: rgba(255, 255, 255, 0.03);
  border-color: var(--line-soft);
}
.role-item.is-on {
  background: var(--accent-soft);
}
.role-item__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
}
.role-item__text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}
.role-item__label {
  font-size: 12px;
  color: var(--text);
}
.role-item__hint {
  font-size: 10px;
  color: var(--muted-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.role-item__count {
  font-size: 10px;
  color: var(--muted-2);
}

/* 权限面板 */
.perm-panel {
  border: 1px solid var(--line);
  background: var(--panel);
}
.perm-panel__head {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 16px;
  padding: 16px 20px;
  border-bottom: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.015);
}
.perm-panel__title {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
}
.perm-panel__sub {
  margin: 4px 0 0;
  font-size: 11px;
  color: var(--muted);
}

.perm-groups {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: 14px;
  padding: 16px 20px 20px;
}
.perm-group {
  border: 1px solid var(--line-soft);
  background: var(--bg-2);
}
.perm-group__head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
  padding: 11px 14px;
  border-bottom: 1px solid var(--line-soft);
}
.perm-group__title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}
.perm-group__hint {
  margin: 2px 0 0;
  font-size: 10px;
  color: var(--muted-2);
}
.perm-group__actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}
.perm-group__count {
  font-size: 9px;
  color: var(--muted-2);
}
.link-btn {
  font-size: 10px;
  color: var(--accent);
  padding: 0;
}
.link-btn:hover {
  text-decoration: underline;
}

.perm-group__items {
  display: flex;
  flex-direction: column;
  padding: 6px 8px 8px;
}
.perm-item {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 6px 6px;
  cursor: pointer;
  border-radius: 2px;
  transition: background 0.14s;
}
.perm-item:hover {
  background: rgba(255, 255, 255, 0.03);
}
.perm-item input {
  margin-top: 2px;
  accent-color: var(--accent);
  flex: none;
}
.perm-item__text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.perm-item__label {
  font-size: 12px;
  color: var(--muted);
}
.perm-item.is-on .perm-item__label {
  color: var(--text);
}
.perm-item__key {
  font-size: 9px;
  color: var(--muted-2);
}

@media (max-width: 980px) {
  .role-layout {
    grid-template-columns: 1fr;
  }
  .role-list {
    position: static;
    flex-direction: row;
    flex-wrap: wrap;
  }
  .role-list__kicker {
    width: 100%;
  }
  .role-item {
    flex: 1 1 200px;
  }
}
</style>
