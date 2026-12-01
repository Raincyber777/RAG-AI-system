<script setup lang="ts">
/**
 * 立体书登录门 v2（俯视视角 · 仿实体书开合）
 * - 全页背景：three.js 星云粒子（fixed 全屏，书本叠于其上）
 * - 真书几何：底板/页垛厚度边/内页/扇形剥离页/硬壳封面 全部 CSS 3D 分层，遮挡全靠 z 深度
 * - 点击封面：硬壳绕书脊翻起 + 内页错峰扇形剥离落到左侧书堆
 * - 摊开后：左页登录 / 右页注册（俯视透视，可直接交互）
 */
import { ref, onMounted, onBeforeUnmount } from 'vue'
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

const open = ref(false)
const isMobile = ref(window.innerWidth < 900)
const mobileTab = ref<'login' | 'register'>('login')

function openBook() {
  if (open.value) return
  open.value = true
}

function switchMobileTab(t: 'login' | 'register') {
  mobileTab.value = t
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
    if (res.dev_code) regCode.value = res.dev_code
    startCountdown()
  } catch (e) {
    regError.value = e instanceof ApiError ? e.message : '网络异常，请稍后再试'
  } finally {
    sendingCode.value = false
  }
}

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

/* ---------- three.js 全页星云背景 ---------- */
const bgCanvas = ref<HTMLCanvasElement | null>(null)
let raf = 0
let disposed = false
let renderer: import('three').WebGLRenderer | null = null
let cleanupResize: (() => void) | null = null

async function mountNebula() {
  if (!bgCanvas.value || disposed || renderer) return
  const THREE = await import('three')
  if (disposed || !bgCanvas.value || renderer) return
  const canvas = bgCanvas.value
  renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75))
  renderer.setSize(window.innerWidth, window.innerHeight, false)

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 100)
  camera.position.set(0, 0, 9)

  const makeCloud = (count: number, color: string, spreadX: number, spreadY: number, size: number, opacity: number) => {
    const geo = new THREE.BufferGeometry()
    const arr = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      arr[i * 3] = (Math.random() - 0.5) * spreadX
      arr[i * 3 + 1] = (Math.random() - 0.5) * spreadY
      arr[i * 3 + 2] = (Math.random() - 0.5) * 5
    }
    geo.setAttribute('position', new THREE.BufferAttribute(arr, 3))
    const mat = new THREE.PointsMaterial({ color, size, transparent: true, opacity })
    return new THREE.Points(geo, mat)
  }
  const c1 = makeCloud(520, '#8f7bff', 34, 22, 0.07, 0.8)
  const c2 = makeCloud(360, '#4f8cff', 30, 20, 0.055, 0.65)
  const dust = makeCloud(220, '#ffffff', 36, 24, 0.045, 0.85)
  scene.add(c1, c2, dust)

  const onResize = () => {
    renderer?.setSize(window.innerWidth, window.innerHeight, false)
    camera.aspect = window.innerWidth / window.innerHeight
    camera.updateProjectionMatrix()
  }
  window.addEventListener('resize', onResize)
  cleanupResize = () => window.removeEventListener('resize', onResize)

  const clock = new THREE.Clock()
  const loop = () => {
    if (disposed) return
    raf = requestAnimationFrame(loop)
    const t = clock.getElapsedTime()
    c1.rotation.y = t * 0.03
    c1.rotation.z = Math.sin(t * 0.08) * 0.05
    c2.rotation.y = -t * 0.024
    dust.rotation.y = t * 0.014
    dust.rotation.z = Math.cos(t * 0.06) * 0.04
    renderer?.render(scene, camera)
  }
  loop()
}

const onViewportResize = () => {
  isMobile.value = window.innerWidth < 900
}

onMounted(async () => {
  window.addEventListener('resize', onViewportResize)
  void mountNebula()
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', onViewportResize)
  disposed = true
  if (raf) cancelAnimationFrame(raf)
  cleanupResize?.()
  renderer?.dispose()
  renderer = null
  if (codeTimer) clearInterval(codeTimer)
})
</script>

