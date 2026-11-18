import type { Directive } from 'vue'
import { useAuthStore } from '@/stores/auth'
import type { PermissionKey } from '@/types'

/**
 *  v-permission="'simulation.run'"
 *  v-permission="['simulation.run', 'simulation.generate_scenario']"  — 多权限 OR
 *  v-permission.project-id="'gf-qilian'"  — 可显式指定项目（不指定则从路由读取）
 *
 *  无权限时：
 *    1) 给元素加 is-disabled class + disabled 属性
 *    2) 设置 title 提示 "无权限：仅 XX 角色可执行"
 *    3) 移除 click 事件（通过覆盖 onclick）
 */

type BindingValue = PermissionKey | PermissionKey[]

function getProjectId(el: HTMLElement): string | null {
  // 优先读显式注入的 project-id
  const explicit = el.getAttribute('data-permission-project')
  if (explicit) return explicit
  // 再尝试全局注入（由 ProjectShell 在根节点设置 data-active-project）
  const root = document.querySelector('[data-active-project]') as HTMLElement | null
  return root?.dataset.activeProject ?? null
}

function applyAuth(el: HTMLElement, binding: { value: BindingValue }) {
  const auth = useAuthStore()
  const projectId = getProjectId(el)

  // 还没拿到 projectId 先放行（等下一轮 mounted 再判）
  if (!projectId) return

  const required = Array.isArray(binding.value) ? binding.value : [binding.value]
  const hasAny = required.some((k) => auth.hasPermission(projectId, k))

  if (hasAny) {
    // 恢复
    el.classList.remove('is-disabled')
    el.removeAttribute('disabled')
    el.removeAttribute('title')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(el as any).onclick = null
  } else {
    el.classList.add('is-disabled')
    el.setAttribute('disabled', '')
    const roleLabel = auth.roleLabel(projectId).label
    el.setAttribute('title', `无权限：当前角色「${roleLabel}」不可执行此操作`)
    // 覆盖 onclick 阻止冒泡触发
    const original = el.onclick
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(el as any).onclick = (e: Event) => {
      e.preventDefault()
      e.stopPropagation()
    }
    // 保留原始 onclick 以便权限恢复时还原
    if (original) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(el as any)._permissionOriginalClick = original
    }
  }
}

export const vPermission: Directive<HTMLElement, BindingValue> = {
  mounted(el, binding) {
    applyAuth(el, binding)
  },
  updated(el, binding) {
    applyAuth(el, binding)
  },
}

export const vPermissionProject: Directive<HTMLElement, string> = {
  mounted(el, binding) {
    el.setAttribute('data-permission-project', binding.value)
  },
  updated(el, binding) {
    el.setAttribute('data-permission-project', binding.value)
  },
}
