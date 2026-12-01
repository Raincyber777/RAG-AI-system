<script setup lang="ts">
/**
 * 立体书登录门（/login 路由 · 未登录入口）
 * - 封面：three.js「知识星云」粒子场景 + 品牌标题 + 翻开 CTA
 * - 点击封面：封面绕书脊 rotateY 0 → -180 翻转平摊，动态褶皱阴影扫过 + 页缘厚度 + 书脊凹陷
 * - 摊开后：左页登录 / 右页注册（真实 Vue 表单：邮箱/手机号登录、验证码注册、协议勾选）
 * - 登录 / 注册成功：合书翻页 → 进入应用（管理员走 SSO 进管理端）
 * - 移动端（<900px）：单页模式（登录 / 注册页签切换），封面 rotateX 旋开
 * - 路由同步：/login 即书本入口；已登录进入 /login 会被入口门禁清场后重新登录（既有语义）
 */
import { ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRouter } from 'vue-router'
import AppIcon from '@/components/AppIcon.vue'
import LogoMark from '@/components/LogoMark.vue'
import PolicyModal from '@/components/PolicyModal.vue'
import { PRIVACY_POLICY, USER_AGREEMENT, type PolicyDoc } from '@/content/policies'
import { login as authLogin, register as authRegister } from '@/store/auth'
import { authApi, type CodeChannel } from '@/api'
import { ApiError } from '@/api/http'
import { playFlipRoute } from '@/store/flipFx'

const router = useRouter()

/* ---------- 书状态机 ---------- */
const bookOpen = ref(false)
const flipping = ref(false)
const isMobile = ref(window.innerWidth < 900)
const mobileTab = ref<'login' | 'register'>('login')

function openBook() {
  if (flipping.value || bookOpen.value) return
  flipping.value = true
  if (raf) {
    cancelAnimationFrame(raf)
    raf = 0
  }
  window.setTimeout(() => {
    bookOpen.value = true
    flipping.value = false
  }, 1150)
}

/* ---------- 登录表单 ---------- */
type LoginType = 'email' | 'phone'
const loginType = ref<LoginType>('email')
const loginEmail = ref('')
const loginPhone = ref('')
const loginPwd = ref('')
const showLoginPwd = ref(false)
const loginError = ref('')
const loginLoading = ref(false)

/* ---------- 注册表单 ---------- */
const regName = ref('')
const regPhone = ref('')
const regEmail = ref('')
const regPwd = ref('')
const showRegPwd = ref(false)
const regCode = ref('')
const regChannel = ref<CodeChannel>('email')
const sendingCode = ref(false)
const codeCountdown = ref(0)
let codeTimer: ReturnType<typeof setInterval> | null = null
const regError = ref('')
const regLoading = ref(false)
const agree = ref(false)
const policyDoc = ref<PolicyDoc | null>(null)

function showPolicy(key: PolicyDoc['key']) {
  policyDoc.value = key === 'terms' ? USER_AGREEMENT : PRIVACY_POLICY
}

function switchMobileTab(t: 'login' | 'register') {
  mobileTab.value = t
}

/* ---------- 验证码 ---------- */
const codeBtnLabel = () =>
  sendingCode.value ? '发送中…' : codeCountdown.value > 0 ? `${codeCountdown.value}s 后重发` : '获取验证码'

function startCountdown() {
  codeCountdown.value = 60
  codeTimer = setInterval(() => {
    codeCountdown.value -= 1
    if (codeCountdown.value <= 0 && codeTimer) {
      clearInterval(codeTimer)
      codeTimer = null
    }
  }, 1000)
}

async function sendCode() {
  if (sendingCode.value || codeCountdown.value > 0) return
  const target = (regChannel.value === 'email' ? regEmail.value : regPhone.value).trim()
  if (regChannel.value === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) {
    regError.value = '请先填写正确的邮箱'
    return
  }
  if (regChannel.value === 'phone' && !/^1[3-9]\d{9}$/.test(target)) {
    regError.value = '请先填写正确的手机号'
    return
  }
  regError.value = ''
  sendingCode.value = true
  try {
    const res = await authApi.sendCode(regChannel.value, target)
    if (res.dev_code) regCode.value = res.dev_code // 本地 DEBUG：验证码直接回填
    startCountdown()
  } catch (e) {
    regError.value = e instanceof ApiError ? e.message : '网络异常，请稍后再试'
  } finally {
    sendingCode.value = false
  }
}

