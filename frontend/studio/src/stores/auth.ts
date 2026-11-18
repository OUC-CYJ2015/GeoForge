import { defineStore } from 'pinia'
import type {
  PermissionKey,
  RoleKey,
  StudioUser,
  ProjectRole,
  DomainGrants,
  DomainKey,
} from '@/types'

const AUTH_KEY = 'geoforge.studio.auth.currentUser.v2'
const TOKEN_KEY = 'geoforge.studio.auth.token.v1'

/* ----------------------------------------------------------------------
 *  角色 → 权限矩阵（操作级 PermissionKey）
 *  每个角色的权限以数组列出，运行时转 Set 做 O(1) 判定
 * ---------------------------------------------------------------------- */

/** 工程师「完整」权限（四个业务域全开，后续按项目 DomainGrants 裁剪） */
const ENGINEER_ALL: PermissionKey[] = [
  // 图纸
  'drawings.view', 'drawings.upload', 'drawings.parse', 'drawings.edit_category', 'drawings.delete',
  // 模型
  'models.view', 'models.create', 'models.edit', 'models.delete', 'models.sync_scene',
  // 仿真
  'simulation.view', 'simulation.generate_scenario', 'simulation.run', 'simulation.cancel', 'simulation.delete',
  // 安全
  'safety.view', 'safety.generate_report', 'safety.edit_report', 'safety.delete_report', 'safety.export_pdf', 'safety.export_json',
  // 项目基础
  'project.view', 'project.download_terrain', 'project.manage_config',
]

/** 业务域 → 该域包含的所有写操作权限（用于工程师按域裁剪时「一刀切」） */
const DOMAIN_PERMS: Record<DomainKey, PermissionKey[]> = {
  drawings: ['drawings.upload', 'drawings.parse', 'drawings.edit_category', 'drawings.delete'],
  models: ['models.create', 'models.edit', 'models.delete', 'models.sync_scene'],
  simulation: ['simulation.generate_scenario', 'simulation.run', 'simulation.cancel', 'simulation.delete'],
  safety: ['safety.generate_report', 'safety.edit_report', 'safety.delete_report'],
}

/** 只读类权限（viewer / owner / regulator 共用） */
const VIEW_ONLY: PermissionKey[] = [
  'drawings.view',
  'models.view',
  'simulation.view',
  'safety.view',
  'safety.export_pdf',
  'safety.export_json',
  'project.view',
]

/** 角色 → 权限数组（engineer 用 ENGINEER_ALL，运行时再按 DomainGrants 裁剪） */
const ROLE_PERMS: Record<RoleKey, PermissionKey[]> = {
  super_admin: [
    ...ENGINEER_ALL,
    'project.manage_members', 'approval.drawings_compliance', 'approval.model_readiness', 'approval.safety_report',
    'platform.tenant_config', 'platform.audit_log', 'platform.api_key',
  ],
  system_admin: [
    ...ENGINEER_ALL,
    'project.manage_members', 'platform.tenant_config',
  ],
  engineer: ENGINEER_ALL,
  project_pmo: [
    ...ENGINEER_ALL,
    'project.manage_members',
    'approval.drawings_compliance', 'approval.model_readiness', 'approval.safety_report',
  ],
  owner: [
    ...VIEW_ONLY,
    'approval.drawings_compliance', 'approval.model_readiness', 'approval.safety_report',
  ],
  regulator: [
    ...VIEW_ONLY,
    'approval.drawings_compliance', 'approval.model_readiness', 'approval.safety_report',
    'regulator.force_review', 'regulator.audit_trail',
  ],
  viewer: [...VIEW_ONLY],
}

/** 角色展示用元数据 */
export const ROLE_META: Record<RoleKey, { label: string; hint: string; tone: string }> = {
  super_admin: { label: '超级管理员', hint: '跨租户 · 审计 · API Key', tone: '#f87171' },
  system_admin: { label: '系统管理员', hint: '本租户 · 用户 · 项目', tone: '#a78bfa' },
  engineer: { label: '工程师', hint: '按项目裁剪业务域', tone: 'var(--accent)' },
  project_pmo: { label: '项目负责人', hint: '项目全权限 + 成员管理', tone: '#7fb7c9' },
  owner: { label: '业主', hint: '只读 + 审批关键输出', tone: '#86efac' },
  regulator: { label: '行业监管', hint: '只读 + 强制整改 + 审计', tone: '#f2a33c' },
  viewer: { label: '只读查看者', hint: '纯只读，无修改', tone: 'var(--muted)' },
}

/* ----------------------------------------------------------------------
 *  Demo 虚拟用户池（7 个典型用户 · 覆盖所有角色）
 * ---------------------------------------------------------------------- */

