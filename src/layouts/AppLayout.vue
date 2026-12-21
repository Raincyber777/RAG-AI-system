<script setup lang="ts">
/**
 * 全局布局：悬浮玻璃工作台（图标栏 hover 展开 + 命令栏 + bento 内容区）
 * 星域为全局常驻背景（NebulaBackground），内容滚动时相机轻微升降形成纵深视差
 * 游客模式：主内容区只读 —— 点击 / 输入 / 拖拽上传统一弹出登录提示；导航与退出不受限制
 */
import { useRouter, useRoute } from 'vue-router'
import { onMounted, ref, watch, computed } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import HexDecor from '@/components/HexDecor.vue'
import AnnouncementModal from '@/components/AnnouncementModal.vue'
import AuthModal from '@/components/AuthModal.vue'
import MembershipModal from '@/components/MembershipModal.vue'
import GuestHintModal from '@/components/GuestHintModal.vue'
import { userProfile } from '@/store/study'
import { isGuest, role, logout as authLogout, showGuestHint, buildAdminSsoUrl, membershipModalOpen } from '@/store/auth'
import { refreshUnread, unreadCount } from '@/store/notice'
import BrandLogo from '@/components/BrandLogo.vue'
import FloatingChat from '@/components/FloatingChat.vue'
import GlowDot from '@/components/GlowDot.vue'
import { setScrollOffset } from '@/state/nebulaService'
import { toggleTheme, getTheme } from '@/utils/theme'
import { WARP_PARAMS, dimJump, recentlyWarped } from '@/state/spaceWarp'

const router = useRouter()
const route = useRoute()
const sidebarOpen = ref(false)
const shellEnter = recentlyWarped() || route.query.sso === '1'
const shellExiting = ref(false)

/** 侧边栏导航项：path=路由页；action=动作项（会员中心无独立路由，点击打开全局会员弹窗） */
type NavItem =
  | { path: string; icon: string; label: string; action?: undefined }
  | { path?: undefined; icon: string; label: string; action: () => void }

/** 打开会员中心弹窗（移动端抽屉先收起） */
function openMembership() {
  sidebarOpen.value = false
  membershipModalOpen.value = true
}

const navs: NavItem[] = [
  { path: '/studio', icon: 'file', label: '课堂纪要' },
  { path: '/qa', icon: 'chat', label: '智能问答' },
  { path: '/notes', icon: 'book', label: '我的纪要' },
  { path: '/quiz', icon: 'edit', label: '自创题练习' },
  { path: '/study', icon: 'activity', label: '学习中心' },
  { path: '/dashboard', icon: 'chart', label: '数据看板' },
  { path: '/announcements', icon: 'horn', label: '公告管理' },
  { icon: 'crown', label: '会员中心', action: openMembership },
  { path: '/settings', icon: 'sliders', label: '个人设置' },
  { path: '/feedback', icon: 'flag', label: '问题反馈' },
  { path: '/guide', icon: 'star', label: '使用说明' },
]

const currentPageLabel = computed(() => navs.find((n) => n.path === route.path)?.label ?? '')

/** 切页洗牌动效：路由变化 → 主卡后移再回前 + 幽灵层重排（reduced-motion 不播） */
const shuffling = ref(false)
let shuffleTimer: ReturnType<typeof setTimeout> | null = null
watch(() => route.path, () => {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  shuffling.value = false
  requestAnimationFrame(() => {
    shuffling.value = true
    if (shuffleTimer) clearTimeout(shuffleTimer)
    shuffleTimer = setTimeout(() => { shuffling.value = false }, 560)
  })
})

/** 角标文案：99+ 封顶 */
function badgeText(n: number) {
  return n > 99 ? '99+' : String(n)
}

/** 内容滚动 → 相机轻微升降（纵深视差） */
function onContentScroll(e: Event) {
  setScrollOffset((e.target as HTMLElement).scrollTop)
}

// 新公告角标：登录后拉取；游客 → 注册/登录（isGuest true→false）后重新拉取
onMounted(() => {
  if (!isGuest.value) void refreshUnread()
})
watch(isGuest, (g, old) => {
  if (old && !g) void refreshUnread()
})

