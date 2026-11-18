<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore, ROLE_META, ORG_KIND_META } from '@/stores/auth'
import { APP_CONFIG } from '@/config/app'
import { toast } from '@/lib/toast'

const router = useRouter()
const auth = useAuthStore()

const user = computed(() => auth.currentUser)
const roleMeta = computed(() => ROLE_META[user.value.primaryRole])
const org = computed(() => auth.orgOf(user.value.orgId))
const isPlatformAdmin = computed(() => auth.isPlatformAdmin)

/* —— 基本信息 —— */
const profileForm = ref({
  name: user.value.name,
  username: user.value.username ?? user.value.id,
  title: user.value.title,
})

function saveProfile() {
  const res = auth.updateProfile({
    name: profileForm.value.name,
    username: profileForm.value.username,
    title: profileForm.value.title,
  })
  if (!res.ok) {
    toast(res.error ?? '保存失败', 'warn')
    return
  }
  profileForm.value.name = user.value.name
  profileForm.value.username = user.value.username ?? user.value.id
  profileForm.value.title = user.value.title
  toast('个人信息已保存', 'ok')
}

/* —— 头像 —— */
const AVATAR_PRESETS = [
  '🛰', '🖥', '📐', '🧊', '🚗', '🛡', '🎯', '🏛',
  '⚖', '👁', '👤', '🧑‍💻', '🏗', '📊', '🔧', '🧭',
]
const avatarDraft = ref(user.value.avatar)

function pickAvatar(emoji: string) {
  avatarDraft.value = emoji
}

function saveAvatar() {
  const res = auth.updateProfile({ avatar: avatarDraft.value })
  if (!res.ok) {
    toast(res.error ?? '保存失败', 'warn')
    return
  }
  toast('头像已更新', 'ok')
}

/* —— 密码 —— */
const pwdForm = ref({ old: '', next: '', confirm: '' })
const hasPassword = computed(
  () => !!auth.passwords[user.value.id] || user.value.id === auth.users[0]?.id,
)

function savePassword() {
  if (pwdForm.value.next !== pwdForm.value.confirm) {
    toast('两次输入的新密码不一致', 'warn')
    return
  }
  const res = auth.changePassword(pwdForm.value.old, pwdForm.value.next)
  if (!res.ok) {
    toast(res.error ?? '修改失败', 'warn')
    return
  }
  pwdForm.value = { old: '', next: '', confirm: '' }
  toast('密码修改成功，下次登录请使用新密码', 'ok')
}

function goBack() {
  router.push({ name: 'library' })
}
</script>

<template>
  <div class="profile">
    <header class="profile-bar">
      <button class="profile-bar__back" @click="goBack">
        <span>←</span> {{ APP_CONFIG.shortName }}
      </button>
      <div class="profile-bar__ident">
        <span class="eyebrow mono">PERSONAL SETTINGS</span>
        <h1 class="display profile-bar__title">个人信息设置</h1>
      </div>
      <span class="chip chip--mute mono">个人资料 · 账号 · 密码 · 头像</span>
    </header>

    <div class="profile-body scroll-thin">
      <!-- 左：身份概要 -->
      <aside class="summary">
        <div class="summary__avatar">{{ user.avatar }}</div>
        <h2 class="summary__name">{{ user.name }}</h2>
        <p class="summary__title">{{ user.title }}</p>
        <span class="summary__role" :style="{ color: roleMeta.tone, borderColor: roleMeta.tone }">
          {{ roleMeta.label }}
        </span>

        <div class="summary__meta">
          <div class="summary__row">
            <span class="summary__label">登录账号</span>
            <span class="summary__value mono">{{ user.username ?? user.id }}</span>
          </div>
          <div class="summary__row">
            <span class="summary__label">所属机构</span>
            <span class="summary__value">{{ org?.shortName ?? '—' }}</span>
          </div>
          <div class="summary__row" v-if="org">
            <span class="summary__label">机构类型</span>
            <span class="summary__value" :style="{ color: ORG_KIND_META[org.kind].tone }">
              {{ ORG_KIND_META[org.kind].label }}
            </span>
          </div>
          <div class="summary__row">
            <span class="summary__label">参与项目</span>
            <span class="summary__value mono">{{ user.projectRoles.length }} 个</span>
          </div>
        </div>

        <button
          v-if="isPlatformAdmin"
          class="btn btn--sm summary__admin"
          @click="router.push({ name: 'admin-projects' })"
        >
          进入系统运维
        </button>
      </aside>

      <!-- 右：设置表单 -->
      <div class="forms">
        <!-- 基本信息 -->
        <section class="card">
          <div class="card__head">
            <div>
              <h3 class="card__title">基本信息</h3>
              <p class="card__sub">姓名、登录账号与职位描述</p>
            </div>
          </div>
          <div class="card__body">
            <label class="field">
              <span class="field__label">姓名</span>
              <input v-model="profileForm.name" type="text" maxlength="20" placeholder="请输入姓名" />
            </label>
            <label class="field">
              <span class="field__label">登录账号</span>
              <input
                v-model="profileForm.username"
                type="text"
                maxlength="20"
                placeholder="3-20 位字母、数字或 _ . -"
              />
              <span class="field__hint">修改后需使用新账号登录，3-20 位字母、数字或 _ . -</span>
            </label>
            <label class="field">
              <span class="field__label">职位 / 身份</span>
              <input v-model="profileForm.title" type="text" maxlength="40" placeholder="如：交通设计院 · 工程师" />
            </label>
            <div class="card__actions">
              <button class="btn btn--primary" @click="saveProfile">保存修改</button>
            </div>
          </div>
        </section>

        <!-- 头像 -->
        <section class="card">
          <div class="card__head">
            <div>
              <h3 class="card__title">头像</h3>
              <p class="card__sub">选择预设图标，或输入自定义 emoji</p>
            </div>
            <span class="card__preview">{{ avatarDraft }}</span>
          </div>
          <div class="card__body">
            <div class="avatar-grid">
              <button
                v-for="a in AVATAR_PRESETS"
                :key="a"
                class="avatar-option"
                :class="{ 'is-on': avatarDraft === a }"
                @click="pickAvatar(a)"
              >{{ a }}</button>
            </div>
            <label class="field">
              <span class="field__label">自定义头像</span>
              <input v-model="avatarDraft" type="text" maxlength="4" placeholder="输入 emoji，如 🛰" />
            </label>
            <div class="card__actions">
              <button class="btn btn--primary" @click="saveAvatar">应用头像</button>
            </div>
          </div>
        </section>

        <!-- 密码 -->
        <section class="card">
          <div class="card__head">
            <div>
              <h3 class="card__title">修改密码</h3>
              <p class="card__sub">
                {{ hasPassword ? '请输入当前密码后设置新密码' : '当前账号尚未设置密码，可直接设置新密码' }}
              </p>
            </div>
          </div>
          <div class="card__body">
            <label class="field">
              <span class="field__label">当前密码</span>
              <input
                v-model="pwdForm.old"
                type="password"
                autocomplete="current-password"
                :placeholder="hasPassword ? '请输入当前密码' : '当前无密码，可留空'"
              />
            </label>
            <label class="field">
              <span class="field__label">新密码</span>
              <input
                v-model="pwdForm.next"
                type="password"
                autocomplete="new-password"
                placeholder="至少 6 位"
              />
            </label>
            <label class="field">
              <span class="field__label">确认新密码</span>
              <input
                v-model="pwdForm.confirm"
                type="password"
                autocomplete="new-password"
                placeholder="再次输入新密码"
              />
            </label>
            <div class="card__actions">
              <button class="btn btn--primary" @click="savePassword">更新密码</button>
            </div>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.profile {
  display: flex;
  flex-direction: column;
  height: 100vh;
  min-height: 620px;
}