function mkDomains(drawings = true, models = true, simulation = true, safety = true): DomainGrants {
  return { drawings, models, simulation, safety }
}

const PROJECT_QILIAN = 'gf-g92-jiaxing'   // G92 杭州湾环线高速 · 嘉兴枢纽互通群
const PROJECT_ERHAI = 'gf-nanhu'          // 嘉兴南湖区 · 南湖新城主干道
const PROJECT_ALASHAN = 'gf-g15-pinghu'   // G15 沈海高速 · 平湖滨海高架桥段
const PROJECT_WUYI = 'gf-s12-haining'     // S12 常嘉高速 · 海宁互通枢纽
const PROJECT_DUNHUANG = 'gf-wangdian'    // 嘉兴秀洲区 · 王店城乡道路改造

const SEED_USERS: StudioUser[] = [
  {
    id: 'u-chengyujia',
    name: '陈煜佳',
    title: '平台运维 · 超级管理员',
    avatar: '🛰',
    primaryRole: 'super_admin',
    projectRoles: [
      { projectId: PROJECT_QILIAN, role: 'super_admin' },
      { projectId: PROJECT_ERHAI, role: 'super_admin' },
    ],
  },
  {
    id: 'u-system-admin',
    name: '李运维',
    title: '设计院 IT · 系统管理员',
    avatar: '🖥',
    primaryRole: 'system_admin',
    projectRoles: [
      { projectId: PROJECT_QILIAN, role: 'system_admin' },
      { projectId: PROJECT_ERHAI, role: 'system_admin' },
    ],
  },
  {
    id: 'u-engineer-drawings',
    name: '张工',
    title: '交通设计院 · 图纸工程师',
    avatar: '📐',
    primaryRole: 'engineer',
    projectRoles: [
      // 祁连山项目：只开图纸域
      { projectId: PROJECT_QILIAN, role: 'engineer', domains: mkDomains(true, false, false, false) },
      // 洱海项目：开图纸 + 安全（安全评价师转型）
      { projectId: PROJECT_ERHAI, role: 'engineer', domains: mkDomains(true, false, false, true) },
    ],
  },
  {
    id: 'u-engineer-models',
    name: '王工',
    title: '交通设计院 · 建模工程师',
    avatar: '🧊',
    primaryRole: 'engineer',
    projectRoles: [
      { projectId: PROJECT_QILIAN, role: 'engineer', domains: mkDomains(false, true, false, false) },
    ],
  },
  {
    id: 'u-engineer-simulation',
    name: '赵工',
    title: '交通设计院 · 仿真工程师',
    avatar: '🚗',
    primaryRole: 'engineer',
    projectRoles: [
      { projectId: PROJECT_QILIAN, role: 'engineer', domains: mkDomains(false, false, true, false) },
    ],
  },
  {
    id: 'u-engineer-safety',
    name: '钱工',
    title: '交通设计院 · 安全评价工程师',
    avatar: '🛡',
    primaryRole: 'engineer',
    projectRoles: [
      { projectId: PROJECT_QILIAN, role: 'engineer', domains: mkDomains(false, false, false, true) },
    ],
  },
  {
    id: 'u-pmo',
    name: '孙总工',
    title: '交通设计院 · 项目负责人',
    avatar: '🎯',
    primaryRole: 'project_pmo',
    projectRoles: [
      { projectId: PROJECT_QILIAN, role: 'project_pmo' },
      { projectId: PROJECT_ERHAI, role: 'project_pmo' },
    ],
  },
  {
    id: 'u-owner',
    name: '刘经理',
    title: '业主方 · 项目业主代表',
    avatar: '🏛',
    primaryRole: 'owner',
    projectRoles: [
      { projectId: PROJECT_QILIAN, role: 'owner' },
      { projectId: PROJECT_ERHAI, role: 'owner' },
    ],
  },
  {
    id: 'u-regulator',
    name: '周处长',
    title: '交通厅 · 行业监管专家',
    avatar: '⚖',
    primaryRole: 'regulator',
    projectRoles: [
      { projectId: PROJECT_QILIAN, role: 'regulator' },
      { projectId: PROJECT_ALASHAN, role: 'regulator' },
    ],
  },
  {
    id: 'u-viewer',
    name: '钱顾问',
    title: '外部专家 · 只读查看',
    avatar: '👁',
    primaryRole: 'viewer',
    projectRoles: [
      { projectId: PROJECT_QILIAN, role: 'viewer' },
    ],
  },
]

function loadLS(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function saveLS(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* ignore */
  }
}

/* ----------------------------------------------------------------------
 *  Pinia store
 * ---------------------------------------------------------------------- */

