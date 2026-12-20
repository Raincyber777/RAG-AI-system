<script setup lang="ts">
/**
 * 星云导航登录门（/login · 进站入口）
 * 星云网络即站点外壳：功能节点对应业务页面，登录/注册走登录节点气泡
 * 节点配置见 config/nebulaNav.ts，WebGL 核心在 composables/useNebulaNav.ts
 */
import { ref, reactive, computed, nextTick, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import PolicyModal from '@/components/PolicyModal.vue'
import AppIcon from '@/components/AppIcon.vue'
import CanvasCaptcha from '@/components/CanvasCaptcha.vue'
import BrandLogo from '@/components/BrandLogo.vue'
import { NAV_NODES, type NebulaNode } from '@/config/nebulaNav'
import { easeInOutCubic } from '@/composables/useNebulaNav'
import { registerNebulaHandlers, getNebula } from '@/state/nebulaService'
import { login as authLogin, register as authRegister } from '@/store/auth'
import { beginEnter, settleWarp, WARP_PARAMS } from '@/state/spaceWarp'
import { theme, toggleTheme } from '@/utils/theme'
import { authApi, faqApi, type CodeChannel, type CodePurpose } from '@/api'
import { ApiError } from '@/api/http'
import { PRIVACY_POLICY, USER_AGREEMENT, prefetchLegalDocs, type PolicyDoc } from '@/content/policies'

const route = useRoute()
const router = useRouter()

const active = ref<NebulaNode | null>(null)
const bubbleOpen = ref(false)
const bubblePos = reactive({ left: '0px', top: '0px', origin: 'top left', above: false })
const bubbleShown = ref(false)
const loginTab = ref<'login' | 'register'>('login')
const isMobileRef = ref(false)


/* ---------- 表单状态 ---------- */
type LoginType = 'email' | 'phone'
const loginType = ref<LoginType>('email')
const showLoginPwd = ref(false)
const showRegPwd = ref(false)
const forgotOpen = ref(false)
const notFoundOpen = ref(false)
const loginAccount = ref('')
const loginPwd = ref('')
const regName = ref('')
const regPhone = ref('')
const regEmail = ref('')
const regPwd = ref('')
const regConfirm = ref('')
const regCode = ref('')
const codeSending = ref(false)
const codeCountdown = ref(0)
let codeTimer: ReturnType<typeof setInterval> | null = null
const codeReceived = ref(false)
const authError = ref('')
const authLoading = ref(false)
const regMismatch = computed(() => regConfirm.value.length > 0 && regConfirm.value !== regPwd.value)

/** 流程描述中的箭头高亮为橙色 */
function arw(s: string) {
  return s.replace(/→/g, '<span class="arw">→</span>')
}

/** 页面级 Toast：挂 body，3s 自动移除 */
function showToast(text: string, type: 'success' | 'error' = 'success') {
  const el = document.createElement('div')
  el.className = `nv-toast ${type}`
  el.textContent = text
  document.body.appendChild(el)
  requestAnimationFrame(() => el.classList.add('in'))
  window.setTimeout(() => {
    el.classList.remove('in')
    window.setTimeout(() => el.remove(), 300)
  }, 3000)
}
const loginCaptchaInput = ref('')
const regCaptchaInput = ref('')
const loginExpectedCode = ref('')
const regExpectedCode = ref('')
const loginVerified = computed(() => loginCaptchaInput.value.trim().toUpperCase() === loginExpectedCode.value)
const regVerified = computed(() => regCaptchaInput.value.trim().toUpperCase() === regExpectedCode.value)
const flying = ref(false)
const leaving = ref(false)
const agree = ref(false)
const policyDoc = ref<PolicyDoc | null>(null)

function showPolicy(key: PolicyDoc['key']) {
  policyDoc.value = key === 'terms' ? USER_AGREEMENT : PRIVACY_POLICY
}

/** 协议弹窗内的文档切换：滑块与内容跟随所选 tab */
function switchPolicy(key: PolicyDoc['key']) {
  policyDoc.value = key === 'terms' ? USER_AGREEMENT : PRIVACY_POLICY
}

const isAuthed = () => !!localStorage.getItem('zy_token') || !!localStorage.getItem('zy_guest')

/* ---------- 板块内容（100% 复刻原版首页） ---------- */
const sectionBubble = ref<'product' | 'how' | 'faq' | null>(null)

const features = [
  { icon: 'upload', tint: 'fi-lavender', title: '多模态材料上传', desc: '录音、板书照片、课堂视频、讲义文档统一拖进上传区，支持格式自动识别' },
  { icon: 'layers', tint: 'fi-sky', title: 'Agent 可视化流水线', desc: '抽帧、转写、图片理解、融合生成、向量入库，每一步进度实时可见' },
  { icon: 'link', tint: 'fi-mint', title: '全程可溯源', desc: '每个结论都带录音时间戳或图片页码，点开即可核对录音与板书原文' },
  { icon: 'edit', tint: 'fi-peach', title: '追问与练习', desc: '基于纪要多轮追问、自动出题练习，错题自动进入错题本按章节重练' },
]

const steps = [
  { title: '上传课堂材料', desc: '把课堂录音、板书照片或短视频拖进工作台，选好所属课程与课堂主题' },
  { title: 'Agent 自动处理', desc: '提取音频 → 抽取关键帧 → 图片理解 → 语音转写 → 融合生成 → 向量入库，全程可视化' },
  { title: '纪要 · 追问 · 练习', desc: '流式生成结构化课堂纪要并随时导出；继续追问，或一键生成练习题巩固' },
]

const DEFAULT_FAQS: { q: string; a: string }[] = [
  {
    q: '纪要里的「录音 03:24」是怎么来的？',
    a: '语音转写模型会为每句话打上时间戳，纪要生成时把结论与其出处对齐，因此每个知识点都能定位到录音的精确时间点，点开角标即可核对原文。',
  },
  {
    q: '视频太大，浏览器会卡吗？',
    a: '视频在浏览器端抽帧，只把关键帧和音轨送往后端，传输量远小于原视频。建议单个视频不超过 20 分钟；过长可先剪辑或只上传录音。',
  },
  {
    q: '我的课堂数据安全吗？',
    a: '录音、图片与纪要仅存储在你的课堂知识库中，不会参与任何模型训练；只有你本人能看到自己的课堂内容，可随时删除。',
  },
]
const faqs = ref(DEFAULT_FAQS.map((f) => ({ ...f })))
const faqOpenIdx = ref(-1)
const sectionMeta: Record<string, { title: string; sub: string }> = {
  product: { title: '一个工作台，装下整堂课', sub: '从材料上传到练习巩固，学习闭环的每一步都在这里' },
  how: { title: '三步，把课堂变成知识库', sub: 'Agent 按材料类型自动编排处理步骤，你只需要上传' },
  faq: { title: '常见问题', sub: '关于课堂纪要与数据安全的三个高频问题' },
}

function syncQuery(node: NebulaNode | null) {
  const q = { ...route.query }
  if (node) q.node = node.name
  else delete q.node
  router.replace({ query: q })
}

/* ---------- 气泡：视口自适应四向定位（登录/板块通用） ---------- */
const MARGIN = 24
const GAP = 40

function positionBubble(nodeName: string) {
  const node = NAV_NODES.find((n) => n.name === nodeName)
  if (!node) return
  const pt = getNebula()?.projectNode(node)
  const vw = window.innerWidth
  const vh = window.innerHeight
  if (!pt || isMobileRef.value) {
    bubblePos.left = '50%'
    bubblePos.top = '50%'
    return
  }
  // 真实尺寸优先，未挂载时用估算值
  const el = document.querySelector('.login-bubble') as HTMLElement | null
  const bw = el?.offsetWidth || 460
  const bh = el?.offsetHeight || 620
  // 水平：优先节点右侧 → 左侧 → 水平居中
  let x = pt.x + GAP
  if (x + bw > vw - MARGIN) x = pt.x - GAP - bw
  if (x + bw > vw - MARGIN || x < MARGIN) x = (vw - bw) / 2
  // 垂直：与节点垂直居中 → 底部超界上移 → 顶部不足贴 margin
  let y = pt.y - bh / 2
  if (y + bh > vh - MARGIN) y = vh - MARGIN - bh
  if (y < MARGIN) y = MARGIN
  // 兜底钳制
  x = Math.max(MARGIN, Math.min(x, vw - bw - MARGIN))
  y = Math.max(MARGIN, Math.min(y, vh - bh - MARGIN))
  bubblePos.left = `${Math.round(x)}px`
  bubblePos.top = `${Math.round(y)}px`
}

function activeBubbleName() {
  return active.value?.name ?? 'login'
}

function onViewportResize() {
  if (bubbleOpen.value && !isMobileRef.value) positionBubble(activeBubbleName())
}

// 表单切换 / 板块气泡开合高度不同：重新定位
watch(loginTab, () => {
  if (bubbleOpen.value && !isMobileRef.value) nextTick(() => positionBubble(activeBubbleName()))
})
watch(faqOpenIdx, () => {
  if (bubbleOpen.value && !isMobileRef.value) nextTick(() => positionBubble(activeBubbleName()))
})

function openBubbleFor(name: string) {
  positionBubble(name)
  bubbleOpen.value = true
  // 等真实尺寸渲染完再做一次精确定位
  nextTick(() => {
    positionBubble(name)
    requestAnimationFrame(() => {
      bubbleShown.value = true
    })
  })
  getNebula()?.setUiLocked(true)
}

/* ---------- 标题悬停（JS 驱动：hero-title 为 PE none，:hover 不生效） ---------- */
const heroHovered = ref(false)
const heroEl = ref<HTMLElement | null>(null)
void heroEl
function onGlobalPointerMove(e: PointerEvent) {
  const el = heroEl.value
  if (!el) return
  const r = el.getBoundingClientRect()
  heroHovered.value = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
}

function openBubble() {
  openBubbleFor('login')
}

function closeBubble(flyBack = true) {
  bubbleShown.value = false
  bubbleOpen.value = false
  sectionBubble.value = null
  active.value = null
  activeSection.value = null
  flying.value = false
  getNebula()?.setUiLocked(false)
  if (flyBack) getNebula()?.goOverview()
}

function startLogin() {
  const node = NAV_NODES.find((n) => n.name === 'login')
  if (!node) return
  if (active.value?.name === 'login') {
    openBubble()
    return
  }
  authError.value = ''
  flying.value = true
  getNebula()?.focusNode(node, false, 1200)
}

/* ---------- 右上角板块导航（FAB + 下拉菜单；纯手动开合：点按钮开、点外部/Esc/选中项收） ---------- */
const NAV_MENU: { id: NebulaNode['name']; label: string }[] = [
  { id: 'product', label: '产品功能' },
  { id: 'how', label: '使用流程' },
  { id: 'faq', label: '常见问题' },
  { id: 'login', label: '登录体验' },
]
const isOpen = ref(false)
const activeSection = ref<string | null>(null)
const fabEl = ref<HTMLButtonElement | null>(null)
const menuEl = ref<HTMLElement | null>(null)
const fabHint = ref(false)

function toggleMenu() {
  isOpen.value = !isOpen.value
}

/** 首页昼夜切换（无需进站） */
const isDark = computed(() => theme.value === 'dark')

function onDocPointerDown(e: PointerEvent) {
  const t = e.target as Node | null
  if (t && (fabEl.value?.contains(t) || menuEl.value?.contains(t))) return
  isOpen.value = false
}
function onDocKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !isOpen.value) return
  isOpen.value = false
  fabEl.value?.focus()
}
watch(isOpen, (v) => {
  if (v) {
    document.addEventListener('pointerdown', onDocPointerDown, true)
    document.addEventListener('keydown', onDocKeydown, true)
  } else {
    document.removeEventListener('pointerdown', onDocPointerDown, true)
    document.removeEventListener('keydown', onDocKeydown, true)
  }
})

