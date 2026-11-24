import { defineStore } from 'pinia'
import { setAppConfig } from '@/config/app'
import type { ProductMode } from '@/types'

/**
 * 产品线隔离：同一套前端承载「新能源总图设计系统」与「公路安全性评价系统」。
 * 当前模式持久化在 localStorage，切换时同步品牌信息与项目库过滤。
 */

const STORE_KEY = 'geoforge.studio.system.v1'

export interface SystemPreset {
  key: ProductMode
  /** 系统全称 */
  label: string
  name: string
  shortName: string
  brandMark: string
  subtitle: string
}

export const SYSTEM_PRESETS: Record<ProductMode, SystemPreset> = {
  newenergy: {
    key: 'newenergy',
    label: '新能源总图设计系统',
    name: '新能源总图设计系统',
    shortName: '新能源总图',
    brandMark: '☀',
    subtitle: '环境识别 · 智能布局 · 三维校核 · 光储充微电网一体化设计',
  },
  highway: {
    key: 'highway',
    label: '公路安全性评价系统',
    name: '公路安全性评价系统',
    shortName: '公路安全评价',
    brandMark: '⛰',
    subtitle: '地形底座 · 三维建模 · 驾驶仿真 · 安全评价一体化',
  },
}

/** 各系统默认进入的项目子路由 */
export const MODE_HOME_ROUTE: Record<ProductMode, string> = {
  newenergy: 'newenergy',
  highway: 'drawings',
}

/** 各系统允许访问的项目子路由 */
export const MODE_PROJECT_ROUTES: Record<ProductMode, string[]> = {
  newenergy: ['setup', 'drawings', 'newenergy'],
  highway: ['setup', 'drawings', 'models', 'scene', 'simulation', 'safety'],
}

function loadMode(): ProductMode {
  try {
    const raw = localStorage.getItem(STORE_KEY)
    if (raw === 'newenergy' || raw === 'highway') return raw
  } catch {
    /* ignore */
  }
  return 'newenergy'
}

export const useSystemStore = defineStore('system', {
  state: () => ({
    mode: loadMode(),
    ready: false,
  }),

  getters: {
    preset: (state): SystemPreset => SYSTEM_PRESETS[state.mode],
    isNewEnergy: (state) => state.mode === 'newenergy',
  },

  actions: {
    init() {
      if (this.ready) return
      this.ready = true
      this.applyPreset()
    },

    applyPreset() {
      const preset = this.preset
      setAppConfig({
        name: preset.name,
        shortName: preset.shortName,
        brandMark: preset.brandMark,
        subtitle: preset.subtitle,
      })
    },

    setMode(mode: ProductMode) {
      if (this.mode === mode) return
      this.mode = mode
      try {
        localStorage.setItem(STORE_KEY, mode)
      } catch {
        /* ignore */
      }
      this.applyPreset()
    },

    toggle() {
      this.setMode(this.mode === 'newenergy' ? 'highway' : 'newenergy')
    },
  },
})
