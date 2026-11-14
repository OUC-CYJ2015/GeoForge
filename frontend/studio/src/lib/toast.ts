import { reactive } from 'vue'

export interface Toast {
  id: number
  text: string
  tone: 'info' | 'ok' | 'warn' | 'error'
}

let seq = 0

export const toastState = reactive<{ items: Toast[] }>({ items: [] })

export function toast(text: string, tone: Toast['tone'] = 'info', ttl = 3200) {
  const id = ++seq
  toastState.items.push({ id, text, tone })
  window.setTimeout(() => {
    const idx = toastState.items.findIndex((t) => t.id === id)
    if (idx >= 0) toastState.items.splice(idx, 1)
  }, ttl)
}
