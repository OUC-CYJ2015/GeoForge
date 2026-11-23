import { defineStore } from 'pinia'
import type {
  PermissionKey,
  RoleKey,
  StudioUser,
  ProjectRole,
  DomainGrants,
  DomainKey,
  Organization,
  DataScope,
} from '@/types'

const AUTH_KEY = 'geoforge.studio.auth.currentUser.v2'
const TOKEN_KEY = 'geoforge.studio.auth.token.v1'

/* ----------------------------------------------------------------------
 *  角色 → 权限矩阵（操作级 PermissionKey）
 *  每个角色的权限以数组列出，运行时转 Set 做 O(1) 判定
 * ---------------------------------------------------------------------- */

/** 工程师「完整」权限（五个业务域全开，后续按项目 DomainGrants 裁剪） */
const ENGINEER_ALL: PermissionKey[] = [
  // 图纸
  'drawings.view', 'drawings.upload', 'drawings.parse', 'drawings.edit_category', 'drawings.delete',
  // 模型
  'models.view', 'models.create', 'models.edit', 'models.delete', 'models.sync_scene',
  // 仿真
  'simulation.view', 'simulation.generate_scenario', 'simulation.run', 'simulation.cancel', 'simulation.delete',
  // 安全
  'safety.view', 'safety.generate_report', 'safety.edit_report', 'safety.delete_report', 'safety.export_pdf', 'safety.export_json',
  // 新能源总图
  'newenergy.view', 'newenergy.analyze_env', 'newenergy.generate_layout', 'newenergy.edit_layout',
  'newenergy.import_drawing', 'newenergy.export_scheme',
  // 项目基础
  'project.view', 'project.download_terrain', 'project.manage_config',
]

/** 业务域 → 该域包含的所有写操作权限（用于工程师按域裁剪时「一刀切」） */
const DOMAIN_PERMS: Record<DomainKey, PermissionKey[]> = {
  drawings: ['drawings.upload', 'drawings.parse', 'drawings.edit_category', 'drawings.delete'],
  models: ['models.create', 'models.edit', 'models.delete', 'models.sync_scene'],
  simulation: ['simulation.generate_scenario', 'simulation.run', 'simulation.cancel', 'simulation.delete'],
  safety: ['safety.generate_report', 'safety.edit_report', 'safety.delete_report'],
  newenergy: ['newenergy.analyze_env', 'newenergy.generate_layout', 'newenergy.edit_layout', 'newenergy.import_drawing'],
}

/** 只读类权限（viewer / owner / regulator 共用） */
const VIEW_ONLY: PermissionKey[] = [
  'drawings.view',
  'models.view',
  'simulation.view',
  'safety.view',
  'newenergy.view',
  'safety.export_pdf',
  'safety.export_json',
  'project.view',
]