// 用户卡片点击 → 个人设置；退出登录需二次确认
function goSettings() {
  sidebarOpen.value = false
  router.push('/settings')
}
const showLogoutConfirm = ref(false)
function handleLogout() {
  showLogoutConfirm.value = false
  // 退出：工作台淡出并轻微下移，随后回登录页（星域重新浮现），禁止瞬间跳回
  shellExiting.value = true
  window.setTimeout(() => {
    authLogout()
    router.push('/login')
  }, WARP_PARAMS.exitDuration - 100)
}

/** 返回管理端（管理员 / 超级管理员）：携带登录态 SSO 跳回管理端工作台 */
function backToAdmin() {
  sidebarOpen.value = false
  dimJump()
  window.setTimeout(() => {
    window.location.href = buildAdminSsoUrl()
  }, WARP_PARAMS.jumpDelayMs)
}

/* ---------- 游客模式守卫：拦截主内容区的交互，统一弹出登录 ---------- */
const INTERACTIVE = 'button, input, textarea, select, label, a[href], [role="button"], [tabindex="0"]'
function guestAllowed(t: HTMLElement) {
  return !!t.closest('[data-guest-allow]')
}
function guestClick(e: MouseEvent) {
  if (!isGuest.value) return
  const t = e.target as HTMLElement | null
  if (!t || guestAllowed(t) || !t.closest(INTERACTIVE)) return
  e.preventDefault()
  e.stopPropagation()
  // 先弹「登录后即可使用」提示（含 × / 去登录 / 去注册），由用户选择再进登录或注册表单
  showGuestHint()
}
function guestMouseDown(e: MouseEvent) {
  if (!isGuest.value) return
  const t = e.target as HTMLElement | null
  if (!t || guestAllowed(t)) return
  // 阻止输入框聚焦：游客态下输入框只读
  if (t.closest('input, textarea, select')) e.preventDefault()
}
function guestDragOver(e: DragEvent) {
  if (!isGuest.value) return
  // 阻止浏览器直接打开拖入的文件；drop 时统一弹出登录
  e.preventDefault()
}
function guestDrop(e: DragEvent) {
  if (!isGuest.value) return
  e.preventDefault()
  e.stopPropagation()
  showGuestHint()
}
</script>