<template>
  <div class="book-page">
    <canvas ref="bgCanvas" class="nebula-bg"></canvas>

    <header class="ab-brand">
      <LogoMark :size="26" />
      <span class="ab-brand-name">智学纪要 · 多模态课堂知识助手</span>
    </header>

    <div class="ab-viewport">
      <div class="ab-stage" :class="{ mobile: isMobile }">
        <div class="ab-book" :class="{ open }">
          <!-- 桌面投影 -->
          <div class="desk-shadow"></div>

          <!-- 底板（硬壳封底，紫色包边） -->
          <div class="base-board"></div>
          <!-- 页垛：堆叠纸层，俯视呈现纸口条纹 -->
          <div class="stack" v-for="i in 6" :key="i" :class="`p${i}`"></div>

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
                  <span>我已阅读并同意<a @click.prevent="showPolicy('terms')">《用户协议》</a>与<a @click.prevent="showPolicy('privacy')">《隐私政策》</a></span>
                </label>
                <p v-if="regError" class="ab-error">{{ regError }}</p>
                <button class="ab-submit" type="submit" :disabled="regLoading">
                  {{ regLoading ? '注册中…' : '注册并登录' }}
                </button>
              </form>
            </div>
          </section>

          <!-- 左页：登录（开书后左侧书堆最上层） -->
          <section class="ab-page ab-login" :class="{ 'tab-show': isMobile && mobileTab === 'login' }">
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
                <input v-else v-model.trim="loginPhone" class="ab-input" type="tel" placeholder="手机号" autocomplete="tel" />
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

          <!-- 扇形剥离内页（开书时错峰翻落，停在左侧书堆） -->
          <div class="fan">
            <div class="sheet" v-for="i in 5" :key="i" :class="`s${i}`"></div>
          </div>

          <!-- 硬壳封面：正面封面画 / 背面环衬 -->
          <div class="ab-cover" @click="openBook">
            <div class="cov-face cov-front">
              <div class="cov-brand">
                <LogoMark :size="52" />
                <h1 class="cov-title">智学纪要</h1>
                <p class="cov-sub">多模态课堂知识助手</p>
              </div>
              <button class="cov-cta" type="button">
                <AppIcon name="book" :size="15" /> 翻开封面，进入课堂
              </button>
            </div>
            <div class="cov-face cov-back">
              <div class="cov-back-art">
                <span class="cov-quote">「 让每一堂课，</span>
                <span class="cov-quote">都成为可追问的知识库 」</span>
              </div>
            </div>
          </div>

          <!-- 书脊凹槽 -->
          <div class="spine-gutter"></div>
        </div>
      </div>
    </div>

    <div v-if="isMobile" class="mobile-tabs">
      <button class="m-tab" :class="{ on: mobileTab === 'login' }" type="button" @click="switchMobileTab('login')">登录</button>
      <button class="m-tab" :class="{ on: mobileTab === 'register' }" type="button" @click="switchMobileTab('register')">注册</button>
    </div>

    <PolicyModal v-if="policyDoc" :doc="policyDoc" @close="policyDoc = null" />
  </div>
</template>