/** 角色 → 权限数组（默认值；可在角色权限页中按功能模块调整） */
const DEFAULT_ROLE_PERMS: Record<RoleKey, PermissionKey[]> = {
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
 *  机构体系
 * ---------------------------------------------------------------------- */

/** 机构类型展示元数据 */
export const ORG_KIND_META: Record<Organization['kind'], { label: string; tone: string }> = {
  design: { label: '设计单位', tone: '#7fb7c9' },
  owner: { label: '业主单位', tone: '#86efac' },
  regulator: { label: '监管单位', tone: '#f2a33c' },
  construction: { label: '施工单位', tone: '#fbbf24' },
  consulting: { label: '咨询单位', tone: '#a78bfa' },
  operator: { label: '运营单位', tone: '#34d399' },
}

/** 机构 seed 数据 */
const SEED_ORGS: Organization[] = [
  {
    id: 'org-platform',
    name: '嘉兴市交通安全评价平台运维中心',
    shortName: '平台运维',
    kind: 'operator',
    contact: '陈煜佳',
    phone: '0573-8200-0001',
    note: '平台直属运维机构，负责系统运维与超级管理',
    active: true,
    createdAt: Date.now() - 1000 * 60 * 60 * 24 * 365,
  },
  {
    id: 'org-design',
    name: '嘉兴市交通规划设计研究院',
    shortName: '交通设计院',
    kind: 'design',
    contact: '孙总工',
    phone: '0573-8200-0100',
    note: '承担全市交通工程勘察设计与安全评价',
    active: true,
    createdAt: Date.now() - 1000 * 60 * 60 * 24 * 300,
  },
  {
    id: 'org-owner',
    name: '嘉兴市交通投资集团有限公司',
    shortName: '交投集团',
    kind: 'owner',
    contact: '刘经理',
    phone: '0573-8200-0200',
    note: '高速公路与城市主干道项目业主方',
    active: true,
    createdAt: Date.now() - 1000 * 60 * 60 * 24 * 280,
  },
  {
    id: 'org-regulator',
    name: '浙江省交通运输厅嘉兴监管处',
    shortName: '交通厅监管处',
    kind: 'regulator',
    contact: '周处长',
    phone: '0573-8200-0300',
    note: '行业监管与审计追溯',
    active: true,
    createdAt: Date.now() - 1000 * 60 * 60 * 24 * 260,
  },
  {
    id: 'org-consult',
    name: '东南交通安全咨询有限公司',
    shortName: '东南咨询',
    kind: 'consulting',
    contact: '钱顾问',
    phone: '0573-8200-0400',
    note: '第三方安全评价咨询机构',
    active: true,
    createdAt: Date.now() - 1000 * 60 * 60 * 24 * 120,
  },
]

const ORG_KEY = 'geoforge.studio.auth.orgs.v1'
const USERS_KEY = 'geoforge.studio.auth.users.v1'
const PASS_KEY = 'geoforge.studio.auth.passwords.v1'
const ROLE_PERMS_KEY = 'geoforge.studio.auth.rolePerms.v1'

/** 默认登录账号（可在个人信息设置中修改） */
const DEFAULT_USERNAMES: Record<string, string> = {
  'u-chengyujia': 'admin',
  'u-system-admin': 'sysadmin',
  'u-engineer-drawings': 'zhanggong',
  'u-engineer-models': 'wanggong',
  'u-engineer-simulation': 'zhaogong',
  'u-engineer-safety': 'qiangong',
  'u-pmo': 'sunzong',
  'u-owner': 'liujingli',
  'u-regulator': 'zhouchuzhang',
  'u-viewer': 'qianguwen',
}

function seedUsers(): StudioUser[] {
  return SEED_USERS.map((u) => ({
    ...u,
    username: u.username ?? DEFAULT_USERNAMES[u.id] ?? u.id,
    dataScope: u.dataScope ?? defaultDataScope(u.primaryRole),
    dataProjectIds: u.dataProjectIds ?? u.projectRoles.map((pr) => pr.projectId),
  }))
}

/** 角色默认数据权限：平台管理员全平台，其余按项目授权 */
function defaultDataScope(role: RoleKey): DataScope {
  return role === 'super_admin' || role === 'system_admin' ? 'all' : 'project'
}

function cloneDefaultRolePerms(): Record<RoleKey, PermissionKey[]> {
  const out = {} as Record<RoleKey, PermissionKey[]>
  ;(Object.keys(DEFAULT_ROLE_PERMS) as RoleKey[]).forEach((r) => {
    out[r] = [...DEFAULT_ROLE_PERMS[r]]
  })
  return out
}

function loadRolePerms(): Record<RoleKey, PermissionKey[]> {
  try {
    const raw = localStorage.getItem(ROLE_PERMS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<RoleKey, PermissionKey[]>>
      const out = cloneDefaultRolePerms()
      ;(Object.keys(DEFAULT_ROLE_PERMS) as RoleKey[]).forEach((r) => {
        if (Array.isArray(parsed[r])) out[r] = parsed[r] as PermissionKey[]
      })
      return out
    }
  } catch {
    /* ignore */
  }
  return cloneDefaultRolePerms()
}

function loadUsers(): StudioUser[] {
  try {
    const raw = localStorage.getItem(USERS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed) && parsed.length) {
        return (parsed as StudioUser[]).map((u) => ({
          ...u,
          username: u.username ?? DEFAULT_USERNAMES[u.id] ?? u.id,
          dataScope: u.dataScope ?? defaultDataScope(u.primaryRole),
          dataProjectIds: u.dataProjectIds ?? u.projectRoles.map((pr) => pr.projectId),
        }))
      }
    }
  } catch {
    /* ignore */
  }
  return seedUsers()
}

