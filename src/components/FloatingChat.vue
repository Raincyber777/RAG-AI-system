<script setup lang="ts">
/**
 * 悬浮球快问：任意页面（除问答页本身）唤起轻量对话面板。
 * - 球体可自由拖拽；松手时贴近边缘自动收纳——只露出 1/4 球身，点击仍可展开
 * - 位置持久化（localStorage）；区分「点击」与「拖拽」（位移 > 6px 算拖拽）
 * - 走自由对话链路（note=null，服务端跨纪要 user_kb 召回照常生效），流式输出 + 思考轨迹
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import AppIcon from '@/components/AppIcon.vue'
import { streamAsk, type ApiQaRecord } from '@/api'

const BALL = 52          // 球径
const EDGE_GAP = 8       // 拖拽时离视口边缘的最小间距
const SNAP_HIDE = BALL * 0.25   // 收纳时藏进边缘的部分（球体的 1/4 隐藏，露 3/4）
const SNAP_ZONE = 64     // 距边缘多近算「贴近边缘」

const route = useRoute()
const open = ref(false)
const input = ref('')
const streaming = ref(false)
const trace = ref<string[]>([])
const listRef = ref<HTMLElement | null>(null)
const ballRef = ref<HTMLElement | null>(null)

// 位置与收纳状态：snap = '' | 'left' | 'right' | 'top' | 'bottom'
const pos = reactive({ x: -1, y: -1 })   // -1 = 未初始化（用默认右下角）
const snap = ref('')
const snapping = ref(false)
let dragging = false
let moved = false
let offset = { x: 0, y: 0 }

const restored = (() => {
  try {
    return JSON.parse(localStorage.getItem('fc-pos') || 'null') as { x: number; y: number; snap: string } | null
  } catch {
    return null
  }
})()

function ensurePos() {
  const vw = window.innerWidth
  const vh = window.innerHeight
  if (pos.x < 0 || pos.y < 0) {
    pos.x = restored ? restored.x : vw - BALL - 22
    pos.y = restored ? restored.y : vh - BALL - 22
    snap.value = restored?.snap || ''
  }
  pos.x = Math.min(Math.max(pos.x, -SNAP_HIDE), vw - BALL + SNAP_HIDE)
  pos.y = Math.min(Math.max(pos.y, -SNAP_HIDE), vh - BALL + SNAP_HIDE)
}

onMounted(() => {
  ensurePos()
  window.addEventListener('resize', onResize)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', onResize)
  abort?.abort()
})

function persist() {
  localStorage.setItem('fc-pos', JSON.stringify({ x: Math.round(pos.x), y: Math.round(pos.y), snap: snap.value }))
}

function onResize() {
  snap.value = '' // 视口变化后取消收纳，位置由 clamp 校正
  ensurePos()
}

// 拖拽（Pointer Events，兼容触屏）
function onPointerDown(e: PointerEvent) {
  snapping.value = false
  dragging = true
  moved = false
  e.preventDefault() // 阻止原生文字选择/拖拽接管指针
  document.body.classList.add('fc-dragging')
  ensurePos()
  offset = { x: e.clientX - pos.x, y: e.clientY - pos.y }
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}

function onPointerMove(e: PointerEvent) {
  if (!dragging) return
  const nx = e.clientX - offset.x
  const ny = e.clientY - offset.y
  if (Math.abs(nx - pos.x) + Math.abs(ny - pos.y) > 6) moved = true
  if (!moved) return
  snap.value = ''
  const vw = window.innerWidth
  const vh = window.innerHeight
  pos.x = Math.min(Math.max(nx, EDGE_GAP - BALL), vw - EDGE_GAP)
  pos.y = Math.min(Math.max(ny, EDGE_GAP - BALL), vh - EDGE_GAP)
}

function onPointerUp(e: PointerEvent) {
  dragging = false
  document.body.classList.remove('fc-dragging')
  ;(e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId)
  if (!moved) {
    toggle() // 没怎么动 → 当作点击
    return
  }
  ensurePos()
  const vw = window.innerWidth
  const vh = window.innerHeight
  const cx = pos.x + BALL / 2
  const cy = pos.y + BALL / 2
  // 贴边收纳：中心距边 < SNAP_ZONE 时藏起 3/4，只露 1/4
  if (cx < SNAP_ZONE) snap.value = 'left'
  else if (cx > vw - SNAP_ZONE) snap.value = 'right'
  else if (cy < SNAP_ZONE) snap.value = 'top'
  else if (cy > vh - SNAP_ZONE) snap.value = 'bottom'
  else snap.value = ''
  if (snap.value) {
    open.value = false
    snapping.value = true
    window.setTimeout(() => { snapping.value = false }, 550)
  }
  persist()
}

// 展开时球体回到完全可见（并靠回最近边缘留出间距），面板贴着球
const ballStyle = computed(() => {
  ensurePos()
  let { x, y } = pos
  const vw = window.innerWidth
  const vh = window.innerHeight
  if (open.value) {
    if (snap.value === 'left') x = EDGE_GAP
    if (snap.value === 'right') x = vw - BALL - EDGE_GAP
    if (snap.value === 'top') y = EDGE_GAP
    if (snap.value === 'bottom') y = vh - BALL - EDGE_GAP
  } else {
    if (snap.value === 'left') x = -SNAP_HIDE
    if (snap.value === 'right') x = vw - BALL + SNAP_HIDE
    if (snap.value === 'top') y = -SNAP_HIDE
    if (snap.value === 'bottom') y = vh - BALL + SNAP_HIDE
  }
  return { left: `${x}px`, top: `${y}px` }
})

const panelStyle = computed(() => {
  ensurePos()
  const vw = window.innerWidth
  const vh = window.innerHeight
  const ph = Math.min(540, vh - 24)   // 面板高度自适应小屏，保证完整显示
  const onRight = pos.x + BALL / 2 > vw / 2
  // 横向：面板贴着球的远侧，再钳进视口
  let left = onRight ? pos.x - 380 - 14 : pos.x + BALL + 14
  left = Math.min(Math.max(left, 12), Math.max(12, vw - 380 - 12))
  // 纵向：优先放球下方，空间不够放上方，最终钳进视口——球在哪都不会被遮
  const spaceBelow = vh - (pos.y + BALL) - 12
  const spaceAbove = pos.y - 12
  let top = spaceBelow >= ph || spaceBelow >= spaceAbove ? pos.y + BALL + 14 : pos.y - ph - 14
  top = Math.min(Math.max(top, 12), Math.max(12, vh - ph - 12))
  return { left: `${left}px`, top: `${top}px`, height: `${ph}px` }
})

function toggle() {
  if (snap.value && !open.value) {
    snapping.value = true
    window.setTimeout(() => { snapping.value = false }, 550)
  }
  open.value = !open.value
  if (open.value) void nextTick(() => listRef.value?.scrollTo(0, listRef.value.scrollHeight))
}

function scrollToBottom() {
  void nextTick(() => listRef.value?.scrollTo({ top: listRef.value.scrollHeight, behavior: 'smooth' }))
}

async function send() {
  const text = input.value.trim()
  if (!text || streaming.value) return
  input.value = ''
  buf.text = ''
  buf.error = null
  trace.value = []
  messages.push({ role: 'user', content: text })
  const reply: FloatMsg = reactive({ role: 'assistant', content: '', trace: trace.value })
  messages.push(reply)
  streaming.value = true
  scrollToBottom()
  abort = new AbortController()
  try {
    const record: ApiQaRecord | null = await streamAsk(null, text, buf, undefined, undefined,
      undefined, undefined, abort.signal, (data) => {
        const line = traceLine(String(data.stage ?? ''), data)
        if (line) {
          trace.value.push(line)
          reply.trace = trace.value
        }
      })
    reply.content = buf.text || record?.answer || ''
    if (!reply.content && buf.error) reply.content = buf.error
  } catch (err) {
    reply.content = (err as Error)?.name === 'AbortError' ? '（已停止）' : '网络异常，请稍后再试'
  } finally {
    streaming.value = false
    abort = null
    scrollToBottom()
  }
}

function stop() {
  abort?.abort()
}

function onPointerCancel() {
  dragging = false
  document.body.classList.remove('fc-dragging')
}

// stage 帧转一句话轨迹（与问答页口径一致）
function traceLine(stage: string, data: Record<string, unknown>): string | null {
  const round = Number(data.round ?? 0)
  switch (stage) {
    case 'routing': return '路由判定：选择问答链路'
    case 'reasoning': return round > 1 ? `第 ${round} 轮推理与工具调用` : '开始推理，决定检索策略'
    case 'retrieving': return '检索课堂纪要片段…'
    case 'retrieved': {
      const scores = Array.isArray(data.scores) ? (data.scores as number[]).map((s) => s.toFixed(2)).join(' / ') : ''
      return `检索回执：候选片段相似度 ${scores || '无'}`
    }
    case 'searching': return '课堂资料不足，联网补充检索'
    case 'reviewing': return `证据审阅：保留 ${data.kept ?? 0} 条可引用来源`
    case 'validating': return '引用与来源强制校验'
    default: return null
  }
}

// 问答页本身已提供完整对话界面，悬浮球只服务其他页面
const hidden = computed(() => route.path === '/qa')

watch(() => route.path, () => {
  if (hidden.value) open.value = false // 进入问答页时收起，避免双输入框
})

interface FloatMsg {
  role: 'user' | 'assistant'
  content: string
  trace?: string[]
}

const messages = reactive<FloatMsg[]>([])
const buf = reactive({ text: '', error: null as string | null })
let abort: AbortController | null = null
</script>

<template>
  <div v-if="!hidden" class="float-chat">
    <Transition name="fc-panel">
      <div v-if="open" class="fc-panel" :style="panelStyle">
        <div class="fc-head">
          <span class="fc-title"><AppIcon name="spark" :size="15" /> 快问 AI</span>
          <span class="fc-sub">跨纪要自由对话 · 引用校验同款链路</span>
          <button class="fc-close" type="button" aria-label="收起" @click="open = false">
            <AppIcon name="x" :size="15" />
          </button>
        </div>
        <div ref="listRef" class="fc-list">
          <div v-if="!messages.length" class="fc-empty">
            <AppIcon name="spark" :size="22" />
            <p>学习中冒出疑问？直接问，不用切页面。</p>
          </div>
          <div v-for="(m, i) in messages" :key="i" class="fc-msg" :class="m.role">
            <div class="fc-bubble">{{ m.content }}</div>
            <div v-if="m.trace?.length" class="fc-trace">
              <div v-for="(line, j) in m.trace" :key="j">{{ line }}</div>
            </div>
          </div>
          <div v-if="streaming && !messages[messages.length - 1]?.content" class="fc-trace live">
            <div v-for="(line, j) in trace" :key="j">{{ line }}</div>
          </div>
        </div>
        <div class="fc-input">
          <textarea
            v-model="input"
            class="fc-text"
            rows="1"
            placeholder="输入问题，Enter 发送"
            :disabled="streaming"
            @keydown.enter.exact.prevent="send"
          ></textarea>
          <button v-if="streaming" class="fc-send stop" type="button" aria-label="停止" @click="stop">
            <AppIcon name="square" :size="14" />
          </button>
          <button v-else class="fc-send" type="button" aria-label="发送" :disabled="!input.trim()" @click="send">
            <AppIcon name="send" :size="15" />
          </button>
        </div>
      </div>
    </Transition>
    <button
      ref="ballRef"
      class="fc-ball"
      :class="{ snapped: snap && !open, animating: snapping }"
      :style="ballStyle"
      type="button"
      :aria-label="open ? '收起快问' : '打开快问'"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerCancel"
    >
      <AppIcon :name="open ? 'x' : 'spark'" :size="22" />
    </button>
  </div>
</template>

<style scoped>
.float-chat { position: fixed; inset: 0; z-index: 90; pointer-events: none; }
.fc-ball { position: fixed; width: 52px; height: 52px; border-radius: 50%; border: none; cursor: grab; color: #fff; background: linear-gradient(135deg, #5645d4, #7b3ff2); box-shadow: 0 8px 24px rgba(86, 69, 212, 0.4); display: flex; align-items: center; justify-content: center; transition: box-shadow 0.15s ease; touch-action: none; pointer-events: auto; user-select: none; }
.fc-ball:active { cursor: grabbing; }
.fc-ball.snapped { opacity: 0.92; }
.fc-ball.animating { transition: left 0.45s cubic-bezier(0.34, 1.35, 0.5, 1), top 0.45s cubic-bezier(0.34, 1.35, 0.5, 1), opacity 0.3s ease; }
.fc-ball:hover { box-shadow: 0 12px 28px rgba(86, 69, 212, 0.5); }
.fc-panel { position: fixed; width: 380px; height: 540px; background: #fff; border-radius: 18px; box-shadow: 0 18px 48px rgba(17, 24, 39, 0.18); display: flex; flex-direction: column; overflow: hidden; pointer-events: auto; }
.fc-head { display: flex; align-items: center; gap: 8px; padding: 12px 14px; background: linear-gradient(135deg, #5645d4, #7b3ff2); color: #fff; }
.fc-title { font-size: 14px; font-weight: 700; display: flex; align-items: center; gap: 6px; }
.fc-sub { flex: 1; font-size: 11px; opacity: 0.85; text-align: right; }
.fc-close { background: rgba(255, 255, 255, 0.18); border: none; color: #fff; width: 26px; height: 26px; border-radius: 8px; cursor: pointer; display: flex; align-items: center; justify-content: center; }
.fc-list { flex: 1; overflow-y: auto; padding: 14px; display: flex; flex-direction: column; gap: 10px; background: var(--bg-soft, #f7f7f5); }
.fc-empty { margin: auto; text-align: center; color: var(--ink-2, #6b7280); font-size: 13px; display: flex; flex-direction: column; align-items: center; gap: 8px; }
.fc-msg { display: flex; flex-direction: column; align-items: flex-end; }
.fc-msg.assistant { align-items: flex-start; }
.fc-bubble { max-width: 88%; padding: 9px 13px; border-radius: 14px; font-size: 13px; line-height: 1.6; white-space: pre-wrap; word-break: break-word; }
.fc-msg.user .fc-bubble { background: linear-gradient(135deg, #5645d4, #7b3ff2); color: #fff; border-bottom-right-radius: 4px; }
.fc-msg.assistant .fc-bubble { background: #fff; border: 1px solid var(--line, #e5e7eb); border-bottom-left-radius: 4px; }
.fc-trace { margin-top: 6px; padding: 8px 10px; background: #fff; border: 1px dashed var(--line, #d1d5db); border-radius: 10px; font-size: 11px; color: var(--ink-2, #6b7280); display: flex; flex-direction: column; gap: 3px; max-width: 88%; }
.fc-trace.live { align-self: flex-start; }
.fc-input { display: flex; gap: 8px; padding: 10px; border-top: 1px solid var(--line, #e5e7eb); background: #fff; }
.fc-text { flex: 1; resize: none; border: 1px solid var(--line, #e5e7eb); border-radius: 12px; padding: 9px 12px; font-size: 13px; font-family: inherit; line-height: 1.5; outline: none; }
.fc-text:focus { border-color: var(--brand, #5645d4); }
.fc-send { width: 38px; height: 38px; border-radius: 12px; border: none; background: linear-gradient(135deg, #5645d4, #7b3ff2); color: #fff; cursor: pointer; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.fc-send:disabled { opacity: 0.45; cursor: not-allowed; }
.fc-send.stop { background: var(--danger, #dc2626); }
.fc-panel-enter-active, .fc-panel-leave-active { transition: opacity 0.18s ease, transform 0.18s ease; }
.fc-panel-enter-from, .fc-panel-leave-to { opacity: 0; transform: translateY(10px) scale(0.98); }
</style>

<style>
/* 拖拽期间全局禁文字选择（scoped 覆盖不到 body） */
body.fc-dragging, body.fc-dragging * { user-select: none !important; cursor: grabbing !important; }
</style>
