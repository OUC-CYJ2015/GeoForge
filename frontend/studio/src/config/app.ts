/**
 *  GeoForge Studio · 应用元数据
 *  所有显示给用户看的系统标题、品牌名，集中到这里。
 *  以后要改名（比如换成别的行业系统）只需改这一个文件。
 *
 *  设计：
 *    - SITE_NAME       长标题（用于浏览器标签、首页大字）
 *    - SITE_NAME_SHORT 短标题（用于 rail brand、顶栏返回按钮）
 *    - BRAND_EMoji     品牌符号
 *
 *  可设置修改：
 *    运行时通过 setAppConfig({ name: 'xxx' }) 覆盖，值存 localStorage。
 *    接后端时改为 /api/tenant/meta 拉取，此处保留默认值即可。
 */

export interface AppConfig {
  /** 系统全称 —— 用于 index.html <title>、Dashboard 首页大字 */
  name: string
  /** 系统短名 —— 用于 rail brand、返回按钮 "← 返回 {{ shortName }}" */
  shortName: string
  /** 品牌符号（emoji 或字母缩写，1-2 个字符） */
  brandMark: string
  /** 首页大字下方的小字说明（可留空） */
  subtitle: string
  /** 浏览器 favicon tag（留空则不渲染） */
  favicon?: string
  /** 登录页背景图 URL（可配置）；留空则使用内置路网 SVG */
  loginBg?: string
}

const STORAGE_KEY = 'geoforge.studio.appConfig.v2'

function loadOverride(): Partial<AppConfig> | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') return parsed
  } catch {
    /* ignore */
  }
  return null
}

/** 默认系统标题 —— 当前分支定位：公路安全性评价系统 */
const DEFAULTS: AppConfig = {
  name: '公路安全性评价系统',
  shortName: '安全评价平台',
  brandMark: '🛡',
  subtitle: '图纸管理 · 三维建模 · L4 自动驾驶仿真 · 综合安全评价',
}

const override = loadOverride()
export const APP_CONFIG: AppConfig = { ...DEFAULTS, ...(override ?? {}) }

/** 运行时改标题（demo 设置页可以调） */
export function setAppConfig(patch: Partial<AppConfig>) {
  const next = { ...APP_CONFIG, ...patch }
  Object.assign(APP_CONFIG, next)
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    /* ignore */
  }
  // 同时更新浏览器标签
  document.title = next.name
}

/** 重置为默认值 */
export function resetAppConfig() {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* ignore */
  }
  Object.assign(APP_CONFIG, DEFAULTS)
  document.title = DEFAULTS.name
}

// 启动时立即设置一次浏览器标签
if (typeof document !== 'undefined') {
  document.title = APP_CONFIG.name
}