/** 菜单跳转：关菜单/已有弹窗 → 900ms easeInOutCubic 飞抵节点 → onArrive 开气泡 */
function menuJump(id: string) {
  if (getNebula()?.isBusy()) return
  if (activeSection.value === id && bubbleOpen.value) {
    isOpen.value = false
    return
  }
  const node = NAV_NODES.find((n) => n.name === id)
  if (!node) return
  isOpen.value = false
  if (bubbleOpen.value) closeBubble(false)
  authError.value = ''
  flying.value = true
  activeSection.value = id
  getNebula()?.focusNode(node, false, 900, easeInOutCubic)
}

/* ---------- 表单提交 ---------- */
async function submitLogin() {
  if (authLoading.value) return
  authError.value = ''
  const account = loginAccount.value.trim()
  if (!account || !loginPwd.value) {
    authError.value = loginType.value === 'email' ? '请填写邮箱与密码' : '请填写手机号与密码'
    return
  }
  if (loginType.value === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account)) {
    authError.value = '请填写正确的邮箱'
    return
  }
  if (loginType.value === 'phone' && !/^1[3-9]\d{9}$/.test(account)) {
    authError.value = '请填写正确的手机号'
    return
  }
  authLoading.value = true
  try {
    const payload = await authLogin(account, loginPwd.value)
    showToast('登录成功，即将进入课堂')
    const isAdminRole = payload.user?.role === 'admin' || payload.user?.role === 'super'
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const finish = () => {
      closeBubble(false)
      if (isAdminRole) window.location.href = '/admin/welcome?sso=1'
      else router.replace('/studio')
    }
    if (reduced) {
      finish()
      return
    }
    // 安静转场：登录页内容淡出（星域保留）→ 暗纱交叉 → 路由切换 → 沉淀
    leaving.value = true
    beginEnter()
    getNebula()?.pulseStars()
    window.setTimeout(() => {
      finish()
      settleWarp()
    }, WARP_PARAMS.crossMs + 20)
  } catch (e) {
    const msg = e instanceof ApiError ? e.message : '网络异常，请稍后再试'
    // 未注册账号：弹提示窗引导去注册（后端 400 detail 含「尚未注册」关键字兜底）
    if (msg.includes('尚未注册') || msg.includes('未注册')) {
      authError.value = ''
      notFoundOpen.value = true
      return
    }
    authError.value = msg
  } finally {
    authLoading.value = false
  }
}

async function sendCode() {
  if (codeSending.value || codeCountdown.value > 0) return
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(regEmail.value.trim())) {
    showToast('请先填写正确的邮箱', 'error')
    return
  }
  authError.value = ''
  codeSending.value = true
  try {
    const res = await authApi.sendCode('email' as CodeChannel, regEmail.value.trim())
    if (res.dev_code) regCode.value = res.dev_code
    codeReceived.value = true
    showToast('验证码已发送至您的邮箱，请查收')
    codeCountdown.value = 60
    codeTimer = setInterval(() => {
      codeCountdown.value -= 1
      if (codeCountdown.value <= 0 && codeTimer) {
        clearInterval(codeTimer)
        codeTimer = null
      }
    }, 1000)
  } catch (e) {
    authError.value = e instanceof ApiError ? e.message : '网络异常，请稍后再试'
  } finally {
    codeSending.value = false
  }
}

const regFormOk = computed(
  () =>
    regName.value.trim().length > 0 &&
    /^1[3-9]\d{9}$/.test(regPhone.value.trim()) &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(regEmail.value.trim()) &&
    regPwd.value.length >= 6 &&
    regConfirm.value === regPwd.value &&
    regCode.value.trim().length > 0 &&
    regVerified.value &&
    agree.value,
)

async function submitRegister() {
  if (authLoading.value) return
  authError.value = ''
  if (!regName.value || !regPhone.value || !regEmail.value || !regPwd.value || !regConfirm.value || !regCode.value) {
    authError.value = '请填写完整注册信息'
    return
  }
  if (!/^1[3-9]\d{9}$/.test(regPhone.value.trim())) {
    authError.value = '请填写正确的手机号'
    return
  }
  if (regPwd.value !== regConfirm.value) {
    authError.value = '两次输入的密码不一致'
    return
  }
  if (!agree.value) {
    authError.value = '请先勾选同意用户协议与隐私政策'
    return
  }
  authLoading.value = true
  try {
    await authRegister({
      name: regName.value.trim(),
      phone: regPhone.value.trim(),
      email: regEmail.value.trim(),
      password: regPwd.value,
      code: regCode.value.trim(),
      code_channel: 'email' as CodeChannel,
    })
    showToast('注册成功，已自动登录')
    const regReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const regFinish = () => {
      closeBubble(false)
      router.replace('/studio')
    }
    if (regReduced) {
      regFinish()
      return
    }
    leaving.value = true
    beginEnter()
    getNebula()?.pulseStars()
    window.setTimeout(() => {
      regFinish()
      settleWarp()
    }, WARP_PARAMS.crossMs + 20)
  } catch (e) {
    authError.value = e instanceof ApiError ? e.message : '网络异常，请稍后再试'
  } finally {
    authLoading.value = false
  }
}

function switchTab(t: 'login' | 'register') {
  loginTab.value = t
  authError.value = ''
  forgotOpen.value = false
}

/* ---------- 忘记密码：方式一 邮箱验证码自助找回；方式二 联系管理员重置 ---------- */
const forgotMethod = ref<'email' | 'admin'>('email')
const forgotEmail = ref('')
const forgotCode = ref('')
const forgotPwd = ref('')
const forgotConfirm = ref('')
const forgotError = ref('')
const forgotLoading = ref(false)
const forgotSending = ref(false)
const forgotCountdown = ref(0)
let forgotTimer: ReturnType<typeof setInterval> | null = null
const showForgotPwd = ref(false)
const forgotMismatch = computed(() => forgotConfirm.value.length > 0 && forgotConfirm.value !== forgotPwd.value)

function stopForgotCountdown() {
  if (forgotTimer) {
    clearInterval(forgotTimer)
    forgotTimer = null
  }
  forgotCountdown.value = 0
}

/** 打开找回面板：从登录表单进来时预填已输入的邮箱 */
function openForgot() {
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(loginAccount.value.trim())) forgotEmail.value = loginAccount.value.trim()
  forgotMethod.value = 'email'
  forgotError.value = ''
  forgotOpen.value = true
}

/** 关闭找回面板并复位表单，回到登录 */
function closeForgot() {
  forgotOpen.value = false
  forgotError.value = ''
  stopForgotCountdown()
}

async function sendForgotCode() {
  if (forgotSending.value || forgotCountdown.value > 0) return
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(forgotEmail.value.trim())) {
    forgotError.value = '请先填写注册时绑定的邮箱'
    return
  }
  forgotError.value = ''
  forgotSending.value = true
  try {
    const res = await authApi.sendCode('email' as CodeChannel, forgotEmail.value.trim(), 'reset_password' as CodePurpose)
    if (res.dev_code) forgotCode.value = res.dev_code
    showToast('验证码已发送至您的邮箱，请查收')
    forgotCountdown.value = 60
    forgotTimer = setInterval(() => {
      forgotCountdown.value -= 1
      if (forgotCountdown.value <= 0 && forgotTimer) {
        clearInterval(forgotTimer)
        forgotTimer = null
      }
    }, 1000)
  } catch (e) {
    forgotError.value = e instanceof ApiError ? e.message : '网络异常，请稍后再试'
  } finally {
    forgotSending.value = false
  }
}