export const useAuthStore = defineStore('auth', {
  state: () => ({
    users: SEED_USERS as StudioUser[],
    currentUserId: loadLS(AUTH_KEY) ?? SEED_USERS[0].id,
    /** Demo 模式下 token 就是 userId（接后端时换成 JWT） */
    token: loadLS(TOKEN_KEY) as string | null,
  }),

  getters: {
    /** 是否已登录（有 token 即视为已登录） */
    isAuthenticated(state): boolean {
      return !!state.token
    },

    currentUser(state): StudioUser {
      return state.users.find((u) => u.id === state.currentUserId) ?? state.users[0]
    },

    /** 当前登录用户在某个项目上的角色配置（找不到则视为 viewer） */
    roleOf(state) {
      return (projectId: string): ProjectRole => {
        const user = state.users.find((u) => u.id === state.currentUserId) ?? state.users[0]
        const found = user.projectRoles.find((pr) => pr.projectId === projectId)
        return (
          found ?? {
            projectId,
            role: 'viewer',
          }
        )
      }
    },

    /**
     *  计算「当前登录用户 + 指定项目」下的实际权限集
     *  super_admin / system_admin / project_pmo / owner / regulator / viewer
     *  直接返回 ROLE_PERMS 全集
     *  engineer：在 ROLE_PERMS.engineer 基础上，移除 DomainGrants 里没勾选的业务域写权限
     */
    grantsOf() {
      return (projectId: string): Set<PermissionKey> => {
        const pr = this.roleOf(projectId)
        const base = ROLE_PERMS[pr.role]
        if (pr.role !== 'engineer') {
          return new Set(base)
        }
        // —— engineer 角色裁剪 ——
        const grants = new Set<PermissionKey>(base)
        const domains = pr.domains ?? mkDomains()
        ;(Object.keys(DOMAIN_PERMS) as DomainKey[]).forEach((d) => {
          if (!domains[d]) {
            DOMAIN_PERMS[d].forEach((p) => grants.delete(p))
          }
        })
        return grants
      }
    },

    hasPermission() {
      return (projectId: string, key: PermissionKey): boolean => {
        return this.grantsOf(projectId).has(key)
      }
    },

    /** 角色展示用：当前项目下的实际角色元信息 */
    roleLabel() {
      return (projectId: string) => {
        const pr = this.roleOf(projectId)
        return ROLE_META[pr.role]
      }
    },
  },

  actions: {
    /**
     *  Demo 登录：虚拟用户列表 + 硬编码管理员
     *  —— admin / 123456 是严格校验的超级管理员账号（固定）
     *  —— 其他虚拟用户（张工/孙总工/周处长…）密码可留空
     *  接后端时：替换为 fetch('/api/auth/login', { username, password })
     */
    login(payload: { username: string; password?: string }): boolean {
      const uname = payload.username.trim().toLowerCase()

      // —— 超级管理员（硬编码）——
      if (uname === 'admin') {
        if (payload.password !== '123456') {
          return false
        }
        // admin 登录后视为 SEED_USERS[0]（陈煜佳·超级管理员），保持体验一致
        this.currentUserId = this.users[0].id
        this.token = `demo-token-admin-${Date.now()}`
        saveLS(AUTH_KEY, this.currentUserId)
        saveLS(TOKEN_KEY, this.token)
        return true
      }

      // —— 其他虚拟用户 ——
      const match = this.users.find(
        (u) => u.id.toLowerCase() === uname || u.name.toLowerCase() === uname,
      )
      if (!match) {
        return false
      }
      this.currentUserId = match.id
      this.token = `demo-token-${match.id}-${Date.now()}`
      saveLS(AUTH_KEY, match.id)
      saveLS(TOKEN_KEY, this.token)
      return true
    },

    logout() {
      this.token = null
      try {
        localStorage.removeItem(TOKEN_KEY)
      } catch {
        /* ignore */
      }
    },

    switchUser(userId: string) {
      const found = this.users.find((u) => u.id === userId)
      if (found) {
        this.currentUserId = userId
        saveLS(AUTH_KEY, userId)
      }
    },

    /** 切换工程师角色在某个项目上的业务域勾选（仅对 engineer 角色生效） */
    toggleDomain(projectId: string, domain: DomainKey, on: boolean) {
      const user = this.users.find((u) => u.id === this.currentUserId)
      if (!user) return
      const pr = user.projectRoles.find((p) => p.projectId === projectId)
      if (!pr || pr.role !== 'engineer') return
      pr.domains = { ...(pr.domains ?? mkDomains()), [domain]: on }
      saveLS(AUTH_KEY, this.currentUserId)
    },
  },
})