/* ---------- 提交：登录 / 注册 ---------- */
async function afterAuthed(isAdmin: boolean) {
  if (isAdmin) {
    window.setTimeout(() => {
      window.location.href = '/admin/welcome?sso=1'
    }, 350)
    return
  }
  playFlipRoute()
  window.setTimeout(() => router.replace('/studio'), 320)
}

async function submitLogin() {
  if (loginLoading.value) return
  loginError.value = ''
  const account = (loginType.value === 'email' ? loginEmail.value : loginPhone.value).trim()
  if (!account || !loginPwd.value) {
    loginError.value = loginType.value === 'email' ? '请填写邮箱与密码' : '请填写手机号与密码'
    return
  }
  loginLoading.value = true
  try {
    await authLogin(account, loginPwd.value)
    afterAuthed(false)
  } catch (e) {
    loginError.value = e instanceof ApiError ? e.message : '网络异常，请稍后再试'
    loginLoading.value = false
  }
}

async function submitRegister() {
  if (regLoading.value) return
  if (!agree.value) {
    regError.value = '请先勾选同意用户协议与隐私政策'
    return
  }
  regError.value = ''
  regLoading.value = true
  try {
    await authRegister({
      name: regName.value.trim(),
      phone: regPhone.value.trim(),
      email: regEmail.value.trim(),
      password: regPwd.value,
      code: regCode.value.trim(),
      code_channel: regChannel.value,
    })
    afterAuthed(false)
  } catch (e) {
    regError.value = e instanceof ApiError ? e.message : '网络异常，请稍后再试'
    regLoading.value = false
  }
}

/* ---------- three.js 封面「知识星云」 ---------- */
const coverCanvas = ref<HTMLCanvasElement | null>(null)
let raf = 0
let disposed = false
let renderer: import('three').WebGLRenderer | null = null
let cleanupResize: (() => void) | null = null
let cleanupPointer: (() => void) | null = null

async function mountCoverScene() {
  if (!coverCanvas.value || disposed || renderer) return
  const THREE = await import('three')
  if (disposed || !coverCanvas.value || renderer) return
  const canvas = coverCanvas.value
  const host = (canvas.parentElement as HTMLElement) ?? canvas
  const width = () => host.clientWidth || 380
  const height = () => host.clientHeight || 520

  renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  renderer.setSize(width(), height(), false)

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(52, width() / height(), 0.1, 100)
  camera.position.set(0, 0, 7.2)

  const makeCloud = (count: number, color: string, radius: number, yBias: number) => {
    const geo = new THREE.BufferGeometry()
    const arr = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2
      const r = radius * (0.25 + Math.random() * 0.75)
      arr[i * 3] = Math.cos(a) * r
      arr[i * 3 + 1] = Math.sin(a) * r * 0.62 + yBias
      arr[i * 3 + 2] = (Math.random() - 0.5) * 2.4
    }
    geo.setAttribute('position', new THREE.BufferAttribute(arr, 3))
    const mat = new THREE.PointsMaterial({ color, size: 0.055, transparent: true, opacity: 0.85 })
    return new THREE.Points(geo, mat)
  }
  const c1 = makeCloud(420, '#8f7bff', 3.1, 0.35)
  const c2 = makeCloud(320, '#4f8cff', 2.6, -0.3)
  const dust = makeCloud(140, '#ffffff', 3.6, 0)
  scene.add(c1, c2, dust)

  const bookGroup = new THREE.Group()
  const pageMat = new THREE.MeshStandardMaterial({ color: '#f4f1e8', roughness: 0.9, metalness: 0.05 })
  const coverMat = new THREE.MeshStandardMaterial({ color: '#5645d4', roughness: 0.55, metalness: 0.15 })
  const geoPage = new THREE.BoxGeometry(1.15, 1.5, 0.05)
  const pageL = new THREE.Mesh(geoPage, pageMat)
  pageL.position.set(-0.6, 0, 0)
  const pageR = new THREE.Mesh(geoPage, pageMat)
  pageR.position.set(0.6, 0, 0)
  const cov = new THREE.Mesh(new THREE.BoxGeometry(1.24, 1.6, 0.06), coverMat)
  cov.position.set(-0.02, 0, 0.1)
  bookGroup.add(pageL, pageR, cov)
  bookGroup.position.y = -0.15
  scene.add(bookGroup)

  scene.add(new THREE.AmbientLight(0xffffff, 0.9))
  const dir = new THREE.DirectionalLight(0xffffff, 1.4)
  dir.position.set(3, 4, 6)
  scene.add(dir)

  let px = 0
  let py = 0
  const onPointer = (e: PointerEvent) => {
    const rect = host.getBoundingClientRect()
    px = ((e.clientX - rect.left) / rect.width - 0.5) * 0.7
    py = ((e.clientY - rect.top) / rect.height - 0.5) * 0.5
  }
  host.addEventListener('pointermove', onPointer)
  cleanupPointer = () => host.removeEventListener('pointermove', onPointer)

  const onResize = () => {
    renderer?.setSize(width(), height(), false)
    camera.aspect = width() / height()
    camera.updateProjectionMatrix()
  }
  const ro = new ResizeObserver(onResize)
  ro.observe(host)
  cleanupResize = () => ro.disconnect()

  const clock = new THREE.Clock()
  const loop = () => {
    if (disposed) return
    raf = requestAnimationFrame(loop)
    const t = clock.getElapsedTime()
    c1.rotation.y = t * 0.12
    c2.rotation.y = -t * 0.1
    dust.rotation.y = t * 0.05
    bookGroup.rotation.y = Math.sin(t * 0.6) * 0.35
    cov.rotation.y = -0.5 - Math.sin(t * 0.6) * 0.35
    camera.position.x += (px * 1.6 - camera.position.x) * 0.04
    camera.position.y += (-py * 1.2 - camera.position.y) * 0.04
    camera.lookAt(0, 0, 0)
    renderer?.render(scene, camera)
  }
  loop()
}