async function submitForgot() {
  if (forgotLoading.value) return
  forgotError.value = ''
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(forgotEmail.value.trim())) {
    forgotError.value = '请填写注册时绑定的邮箱'
    return
  }
  if (!forgotCode.value.trim()) {
    forgotError.value = '请输入邮箱验证码'
    return
  }
  if (forgotPwd.value.length < 8) {
    forgotError.value = '新密码至少需要 8 位'
    return
  }
  if (forgotConfirm.value !== forgotPwd.value) {
    forgotError.value = '两次输入的新密码不一致'
    return
  }
  forgotLoading.value = true
  try {
    const res = await authApi.forgotPassword(forgotEmail.value.trim(), forgotCode.value.trim(), forgotPwd.value)
    showToast(res.detail || '密码已重置，请使用新密码登录')
    const email = forgotEmail.value.trim()
    closeForgot()
    // 回到登录表单并预填邮箱，直接用新密码登录
    loginAccount.value = email
    switchTab('login')
  } catch (e) {
    forgotError.value = e instanceof ApiError ? e.message : '网络异常，请稍后再试'
  } finally {
    forgotLoading.value = false
  }
}

/** 未注册弹窗 → 去注册：关闭弹窗并切到注册表单 */
function goRegister() {
  notFoundOpen.value = false
  switchTab('register')
}

function switchLoginType(t: LoginType) {
  loginType.value = t
  authError.value = ''
}

// 用户修改邮箱后旧验证码失效：重置倒计时与已收码状态
watch(regEmail, () => {
  if (codeTimer) {
    clearInterval(codeTimer)
    codeTimer = null
  }
  codeCountdown.value = 0
  codeReceived.value = false
})