<style scoped>
.book-page { min-height: 100vh; background: #141419; overflow: hidden; position: relative; }
.nebula-bg { position: fixed; inset: 0; width: 100vw; height: 100vh; z-index: 0; pointer-events: none; }
.ab-brand { position: fixed; top: 0; left: 0; right: 0; display: flex; align-items: center; gap: 10px; padding: 18px 26px; z-index: 10; }
.ab-brand-name { font-size: 14px; font-weight: 700; color: #e8e6f5; letter-spacing: 0.04em; }

/* ===== 俯视舞台 ===== */
.ab-viewport {
  position: relative; z-index: 1; height: 100vh;
  display: flex; align-items: center; justify-content: center;
  perspective: 1600px; perspective-origin: 50% 10%;
}
.ab-stage { transform-style: preserve-3d; transform: rotateX(46deg); }
.ab-stage.mobile { transform: rotateX(40deg); }

/* ===== 书体 ===== */
.ab-book {
  position: relative;
  width: min(780px, 88vw);
  height: 560px;
  transform-style: preserve-3d;
}

/* 桌面投影 */
.desk-shadow {
  position: absolute; inset: -46px -70px -60px -70px;
  background: radial-gradient(50% 50% at 50% 50%, rgba(0, 0, 0, 0.55) 0%, rgba(0, 0, 0, 0) 70%);
  filter: blur(18px);
  transform: translateZ(-46px);
}

/* 底板：硬壳封底（紫色，四周露出包边） */
.base-board {
  position: absolute; top: -8px; left: -14px; right: -26px; bottom: -44px;
  border-radius: 14px;
  background: linear-gradient(155deg, #5b48d8 0%, #4335b4 100%);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.06);
  transform: translateZ(-48px);
}

/* 页垛：堆叠纸层（逐层外扩下沉，俯视呈纸口条纹） */
.stack {
  position: absolute; top: 3px; left: 4px;
  border-radius: 4px;
  background: #f1eee3;
  box-shadow: 0 0 0 1px rgba(31, 26, 18, 0.05);
}
.stack.p1 { transform: translateZ(-10px); right: -5px; bottom: -7px; }
.stack.p2 { transform: translateZ(-16px); right: -8px; bottom: -12px; background: #e6e1d1; }
.stack.p3 { transform: translateZ(-22px); right: -11px; bottom: -17px; }
.stack.p4 { transform: translateZ(-28px); right: -14px; bottom: -22px; background: #e6e1d1; }
.stack.p5 { transform: translateZ(-34px); right: -17px; bottom: -27px; }
.stack.p6 { transform: translateZ(-40px); right: -20px; bottom: -32px; background: #e6e1d1; }

/* ===== 内页 ===== */
.ab-page {
  position: absolute; top: 0; bottom: 0; width: 50%;
  background:
    radial-gradient(120% 90% at 50% 0%, rgba(120, 112, 96, 0.06) 0%, rgba(120, 112, 96, 0) 55%),
    linear-gradient(180deg, #fdfbf5 0%, #f3f0e6 100%);
  overflow: hidden;
}
.ab-login { left: 0; border-radius: 6px 3px 3px 6px; transform: translateZ(-1.5px); transition: transform 1.25s cubic-bezier(0.45, 0.05, 0.2, 1); }
.ab-register { right: 0; border-radius: 3px 6px 6px 3px; transform: translateZ(-0.5px); }
.ab-book.open .ab-login { transform: translateZ(1.2px); }

.page-inner { padding: 26px 34px; height: 100%; box-sizing: border-box; display: flex; flex-direction: column; }
.page-title { font-family: 'Noto Serif SC', 'STZhongsong', 'SimSun', serif; font-size: 20px; font-weight: 900; color: var(--ink, #262b35); margin: 0 0 3px; }
.page-sub { font-size: 12px; color: var(--ink-2, #6b7280); margin: 0 0 12px; }

.seg-tabs { display: flex; gap: 6px; background: var(--bg-soft, #f0efeb); border-radius: 11px; padding: 4px; margin-bottom: 12px; }
.seg-tab { flex: 1; border: none; background: transparent; padding: 7px 0; font-size: 12.5px; font-weight: 600; color: var(--ink-2, #6b7280); border-radius: 8px; cursor: pointer; transition: all 0.15s ease; }
.seg-tab.on { background: #fff; color: var(--brand, #5645d4); box-shadow: 0 1px 5px rgba(17, 24, 39, 0.1); }

.ab-form { display: flex; flex-direction: column; gap: 10px; flex: 1; }
.ab-input {
  width: 100%; box-sizing: border-box; border: 1px solid var(--line, #dcdfe6); border-radius: 10px;
  padding: 9px 13px; font-size: 13px; color: var(--ink, #262b35); background: #fff; outline: none;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.ab-input::placeholder { color: #b0b6c0; }
.ab-input:focus { border-color: var(--brand, #5645d4); box-shadow: 0 0 0 3px rgba(86, 69, 212, 0.12); }
.pwd-wrap { position: relative; }
.pwd-wrap .ab-input { padding-right: 38px; }
.eye { position: absolute; right: 11px; top: 50%; transform: translateY(-50%); border: none; background: transparent; color: var(--ink-2, #9ca3af); cursor: pointer; display: flex; padding: 2px; }
.code-row { display: flex; gap: 8px; }
.code-row .ab-input { flex: 1; }
.code-btn { flex-shrink: 0; border: 1px solid var(--brand, #5645d4); background: var(--brand-soft, #f2f0ff); color: var(--brand, #5645d4); border-radius: 10px; padding: 0 11px; font-size: 11.5px; cursor: pointer; white-space: nowrap; }
.code-btn:disabled { opacity: 0.55; cursor: not-allowed; }
.ab-error { font-size: 11.5px; color: var(--danger, #dc2626); margin: -4px 0; }
.ab-submit {
  border: none; border-radius: 11px; padding: 11px; font-size: 14px; font-weight: 700; color: #fff;
  background: #5645d4; cursor: pointer; transition: all 0.15s ease; margin-top: 2px;
}
.ab-submit:hover:not(:disabled) { background: #4a3cc0; }
.ab-submit:disabled { opacity: 0.6; cursor: wait; }
.ab-alt { font-size: 12px; color: var(--ink-2, #6b7280); text-align: center; margin: 8px 0 0; }
.ab-book:not(.open) .ab-alt { visibility: hidden; }
.link { border: none; background: transparent; color: var(--brand, #5645d4); font-size: 12px; cursor: pointer; padding: 0; }
.agree { display: flex; align-items: flex-start; gap: 6px; font-size: 11.5px; color: var(--ink-2, #6b7280); }
.agree input { margin-top: 2px; accent-color: var(--brand, #5645d4); }
.agree a { color: var(--brand, #5645d4); cursor: pointer; text-decoration: none; }

/* 书脊凹槽（摊开后中缝） */
.spine-gutter {
  position: absolute; top: 2px; bottom: 2px; left: 50%; width: 46px;
  transform: translateX(-50%) translateZ(1.4px);
  background: linear-gradient(90deg, rgba(31, 26, 18, 0) 0%, rgba(31, 26, 18, 0.16) 46%, rgba(31, 26, 18, 0.22) 50%, rgba(31, 26, 18, 0.12) 56%, rgba(31, 26, 18, 0) 100%);
  pointer-events: none; opacity: 0; transition: opacity 0.6s ease 0.9s;
}
.ab-book.open .spine-gutter { opacity: 1; }

/* ===== 扇形剥离内页 ===== */
.fan { position: absolute; inset: 0; transform-style: preserve-3d; pointer-events: none; }
.sheet {
  position: absolute; inset: 3px 4px;
  transform-origin: left center;
  transform: translateZ(-1px) rotateY(0deg);
  border-radius: 4px;
  background: linear-gradient(90deg, #f6f3e9 0%, #efece0 82%, #ddd8c8 96%, #cfc9b6 100%);
  box-shadow: inset -2px 0 4px rgba(31, 26, 18, 0.08);
  backface-visibility: visible;
}
.ab-book.open .sheet { animation: sheet-flip 1s cubic-bezier(0.5, 0.08, 0.24, 1) both; }
.ab-book.open .sheet.s1 { animation-duration: 1.05s; animation-delay: 0.16s; --dz: 0.35px; }
.ab-book.open .sheet.s2 { animation-duration: 1s; animation-delay: 0.3s; --dz: 0.55px; }
.ab-book.open .sheet.s3 { animation-duration: 0.95s; animation-delay: 0.44s; --dz: 0.75px; }
.ab-book.open .sheet.s4 { animation-duration: 0.9s; animation-delay: 0.58s; --dz: 0.95px; }
.ab-book.open .sheet.s5 { animation-duration: 0.85s; animation-delay: 0.72s; --dz: 1.12px; }
@keyframes sheet-flip {
  0% { transform: translateZ(-1px) rotateY(0deg); }
  55% { transform: translateZ(20px) rotateY(-96deg); }
  100% { transform: translateZ(var(--dz)) rotateY(-179deg); }
}

/* ===== 硬壳封面 ===== */
.ab-cover {
  position: absolute; inset: -12px;
  transform-style: preserve-3d;
  transform-origin: left center;
  transform: translateZ(0.5px);
  cursor: pointer;
  transition: transform 1.25s cubic-bezier(0.45, 0.05, 0.2, 1);
  will-change: transform;
}
.ab-book.open .ab-cover { transform: translateZ(0.5px) rotateY(-179.5deg); }

.cov-face { position: absolute; inset: 0; backface-visibility: hidden; overflow: hidden; border-radius: 12px; }
.cov-front {
  background:
    radial-gradient(130% 100% at 80% 18%, rgba(123, 63, 242, 0.35) 0%, rgba(86, 69, 212, 0) 58%),
    linear-gradient(160deg, #5b48d8 0%, #4638b8 100%);
}
.cov-front::after {
  content: ''; position: absolute; inset: 0;
  background: repeating-linear-gradient(90deg, rgba(255, 255, 255, 0.045) 0 2px, rgba(255, 255, 255, 0) 2px 26px);
  pointer-events: none;
}
.cov-brand { position: absolute; top: 24%; left: 0; right: 0; display: flex; flex-direction: column; align-items: center; gap: 10px; color: #fff; text-align: center; z-index: 2; }
.cov-title { font-family: 'Noto Serif SC', 'STZhongsong', 'SimSun', serif; font-size: 34px; font-weight: 900; letter-spacing: 0.16em; margin: 0; text-shadow: 0 2px 18px rgba(0, 0, 0, 0.4); }
.cov-sub { font-size: 12px; letter-spacing: 0.34em; opacity: 0.85; margin: 0; }
.cov-cta {
  position: absolute; bottom: 16%; left: 50%; transform: translateX(-50%);
  display: inline-flex; align-items: center; gap: 8px; white-space: nowrap;
  border: 1px solid rgba(255, 255, 255, 0.6); background: rgba(30, 25, 80, 0.42); color: #fff;
  border-radius: 999px; padding: 11px 24px; font-size: 13px; font-weight: 600; cursor: pointer;
  transition: all 0.18s ease; z-index: 2;
}
.cov-cta:hover { background: rgba(255, 255, 255, 0.22); transform: translateX(-50%) translateY(-1px); }

.cov-back {
  transform: rotateY(180deg);
  background:
    radial-gradient(120% 90% at 30% 20%, rgba(255, 255, 255, 0.45) 0%, rgba(255, 255, 255, 0) 60%),
    linear-gradient(200deg, #efece3 0%, #ddd7c6 100%);
  display: flex; flex-direction: column; align-items: flex-end; justify-content: center;
}
.cov-back-art { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding-left: 6%; max-width: 360px; text-align: left; }
.cov-quote { font-family: 'Noto Serif SC', 'STZhongsong', 'SimSun', serif; font-size: 17px; font-weight: 600; color: var(--ink-2, #4a4a44); letter-spacing: 0.12em; }

/* ===== 移动端 ===== */
.mobile-tabs {
  position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%); z-index: 10;
  display: none; gap: 6px; background: rgba(240, 239, 235, 0.96); border-radius: 12px; padding: 4px;
  width: min(400px, 92vw); box-shadow: 0 4px 18px rgba(0, 0, 0, 0.35);
}
.m-tab { flex: 1; border: none; background: transparent; padding: 10px 0; font-size: 13.5px; font-weight: 700; color: var(--ink-2, #6b7280); border-radius: 9px; cursor: pointer; transition: all 0.15s ease; }
.m-tab.on { background: #fff; color: var(--brand, #5645d4); box-shadow: 0 1px 6px rgba(17, 24, 39, 0.1); }

@media (max-width: 899px) {
  .ab-book { width: min(410px, 94vw); height: 540px; }
  .ab-register { display: none; }
  .ab-book.open .ab-register.tab-show { display: block; }
  .ab-login { display: none; }
  .ab-book.open .ab-login.tab-show { display: block; }
  .mobile-tabs { display: flex; }
  .ab-stage.mobile .spine-gutter { display: none; }
  .ab-stage.mobile { transform: rotateX(38deg); }
  .page-inner { padding: 22px 20px; }
  .cov-cta { padding: 10px 18px; font-size: 12.5px; }
  .sheet { display: none; }
}
</style>