function loadPasswords(): Record<string, string> {
  try {
    const raw = localStorage.getItem(PASS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') return parsed as Record<string, string>
    }
  } catch {
    /* ignore */
  }
  return {}
}

/* ----------------------------------------------------------------------
 *  Demo 虚拟用户池（7 个典型用户 · 覆盖所有角色）
 * ---------------------------------------------------------------------- */

function mkDomains(
  drawings = true,
  models = true,
  simulation = true,
  safety = true,
  newenergy = true,
): DomainGrants {
  return { drawings, models, simulation, safety, newenergy }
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
    orgId: 'org-platform',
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
    orgId: 'org-platform',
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
    orgId: 'org-design',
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
    orgId: 'org-design',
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
    orgId: 'org-design',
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
    orgId: 'org-design',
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
    orgId: 'org-design',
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
    orgId: 'org-owner',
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
    orgId: 'org-regulator',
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
    orgId: 'org-consult',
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
    users: loadUsers() as StudioUser[],
    orgs: (loadLS(ORG_KEY) ? JSON.parse(loadLS(ORG_KEY)!) : SEED_ORGS) as Organization[],
    /** 用户自定义密码（userId → password），为空表示使用默认密码 */
    passwords: loadPasswords() as Record<string, string>,
    /** 角色 → 功能模块权限（可在角色权限页调整） */
    rolePerms: loadRolePerms() as Record<RoleKey, PermissionKey[]>,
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
        const base = this.rolePerms[pr.role] ?? DEFAULT_ROLE_PERMS[pr.role]
        if (pr.role !== 'engineer') {
          return new Set(base)
        }
        // —— engineer 角色裁剪 ——
        const grants = new Set<PermissionKey>(base)
        const domains = { ...mkDomains(), ...(pr.domains ?? {}) }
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

    /** 当前用户是否为平台运维角色（super_admin / system_admin） */
    isPlatformAdmin(): boolean {
      return ['super_admin', 'system_admin'].includes(this.currentUser.primaryRole)
    },

    /** 根据 id 获取机构 */
    orgOf(state) {
      return (orgId: string): Organization | undefined => state.orgs.find((o) => o.id === orgId)
    },

    /** 获取用户所属机构 */
    orgOfUser(state) {
      return (userId: string): Organization | undefined => {
        const u = state.users.find((x) => x.id === userId)
        return u ? state.orgs.find((o) => o.id === u.orgId) : undefined
      }
    },
  },

  actions: {
    /**
     *  Demo 登录：虚拟用户列表 + 硬编码管理员
     *  —— admin / 123456 是超级管理员的固定账号（可在个人信息设置中改密码）
     *  —— 其他虚拟用户默认密码为空，设置密码后需校验
     *  接后端时：替换为 fetch('/api/auth/login', { username, password })
     */
    login(payload: { username: string; password?: string }): boolean {
      const uname = payload.username.trim().toLowerCase()
      if (!uname) return false

      // admin 是超级管理员的固定账号别名
      const match =
        uname === 'admin'
          ? this.users[0]
          : this.users.find(
              (u) =>
                (u.username ?? '').toLowerCase() === uname ||
                u.id.toLowerCase() === uname ||
                u.name.toLowerCase() === uname,
            )
      if (!match) return false

      // 已设置密码的账号需校验；未设置时超级管理员默认 123456，其他账号不限
      const expected =
        this.passwords[match.id] ?? (match.id === this.users[0]?.id ? '123456' : '')
      if (expected && payload.password !== expected) return false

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
      this.persistUsers()
    },

    /* ============================================================
     *  系统运维 · 角色权限（功能模块权限）
     * ============================================================ */

    persistRolePerms() {
      saveLS(ROLE_PERMS_KEY, JSON.stringify(this.rolePerms))
    },

    /** 勾选 / 取消某个角色的功能模块权限 */
    toggleRolePermission(role: RoleKey, perm: PermissionKey, on: boolean) {
      const list = this.rolePerms[role]
      if (!list) return
      if (on) {
        if (!list.includes(perm)) list.push(perm)
      } else {
        this.rolePerms[role] = list.filter((p) => p !== perm)
      }
      this.persistRolePerms()
    },

    /** 恢复某个角色的默认权限 */
    resetRolePermissions(role: RoleKey) {
      this.rolePerms[role] = [...DEFAULT_ROLE_PERMS[role]]
      this.persistRolePerms()
    },

    /* ============================================================
     *  系统运维 · 用户管理
     * ============================================================ */

    persistUsers() {
      saveLS(USERS_KEY, JSON.stringify(this.users))
    },

    persistPasswords() {
      saveLS(PASS_KEY, JSON.stringify(this.passwords))
    },

    /** 修改用户的全局主角色 */
    setUserRole(userId: string, role: RoleKey) {
      const u = this.users.find((x) => x.id === userId)
      if (!u) return
      u.primaryRole = role
      this.persistUsers()
    },

    /** 修改用户所属机构 */
    setUserOrg(userId: string, orgId: string) {
      const u = this.users.find((x) => x.id === userId)
      if (!u) return
      u.orgId = orgId
      this.persistUsers()
    },

    /** 修改用户在某个项目上的角色 */
    setUserProjectRole(userId: string, projectId: string, role: RoleKey) {
      const u = this.users.find((x) => x.id === userId)
      if (!u) return
      const pr = u.projectRoles.find((p) => p.projectId === projectId)
      if (pr) {
        pr.role = role
        // 非 engineer 角色清除 domains
        if (role !== 'engineer') delete pr.domains
      } else {
        u.projectRoles.push({ projectId, role })
      }
      if (u.dataScope === 'project') {
        u.dataProjectIds = u.projectRoles.map((p) => p.projectId)
      }
      this.persistUsers()
    },

    /** 移除用户在某个项目上的授权 */
    removeUserProjectRole(userId: string, projectId: string) {
      const u = this.users.find((x) => x.id === userId)
      if (!u) return
      u.projectRoles = u.projectRoles.filter((p) => p.projectId !== projectId)
      if (u.dataScope === 'project') {
        u.dataProjectIds = u.projectRoles.map((p) => p.projectId)
      }
      this.persistUsers()
    },

    /** 修改用户数据权限范围 */
    setUserDataScope(userId: string, scope: DataScope, projectIds?: string[]) {
      const u = this.users.find((x) => x.id === userId)
      if (!u) return
      u.dataScope = scope
      if (projectIds !== undefined) u.dataProjectIds = projectIds
      else if (scope !== 'project') u.dataProjectIds = []
      this.persistUsers()
    },

    /** 新增用户 */
    addUser(input: { name: string; title: string; avatar: string; primaryRole: RoleKey; orgId: string }) {
      const u: StudioUser = {
        id: `u-${Date.now().toString(36)}`,
        username: `user${this.users.length + 1}`,
        name: input.name,
        title: input.title,
        avatar: input.avatar,
        primaryRole: input.primaryRole,
        orgId: input.orgId,
        dataScope: defaultDataScope(input.primaryRole),
        dataProjectIds: [],
        projectRoles: [],
      }
      this.users.push(u)
      this.persistUsers()
      return u
    },

    /** 删除用户（不能删除当前登录用户） */
    removeUser(userId: string): boolean {
      if (userId === this.currentUserId) return false
      this.users = this.users.filter((u) => u.id !== userId)
      delete this.passwords[userId]
      this.persistUsers()
      this.persistPasswords()
      return true
    },

    /* ============================================================
     *  个人信息设置
     * ============================================================ */

    /** 更新指定用户的个人资料（管理员可修改任意用户，普通用户仅能改自己） */
    updateUserProfile(
      userId: string,
      patch: {
        name?: string
        username?: string
        avatar?: string
        title?: string
      },
    ): { ok: boolean; error?: string } {
      const u = this.users.find((x) => x.id === userId)
      if (!u) return { ok: false, error: '用户不存在' }

      if (patch.name !== undefined) {
        const name = patch.name.trim()
        if (!name) return { ok: false, error: '姓名不能为空' }
        u.name = name
      }

      if (patch.username !== undefined) {
        const username = patch.username.trim()
        if (!username) return { ok: false, error: '账号不能为空' }
        if (!/^[a-zA-Z0-9_.-]{3,20}$/.test(username)) {
          return { ok: false, error: '账号需为 3-20 位字母、数字或 _ . -' }
        }
        const taken = this.users.some(
          (x) => x.id !== u.id && (x.username ?? '').toLowerCase() === username.toLowerCase(),
        )
        if (taken) return { ok: false, error: '该账号已被占用' }
        u.username = username
      }

      if (patch.avatar !== undefined) {
        const avatar = patch.avatar.trim()
        if (!avatar) return { ok: false, error: '头像不能为空' }
        u.avatar = avatar
      }

      if (patch.title !== undefined) u.title = patch.title.trim()

      this.persistUsers()
      return { ok: true }
    },

    /** 更新当前用户的个人资料 */
    updateProfile(patch: {
      name?: string
      username?: string
      avatar?: string
      title?: string
    }): { ok: boolean; error?: string } {
      return this.updateUserProfile(this.currentUserId, patch)
    },

    /** 修改当前用户密码 */
    changePassword(oldPassword: string, newPassword: string): { ok: boolean; error?: string } {
      const u = this.users.find((x) => x.id === this.currentUserId)
      if (!u) return { ok: false, error: '当前用户不存在' }

      const expected =
        this.passwords[u.id] ?? (u.id === this.users[0]?.id ? '123456' : '')
      // 首次设置密码时（默认密码为空）允许不填旧密码
      if (expected && oldPassword !== expected) {
        return { ok: false, error: '当前密码不正确' }
      }
      if (!newPassword) return { ok: false, error: '新密码不能为空' }
      if (newPassword.length < 6) return { ok: false, error: '新密码至少 6 位' }

      this.passwords[u.id] = newPassword
      this.persistPasswords()
      return { ok: true }
    },

    /** 管理员重置指定用户密码（无需旧密码） */
    resetUserPassword(userId: string, newPassword: string): { ok: boolean; error?: string } {
      const u = this.users.find((x) => x.id === userId)
      if (!u) return { ok: false, error: '用户不存在' }
      if (!newPassword) return { ok: false, error: '新密码不能为空' }
      if (newPassword.length < 6) return { ok: false, error: '新密码至少 6 位' }
      this.passwords[u.id] = newPassword
      this.persistPasswords()
      return { ok: true }
    },

    /* ============================================================
     *  系统运维 · 机构管理
     * ============================================================ */

    persistOrgs() {
      saveLS(ORG_KEY, JSON.stringify(this.orgs))
    },

    /** 新增机构 */
    addOrg(input: Omit<Organization, 'id' | 'createdAt' | 'active'> & { active?: boolean }) {
      const org: Organization = {
        id: `org-${Date.now().toString(36)}`,
        createdAt: Date.now(),
        active: input.active ?? true,
        ...input,
      }
      this.orgs.push(org)
      this.persistOrgs()
      return org
    },

    /** 更新机构 */
    updateOrg(orgId: string, patch: Partial<Organization>) {
      const idx = this.orgs.findIndex((o) => o.id === orgId)
      if (idx < 0) return
      this.orgs[idx] = { ...this.orgs[idx], ...patch }
      this.persistOrgs()
    },

    /** 删除机构（若该机构下仍有用户则拒绝） */
    removeOrg(orgId: string): boolean {
      const hasUsers = this.users.some((u) => u.orgId === orgId)
      if (hasUsers) return false
      this.orgs = this.orgs.filter((o) => o.id !== orgId)
      this.persistOrgs()
      return true
    },

    /** 切换机构启用状态 */
    toggleOrgActive(orgId: string) {
      const o = this.orgs.find((x) => x.id === orgId)
      if (o) {
        o.active = !o.active
        this.persistOrgs()
      }
    },
  },
})