.profile-bar {
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 14px 30px;
  border-bottom: 1px solid var(--line);
  background: linear-gradient(180deg, rgba(10, 15, 20, 0.95), rgba(8, 12, 16, 0.9));
  flex: none;
}
.profile-bar__back {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.14em;
  color: var(--muted);
  text-transform: uppercase;
  transition: color 0.16s;
}
.profile-bar__back:hover {
  color: var(--text);
}
.profile-bar__ident {
  flex: 1;
  min-width: 0;
}
.profile-bar__title {
  font-size: 22px;
  margin: 2px 0 0;
}
.chip--mute {
  font-family: var(--font-mono);
  font-size: 9px;
  padding: 3px 10px;
  border: 1px solid var(--line);
  color: var(--muted);
}

.profile-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 24px 32px 40px;
  display: grid;
  grid-template-columns: 268px minmax(0, 1fr);
  gap: 20px;
  align-items: start;
}

/* 左侧概要 */
.summary {
  padding: 24px 20px 20px;
  border: 1px solid var(--line);
  background: var(--panel);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  position: sticky;
  top: 0;
}
.summary__avatar {
  width: 76px;
  height: 76px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: 34px;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid var(--line);
  margin-bottom: 8px;
}
.summary__name {
  margin: 0;
  font-family: var(--font-display);
  font-size: 21px;
  font-weight: 600;
}
.summary__title {
  margin: 0;
  font-size: 11px;
  color: var(--muted);
  text-align: center;
}
.summary__role {
  margin-top: 4px;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  padding: 2px 10px;
  border: 1px solid;
}
.summary__meta {
  width: 100%;
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px dashed var(--line);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.summary__row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 10px;
}
.summary__label {
  font-size: 10px;
  color: var(--muted-2);
  letter-spacing: 0.06em;
  flex: none;
}
.summary__value {
  font-size: 12px;
  color: var(--text-dim);
  text-align: right;
  word-break: break-all;
}
.summary__admin {
  width: 100%;
  margin-top: 16px;
}

/* 右侧表单 */
.forms {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.card {
  border: 1px solid var(--line);
  background: var(--panel);
}
.card__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  padding: 16px 20px;
  border-bottom: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.015);
}
.card__title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}
.card__sub {
  margin: 3px 0 0;
  font-size: 11px;
  color: var(--muted);
}
.card__preview {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: 22px;
  border: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.04);
}
.card__body {
  padding: 18px 20px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.card__actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 4px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.field__label {
  font-size: 11px;
  color: var(--muted);
  letter-spacing: 0.04em;
}
.field input {
  width: 100%;
  padding: 9px 11px;
  border: 1px solid var(--line);
  background: var(--bg-2);
  color: var(--text);
  font-size: 13px;
  outline: none;
  transition: border-color 0.15s;
}
.field input:focus {
  border-color: var(--accent);
}
.field__hint {
  font-size: 10px;
  color: var(--muted-2);
}

.avatar-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(46px, 1fr));
  gap: 8px;
}
.avatar-option {
  height: 46px;
  display: grid;
  place-items: center;
  font-size: 21px;
  border: 1px solid var(--line);
  background: var(--bg-2);
  transition: border-color 0.15s, background 0.15s, transform 0.15s;
}
.avatar-option:hover {
  border-color: rgba(242, 163, 60, 0.4);
  transform: translateY(-1px);
}
.avatar-option.is-on {
  border-color: var(--accent);
  background: var(--accent-soft);
}

@media (max-width: 980px) {
  .profile-body {
    grid-template-columns: 1fr;
    padding: 18px;
  }
  .summary {
    position: static;
  }
}
</style>
