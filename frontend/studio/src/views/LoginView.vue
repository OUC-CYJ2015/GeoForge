<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore, ROLE_META } from '@/stores/auth'
import { APP_CONFIG } from '@/config/app'
import { toast } from '@/lib/toast'

const auth = useAuthStore()
const route = useRoute()
const router = useRouter()

const form = ref({ username: '', password: '' })
const submitting = ref(false)
const showPwd = ref(false)
const error = ref('')

const redirectTo = computed(() => String(route.query.redirect ?? '/'))

// 背景：优先配置的 APP_CONFIG.loginBg，否则用默认路网 SVG（data URI）
function buildMapSvg(): string {
  const grid = []
  for (let i = 0; i < 20; i++) grid.push(`<path d="M${i * 80},0 L${i * 80},900" stroke="#7fb7c9" stroke-width=".5" fill="none"/>`)
  for (let i = 0; i < 12; i++) grid.push(`<path d="M0,${i * 80} L1600,${i * 80}" stroke="#7fb7c9" stroke-width=".5" fill="none"/>`)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice">
<defs><linearGradient id="rd" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="#f2a33c" stop-opacity=".55"/><stop offset="1" stop-color="#f2a33c" stop-opacity=".15"/>
</linearGradient></defs>
<rect width="1600" height="900" fill="#0a0f14"/>
<g opacity=".05">${grid.join('')}</g>
<path d="M-40,420 C220,360 520,440 820,430 C1120,420 1380,360 1640,380" stroke="url(#rd)" stroke-width="22" fill="none" stroke-linecap="round" opacity=".85"/>
<path d="M440,-40 C470,200 500,420 510,640" stroke="#86efac" stroke-width="14" fill="none" stroke-linecap="round" opacity=".5"/>
<path d="M1160,-40 C1180,200 1200,420 1210,640" stroke="#7fb7c9" stroke-width="14" fill="none" stroke-linecap="round" opacity=".5"/>
<path d="M-40,560 C220,580 520,610 820,600 C1120,590 1380,560 1640,550" stroke="#a78bfa" stroke-width="6" fill="none" stroke-linecap="round" opacity=".4"/>
<ellipse cx="880" cy="520" rx="56" ry="32" fill="#7fb7c9" opacity=".18"/>
<g fill="#f2a33c"><circle cx="500" cy="430" r="6"/><circle cx="820" cy="430" r="6"/><circle cx="510" cy="600" r="4" fill="#86efac"/><circle cx="1210" cy="380" r="4" fill="#7fb7c9"/></g>
<g opacity=".14" fill="#7fb7c9"><rect x="140" y="200" width="80" height="60"/><rect x="640" y="540" width="180" height="90" fill="#f2a33c"/><rect x="900" y="240" width="140" height="50"/></g>
</svg>`
}
const fallbackBg = `url("data:image/svg+xml;utf8,${encodeURIComponent(buildMapSvg())}")`
const bgStyle = computed(() => {
  const bg = APP_CONFIG.loginBg
  const image = bg ? `url("${bg}")` : fallbackBg
  return {
    backgroundImage: `${image}, radial-gradient(ellipse at center, rgba(10,15,20,0.3), rgba(10,15,20,0.85))`,
    backgroundSize: 'cover',
    backgroundPosition: 'center',
  }
})

async function submit() {
  error.value = ''
  if (!form.value.username.trim()) {
    error.value = '请填写用户名'
    return
  }
  submitting.value = true
  await new Promise((r) => setTimeout(r, 320))
  const ok = auth.login({ username: form.value.username, password: form.value.password })
  submitting.value = false
  if (!ok) {
    error.value =
      form.value.username.toLowerCase() === 'admin'
        ? '账号或密码错误（admin 默认密码 123456，如已修改请用新密码）'
        : '用户名或密码错误'
    return
  }
  toast(`欢迎回来 · ${auth.currentUser.name}（${ROLE_META[auth.currentUser.primaryRole].label}）`, 'ok')
  router.replace(redirectTo.value)
}

function keydown(e: KeyboardEvent) {
  if (e.key === 'Enter') submit()
}
</script>

<template>
  <div class="login" :style="bgStyle">
    <!-- 暗遮罩（保证文字可读） -->
    <div class="login__mask" />

    <!-- 登录面板（绝对居中） -->
    <div class="panel">
      <!-- 顶部品牌 -->
      <div class="panel__brand">
        <span class="panel__mark">{{ APP_CONFIG.brandMark }}</span>
        <div>
          <span class="panel__mono mono">DEMO SSO</span>
          <h1 class="panel__title">{{ APP_CONFIG.name }}</h1>
        </div>
      </div>

      <form class="panel__form" @submit.prevent="submit">
        <div v-if="error" class="error">{{ error }}</div>

        <div class="field">
          <label class="field__label mono">用户名</label>
          <input
            v-model="form.username"
            class="input"
            type="text"
            placeholder="admin"
            autocomplete="username"
            @keydown="keydown"
          />
        </div>

        <div class="field">
          <div class="field__label-row">
            <label class="field__label mono">密码</label>
            <button type="button" class="mono panel__toggle" @click="showPwd = !showPwd">
              {{ showPwd ? '隐藏' : '显示' }}
            </button>
          </div>
          <input
            v-model="form.password"
            class="input"
            :type="showPwd ? 'text' : 'password'"
            placeholder="admin: 123456"
            autocomplete="current-password"
            @keydown="keydown"
          />
        </div>

        <button class="panel__submit" :disabled="submitting">
          <span v-if="submitting">认证中…</span>
          <span v-else>登录 →</span>
        </button>
      </form>

      <!-- admin 提示（可隐藏） -->
      <div class="panel__hint mono">
        <span>演示账号</span>
        <span class="panel__cred">admin / 123456</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.login {
  position: fixed;
  inset: 0;
  display: grid;
  place-items: center;
  overflow: hidden;
  color: #fff;
}
.login__mask {
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, rgba(10, 15, 20, 0.4), rgba(10, 15, 20, 0.7));
  pointer-events: none;
}

/* ========== 登录面板（居中） ========== */
.panel {
  position: relative;
  z-index: 2;
  width: 380px;
  max-width: calc(100% - 40px);
  padding: 36px 32px 28px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 6px;
  background: linear-gradient(180deg, rgba(14, 20, 28, 0.88), rgba(10, 15, 20, 0.94));
  backdrop-filter: blur(16px);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.6), inset 0 1px 0 rgba(255, 255, 255, 0.04);
  animation: panelFade 0.8s cubic-bezier(0.22, 1, 0.36, 1) backwards;
}
@keyframes panelFade {
  from {
    opacity: 0;
    transform: translateY(14px) scale(0.98);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

.panel__brand {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 28px;
}
.panel__mark {
  font-size: 26px;
  width: 52px;
  height: 52px;
  border-radius: 10px;
  background: rgba(242, 163, 60, 0.12);
  border: 1px solid rgba(242, 163, 60, 0.3);
  display: grid;
  place-items: center;
}
.panel__mono {
  display: block;
  font-size: 9px;
  letter-spacing: 0.24em;
  color: rgba(255, 255, 255, 0.35);
  margin-bottom: 4px;
}
.panel__title {
  font-size: 16px;
  font-weight: 500;
  margin: 0;
  color: #fff;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 260px;
}

.panel__form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.field__label-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.field__label {
  font-size: 10px;
  letter-spacing: 0.16em;
  color: rgba(255, 255, 255, 0.4);
}
.panel__toggle {
  font-size: 10px;
  color: rgba(255, 255, 255, 0.4);
  padding: 0;
  transition: color 0.16s;
}
.panel__toggle:hover {
  color: rgba(255, 255, 255, 0.9);
}

.input {
  padding: 10px 12px;
  font-size: 14px;
  color: #fff;
  background: rgba(0, 0, 0, 0.4);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 4px;
  transition: border-color 0.16s, background 0.16s, box-shadow 0.16s;
}
.input::placeholder {
  color: rgba(255, 255, 255, 0.28);
}
.input:focus {
  outline: none;
  border-color: #f2a33c;
  background: rgba(0, 0, 0, 0.5);
  box-shadow: 0 0 0 2px rgba(242, 163, 60, 0.15);
}

.error {
  padding: 8px 12px;
  font-size: 12px;
  color: #fca5a5;
  background: rgba(248, 113, 113, 0.1);
  border: 1px solid rgba(248, 113, 113, 0.25);
  border-radius: 4px;
}

.panel__submit {
  margin-top: 6px;
  padding: 11px 18px;
  font-size: 14px;
  font-weight: 500;
  color: #0a0f14;
  background: #f2a33c;
  border: none;
  border-radius: 4px;
  letter-spacing: 0.02em;
  transition: background 0.16s, transform 0.12s, box-shadow 0.16s;
}
.panel__submit:hover:not(:disabled) {
  background: #f4b55c;
  box-shadow: 0 4px 24px rgba(242, 163, 60, 0.35);
}
.panel__submit:active:not(:disabled) {
  transform: translateY(1px);
}
.panel__submit:disabled {
  background: rgba(255, 255, 255, 0.15);
  color: rgba(255, 255, 255, 0.5);
  cursor: progress;
}

.panel__hint {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px dashed rgba(255, 255, 255, 0.1);
  font-size: 10px;
  letter-spacing: 0.08em;
  color: rgba(255, 255, 255, 0.4);
}
.panel__cred {
  padding: 2px 10px;
  background: rgba(242, 163, 60, 0.12);
  border: 1px solid rgba(242, 163, 60, 0.25);
  border-radius: 2px;
  color: rgba(255, 255, 255, 0.85);
  font-family: var(--font-mono);
}

@media (max-width: 480px) {
  .panel {
    padding: 28px 22px 22px;
    width: 100%;
  }
  .panel__title {
    max-width: 200px;
  }
}
</style>