<template>
  <div
    class="shell"
    :class="{ 'shell-enter': shellEnter, exiting: shellExiting }"
    :style="{ '--page-offset': WARP_PARAMS.pageEnterOffset + 'px', '--stagger-main': WARP_PARAMS.staggerDelay[2] + 'ms', '--enter-x': route.query.sso === '1' ? '12px' : '0px' }"
    @click.capture="guestClick"
    @mousedown.capture="guestMouseDown"
    @dragover.capture="guestDragOver"
    @drop.capture="guestDrop"
  >
    <!-- 悬浮玻璃图标栏（hover 展开；移动端抽屉） -->
    <aside class="rail" :class="{ open: sidebarOpen }" data-guest-allow>
      <div class="rail-brand" @click="router.push('/studio')">
        <BrandLogo :size="32" variant="simple" />
        <span class="rail-brand-name">智学纪要</span>
      </div>

      <nav class="rail-nav">
        <template v-for="n in navs" :key="n.path ?? n.label">
          <!-- 动作项（会员中心）：无路由，点击打开会员弹窗 -->
          <button v-if="n.action" class="rail-item" :title="n.label" @click="n.action?.()">
            <span class="rail-ico"><AppIcon :name="n.icon" :size="19" /></span>
            <span class="rail-label">{{ n.label }}</span>
          </button>
          <router-link
            v-else
            :to="n.path"
            class="rail-item"
            :class="{ active: route.path === n.path }"
            :title="n.label"
            @click="sidebarOpen = false"
          >
            <span class="rail-ico">
              <GlowDot v-if="route.path === n.path" :size="5" color="var(--accent)" pulse class="rail-glow" />
              <AppIcon :name="n.icon" :size="19" />
            </span>
            <span class="rail-label">{{ n.label }}</span>
            <span v-if="n.path === '/announcements' && unreadCount > 0" class="rail-badge">{{ badgeText(unreadCount) }}</span>
          </router-link>
        </template>
      </nav>

      <div class="rail-foot">
        <button class="rail-item" @click="goSettings" title="个人设置">
          <span class="rail-ico">
            <img v-if="userProfile.avatar" :src="userProfile.avatar" class="avatar avatar-photo" :alt="userProfile.name" />
            <span v-else-if="isGuest" class="avatar avatar-guest"><AppIcon name="user" :size="15" /></span>
            <span v-else class="avatar" :style="{ background: userProfile.color }">{{ userProfile.name[0] }}</span>
          </span>
          <span class="rail-label rail-user">
            <span class="user-row">
              <span class="user-name">{{ isGuest ? '游客' : userProfile.name }}</span>
              <!-- 会员标注：皇冠图标，仅有效会员展示 -->
              <AppIcon v-if="!isGuest && userProfile.vip" name="crown" :size="14" class="user-vip" />
            </span>
          </span>
        </button>
        <button class="rail-item" @click="showLogoutConfirm = true" title="退出登录">
          <span class="rail-ico"><AppIcon name="logout" :size="17" /></span>
          <span class="rail-label">退出登录</span>
        </button>
      </div>
    </aside>

    <!-- 遮罩（移动端抽屉） -->
    <div v-if="sidebarOpen" class="mask" data-guest-allow @click="sidebarOpen = false"></div>

    <!-- 工作区：命令栏 + 内容 -->
    <div class="workspace">
      <header class="cmd-bar" data-guest-allow>
        <button class="cmd-menu" @click="sidebarOpen = !sidebarOpen"><AppIcon name="menu" :size="18" /></button>
        <div class="cmd-title">
          <GlowDot :size="7" color="var(--accent)" pulse />
          <span class="cmd-page">{{ currentPageLabel }}</span>
        </div>
        <div class="cmd-right">
          <button class="cmd-theme" :title="getTheme() === 'light' ? '切换深色' : '切换白天'" :aria-label="getTheme() === 'light' ? '切换深色' : '切换白天'" @click="toggleTheme()">
            <AppIcon :name="getTheme() === 'light' ? 'moon' : 'sun'" :size="16" />
          </button>
          <button v-if="!isGuest && role !== 'user'" class="cmd-admin" @click="backToAdmin">
            <AppIcon name="arrow-left" :size="14" />
            <span>返回管理端</span>
          </button>
        </div>
      </header>

      <!-- 卡片堆内容区：页面=浮层卡片，后方两层幽灵卡边；切页时洗牌动效（前推后让） -->
      <div class="content-stack" :class="{ 'is-shuffling': shuffling }">
        <div class="stack-ghost g2" aria-hidden="true"></div>
        <div class="stack-ghost g1" aria-hidden="true"></div>
        <main class="content" @scroll="onContentScroll">
        <HexDecor pos="tl" :flip="route.path.length % 2 === 1" />
        <HexDecor v-if="route.path !== '/qa'" :flip="route.path.length % 2 === 0" />
          <!-- 问答页 / 课堂纪要工作台 keep-alive：跳转其他页面再回来保持现场
               （问答：会话与输入内容；工作台：已选材料 / 生成进度 / 流式渲染进度） -->
          <router-view v-slot="{ Component }">
            <Transition name="page-shuffle" mode="out-in">
              <keep-alive include="QAPage,StudioPage,QuizPage">
                <component :is="Component" />
              </keep-alive>
            </Transition>
          </router-view>
        </main>
      </div>
    </div>

    <!-- 退出登录确认弹窗（游客无账号：文案更直接，只问是否确认退出） -->
    <div v-if="showLogoutConfirm" class="modal-mask" data-guest-allow @click.self="showLogoutConfirm = false">
      <div class="modal modal-sm">
        <div class="modal-title">{{ isGuest ? '退出游客模式' : '退出登录' }}</div>
        <p class="modal-sub">
          {{ isGuest ? '当前为游客身份浏览，没有账号数据，确认退出并返回首页吗？' : '确定要退出当前账号吗？退出后需重新登录才能继续使用。' }}
        </p>
        <div class="modal-actions">
          <button class="btn btn-secondary" @click="showLogoutConfirm = false">取消</button>
          <button class="btn btn-danger" @click="handleLogout">{{ isGuest ? '确认退出' : '退出登录' }}</button>
        </div>
      </div>
    </div>

    <!-- 游客提示弹窗：游客态点击功能操作时提醒，含去登录 / 去注册入口 -->
    <GuestHintModal />

    <!-- 登录后新公告弹窗：只提醒一次，点「我知道了」后不再弹（发新公告除外） -->
    <AnnouncementModal />

    <!-- 登录 / 注册弹窗（提示弹窗选择后打开，登录后原地恢复完整权限） -->
    <AuthModal />

    <!-- 会员中心弹窗（虚拟付费演示）：配额超额引导与个人设置入口共用 -->
    <MembershipModal :open="membershipModalOpen" @close="membershipModalOpen = false" />

    <!-- 悬浮球快问：非问答页提供随时唤起的轻量对话（跨纪要自由对话链路） -->
    <FloatingChat v-if="!isGuest" />
  </div>
