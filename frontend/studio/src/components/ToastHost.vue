<script setup lang="ts">
import { toastState } from '@/lib/toast'
</script>

<template>
  <div class="toasts">
    <TransitionGroup name="toast">
      <div v-for="t in toastState.items" :key="t.id" class="toast" :class="`toast--${t.tone}`">
        <span class="toast__mark" />
        <span>{{ t.text }}</span>
      </div>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.toasts {
  position: fixed;
  right: 22px;
  bottom: 22px;
  z-index: 200;
  display: flex;
  flex-direction: column;
  gap: 8px;
  pointer-events: none;
}
.toast {
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: 380px;
  padding: 10px 14px;
  background: rgba(10, 15, 20, 0.96);
  border: 1px solid var(--line);
  border-left: 2px solid var(--muted);
  font-size: 12.5px;
  color: var(--text-dim);
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.5);
}
.toast__mark {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--muted);
}
.toast--ok {
  border-left-color: var(--ok);
}
.toast--ok .toast__mark {
  background: var(--ok);
}
.toast--warn {
  border-left-color: #f2a33c;
}
.toast--warn .toast__mark {
  background: #f2a33c;
}
.toast--error {
  border-left-color: var(--danger);
}
.toast--error .toast__mark {
  background: var(--danger);
}
.toast-enter-active,
.toast-leave-active {
  transition: all 0.25s ease;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateX(16px);
}
</style>