onMounted(() => {
  window.addEventListener('pointermove', onGlobalPointerMove, { passive: true })
  // 预取协议文档：用户点开《用户协议》/《隐私政策》时直接命中缓存，不再先闪内置文案再跳远端
  prefetchLegalDocs()
  // 星域为全局常驻单例（NebulaBackground），本页只注册到达/离开回调
  registerNebulaHandlers({
    onArrive: (n) => {
      active.value = n
      activeSection.value = n.name
      isOpen.value = false // 飞行期间残留的菜单在抵达时收起
      syncQuery(n)
      if (n.name === 'login') {
        sectionBubble.value = null
        openBubble()
      } else {
        // 板块节点（产品功能/使用流程/常见问题）：未登录即可查看内容气泡
        sectionBubble.value = n.name as 'product' | 'how' | 'faq'
        faqOpenIdx.value = 0
        openBubbleFor(n.name)
      }
    },
    onLeave: () => {
      active.value = null
      bubbleOpen.value = false
      bubbleShown.value = false
      sectionBubble.value = null
      syncQuery(null)
    },
    onBlocked: (n) => {
      showToast(`「${n.label}」需要登录后才能探索`, 'error')
    },
    isAuthed,
  })
  isMobileRef.value = window.innerWidth < 900 || window.matchMedia('(pointer: coarse)').matches
  window.addEventListener('resize', onViewportResize)
  const q = typeof route.query.node === 'string' ? route.query.node : ''
  const target = NAV_NODES.find((n) => n.name === q)
  if (target) getNebula()?.focusNode(target, true)
  // 首次进入播放一次 FAB 弹跳提示（reduced-motion 不播）
  if (!sessionStorage.getItem('nv_fab_hint') && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    sessionStorage.setItem('nv_fab_hint', '1')
    fabHint.value = true
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', onViewportResize)
  window.removeEventListener('pointermove', onGlobalPointerMove)
  if (codeTimer) clearInterval(codeTimer)
  stopForgotCountdown()
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  document.removeEventListener('keydown', onDocKeydown, true)
  registerNebulaHandlers(null)
})
</script>

<template>
  <div class="nebula-page" :class="{ 'is-flying': flying, leaving: leaving }">
    <div class="nv-vignette"></div>

    <div class="hero-title" :class="{ dim: active, hovered: heroHovered }">
      <h1 ref="heroEl" class="hero-anim a1">
        <span class="text-wrap">
          <span class="text-cn">智学纪要</span>
          <!-- 悬停交叉过渡：Logo 从中心渐显（主题感知，白天银蓝 / 夜晚银白） -->
          <BrandLogo class="hero-logo" aria-hidden="true" />
        </span>
      </h1>
      <p class="hero-sub hero-anim a2">多模态课堂知识助手</p>
      <p class="hero-tag hero-anim a3">让每一堂课，都成为可沉淀的知识。</p>
      <button class="hero-cta hero-anim a4" type="button" @click="startLogin">开 始 使 用</button>
    </div>

    <!-- 常驻挂载：开关交给组件内部 v-if + Transition（关闭有离场动画）；远端缓存亦随实例保留 -->
    <PolicyModal :doc="policyDoc" @close="policyDoc = null" @switch="switchPolicy" />

    <Transition name="nv-fade">
      <section v-if="active && active.name === 'login' && !bubbleOpen" class="nv-panel">
        <p class="nv-panel-tag">已抵达节点</p>
        <h2 class="nv-panel-title">登录 / 注册</h2>
        <p class="nv-panel-route">/login</p>
        <p class="nv-panel-desc">点击下方按钮打开登录气泡。</p>
        <button class="nv-back" type="button" @click="openBubble()">打开登录</button>
      </section>
    </Transition>

    <div v-if="bubbleOpen" class="bubble-anchor" :class="{ 'with-mask': !!sectionBubble }" :style="{ left: bubblePos.left, top: bubblePos.top }">
      <div v-if="sectionBubble" class="pg-modal-mask"></div>

      <!-- 板块内容弹窗：产品功能 / 使用流程 / 常见问题（未登录可看） -->
      <div v-if="sectionBubble" class="pg-content-modal" :class="{ show: bubbleShown }">
        <button class="pg-modal-close" type="button" aria-label="关闭" @click="closeBubble()">×</button>
        <h3 class="pg-modal-title">{{ sectionMeta[sectionBubble]?.title }}</h3>
        <p class="pg-modal-guide">{{ sectionMeta[sectionBubble]?.sub }}</p>

        <!-- 产品功能：两列网格卡片 -->
        <div v-if="sectionBubble === 'product'" class="pg-feat-grid">
          <div v-for="(f, i) in features" :key="f.title" class="pg-feat-card" :style="{ '--i': i }">
            <span class="pg-feat-ico">
              <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path v-if="f.icon === 'upload'" d="M12 16V4m0 0l-4 4m4-4l4 4M4 17v2a1 1 0 001 1h14a1 1 0 001-1v-2" />
                <path v-else-if="f.icon === 'layers'" d="M12 3l9 5-9 5-9-5 9-5zm-9 9l9 5 9-5m-18 5l9 5 9-5" />
                <path v-else-if="f.icon === 'link'" d="M10 14a4 4 0 006 0l3-3a4 4 0 00-6-6l-1 1m-2 9a4 4 0 01-6 0l3-3a4 4 0 016 0" />
                <path v-else d="M17 3l4 4-11 11H6v-4L17 3z" />
              </svg>
            </span>
            <div class="pg-feat-name">{{ f.title }}</div>
            <p class="pg-feat-desc" v-html="arw(f.desc)"></p>
          </div>
        </div>

        <!-- 使用流程：序号徽章卡片 -->
        <div v-else-if="sectionBubble === 'how'" class="pg-step-cards">
          <div v-for="(s, i) in steps" :key="s.title" class="pg-step-card" :style="{ '--i': i }">
            <div class="pg-step-head">
              <span class="pg-step-badge">{{ i + 1 }}</span>
              <span class="pg-step-name">{{ s.title }}</span>
            </div>
            <p class="pg-step-desc" v-html="arw(s.desc)"></p>
          </div>
        </div>

        <!-- 常见问题：手风琴 -->
        <div v-else class="pg-faq-acc">
          <div v-for="(f, i) in faqs" :key="f.q" class="pg-faq-item" :class="{ open: faqOpenIdx === i }" :style="{ '--i': i }">
            <button class="pg-faq-q" type="button" @click="faqOpenIdx = faqOpenIdx === i ? -1 : i">
              <span class="pg-faq-q-text">{{ f.q }}</span>
              <span class="pg-faq-plus"></span>
            </button>
            <div class="pg-faq-a"><p>{{ f.a }}</p></div>
          </div>
        </div>
      </div>

      <!-- 登录 / 注册气泡 -->
      <div v-else class="login-bubble" :class="{ show: bubbleShown, mobile: isMobileRef }">
        <button class="bubble-close" type="button" @click="closeBubble()">×</button>
        <div class="form-stack">
          <Transition name="form-slide" mode="out-in">
            <form v-if="loginTab === 'login'" key="login" class="f-card" @submit.prevent="submitLogin">
              <h3 class="f-title">登录</h3>
              <div class="seg-tabs" :data-active="loginType" role="tablist">
                <div class="switch-thumb"></div>
                <button
                  class="seg-btn"
                  :class="{ on: loginType === 'email' }"
                  type="button"
                  @click="switchLoginType('email')"
                >
                  邮箱登录
                </button>
                <button
                  class="seg-btn"
                  :class="{ on: loginType === 'phone' }"
                  type="button"
                  @click="switchLoginType('phone')"
                >
                  手机号登录
                </button>
              </div>
              <input
                v-model.trim="loginAccount"
                class="nv-input"
                :placeholder="loginType === 'email' ? '邮箱' : '手机号'"
                :autocomplete="loginType === 'email' ? 'email' : 'tel'"
              />
              <div class="pwd-wrap">
                <input
                  v-model="loginPwd"
                  class="nv-input"
                  :type="showLoginPwd ? 'text' : 'password'"
                  placeholder="密码"
                  autocomplete="current-password"
                />
                <button class="eye" type="button" tabindex="-1" @click="showLoginPwd = !showLoginPwd">
                  <AppIcon :name="showLoginPwd ? 'eye' : 'lock'" :size="16" />
                </button>
              </div>
              <div class="captcha-row">
                <input v-model="loginCaptchaInput" class="nv-input captcha-input" placeholder="图形验证码" maxlength="4" />
                <CanvasCaptcha @generated="(c) => (loginExpectedCode = c)" />
              </div>
              <p v-if="loginTab === 'login' && authError" class="nv-form-err">{{ authError }}</p>
              <button class="nv-submit" type="submit" :disabled="authLoading || !loginVerified">
                {{ authLoading ? '登录中…' : loginVerified ? '登 录' : '请输入图形验证码' }}
              </button>
              <p class="forgot-row">
                <button class="assist-link" type="button" @click="openForgot">忘记密码？</button>
              </p>
            </form>
            <form v-else key="register" class="f-card" @submit.prevent="submitRegister">
              <h3 class="f-title">注册</h3>
              <input v-model.trim="regName" class="nv-input" placeholder="昵称" autocomplete="nickname" />
              <input v-model.trim="regPhone" class="nv-input" type="tel" placeholder="手机号" autocomplete="tel" />
              <input v-model.trim="regEmail" class="nv-input" type="email" placeholder="邮箱" autocomplete="email" />
              <div class="code-row">
                <input v-model.trim="regCode" class="nv-input" placeholder="验证码" maxlength="6" />
                <button class="code-btn" type="button" :disabled="codeSending || codeCountdown > 0" @click="sendCode">
                  {{ codeSending ? '发送中…' : codeCountdown > 0 ? `${codeCountdown}s 后重发` : '获取验证码' }}
                </button>
              </div>
              <div class="pwd-wrap">
                <input
                  v-model="regPwd"
                  class="nv-input"
                  :type="showRegPwd ? 'text' : 'password'"
                  placeholder="设置密码"
                  autocomplete="new-password"
                />
                <button class="eye" type="button" tabindex="-1" @click="showRegPwd = !showRegPwd">
                  <AppIcon :name="showRegPwd ? 'eye' : 'lock'" :size="16" />
                </button>
              </div>
              <div class="pwd-wrap">
                <input
                  v-model="regConfirm"
                  class="nv-input"
                  :type="showRegPwd ? 'text' : 'password'"
                  :class="{ 'reg-mismatch': regMismatch }"
                  placeholder="确认密码"
                  autocomplete="new-password"
                />
                <button class="eye" type="button" tabindex="-1" @click="showRegPwd = !showRegPwd">
                  <AppIcon :name="showRegPwd ? 'eye' : 'lock'" :size="16" />
                </button>
              </div>
              <p v-if="regMismatch" class="nv-form-err">两次输入的密码不一致</p>
              <div class="captcha-row">
                <input v-model="regCaptchaInput" class="nv-input captcha-input" placeholder="图形验证码" maxlength="4" />
                <CanvasCaptcha @generated="(c) => (regExpectedCode = c)" />
              </div>
              <label class="agree-line">
                <input v-model="agree" type="checkbox" />
                <span>我已阅读并同意<a @click.prevent="showPolicy('terms')">《用户协议》</a>与<a @click.prevent="showPolicy('privacy')">《隐私政策》</a></span>
              </label>
              <p v-if="loginTab === 'register' && authError" class="nv-form-err">{{ authError }}</p>
              <button class="nv-submit" type="submit" :disabled="authLoading || !regFormOk">
                {{ authLoading ? '注册中…' : regFormOk ? '注 册' : '请完善注册信息' }}
              </button>
            </form>
          </Transition>
        </div>
        <div class="tab-switch">
          <span :class="{ on: loginTab === 'login' }" @click="switchTab('login')">登录</span>
          <i>/</i>
          <span :class="{ on: loginTab === 'register' }" @click="switchTab('register')">注册</span>
        </div>
        <div v-if="forgotOpen || notFoundOpen" class="forgot-panel">
          <div class="forgot-inner">
            <template v-if="forgotOpen">
              <button class="forgot-back assist-link" type="button" @click="closeForgot">← 返回登录</button>
              <h3 class="f-title">找回密码</h3>
              <p class="forgot-sub">先验证身份，再为账号设置新密码</p>
              <!-- 找回方式切换：与登录方式的滑块同款，滑块跟随选中项移动 -->
              <div class="seg-tabs forgot-methods" :data-active="forgotMethod" role="tablist" aria-label="找回方式">
                <div class="switch-thumb"></div>
                <button class="seg-btn" :class="{ on: forgotMethod === 'email' }" type="button" @click="forgotMethod = 'email'">
                  邮箱验证码找回
                </button>
                <button class="seg-btn" :class="{ on: forgotMethod === 'admin' }" type="button" @click="forgotMethod = 'admin'">
                  联系管理员重置
                </button>
              </div>
              <!-- 方式一：注册邮箱收码，验证后直接设置新密码 -->
              <form v-if="forgotMethod === 'email'" class="forgot-form" @submit.prevent="submitForgot">
                <input v-model.trim="forgotEmail" class="nv-input" type="email" placeholder="注册时绑定的邮箱" autocomplete="email" />
                <div class="code-row">
                  <input v-model.trim="forgotCode" class="nv-input" placeholder="6 位验证码" maxlength="6" inputmode="numeric" />
                  <button class="code-btn" type="button" :disabled="forgotSending || forgotCountdown > 0" @click="sendForgotCode">
                    {{ forgotSending ? '发送中…' : forgotCountdown > 0 ? `${forgotCountdown}s 后重发` : '获取验证码' }}
                  </button>
                </div>
                <div class="pwd-wrap">
                  <input
                    v-model="forgotPwd"
                    class="nv-input"
                    :type="showForgotPwd ? 'text' : 'password'"
                    placeholder="设置新密码（至少 8 位）"
                    autocomplete="new-password"
                  />
                  <button class="eye" type="button" tabindex="-1" @click="showForgotPwd = !showForgotPwd">
                    <AppIcon :name="showForgotPwd ? 'eye' : 'lock'" :size="16" />
                  </button>
                </div>
                <div class="pwd-wrap">
                  <input
                    v-model="forgotConfirm"
                    class="nv-input"
                    :type="showForgotPwd ? 'text' : 'password'"
                    :class="{ 'reg-mismatch': forgotMismatch }"
                    placeholder="确认新密码"
                    autocomplete="new-password"
                  />
                  <button class="eye" type="button" tabindex="-1" @click="showForgotPwd = !showForgotPwd">
                    <AppIcon :name="showForgotPwd ? 'eye' : 'lock'" :size="16" />
                  </button>
                </div>
                <p v-if="forgotMismatch" class="nv-form-err">两次输入的新密码不一致</p>
                <p v-if="forgotError" class="nv-form-err">{{ forgotError }}</p>
                <button class="nv-submit" type="submit" :disabled="forgotLoading">
                  {{ forgotLoading ? '重置中…' : '重置密码' }}
                </button>
              </form>
              <!-- 方式二：管理员在管理端重置 -->
              <div v-else class="forgot-admin">
                <p class="forgot-text">请联系你的班级管理员，在管理端「账号管理」中为该账号重置密码。</p>
                <p class="forgot-text">重置完成后返回这里，使用新密码登录即可。</p>
              </div>
            </template>
            <template v-else>
              <h3 class="f-title notfound-title">此账号未注册</h3>
              <p class="forgot-text">该邮箱还未创建账号，先去注册一个吧～</p>
              <button class="notfound-go" type="button" @click="goRegister">去注册 →</button>
            </template>
          </div>
        </div>
      </div>
    </div>

    <!-- 右上角：昼夜切换 + 板块导航 -->
    <button
      class="nv-theme"
      type="button"
      :title="isDark ? '切换白天模式' : '切换夜间模式'"
      :aria-label="isDark ? '切换白天模式' : '切换夜间模式'"
      @click="toggleTheme()"
    >
      <AppIcon :name="isDark ? 'sun' : 'moon'" :size="17" />
    </button>

    <button
      ref="fabEl"
      class="nv-fab"
      :class="{ open: isOpen, hint: fabHint }"
      type="button"
      aria-label="打开板块导航"
      :aria-expanded="isOpen"
      aria-controls="nv-menu"
      @click="toggleMenu"
      @animationend="fabHint = false"
    >
      <span class="nv-fab-ico" aria-hidden="true"></span>
    </button>

    <Teleport to="body">
      <div
        id="nv-menu"
        ref="menuEl"
        class="nv-menu"
        :class="{ open: isOpen }"
        role="menu"
        aria-label="板块导航"
      >
        <button
          v-for="(m, i) in NAV_MENU"
          :key="m.id"
          class="nv-menu-item"
          :class="{ on: activeSection === m.id }"
          :style="{ '--i': i }"
          type="button"
          role="menuitem"
          @click="menuJump(m.id)"
        >
          <span class="nv-menu-dot" aria-hidden="true"></span>
          <span>{{ m.label }}</span>
        </button>
      </div>
    </Teleport>
  </div>
</template>

<style>
/* 主标题字体：优设标题黑（本地子集 woff2，仅含实际使用字符） */
@font-face {
  font-family: 'YouSheBiaoTiHei';
  src: url('/fonts/YouSheBiaoTiHei-subset.woff2') format('woff2');
  font-weight: 400;
  font-style: normal;
  font-display: swap;
}
/* ZXJY 悬停态科幻字体（Latin，6.5KB + 6.4KB 两个字重） */
@font-face {
  font-family: 'Orbitron';
  src: url('/fonts/orbitron-latin-700.woff2') format('woff2');
  font-weight: 700;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: 'Orbitron';
  src: url('/fonts/orbitron-latin-900.woff2') format('woff2');
  font-weight: 900;
  font-style: normal;
  font-display: swap;
}

/* 页面级 Toast（挂 body，需全局样式） */
.nv-toast {
  position: fixed; top: 32px; left: 50%; transform: translate(-50%, -20px);
  background: rgba(16, 26, 42, 0.95); backdrop-filter: blur(12px);
  border: 1px solid color-mix(in srgb, var(--accent) 50%, transparent); border-radius: 8px;
  padding: 12px 24px; color: #eef2f8; font-size: 13.5px; z-index: 10000;
  opacity: 0; pointer-events: none;
  transition: opacity 0.3s ease, transform 0.3s ease;
}
.nv-toast.in { opacity: 1; transform: translate(-50%, 0); }
.nv-toast.error { border-color: rgba(255, 80, 80, 0.5); }
</style>

<style scoped>
.nebula-page {
  position: relative; z-index: 1; width: 100vw; height: 100vh; overflow: hidden; background: transparent; pointer-events: none;
  animation: nebula-page-in 0.45s ease both;
  /* 首页面板玻璃变量层（浅色默认 = Light Knowledge Universe；深空主题覆盖见下） */
  --pg-glass: rgba(255, 255, 255, 0.92);
  --pg-glass-strong: rgba(255, 255, 255, 0.97);
  --pg-soft: rgba(23, 43, 77, 0.045);
  --pg-line: rgba(23, 43, 77, 0.10);
  --pg-line-strong: rgba(23, 43, 77, 0.30);
  --pg-shadow: 0 24px 80px rgba(23, 43, 77, 0.18);
  --pg-autofill: #ffffff;
  --pg-hero: #172b4d;
  --pg-hero-sub: #64748b;
  --pg-halo: rgba(244, 247, 251, 0.72);
}
[data-theme='dark'] .nebula-page {
  --pg-glass: rgba(18, 28, 45, 0.92);
  --pg-glass-strong: rgba(18, 28, 45, 0.96);
  --pg-soft: rgba(159, 177, 255, 0.06);
  --pg-line: rgba(64, 83, 109, 0.85);
  --pg-line-strong: rgba(130, 155, 255, 0.5);
  --pg-shadow: 0 24px 80px rgba(2, 6, 14, 0.62);
  --pg-autofill: #121c2d;
  --pg-hero: #eef2f8;
  --pg-hero-sub: rgba(179, 190, 208, 0.92);
  --pg-halo: rgba(11, 18, 32, 0.68);
}
@keyframes nebula-page-in { from { opacity: 0; } to { opacity: 1; } }
/* 进站转场：页面内容淡出让位给星域（canvas 星点保留），配合暗纱交叉 */
.nebula-page.leaving .hero-title,
.nebula-page.leaving .nv-panel,
.nebula-page.leaving .bubble-anchor,
.nebula-page.leaving .nv-fab {
  opacity: 0.1; transition: opacity 0.32s ease; pointer-events: none;
}
.nv-host { position: absolute; inset: 0; }
.nv-vignette {
  position: fixed; inset: 0; z-index: 3; pointer-events: none;
  background: radial-gradient(ellipse at center, transparent 42%, rgba(141, 168, 213, 0.16) 100%);
}
[data-theme='dark'] .nv-vignette {
  background: radial-gradient(ellipse at center, transparent 40%, rgba(0, 0, 0, 0.5) 100%);
}
/* ===== 标题 ===== */
.hero-title { position: fixed; top: 44%; left: 50%; transform: translate(-50%, -50%); text-align: center; pointer-events: none; z-index: 4; transition: opacity 0.5s ease; }
/* 标题子树禁用一切模糊/滤镜，杜绝「未模糊矩形」合成层残影 */
.hero-title,
.hero-title *,
.hero-title::before,
.hero-title::after {
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  filter: none !important;
  will-change: auto;
}
.hero-title::before {
  content: ''; position: absolute; inset: -80px -120px; z-index: -1; pointer-events: none;
  background: radial-gradient(ellipse at center, var(--pg-halo) 0%, transparent 70%);
}
.hero-title.dim { opacity: 0; }
.hero-title h1 {
  font-family: 'YouSheBiaoTiHei', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  font-size: clamp(64px, 8.5vw, 112px); font-weight: 400; letter-spacing: 0.06em; margin: 0 0 0 0.06em;
  color: var(--pg-hero); background: transparent;
  text-shadow: 0 2px 6px rgba(23, 43, 77, 0.08), 0 8px 28px rgba(23, 43, 77, 0.10);
}
[data-theme='dark'] .hero-title h1 {
  text-shadow: 0 2px 4px rgba(0, 0, 0, 0.3), 0 8px 24px rgba(0, 0, 0, 0.4), 0 0 60px rgba(255, 255, 255, 0.08);
}
.text-wrap { position: relative; display: inline-block; min-width: 8em; }
.text-cn {
  display: inline-block;
  transition: opacity 0.55s cubic-bezier(0.4, 0, 0.2, 1), transform 0.55s cubic-bezier(0.4, 0, 0.2, 1);
}
.text-cn { color: var(--pg-hero); }
/* 悬停时品牌 Logo 从中心渐显：绝对定位居中，中心位置与视觉尺寸稳定，无布局位移 */
.hero-logo {
  position: absolute; left: 50%; top: 50%; pointer-events: none;
  width: clamp(84px, 7.5vw, 106px); height: auto;
  opacity: 0; transform: translate(-50%, -50%) scale(0.86);
  transition: opacity 0.55s cubic-bezier(0.4, 0, 0.2, 1), transform 0.55s cubic-bezier(0.4, 0, 0.2, 1);
}
.hero-title.hovered .text-cn { opacity: 0; transform: translateY(-20px) scale(0.9); }
.hero-title.hovered .hero-logo { opacity: 1; transform: translate(-50%, -50%) scale(1); }
@media (prefers-reduced-motion: reduce) {
  .hero-logo, .text-cn { transition-duration: 0.15s; }
}
.hero-sub {
  font-size: clamp(18px, 1.8vw, 25px); letter-spacing: 0.32em; margin: 30px 0 0 0.32em;
  color: var(--pg-hero-sub); text-shadow: 0 1px 6px rgba(23, 43, 77, 0.08);
}
.hero-tag {
  font-size: clamp(13px, 1.1vw, 15px); letter-spacing: 0.22em; margin: 18px 0 0 0.22em;
  color: var(--pg-hero-sub);
}
.hero-cta {
  pointer-events: auto; position: relative; z-index: 0;
  margin-top: 46px; background: var(--accent); border: none; border-radius: 10px;
  color: var(--on-primary); letter-spacing: 0.3em; padding: 19px 72px; font-size: 17px; font-weight: 600;
  box-shadow: 0 6px 22px color-mix(in srgb, var(--accent) 32%, transparent);
  transition: background 0.25s ease, transform 0.25s ease, box-shadow 0.25s ease;
}
.hero-cta:hover {
  background: var(--accent-pressed); transform: translateY(-2px);
  box-shadow: 0 10px 30px color-mix(in srgb, var(--accent) 42%, transparent);
}
.hero-cta:active { transform: translateY(0); }

/* 飞行时隐藏首页内容 */
.nebula-page.is-flying .hero-title,
.nebula-page.is-flying .hero-cta {
  opacity: 0; pointer-events: none;
  transition: opacity 0.5s ease;
}
.nebula-page.is-flying .hero-title { transform: translate(-50%, calc(-50% - 20px)); }
.nebula-page.is-flying .hero-cta { transform: translateY(-20px); transition: opacity 0.5s ease, transform 0.5s ease; }

/* 标题区入场：依次淡入上浮 */
.hero-anim { animation: hero-rise 1.2s cubic-bezier(0.4, 0, 0.2, 1) backwards; }
.hero-anim.a1 { animation-delay: 0.3s; }
.hero-anim.a2 { animation-delay: 0.6s; }
.hero-anim.a3 { animation-delay: 0.9s; }
.hero-anim.a4 { animation-delay: 1.15s; }
@keyframes hero-rise {
  from { opacity: 0; transform: translateY(30px); }
  to { opacity: 1; transform: translateY(0); }
}

/* ===== 业务节点面板 ===== */
.nv-panel {
  pointer-events: auto;
  position: absolute; right: 6vw; top: 50%; transform: translateY(-50%); z-index: 6;
  width: min(380px, 86vw); box-sizing: border-box; padding: 28px 30px;
  background: var(--pg-glass); border: 1px solid var(--pg-line);
  border-radius: 18px; backdrop-filter: blur(10px);
  box-shadow: var(--pg-shadow);
}
.nv-panel-tag { font-size: 11px; letter-spacing: 0.28em; color: var(--accent); margin: 0 0 10px; }
.nv-panel-title { font-family: 'Noto Serif SC', 'STZhongsong', 'SimSun', serif; font-size: 26px; font-weight: 900; color: var(--pg-hero); margin: 0 0 6px; }
.nv-panel-route { font-size: 12.5px; color: var(--text-weak); margin: 0 0 14px; font-family: Consolas, monospace; }
.nv-panel-desc { font-size: 13px; line-height: 1.8; color: var(--pg-hero-sub); margin: 0 0 20px; }
.nv-back {
  border: 1px solid color-mix(in srgb, var(--accent) 55%, transparent); background: var(--accent-soft); color: var(--accent);
  border-radius: 999px; padding: 10px 22px; font-size: 13px; font-weight: 600; transition: all 0.18s ease;
}
.nv-back:hover { background: color-mix(in srgb, var(--accent) 24%, transparent); }

.nv-fade-enter-active, .nv-fade-leave-active { transition: opacity 0.45s ease, transform 0.45s ease; }
.nv-fade-enter-from, .nv-fade-leave-to { opacity: 0; transform: translateY(calc(-50% + 14px)); }

/* ===== 登录气泡 ===== */
.bubble-anchor { position: absolute; z-index: 50; pointer-events: none; }
.login-bubble {
  position: relative; width: 460px; box-sizing: border-box; padding: 40px;
  background: var(--pg-glass); backdrop-filter: blur(20px);
  border: 1px solid var(--pg-line);
  border-radius: 16px; box-shadow: var(--pg-shadow);
  transform: scale(0); opacity: 0;
  transform-origin: top left;
  pointer-events: auto;
  max-height: calc(100vh - 80px); overflow-y: auto; overscroll-behavior: contain;
  transition: transform 0.5s cubic-bezier(0.34, 1.56, 0.64, 1), opacity 0.5s cubic-bezier(0.34, 1.56, 0.64, 1);
}
.login-bubble::-webkit-scrollbar { width: 4px; }
.login-bubble::-webkit-scrollbar-thumb { background: color-mix(in srgb, var(--accent) 40%, transparent); border-radius: 2px; }
.login-bubble::-webkit-scrollbar-track { background: transparent; }
.login-bubble.show { transform: scale(1); opacity: 1; }
/* 连接尖角：指向左侧的登录节点 */
.login-bubble::before {
  content: ''; position: absolute; top: 40px; left: -8px; width: 16px; height: 16px;
  background: var(--pg-glass); transform: rotate(45deg); border-radius: 3px;
  border-left: 1px solid var(--pg-line); border-bottom: 1px solid var(--pg-line);
}
.login-bubble.mobile { width: 90vw; }
.bubble-close {
  position: absolute; top: 10px; right: 14px; border: none; background: transparent;
  color: var(--text-weak); font-size: 20px; line-height: 1; padding: 4px; transition: color 0.15s ease;
  z-index: 5; /* 找回密码/未注册面板（z3）打开时 × 仍可点 */
}
.bubble-close:hover { color: var(--pg-hero); }

/* ===== 单表单滑动切换 ===== */
.form-stack { position: relative; min-height: 420px; }
.f-card { position: relative; display: flex; flex-direction: column; gap: 14px; }
.f-card.is-active { transform: translateY(0) scale(1) rotateX(0); opacity: 1; filter: blur(0); z-index: 2; }
.f-title { font-size: 18px; font-weight: 700; color: var(--pg-hero); letter-spacing: 0.2em; margin: 0 0 2px; }
.form-slide-enter-active, .form-slide-leave-active {
  transition: opacity 0.35s cubic-bezier(0.4, 0, 0.2, 1), transform 0.35s cubic-bezier(0.4, 0, 0.2, 1);
}
.form-slide-enter-from { opacity: 0; transform: translateX(24px); }
.form-slide-leave-to { opacity: 0; transform: translateX(-24px); }
.nv-input {
  width: 100%; box-sizing: border-box; border: 1px solid var(--border); border-radius: 10px;
  padding: 14px 16px; font-size: 14.5px; color: var(--pg-hero); background: var(--surface); outline: none;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.nv-input::placeholder { color: var(--text-weak); }
.nv-input:focus { border-color: color-mix(in srgb, var(--accent) 60%, transparent); box-shadow: 0 0 0 3px var(--accent-soft); }
/* 密码管理器自动填充（Edge/Chrome）：UA 会强灌浅蓝白底，用 inset box-shadow 盖回面板底色（跟随主题） */
.nv-input:-webkit-autofill,
.nv-input:-webkit-autofill:hover,
.nv-input:-webkit-autofill:focus,
.nv-input:-webkit-autofill:active {
  -webkit-text-fill-color: var(--pg-hero);
  caret-color: var(--accent);
  -webkit-box-shadow: 0 0 0 1000px var(--pg-autofill) inset;
  box-shadow: 0 0 0 1000px var(--pg-autofill) inset;
  transition: background-color 9999s ease-out 0s;
}
.nv-input:-webkit-autofill:focus {
  -webkit-box-shadow: 0 0 0 1000px var(--pg-autofill) inset, 0 0 0 3px var(--accent-soft);
  box-shadow: 0 0 0 1000px var(--pg-autofill) inset, 0 0 0 3px var(--accent-soft);
}
.code-row { display: flex; gap: 10px; }
.code-row .nv-input { flex: 1; }
.code-btn { flex-shrink: 0; border: 1px solid color-mix(in srgb, var(--accent) 50%, transparent); background: var(--accent-soft); color: var(--accent); border-radius: 10px; padding: 0 16px; height: 48px; font-size: 13px; transition: all 0.15s ease; }
.code-btn:disabled {
  opacity: 0.5; cursor: not-allowed;
  color: var(--text-weak); border-color: var(--border);
}
.code-received {
  border-color: color-mix(in srgb, var(--accent) 60%, transparent);
  animation: code-pulse 1s ease;
}
@keyframes code-pulse {
  from { box-shadow: 0 0 0 0 color-mix(in srgb, var(--accent) 45%, transparent); }
  to { box-shadow: 0 0 0 12px color-mix(in srgb, var(--accent) 0%, transparent); }
}
.reg-mismatch { border-color: rgba(255, 80, 80, 0.6); }
.captcha-row { display: flex; gap: 10px; align-items: center; }
.captcha-input { flex: 1; letter-spacing: 0.2em; text-transform: uppercase; }
.agree-line {
  display: flex; align-items: flex-start; gap: 7px; font-size: 12.5px;
  color: var(--text-secondary); line-height: 1.5;
}
.agree-line input { margin-top: 2px; accent-color: var(--accent); }
.agree-line a { color: var(--accent); }
.nv-form-err { font-size: 12.5px; color: var(--danger); margin: -6px 0; }
.forgot-row { text-align: right; margin: -8px 0 0; }
.nv-submit {
  border: none; border-radius: 10px; padding: 14px; font-size: 15.5px; font-weight: 700; color: var(--on-primary);
  background: var(--accent); letter-spacing: 0.2em; transition: all 0.18s ease; margin-top: 2px;
}
.nv-submit:hover:not(:disabled) { background: var(--accent-pressed); }
.nv-submit:disabled { opacity: 0.6; }
.notfound-title { color: var(--accent); }
.notfound-go {
  border: 1px solid color-mix(in srgb, var(--accent) 50%, transparent);
  background: var(--accent-soft); color: var(--accent);
  border-radius: 10px; padding: 12px; font-size: 14px; font-weight: 700;
  text-align: center; cursor: pointer; transition: background 0.15s ease;
}
.notfound-go:hover { background: color-mix(in srgb, var(--accent) 24%, transparent); }
.tab-switch { display: flex; justify-content: center; align-items: center; gap: 8px; margin-top: 16px; font-size: 14px; color: var(--text-weak); }
.tab-switch span { padding: 2px 6px; transition: color 0.2s ease; }
.tab-switch span.on { color: var(--accent); font-weight: 700; }
.tab-switch i { font-style: normal; opacity: 0.4; }

/* 登录类型 tab + 密码眼睛 + 辅助行 + 找回密码面板 */
.seg-tabs { position: relative; display: flex; background: var(--pg-soft); border-radius: 10px; padding: 4px; }
.seg-tabs,
.seg-tabs *,
.seg-btn:focus,
.seg-btn:focus-visible,
.seg-btn:active,
.seg-btn:hover {
  box-shadow: none !important;
  text-shadow: none !important;
  outline: none !important;
}
.switch-thumb {
  position: absolute; top: 4px; left: 4px;
  width: calc(50% - 4px); height: calc(100% - 8px);
  background: var(--accent-soft);
  border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
  border-radius: 6px; z-index: 0;
  transition: transform 0.35s cubic-bezier(0.4, 0, 0.2, 1);
}
.seg-tabs[data-active='phone'] .switch-thumb { transform: translateX(100%); }
/* 找回方式切换复用同款滑块：email 在左默认，admin 在右滑到右侧 */
.seg-tabs[data-active='admin'] .switch-thumb { transform: translateX(100%); }
.seg-btn {
  position: relative; z-index: 1; flex: 1; border: none; background: transparent;
  padding: 10px 0; font-size: 13.5px; font-weight: 600;
  color: var(--text-weak); transition: color 0.2s ease;
}
.seg-btn.on { color: var(--accent); }
.pwd-wrap { position: relative; }
.pwd-wrap .nv-input { padding-right: 46px; }
.eye {
  position: absolute; right: 12px; top: 50%; transform: translateY(-50%);
  border: none; background: transparent; color: var(--text-weak);
  display: flex; padding: 3px; transition: color 0.15s ease;
}
.eye:hover { color: var(--pg-hero); }
.assist-link { border: none; background: transparent; color: var(--text-secondary); font-size: 12.5px; padding: 2px 4px; transition: color 0.15s ease; }
.assist-link:hover { color: var(--accent); }
.forgot-row { text-align: right; margin: -8px 0 0; }
.forgot-panel {
  position: absolute; inset: 0; z-index: 3;
  /* 全实底（与气泡同色相的不透明色）：玻璃档 0.97 仍会透出底下登录表单的轮廓 */
  background: var(--pg-autofill);
  border-radius: 16px; /* 与气泡同圆角，避免四角露底 */
  display: flex; flex-direction: column;
  padding: 30px 40px; /* 对齐气泡 40px 内边距：标题/输入与登录表单同一栅格，不再贴边 */
  overflow-y: auto; /* 内容超高（如出现错误提示）时面板内部滚动 */
}
/* 居中交给子级 auto-margin：内容超高时自动退化为顶对齐，配合滚动不会裁掉顶部 */
.forgot-inner { margin: auto 0; display: flex; flex-direction: column; gap: 14px; }
.forgot-back { align-self: flex-start; font-size: 13px; cursor: pointer; margin: -2px 0 0; }
.forgot-sub { font-size: 12.5px; color: var(--text-weak); margin: -8px 0 0; }
.forgot-form { display: flex; flex-direction: column; gap: 12px; }
.forgot-panel .nv-submit { margin-top: 4px; }
.forgot-admin { display: flex; flex-direction: column; gap: 8px; }
.forgot-text { font-size: 14px; line-height: 1.9; color: var(--pg-hero-sub); margin: 0; }

@media (max-width: 899px) {
  .bubble-anchor { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; }
  .login-bubble.mobile { width: 90vw; }
  .hero-title h1 { letter-spacing: 0.1em; }
}
</style>

<style>
/* CSS2D 动态元素拿不到 scoped 属性，用全局样式（浅色玻璃默认 + 深空主题覆盖） */
.nv-label {
  position: absolute; left: 0; top: 0;
  display: inline-flex; align-items: center; gap: 5px;
  font-size: 15px; font-weight: 500; color: var(--pg-hero, #172b4d); white-space: nowrap;
  letter-spacing: 0.12em;
  background: rgba(255, 255, 255, 0.72); border: 1px solid rgba(23, 43, 77, 0.22);
  border-radius: 6px; padding: 8px 20px;
  backdrop-filter: blur(8px);
  transform: translate3d(var(--x, -9999px), var(--y, -9999px), 0) translate(-50%, -220%);
  will-change: transform;
  backface-visibility: hidden;
  transform-style: preserve-3d;
  transition: background 0.2s ease, border-color 0.2s ease, color 0.2s ease, box-shadow 0.2s ease, opacity 0.3s ease;
  pointer-events: auto; user-select: none;
}
[data-theme='dark'] .nv-label {
  color: rgba(238, 242, 248, 0.92);
  background: rgba(27, 41, 64, 0.78); border-color: rgba(64, 83, 109, 0.9);
  border-radius: 4px;
}
/* 竖线连接线：标签底部向下指向光环 */
.nv-label::after {
  content: ''; position: absolute; left: 50%; top: 100%;
  width: 1px; height: 28px;
  background: linear-gradient(to bottom, rgba(49, 94, 251, 0.5), rgba(49, 94, 251, 0.12));
  transform: translateX(-50%);
}
[data-theme='dark'] .nv-label::after {
  background: linear-gradient(to bottom, rgba(255, 255, 255, 0.4), rgba(255, 255, 255, 0.1));
}
/* 连接线末端锚点圆点 */
.nv-label::before {
  content: ''; position: absolute; left: 50%; top: calc(100% + 26px);
  width: 3px; height: 3px; border-radius: 50%;
  background: rgba(49, 94, 251, 0.6);
  transform: translateX(-50%);
}
[data-theme='dark'] .nv-label::before { background: rgba(255, 255, 255, 0.6); }
.nv-label .label-text { letter-spacing: inherit; }
.nv-label:hover,
.nv-label.on {
  background: rgba(255, 255, 255, 0.92); border-color: var(--accent);
  color: var(--accent); box-shadow: 0 0 24px color-mix(in srgb, var(--accent) 25%, transparent);
}
[data-theme='dark'] .nv-label:hover,
[data-theme='dark'] .nv-label.on {
  background: rgba(36, 54, 80, 0.92); border-color: rgba(130, 155, 255, 0.8);
  color: #eef2f8; box-shadow: 0 0 24px rgba(130, 155, 255, 0.25), 0 0 64px rgba(130, 155, 255, 0.12);
}
.nv-label.is-primary {
  font-size: 17px; padding: 12px 28px; letter-spacing: 0.1em;
  background: var(--accent-soft); border: 1px solid color-mix(in srgb, var(--accent) 60%, transparent);
  color: var(--accent); box-shadow: 0 0 20px color-mix(in srgb, var(--accent) 30%, transparent);
  border-radius: 8px;
}
.nv-label.is-primary::after {
  width: 1.5px;
  background: linear-gradient(to bottom, color-mix(in srgb, var(--accent) 70%, transparent), color-mix(in srgb, var(--accent) 20%, transparent));
}
.nv-label.is-primary::before {
  background: var(--accent); box-shadow: 0 0 6px var(--accent);
}
.nv-label.is-primary:hover,
.nv-label.is-primary.on {
  color: var(--on-primary); border-color: var(--accent); background: var(--accent);
  box-shadow: 0 0 30px color-mix(in srgb, var(--accent) 50%, transparent), 0 0 72px color-mix(in srgb, var(--accent) 20%, transparent);
}

/* ===== 板块内容弹窗（玻璃面板：浅色白玻璃 / 深空暗玻璃，变量驱动） ===== */
.pg-modal-mask {
  position: fixed; inset: 0; z-index: 49; pointer-events: none;
  background: rgba(23, 43, 77, 0.28); backdrop-filter: blur(4px);
  animation: mask-in 0.25s ease;
}
[data-theme='dark'] .pg-modal-mask {
  background: rgba(0, 0, 0, 0.6);
}
@keyframes mask-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
.pg-content-modal {
  position: relative; z-index: 50;
  width: min(720px, 92vw); max-height: 80vh; overflow-y: auto; overscroll-behavior: contain;
  box-sizing: border-box; padding: 40px 48px;
  background: var(--pg-glass-strong); backdrop-filter: blur(20px);
  border: 1px solid var(--pg-line); border-radius: 16px;
  color: var(--text-primary);
  pointer-events: auto;
  transform: translateY(24px) scale(0.96); opacity: 0;
  transform-origin: top left;
  transition: transform 0.35s cubic-bezier(0.34, 1.56, 0.64, 1), opacity 0.35s ease;
}
.pg-content-modal.show { transform: translateY(0) scale(1); opacity: 1; }
.pg-content-modal::-webkit-scrollbar { width: 6px; }
.pg-content-modal::-webkit-scrollbar-thumb { background: color-mix(in srgb, var(--accent) 30%, transparent); border-radius: 2px; }
.pg-content-modal::-webkit-scrollbar-thumb:hover { background: color-mix(in srgb, var(--accent) 50%, transparent); }
.pg-content-modal::-webkit-scrollbar-track { background: transparent; }

.pg-modal-close {
  position: absolute; top: 18px; right: 18px; width: 28px; height: 28px; border-radius: 50%;
  border: none; background: var(--pg-soft); color: var(--text-secondary);
  font-size: 16px; line-height: 1; display: flex; align-items: center; justify-content: center;
  transition: all 0.3s ease;
}
.pg-modal-close:hover { background: var(--accent-soft); color: var(--accent); transform: rotate(90deg); }

.pg-modal-title {
  font-size: 28px; font-weight: 700; color: var(--pg-hero); letter-spacing: 0.02em;
  margin: 0 0 4px; line-height: 1.3;
}
.pg-modal-title::after {
  content: ''; display: block; width: 48px; height: 3px; margin-top: 12px;
  background: linear-gradient(90deg, var(--accent), color-mix(in srgb, var(--accent) 0%, transparent));
}
.pg-modal-guide {
  font-size: 14px; color: var(--text-secondary); line-height: 1.7;
  margin: 20px 0 24px; padding-left: 12px; border-left: 2px solid color-mix(in srgb, var(--accent) 40%, transparent);
}
.pg-content-modal p { color: var(--text-secondary); }

/* 使用流程：序号徽章卡片 */
.pg-step-cards { margin-top: 8px; }
.pg-step-card {
  background: var(--pg-soft); border: 1px solid var(--pg-line);
  border-radius: 12px; padding: 24px; margin-bottom: 16px;
  transition: all 0.3s ease;
}
.pg-step-card:hover { border-color: color-mix(in srgb, var(--accent) 30%, transparent); transform: translateX(4px); }
.pg-step-head { display: flex; align-items: center; gap: 16px; }
.pg-step-badge {
  flex-shrink: 0; width: 32px; height: 32px; border-radius: 50%;
  background: var(--accent-soft); border: 1px solid color-mix(in srgb, var(--accent) 50%, transparent);
  color: var(--accent); font-weight: 700; font-size: 15px;
  display: flex; align-items: center; justify-content: center;
}
.pg-step-name { font-size: 18px; color: var(--pg-hero); font-weight: 600; }
.pg-step-desc { font-size: 14px; color: var(--text-secondary); line-height: 1.8; margin: 12px 0 0; padding-left: 48px; }
.pg-step-desc :deep(.arw) { color: var(--accent); font-weight: 700; }

/* 产品功能：两列网格卡片 */
.pg-feat-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 16px; margin-top: 8px; }
@media (max-width: 600px) {
  .pg-feat-grid { grid-template-columns: 1fr; }
}
.pg-feat-card {
  background: var(--pg-soft); border: 1px solid var(--pg-line);
  border-radius: 12px; padding: 20px; transition: all 0.3s ease;
}
.pg-feat-card:hover {
  transform: translateY(-4px); border-color: color-mix(in srgb, var(--accent) 40%, transparent);
  box-shadow: 0 8px 24px color-mix(in srgb, var(--accent) 15%, transparent);
}
.pg-feat-ico { display: inline-flex; margin-bottom: 12px; color: var(--accent); }
.pg-feat-ico svg { width: 24px; height: 24px; }
.pg-feat-name { font-size: 16px; color: var(--pg-hero); font-weight: 600; margin-bottom: 8px; }
.pg-feat-desc { font-size: 13px; color: var(--text-secondary); line-height: 1.7; margin: 0; }
.pg-feat-desc :deep(.arw) { color: var(--accent); font-weight: 700; }

/* 常见问题：手风琴 */
.pg-faq-acc { margin-top: 8px; }
.pg-faq-item {
  border: 1px solid var(--pg-line); border-radius: 10px;
  margin-bottom: 12px; overflow: hidden;
  transition: all 0.3s ease; background: var(--pg-soft);
}
.pg-faq-item.open { border-color: color-mix(in srgb, var(--accent) 40%, transparent); background: var(--accent-soft); }
.pg-faq-q {
  width: 100%; text-align: left; padding: 18px 20px; background: transparent; border: none;
  color: var(--text-primary); font-size: 15px; font-weight: 500;
  display: flex; justify-content: space-between; align-items: center; cursor: pointer;
}
.pg-faq-plus { position: relative; width: 12px; height: 12px; flex-shrink: 0; }
.pg-faq-plus::before {
  content: ''; position: absolute; left: 0; top: 50%; width: 12px; height: 1.5px;
  background: var(--accent); transform: translateY(-50%); transition: all 0.3s ease;
}
.pg-faq-plus::after {
  content: ''; position: absolute; left: 50%; top: 0; width: 1.5px; height: 12px;
  background: var(--accent); transform: translateX(-50%); transition: all 0.3s ease;
}
.pg-faq-item.open .pg-faq-plus::after { transform: translateX(-50%) rotate(90deg); opacity: 0; }
.pg-faq-a {
  max-height: 0; overflow: hidden;
  transition: max-height 0.35s cubic-bezier(0.4, 0, 0.2, 1);
}
.pg-faq-item.open .pg-faq-a { max-height: 300px; }
.pg-faq-a p {
  margin: 0 20px 18px; padding: 12px 16px;
  border-left: 2px solid color-mix(in srgb, var(--accent) 30%, transparent);
  background: var(--pg-soft); border-radius: 0 8px 8px 0;
  font-size: 14px; color: var(--text-secondary); line-height: 1.8;
}

/* 内容项 stagger 入场 */
.pg-content-modal.show .pg-feat-card,
.pg-content-modal.show .pg-step-card,
.pg-content-modal.show .pg-faq-item {
  animation: modal-item-in 0.4s cubic-bezier(0.4, 0, 0.2, 1) backwards;
  animation-delay: calc(var(--i) * 0.05s);
}
@keyframes modal-item-in {
  from { opacity: 0; transform: translateY(14px); }
  to { opacity: 1; transform: none; }
}

/* ===== 右上角板块导航（FAB + 下拉菜单；玻璃随主题） ===== */
.nv-fab {
  pointer-events: auto;
  position: fixed; top: 28px; right: 32px; z-index: 100;
  width: 52px; height: 52px; padding: 0; border-radius: 50%;
  border: 1px solid var(--pg-line-strong);
  background: var(--pg-glass);
  -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);
  display: flex; align-items: center; justify-content: center;
  transition: transform 0.26s cubic-bezier(0.34, 1.56, 0.64, 1), border-color 0.26s ease, background 0.26s ease;
}
.nv-fab:hover { transform: scale(1.06); border-color: var(--accent); }
.nv-fab:focus-visible { outline: 2px solid color-mix(in srgb, var(--accent) 70%, transparent); outline-offset: 3px; }
.nv-fab.open { border-color: var(--accent); background: var(--accent-soft); }
.nv-fab.hint { animation: nv-fab-bounce 1.1s cubic-bezier(0.34, 1.56, 0.64, 1) 0.6s 1; }
@keyframes nv-fab-bounce {
  0%, 100% { transform: scale(1); }
  30% { transform: scale(1.14); }
  55% { transform: scale(0.94); }
  78% { transform: scale(1.06); }
}
.nv-fab-ico { position: relative; display: block; width: 18px; height: 18px; transition: transform 0.3s cubic-bezier(0.34, 1.56, 0.64, 1); }
.nv-fab-ico::before,
.nv-fab-ico::after {
  content: ''; position: absolute; left: 50%; top: 50%;
  width: 18px; height: 2px; margin: -1px 0 0 -9px; border-radius: 1px;
  background: var(--pg-hero); transition: background 0.26s ease;
}
.nv-fab-ico::after { transform: rotate(90deg); }
.nv-fab.open .nv-fab-ico { transform: rotate(135deg); }
.nv-fab.open .nv-fab-ico::before,
.nv-fab.open .nv-fab-ico::after { background: var(--accent); }

.nv-theme {
  pointer-events: auto;
  position: fixed; top: 32px; right: 96px; z-index: 100;
  width: 44px; height: 44px; padding: 0; border-radius: 50%;
  border: 1px solid var(--pg-line-strong);
  background: var(--pg-glass);
  -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);
  color: var(--pg-hero);
  display: flex; align-items: center; justify-content: center;
  cursor: pointer;
  transition: transform 0.26s cubic-bezier(0.34, 1.56, 0.64, 1), border-color 0.26s ease, color 0.26s ease, background 0.26s ease;
}
.nv-theme:hover { transform: scale(1.06); border-color: var(--accent); color: var(--accent); }
.nv-theme:focus-visible { outline: 2px solid color-mix(in srgb, var(--accent) 70%, transparent); outline-offset: 3px; }