function disposeCoverScene() {
  disposed = true
  if (raf) cancelAnimationFrame(raf)
  cleanupResize?.()
  cleanupPointer?.()
  renderer?.dispose()
  renderer = null
}

// 封面翻开后暂停渲染（合书时恢复）
watch(bookOpen, (v) => {
  if (v && raf) {
    cancelAnimationFrame(raf)
    raf = 0
  }
  if (!v && !disposed) {
    void mountCoverScene()
  }
})

const onViewportResize = () => {
  isMobile.value = window.innerWidth < 900
}

onMounted(async () => {
  window.addEventListener('resize', onViewportResize)
  void mountCoverScene()
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', onViewportResize)
  disposeCoverScene()
  if (codeTimer) clearInterval(codeTimer)
})
</script>

<template>
  <div class="book-page">
    <!-- 顶部品牌条 -->
    <header class="ab-brand">
      <LogoMark />
      <span class="ab-brand-name">智学纪要 · 多模态课堂知识助手</span>
    </header>

    <!-- ===== 立体书场景 ===== -->
    <div class="ab-scene">
      <div class="ab-book" :class="{ open: bookOpen, flipping, mobile: isMobile }">
        <!-- 左页：登录（合书时隐藏，摊开后可见） -->
        <section class="ab-page ab-login" :class="{ 'tab-show': isMobile && mobileTab === 'login' }">
          <div class="cast-shadow"></div>
          <div class="page-inner">
            <h2 class="page-title">欢迎回来</h2>
            <p class="page-sub">登录你的课堂知识库</p>

            <div class="seg-tabs" role="tablist">
              <button class="seg-tab" :class="{ on: loginType === 'email' }" type="button" @click="loginType = 'email'">邮箱登录</button>
              <button class="seg-tab" :class="{ on: loginType === 'phone' }" type="button" @click="loginType = 'phone'">手机号登录</button>
            </div>

            <form class="ab-form" @submit.prevent="submitLogin">
              <input
                v-if="loginType === 'email'"
                v-model.trim="loginEmail"
                class="ab-input"
                type="email"
                placeholder="邮箱"
                autocomplete="email"
              />
              <input
                v-else
                v-model.trim="loginPhone"
                class="ab-input"
                type="tel"
                placeholder="手机号"
                autocomplete="tel"
              />
              <div class="pwd-wrap">
                <input
                  v-model="loginPwd"
                  class="ab-input"
                  :type="showLoginPwd ? 'text' : 'password'"
                  placeholder="密码"
                  autocomplete="current-password"
                />
                <button class="eye" type="button" tabindex="-1" @click="showLoginPwd = !showLoginPwd">
                  <AppIcon :name="showLoginPwd ? 'eye' : 'lock'" :size="15" />
                </button>
              </div>
              <p v-if="loginError" class="ab-error">{{ loginError }}</p>
              <button class="ab-submit" type="submit" :disabled="loginLoading">
                {{ loginLoading ? '登录中…' : '登录' }}
              </button>
            </form>
            <p class="ab-alt">
              还没有账号？<button type="button" class="link" @click="switchMobileTab('register')">去注册</button>
            </p>
          </div>
        </section>

        <!-- 右页：注册 -->
        <section class="ab-page ab-register" :class="{ 'tab-show': isMobile && mobileTab === 'register' }">
          <div class="page-inner">
            <h2 class="page-title">创建账号</h2>
            <p class="page-sub">一分钟开启你的第一堂课</p>

            <form class="ab-form" @submit.prevent="submitRegister">
              <input v-model.trim="regName" class="ab-input" placeholder="昵称" autocomplete="nickname" />
              <input v-model.trim="regPhone" class="ab-input" type="tel" placeholder="手机号" autocomplete="tel" />
              <input v-model.trim="regEmail" class="ab-input" type="email" placeholder="邮箱（用于接收验证码）" autocomplete="email" />
              <div class="code-row">
                <input v-model.trim="regCode" class="ab-input" placeholder="验证码" maxlength="6" />
                <button class="code-btn" type="button" :disabled="sendingCode || codeCountdown > 0" @click="sendCode">
                  {{ codeBtnLabel() }}
                </button>
              </div>
              <div class="pwd-wrap">
                <input
                  v-model="regPwd"
                  class="ab-input"
                  :type="showRegPwd ? 'text' : 'password'"
                  placeholder="设置密码"
                  autocomplete="new-password"
                />
                <button class="eye" type="button" tabindex="-1" @click="showRegPwd = !showRegPwd">
                  <AppIcon :name="showRegPwd ? 'eye' : 'lock'" :size="15" />
                </button>
              </div>
              <label class="agree">
                <input v-model="agree" type="checkbox" />
                <span>
                  我已阅读并同意
                  <a @click.prevent="showPolicy('terms')">《用户协议》</a>与<a @click.prevent="showPolicy('privacy')">《隐私政策》</a>
                </span>
              </label>
              <p v-if="regError" class="ab-error">{{ regError }}</p>
              <button class="ab-submit" type="submit" :disabled="regLoading">
                {{ regLoading ? '注册中…' : '注册并登录' }}
              </button>
            </form>
            <p class="ab-alt">
              已有账号？<button type="button" class="link" @click="switchMobileTab('login')">去登录</button>
            </p>
          </div>
        </section>

        <!-- 封面：单平面翻转 + 动态褶皱阴影 + 页缘厚度 + 知识星云 -->
        <div class="ab-cover" :class="{ flipped: bookOpen, flipping }">
          <div class="cov-front" @click="openBook">
            <canvas ref="coverCanvas" class="cov-canvas"></canvas>
            <div class="cov-brand">
              <LogoMark :size="44" />
              <h1 class="cov-title">智学纪要</h1>
              <p class="cov-sub">多模态课堂知识助手</p>
            </div>
            <button class="cov-cta" type="button" @click.stop="openBook">
              <AppIcon name="book" :size="15" /> 翻开封面，进入课堂
            </button>
          </div>
          <div class="cov-back">
            <div class="cov-back-art">
              <span class="cov-quote">「 让每一堂课，</span>
              <span class="cov-quote">都成为可追问的知识库 」</span>
            </div>
          </div>
          <div class="cov-shade"></div>
          <div class="cov-edge"></div>
        </div>

        <!-- 书脊凹槽：摊开时中缝凹陷 -->
        <div class="spine-gutter"></div>
      </div>

      <!-- 移动端页签（单页模式） -->
      <div v-if="isMobile" class="mobile-tabs">
        <button class="m-tab" :class="{ on: mobileTab === 'login' }" type="button" @click="switchMobileTab('login')">登录</button>
        <button class="m-tab" :class="{ on: mobileTab === 'register' }" type="button" @click="switchMobileTab('register')">注册</button>
      </div>
    </div>

    <!-- 协议文档弹窗 -->
    <PolicyModal v-if="policyDoc" :doc="policyDoc" @close="policyDoc = null" />
  </div>