</template>

<style scoped>
.shell { position: relative; z-index: 1; display: flex; height: 100%; background: transparent; }

/* ---- 悬浮玻璃图标栏 ---- */
.rail {
  position: fixed; left: 14px; top: 14px; bottom: 14px; width: 68px; z-index: 40;
  display: flex; flex-direction: column; overflow: hidden;
  border-radius: 20px;
  background: color-mix(in srgb, var(--bg-card) 88%, transparent);
  border: 1px solid var(--hairline-soft);
  backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
  box-shadow: var(--shadow-rail);
  transition: width 0.25s cubic-bezier(0.4, 0, 0.2, 1), transform 0.25s ease;
}
.rail:hover, .rail.open { width: 212px; }
.rail-brand {
  display: flex; align-items: center; gap: 10px; height: 60px; flex-shrink: 0;
  padding: 0 22px; cursor: pointer;
}
/* 收起态品牌 Logo 与下方导航图标列对齐（图标中心 x≈33px，logo 从 22px 起排会偏右 5px）；展开后复位与文字对齐 */
.rail-brand :deep(.brand-logo) { margin-left: -5px; transition: margin-left 0.25s cubic-bezier(0.4, 0, 0.2, 1); }
.rail:hover .rail-brand :deep(.brand-logo),
.rail.open .rail-brand :deep(.brand-logo) { margin-left: 0; }
.rail-brand-name { font-size: 14.5px; font-weight: 600; color: var(--text-primary); white-space: nowrap; opacity: 0; transition: opacity 0.2s ease 0.08s; }
.rail:hover .rail-brand-name, .rail.open .rail-brand-name { opacity: 1; }
.rail-nav { flex: 1; padding: 6px 0; display: flex; flex-direction: column; gap: 2px; overflow-y: auto; overflow-x: hidden; }
.rail-item {
  position: relative;
  display: flex; align-items: center; gap: 12px; height: 44px; flex-shrink: 0;
  margin: 1px 10px; padding: 0 13px; border-radius: 13px;
  border: none; background: transparent; font-family: inherit; text-align: left;
  color: var(--text-secondary); font-size: 14px; font-weight: 500; cursor: pointer;
  text-decoration: none; white-space: nowrap;
  transition: background 0.15s ease, color 0.15s ease;
}
.rail-item:hover { background: var(--bg-hover); color: var(--text-primary); }
.rail-item.active { background: var(--accent-soft); color: var(--primary); }
.rail-ico { position: relative; width: 20px; height: 20px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.rail-glow { position: absolute; left: -5px; top: -5px; }
.rail-label { opacity: 0; transition: opacity 0.2s ease 0.08s; }
.rail:hover .rail-label, .rail.open .rail-label { opacity: 1; }
.rail-user { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.rail-badge {
  position: absolute; right: 10px; top: 50%; transform: translateY(-50%);
  min-width: 17px; height: 17px; padding: 0 5px;
  border-radius: 999px; background: var(--error); color: #fff;
  font-size: 10.5px; font-weight: 700; line-height: 17px; text-align: center;
}
.rail:hover .rail-badge { position: static; transform: none; margin-left: auto; }
.rail-divider { height: 1px; background: var(--hairline-soft); margin: 8px 12px; }
.rail-foot { padding: 8px 0; border-top: 1px solid var(--hairline-soft); }

/* 头像（栏内迷你版） */
.avatar { width: 22px; height: 22px; border-radius: 50%; font-size: 10px; font-weight: 600; color: #fff; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; overflow: hidden; }
.avatar-photo { object-fit: cover; width: 22px; height: 22px; }
.avatar-guest { background: var(--surface); color: var(--stone); }
.rail-user .user-name { font-size: 13px; font-weight: 600; color: var(--text-primary); }
/* 用户名 + 会员金冠徽标同行 */
.user-row { display: flex; align-items: center; gap: 5px; min-width: 0; }
.user-row .user-name { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.user-vip { flex-shrink: 0; color: var(--primary); }

/* ---- 工作区：命令栏 + 内容 ---- */
.workspace {
  position: relative; z-index: 1; flex: 1; min-width: 0; display: flex; flex-direction: column; margin-left: 96px;
  transition: margin-left 0.25s cubic-bezier(0.4, 0, 0.2, 1);
}
/* 侧栏 hover 伸长时把工作区（顶栏+内容卡）一起往右挤，收起时滑回；移动端抽屉保持覆盖式不受影响 */
@media (min-width: 901px) {
  .rail:hover ~ .workspace { margin-left: 240px; }
}
.cmd-bar {
  position: sticky; top: 12px; z-index: 30;
  margin: 12px 18px 0; height: 52px; flex-shrink: 0;
  display: flex; align-items: center; gap: 14px; padding: 0 18px;
  border-radius: 15px;
  background: color-mix(in srgb, var(--bg-card) 88%, transparent);
  border: 1px solid var(--border);
  backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
  box-shadow: var(--shadow-cmd);
}
.cmd-menu { display: none; border: none; background: transparent; color: var(--slate); cursor: pointer; padding: 4px; }
.cmd-title { display: flex; align-items: center; gap: 10px; min-width: 0; }
.cmd-page { font-size: 15px; font-weight: 600; color: var(--text-primary); letter-spacing: 0.04em; }
.cmd-right { margin-left: auto; display: flex; align-items: center; gap: 12px; }
.cmd-theme {
  width: 32px; height: 32px; border-radius: 50%; flex-shrink: 0;
  border: 1px solid var(--border); background: color-mix(in srgb, var(--bg-card) 85%, transparent);
  color: var(--text-secondary); cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: all 0.15s ease;
}
.cmd-theme:hover { color: var(--accent); border-color: var(--accent); }
.cmd-admin {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 7px 16px; border-radius: 8px; font-size: 13px; font-weight: 600; font-family: inherit;
  border: 1px solid color-mix(in srgb, var(--accent) 55%, transparent);
  background: var(--accent-soft); color: var(--accent);
  cursor: pointer; transition: background 0.15s ease, box-shadow 0.15s ease;
  box-shadow: 0 4px 14px color-mix(in srgb, var(--accent) 18%, transparent);
}
.cmd-admin:hover { background: color-mix(in srgb, var(--accent) 22%, transparent); box-shadow: 0 4px 18px color-mix(in srgb, var(--accent) 30%, transparent); }

/* ---- 卡片堆内容区：页面=浮层卡片，后方两层幽灵卡边（仅顶缘露出） ---- */
.content-stack {
  position: relative; flex: 1; min-width: 0; min-height: 0;
  display: flex; flex-direction: column;
  margin: 34px 24px 24px;
}
.stack-ghost {
  position: absolute; left: 0; right: 0; z-index: 0;
  border-radius: 18px; pointer-events: none;
  background: color-mix(in srgb, var(--bg-card) 74%, transparent);
  border: 1px solid var(--hairline);
  box-shadow: 0 -10px 30px rgba(23, 43, 77, 0.07);
}
.stack-ghost.g1 { top: -14px; height: 52px; left: 10px; right: 10px; }
.stack-ghost.g2 { top: -28px; height: 44px; left: 20px; right: 20px; opacity: 0.55; }

.content {
  position: relative; z-index: 1;
  flex: 1; min-width: 0; min-height: 0; overflow-y: auto; display: flex; flex-direction: column;
  border-radius: 18px;
  /* 卡内即"页面"：浅灰蓝底，让页内白卡片形成第二层级 */
  background: color-mix(in srgb, var(--bg-page) 80%, var(--bg-card));
  border: 1px solid var(--hairline-soft);
  box-shadow: var(--shadow-mockup);
}

/* ---- 切页洗牌：主卡向后压再弹回最前 + 幽灵层重排 ---- */
.content-stack.is-shuffling .content { animation: card-shuffle 0.52s cubic-bezier(0.4, 0, 0.2, 1); }
@keyframes card-shuffle {
  0% { transform: none; box-shadow: var(--shadow-mockup); }
  38% { transform: translateY(13px) scale(0.973); box-shadow: 0 8px 24px rgba(23, 43, 77, 0.10); }
  100% { transform: none; box-shadow: var(--shadow-mockup); }
}
.content-stack.is-shuffling .stack-ghost.g1 { animation: ghost-restack-1 0.52s cubic-bezier(0.4, 0, 0.2, 1); }
.content-stack.is-shuffling .stack-ghost.g2 { animation: ghost-restack-2 0.52s cubic-bezier(0.4, 0, 0.2, 1); }
@keyframes ghost-restack-1 {
  0%, 100% { transform: none; opacity: 1; }
  38% { transform: translateY(-12px); opacity: 0.7; }
}
@keyframes ghost-restack-2 {
  0%, 100% { transform: none; opacity: 0.55; }
  38% { transform: translateY(-14px); opacity: 0.8; }
}

/* 页面组件进出（out-in）：旧页向后沉，新页向前浮起 */
.page-shuffle-enter-active { transition: opacity 0.28s ease, transform 0.28s cubic-bezier(0.4, 0, 0.2, 1); }
.page-shuffle-leave-active { transition: opacity 0.16s ease, transform 0.16s ease; }
.page-shuffle-enter-from { opacity: 0; transform: translateY(14px) scale(0.988); }
.page-shuffle-leave-to { opacity: 0; transform: translateY(-10px) scale(0.992); }

/* ---- 进站入场 stagger ---- */
.shell-enter .rail { animation: shell-in 0.42s ease both; animation-delay: 0ms; }
.shell-enter .cmd-bar { animation: shell-in 0.42s ease both; animation-delay: 40ms; }
.shell-enter .content-stack { animation: shell-in 0.42s ease both; animation-delay: var(--stagger-main, 80ms); }
@keyframes shell-in {
  from { opacity: 0; transform: translateY(var(--page-offset, 14px)); }
  to { opacity: 1; transform: none; }
}
/* ---- 退出：工作台淡出并轻微下移 ---- */
.shell.exiting .rail,
.shell.exiting .cmd-bar,
.shell.exiting .content-stack {
  opacity: 0; transform: translateY(12px);
  transition: opacity 0.3s ease, transform 0.3s ease;
  pointer-events: none;
}

.mask { display: none; }

@media (max-width: 900px) {
  .content-stack { margin: 10px 12px 14px; }
  .stack-ghost.g2 { display: none; }
  .stack-ghost.g1 { top: -9px; left: 6px; right: 6px; }
  .rail {
    transform: translateX(-130%); width: 212px;
    box-shadow: var(--shadow-modal);
  }
  .rail.open { transform: none; }
  .rail-label, .rail-brand-name { opacity: 1; }
  .cmd-menu { display: flex; }
  .mask { display: block; position: fixed; inset: 0; background: rgba(0, 0, 0, 0.45); z-index: 35; }
}
@media (prefers-reduced-motion: reduce) {
  .content-stack.is-shuffling .content,
  .content-stack.is-shuffling .stack-ghost.g1,
  .content-stack.is-shuffling .stack-ghost.g2 { animation: none; }
  .page-shuffle-enter-active, .page-shuffle-leave-active { transition-duration: 0.15s; }
  .shell-enter .rail, .shell-enter .cmd-bar, .shell-enter .content-stack { animation-duration: 0.25s; animation-delay: 0ms; }
  .shell.exiting .rail, .shell.exiting .cmd-bar, .shell.exiting .content-stack { transition-duration: 0.15s; }
  .rail, .workspace { transition: none; }
}
</style>