/* Teleport 到 body 的节点不在 .nebula-page 内，取不到 --pg-*，需本地定义一份（随 data-theme 切换） */
.nv-menu {
  --pg-glass: rgba(255, 255, 255, 0.92);
  --pg-glass-strong: rgba(255, 255, 255, 0.97);
  --pg-soft: rgba(23, 43, 77, 0.045);
  --pg-line: rgba(23, 43, 77, 0.10);
  --pg-line-strong: rgba(23, 43, 77, 0.30);
  --pg-shadow: 0 24px 80px rgba(23, 43, 77, 0.18);
  position: fixed; top: 92px; right: 32px; z-index: 100;
  width: 232px; padding: 8px; box-sizing: border-box;
  display: flex; flex-direction: column; gap: 6px;
  background: var(--pg-glass-strong);
  -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px);
  border: 1px solid var(--pg-line-strong); border-radius: 14px;
  box-shadow: var(--pg-shadow), inset 0 1px 0 var(--pg-line);
  opacity: 0; transform: translateY(-10px);
  visibility: hidden; pointer-events: none;
  transition: opacity 0.24s ease, transform 0.24s ease, visibility 0s linear 0.24s;
}
[data-theme='dark'] .nv-menu {
  --pg-glass: rgba(18, 28, 45, 0.92);
  --pg-glass-strong: rgba(18, 28, 45, 0.96);
  --pg-soft: rgba(159, 177, 255, 0.06);
  --pg-line: rgba(64, 83, 109, 0.85);
  --pg-line-strong: rgba(130, 155, 255, 0.5);
  --pg-shadow: 0 24px 80px rgba(2, 6, 14, 0.62);
}
.nv-menu.open {
  opacity: 1; transform: translateY(0); visibility: visible; pointer-events: auto;
  transition: opacity 0.24s ease, transform 0.24s ease, visibility 0s;
}
.nv-menu-item {
  height: 48px; flex-shrink: 0; width: 100%;
  display: flex; align-items: center; gap: 10px;
  padding: 0 14px; border-radius: 10px;
  border: 1px solid transparent; background: transparent;
  color: var(--text-secondary); font-size: 14px; letter-spacing: 0.05em;
  font-family: inherit; text-align: left;
  opacity: 0; transform: translateY(-6px);
  transition: opacity 0.22s ease, transform 0.22s ease, border-color 0.2s ease, background 0.2s ease, color 0.2s ease;
}
.nv-menu.open .nv-menu-item {
  opacity: 1; transform: translateY(0);
  transition-delay: calc(40ms + var(--i) * 45ms), calc(40ms + var(--i) * 45ms), 0s, 0s, 0s;
}
.nv-menu-item:hover { border-color: color-mix(in srgb, var(--accent) 55%, transparent); background: var(--pg-soft); color: var(--pg-hero); }
.nv-menu-item:focus-visible { outline: 2px solid color-mix(in srgb, var(--accent) 70%, transparent); outline-offset: 2px; }
.nv-menu-dot {
  width: 6px; height: 6px; flex-shrink: 0; border-radius: 50%;
  background: var(--text-weak);
  transition: background 0.2s ease, box-shadow 0.2s ease;
}
.nv-menu-item.on { color: var(--accent); }
.nv-menu-item.on .nv-menu-dot { background: var(--accent); box-shadow: 0 0 8px color-mix(in srgb, var(--accent) 70%, transparent); }

@media (max-width: 899px) {
  .nv-fab { top: 20px; right: 20px; width: 48px; height: 48px; }
  .nv-theme { top: 21px; right: 79px; width: 46px; height: 46px; }
  .nv-menu { top: 80px; right: 20px; }
}
@media (prefers-reduced-motion: reduce) {
  .nv-fab, .nv-fab-ico, .nv-menu, .nv-menu-item { transition-duration: 0.06s; }
  .nv-fab.hint { animation: none; }
  .nv-menu.open .nv-menu-item { transition-delay: 0s; }
}
</style>