</template>

<style scoped>
.book-page {
  min-height: 100vh;
  background:
    radial-gradient(1100px 700px at 78% -10%, rgba(86, 69, 212, 0.12) 0%, rgba(86, 69, 212, 0) 60%),
    radial-gradient(900px 600px at 8% 110%, rgba(42, 157, 153, 0.1) 0%, rgba(42, 157, 153, 0) 60%),
    #23242a;
  display: flex;
  flex-direction: column;
  align-items: center;
}
.ab-brand { display: flex; align-items: center; gap: 10px; padding: 20px 26px 0; width: 100%; }
.ab-brand-name { font-size: 14px; font-weight: 700; color: #e8e6f5; letter-spacing: 0.04em; }

/* ===== 场景 ===== */
.ab-scene { flex: 1; width: 100%; display: flex; align-items: center; justify-content: center; padding: 30px 16px 48px; perspective: 2600px; }
.ab-book {
  position: relative;
  width: min(920px, 94vw);
  height: min(620px, 78vh);
  transform-style: preserve-3d;
}
.ab-book.mobile { width: min(430px, 94vw); height: min(620px, 82vh); }

/* ===== 页 ===== */
.ab-page {
  position: absolute; top: 0; bottom: 0; width: 50%;
  background:
    linear-gradient(90deg, rgba(120, 112, 96, 0.05) 0%, rgba(120, 112, 96, 0) 12%),
    linear-gradient(180deg, #fbf9f3 0%, #f4f1e8 100%);
  overflow: hidden;
  transform: translateZ(4px);
}
.ab-login { left: 0; border-radius: 14px 4px 4px 14px; }
.ab-register { right: 0; border-radius: 4px 14px 14px 4px; }
.ab-book:not(.open):not(.flipping) .ab-page { visibility: hidden; }

.page-inner { padding: 32px 38px; height: 100%; box-sizing: border-box; display: flex; flex-direction: column; }
.page-title { font-family: 'Noto Serif SC', 'STZhongsong', 'SimSun', serif; font-size: 22px; font-weight: 900; color: var(--ink, #262b35); margin: 0 0 4px; }
.page-sub { font-size: 12.5px; color: var(--ink-2, #6b7280); margin: 0 0 14px; }

.seg-tabs { display: flex; gap: 6px; background: var(--bg-soft, #f0efeb); border-radius: 11px; padding: 4px; margin-bottom: 14px; }
.seg-tab { flex: 1; border: none; background: transparent; padding: 8px 0; font-size: 13px; font-weight: 600; color: var(--ink-2, #6b7280); border-radius: 8px; cursor: pointer; transition: all 0.15s ease; }
.seg-tab.on { background: #fff; color: var(--brand, #5645d4); box-shadow: 0 1px 5px rgba(17, 24, 39, 0.1); }

.ab-form { display: flex; flex-direction: column; gap: 12px; flex: 1; }
.ab-input {
  width: 100%; box-sizing: border-box; border: 1px solid var(--line, #dcdfe6); border-radius: 11px;
  padding: 11px 14px; font-size: 13.5px; color: var(--ink, #262b35); background: #fff; outline: none;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.ab-input::placeholder { color: #b0b6c0; }
.ab-input:focus { border-color: var(--brand, #5645d4); box-shadow: 0 0 0 3px rgba(86, 69, 212, 0.12); }
.pwd-wrap { position: relative; }
.pwd-wrap .ab-input { padding-right: 40px; }
.eye { position: absolute; right: 12px; top: 50%; transform: translateY(-50%); border: none; background: transparent; color: var(--ink-2, #9ca3af); cursor: pointer; display: flex; padding: 2px; }
.code-row { display: flex; gap: 8px; }
.code-row .ab-input { flex: 1; }
.code-btn { flex-shrink: 0; border: 1px solid var(--brand, #5645d4); background: var(--brand-soft, #f2f0ff); color: var(--brand, #5645d4); border-radius: 11px; padding: 0 12px; font-size: 12px; cursor: pointer; white-space: nowrap; }
.code-btn:disabled { opacity: 0.55; cursor: not-allowed; }
.ab-error { font-size: 12px; color: var(--danger, #dc2626); margin: -4px 0; }
.ab-submit {
  border: none; border-radius: 12px; padding: 12px; font-size: 14.5px; font-weight: 700; color: #fff;
  background: #5645d4; cursor: pointer; transition: all 0.15s ease; margin-top: 2px;
}
.ab-submit:hover:not(:disabled) { background: #4a3cc0; }
.ab-submit:disabled { opacity: 0.6; cursor: wait; }
.ab-alt { font-size: 12.5px; color: var(--ink-2, #6b7280); text-align: center; margin: 10px 0 0; }
.ab-book:not(.mobile) .ab-alt { visibility: hidden; }
.link { border: none; background: transparent; color: var(--brand, #5645d4); font-size: 12.5px; cursor: pointer; padding: 0; }
.agree { display: flex; align-items: flex-start; gap: 7px; font-size: 12px; color: var(--ink-2, #6b7280); }
.agree input { margin-top: 2px; accent-color: var(--brand, #5645d4); }
.agree a { color: var(--brand, #5645d4); cursor: pointer; text-decoration: none; }

/* 摊开时登录页上的投页阴影（封面翻过时扫过） */
.cast-shadow { position: absolute; inset: 0; pointer-events: none; opacity: 0; }
.ab-book.flipping .ab-login .cast-shadow { animation: cast-sweep 1.15s ease both; }
@keyframes cast-sweep {
  0% { opacity: 0; background: linear-gradient(90deg, rgba(31, 26, 18, 0) 0%, rgba(31, 26, 18, 0) 100%); }
  30% { opacity: 1; background: linear-gradient(90deg, rgba(31, 26, 18, 0.28) 0%, rgba(31, 26, 18, 0.08) 55%, rgba(31, 26, 18, 0) 100%); }
  70% { opacity: 1; background: linear-gradient(90deg, rgba(31, 26, 18, 0.05) 30%, rgba(31, 26, 18, 0.16) 80%, rgba(31, 26, 18, 0.24) 100%); }
  100% { opacity: 0; }
}

/* ===== 封面：单平面翻转 + 动态褶皱阴影 + 页缘厚度 ===== */
.ab-cover {
  position: absolute; inset: 0;
  transform-style: preserve-3d;
  transform-origin: left center;
  transform: translateZ(6px);
  will-change: transform;
}
.ab-cover.flipping { transform: translateZ(8px) rotateY(-179.6deg); transition: transform 1.15s cubic-bezier(0.42, 0, 0.3, 1); }
.ab-book.open .ab-cover { transform: translateZ(2px) rotateY(-179.6deg); }

.cov-front {
  position: absolute; inset: 0; backface-visibility: hidden; overflow: hidden;
  background:
    radial-gradient(130% 100% at 80% 18%, rgba(123, 63, 242, 0.32) 0%, rgba(86, 69, 212, 0) 58%),
    linear-gradient(160deg, #5b48d8 0%, #4638b8 100%);
}
.cov-front::after {
  content: ''; position: absolute; inset: 0;
  background: repeating-linear-gradient(90deg, rgba(255, 255, 255, 0.04) 0 2px, rgba(255, 255, 255, 0) 2px 26px);
  pointer-events: none;
}
.cov-canvas { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.cov-brand { position: absolute; top: 20%; left: 0; right: 0; display: flex; flex-direction: column; align-items: center; gap: 9px; color: #fff; text-align: center; z-index: 2; }
.cov-title { font-family: 'Noto Serif SC', 'STZhongsong', 'SimSun', serif; font-size: 36px; font-weight: 900; letter-spacing: 0.14em; margin: 0; text-shadow: 0 2px 18px rgba(0, 0, 0, 0.4); }
.cov-sub { font-size: 12.5px; letter-spacing: 0.32em; opacity: 0.85; margin: 0; }
.cov-cta {
  position: absolute; bottom: 18%; left: 50%; transform: translateX(-50%);
  display: inline-flex; align-items: center; gap: 8px; white-space: nowrap;
  border: 1px solid rgba(255, 255, 255, 0.6); background: rgba(30, 25, 80, 0.42); color: #fff;
  border-radius: 999px; padding: 11px 24px; font-size: 13px; font-weight: 600; cursor: pointer;
  transition: all 0.18s ease; z-index: 2;
}
.cov-cta:hover { background: rgba(255, 255, 255, 0.24); transform: translateX(-50%) translateY(-1px); }

/* 背面（翻过后可见的内封底） */
.cov-back {
  position: absolute; inset: 0; backface-visibility: hidden; overflow: hidden;
  transform: rotateY(180deg);
  background:
    radial-gradient(120% 90% at 30% 20%, rgba(255, 255, 255, 0.4) 0%, rgba(255, 255, 255, 0) 60%),
    linear-gradient(200deg, #efece3 0%, #e0dbcb 100%);
  display: flex; flex-direction: column; align-items: flex-end; justify-content: center;
}
.cov-back-art { display: flex; flex-direction: column; align-items: flex-end; gap: 8px; padding-right: 4%; max-width: 360px; text-align: right; }
.cov-quote { font-family: 'Noto Serif SC', 'STZhongsong', 'SimSun', serif; font-size: 17px; font-weight: 600; color: var(--ink-2, #4a4a44); letter-spacing: 0.12em; }

/* 动态褶皱阴影：随翻转角度扫过封面 */
.cov-shade { position: absolute; inset: 0; pointer-events: none; }
.ab-cover.flipping .cov-shade { animation: cov-shade-sweep 1.15s ease both; }
@keyframes cov-shade-sweep {
  0% { background: linear-gradient(90deg, rgba(15, 12, 30, 0) 0%, rgba(15, 12, 30, 0) 100%); }
  30% { background: linear-gradient(90deg, rgba(15, 12, 30, 0.35) 0%, rgba(15, 12, 30, 0.05) 55%, rgba(15, 12, 30, 0) 100%); }
  60% { background: linear-gradient(90deg, rgba(15, 12, 30, 0.08) 20%, rgba(15, 12, 30, 0.28) 70%, rgba(15, 12, 30, 0.42) 100%); }
  100% { background: linear-gradient(90deg, rgba(15, 12, 30, 0) 0%, rgba(15, 12, 30, 0) 100%); }
}

/* 页缘厚度：合上时右侧可见的三层纸边 */
.cov-edge { position: absolute; top: 3px; bottom: 3px; right: 0; width: 10px;
  background: repeating-linear-gradient(180deg, #e8e4d8 0px, #d5d0c0 3px, #efece2 6px);
  border-radius: 0 4px 4px 0;
  box-shadow: 1px 0 2px rgba(31, 26, 18, 0.18);
}

/* 书脊凹槽：摊开时中缝凹陷阴影 */
.spine-gutter { position: absolute; top: 2px; bottom: 2px; left: 50%; width: 52px; transform: translateX(-50%);
  background: linear-gradient(90deg, rgba(31, 26, 18, 0) 0%, rgba(31, 26, 18, 0.14) 46%, rgba(31, 26, 18, 0.2) 50%, rgba(31, 26, 18, 0.11) 56%, rgba(31, 26, 18, 0) 100%);
  pointer-events: none; z-index: 6;
}
.ab-book:not(.open) .spine-gutter { opacity: 0; }

/* ===== 移动端页签 ===== */
.mobile-tabs { display: none; gap: 6px; background: var(--bg-soft, #f0efeb); border-radius: 12px; padding: 4px; width: min(430px, 94vw); margin: 0 auto 10px; }
.m-tab { flex: 1; border: none; background: transparent; padding: 10px 0; font-size: 13.5px; font-weight: 700; color: var(--ink-2, #6b7280); border-radius: 9px; cursor: pointer; transition: all 0.15s ease; }
.m-tab.on { background: #fff; color: var(--brand, #5645d4); box-shadow: 0 1px 6px rgba(17, 24, 39, 0.1); }

@media (max-width: 899px) {
  .ab-scene { flex-direction: column; gap: 14px; }
  .ab-book { flex-shrink: 0; width: min(430px, 94vw); height: min(620px, 80vh); }
  .ab-page { width: 100%; left: 0; right: auto; border-radius: 14px; }
  .ab-register { display: none; }
  .ab-book.mobile .ab-register.tab-show { display: block; }
  .ab-login { display: none; }
  .ab-book.mobile .ab-login.tab-show { display: block; }
  .ab-book:not(.mobile) .ab-page { display: block; }
  .mobile-tabs { display: flex; }
  .page-inner { padding: 26px 22px; }
  .cov-cta { padding: 10px 18px; font-size: 12.5px; }
}
</style>
