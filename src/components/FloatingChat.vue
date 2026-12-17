<script setup lang="ts">
/**
 * 悬浮球快问 v2：完整智能问答装进悬浮球（与问答页共用 store/qaChat 引擎）。
 * - 会话管理：新增 / 切换 / 重命名 / 删除 / 置顶，与问答页实时同步（同一份状态）
 * - 消息区：与问答页同一 activeMessages（流式 / 引用 / 思考轨迹 / 文件卡片全同步）
 * - Composer：附件（图片/文档，拖拽+粘贴）、语音输入、引用条、停止生成
 * - 球体可拖拽，贴边自动收纳（1/4 隐藏）；位置与展开状态持久化，刷新 / 切页不重置
 * - 配色走中性墨色系（去 AI 渐变风）
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import AppIcon from '@/components/AppIcon.vue'
import * as engine from '@/store/qaChat'
import type { ChatMessage } from '@/mock/data'
import { UPLOAD_ACCEPT } from '@/utils/uploadFormats'

const route = useRoute()
// 智能问答页本体已提供完整界面：该路由下隐藏悬浮球（状态/位置不重置，切回来原样）
const hidden = computed(() => route.path === '/qa')
const open = ref(false)
const listRef = ref<HTMLElement | null>(null)
const ballRef = ref<HTMLElement | null>(null)

// 抽屉：会话列表（与问答页同一份 sessionGroups）
const drawerOpen = ref(false)

// 位置与收纳（拖拽 + 贴边 1/4 隐藏）
const BALL = 56
const EDGE_GAP = 8
const SNAP_HIDE = BALL * 0.25
const SNAP_ZONE = 64
// 悬停展开为胶囊（56 → 104px）：拖拽中 / 贴边收纳态 / 面板打开时不展开
const EXPAND_W = 104
const hovered = ref(false)
const pos = reactive({ x: -1, y: -1 })
const snap = ref('')
const snapping = ref(false)
const dragging = ref(false)
let moved = false
let offset = { x: 0, y: 0 }
const expanded = computed(() => hovered.value && !dragging.value && !snap.value && !open.value)

const restored = (() => {
  try {
    return JSON.parse(localStorage.getItem('fc-pos') || 'null') as { x: number; y: number; snap: string } | null
  } catch {
    return null
  }
})()
const openPersisted = localStorage.getItem('fc-open') === '1'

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
  engine.injectRouter(route, routerProxy())
  ensurePos()
  open.value = openPersisted
  if (open.value) engine.initEngine()
  window.addEventListener('resize', onResize)
})

const _router = useRouter()
function routerProxy() {
  return _router
}

function onResize() {
  snap.value = ''
  ensurePos()
}

function persist() {
  localStorage.setItem('fc-pos', JSON.stringify({ x: Math.round(pos.x), y: Math.round(pos.y), snap: snap.value }))
}

function onPointerDown(e: PointerEvent) {
  snapping.value = false
  dragging.value = true
  moved = false
  e.preventDefault()
  document.body.classList.add('fc-dragging')
  ensurePos()
  offset = { x: e.clientX - pos.x, y: e.clientY - pos.y }
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}

function onPointerMove(e: PointerEvent) {
  if (!dragging.value) return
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
  dragging.value = false
  document.body.classList.remove('fc-dragging')
  ;(e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId)
  if (!moved) {
    toggle()
    return
  }
  ensurePos()
  const vw = window.innerWidth
  const vh = window.innerHeight
  const cx = pos.x + BALL / 2
  const cy = pos.y + BALL / 2
  if (cx < SNAP_ZONE) snap.value = 'left'
  else if (cx > vw - SNAP_ZONE) snap.value = 'right'
  else if (cy < SNAP_ZONE) snap.value = 'top'
  else if (cy > vh - SNAP_ZONE) snap.value = 'bottom'
  else snap.value = ''
  if (snap.value && open.value) open.value = false
  if (snap.value) {
    snapping.value = true
    window.setTimeout(() => { snapping.value = false }, 550)
  }
  persist()
}

function onPointerCancel() {
  dragging.value = false
  document.body.classList.remove('fc-dragging')
}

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
  const style: Record<string, string> = { left: `${x}px`, top: `${y}px` }
  // 展开为胶囊时若贴近视口右缘，整体左移避免溢出——走 transform 平滑过渡，
  // 不改动 left/top（拖拽定位不受影响，hover 离开时原路滑回）
  if (expanded.value) {
    const overflow = x + EXPAND_W + EDGE_GAP - vw
    if (overflow > 0) style.transform = `translateX(${-overflow}px)`
  }
  return style
})

// 面板尺寸与钳位：任意位置展开都完整可见
const PANEL_W = 420
const panelStyle = computed(() => {
  ensurePos()
  const vw = window.innerWidth
  const vh = window.innerHeight
  const ph = Math.min(640, vh - 24)
  const onRight = pos.x + BALL / 2 > vw / 2
  let left = onRight ? pos.x - PANEL_W - 14 : pos.x + BALL + 14
  left = Math.min(Math.max(left, 12), Math.max(12, vw - PANEL_W - 12))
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
  localStorage.setItem('fc-open', open.value ? '1' : '0')
  if (open.value) {
    void engine.initEngine()
    engine.requestScroll()
  }
}

function closePanel() {
  open.value = false
  localStorage.setItem('fc-open', '0')
}

function scrollToBottom() {
  void nextTick(() => listRef.value?.scrollTo({ top: listRef.value.scrollHeight, behavior: 'smooth' }))
}

watch(engine.scrollTick, () => {
  if (open.value) scrollToBottom()
})

// ---------- Composer（与问答页同构；附件/引用/语音共用引擎） ----------
const input = ref('')
const streaming = computed(() => !!engine.askTasks.get(engine.activeSessionId.value))
const streamingMsg = computed(() => engine.askTasks.get(engine.activeSessionId.value)?.msg ?? null)
const viewStage = computed(() => engine.stageText(
  (engine.viewStage.value ?? 'thinking') as engine.AiStage,
  engine.viewRefineRound.value,
))
const listening = ref(false)
const voiceTip = ref('')
let voiceTipTimer: number | null = null
const SpeechRecognitionCtor = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
let recognition: any = null

function showVoiceTip(text: string) {
  voiceTip.value = text
  if (voiceTipTimer) window.clearTimeout(voiceTipTimer)
  voiceTipTimer = window.setTimeout(() => { voiceTip.value = '' }, 2600)
}

function toggleVoice() {
  if (!SpeechRecognitionCtor) {
    showVoiceTip('当前浏览器不支持语音识别')
    return
  }
  if (listening.value) {
    recognition?.stop()
    return
  }
  const rec = new SpeechRecognitionCtor()
  rec.lang = 'zh-CN'
  rec.interimResults = true
  rec.onresult = (e: any) => {
    let text = ''
    for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript
    input.value = text
  }
  rec.onerror = () => {
    listening.value = false
    showVoiceTip('语音识别出错，请重试')
  }
  rec.onend = () => { listening.value = false }
  recognition = rec
  rec.start()
  listening.value = true
}

// 附件（与问答页同一份 store 附件；菜单/文件输入为本表面私有）
const attachInput = ref<HTMLInputElement>()
const attachAccept = ref('')
const attachments = engine.attachments

function pickAttach() {
  if (attachments.value.length >= engine.MAX_ATTACH) {
    engine.flashAttachTip(`最多同时上传 ${engine.MAX_ATTACH} 个文件，请先移除部分附件`)
    return
  }
  nextTick(() => attachInput.value?.click())
}
function onAttachChange(e: Event) {
  engine.handleAttachFiles((e.target as HTMLInputElement).files)
  ;(e.target as HTMLInputElement).value = ''
}

async function send() {
  const text = input.value.trim()
  if ((!text && !attachments.value.length) || streaming.value) return
  engine.reportDwell()
  if (!engine.activeSessionId.value) engine.createSession() // 无会话先建：消息/历史/跨页同步都挂在会话上
  const full = engine.withQuote(text)
  const imgFiles = attachments.value.filter((a) => a.kind === 'image').map((a) => a.file).filter((f): f is File => !!f)
  const docFiles = attachments.value.filter((a) => a.kind !== 'image').map((a) => a.file).filter((f): f is File => !!f)
  const echo = attachments.value.map((a) => ({ id: a.id, name: a.name, kind: a.kind, size: a.size, preview: a.preview }))
  attachments.value = []
  input.value = ''
  scrollToBottom()
  engine.askQuestion(engine.activeSessionId.value || '', engine.activeSession.value?.noteId ?? null, full, echo, imgFiles, docFiles)
}

function stop() {
  engine.stopActiveTask()
}

function newSession() {
  engine.createSession()
  engine.requestScroll()
}

async function removeSession(id: string) {
  const s = engine.qaSessions.value.find((x) => x.id === id)
  if (!s) return
  try {
    await ElMessageBox.confirm('删除后不可恢复，确定删除这条对话吗？', '删除对话', {
      confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning',
    })
  } catch { return }
  engine.removeSession(s)
  ElMessage.success('已删除')
}

// 消息渲染（正文复用问答页 renderAnswer：引用上标 + 来源说明分区）
function renderMsg(m: ChatMessage) {
  return engine.renderAnswer(m.content)
}

function traceLines(m: ChatMessage) {
  return m.trace ?? []
}

const engineActiveMessages = computed(() => engine.activeMessages.value)
const engineSessionGroups = computed(() => engine.sessionGroups.value)
const engineActiveId = computed(() => engine.activeSessionId.value)
const engineHasNotes = computed(() => engine.hasNotes.value)
const engineShownSuggestions = computed(() => engine.shownSuggestions.value)

function suggestionClick(q: string) {
  input.value = q
  void send()
}

function switchSession(id: string) {
  engine.switchSession(id)
  drawerOpen.value = false
  scrollToBottom()
}

const fileDownloading = reactive<Record<number, boolean>>({})
async function downloadFile(m: ChatMessage) {
  if (!m.file || fileDownloading[m.file.id]) return
  fileDownloading[m.file.id] = true
  try {
    await engine.downloadMsgFile(m.file.id, m.file.name)
  } finally {
    fileDownloading[m.file.id] = false
  }
}

onBeforeUnmount(() => {
})

interface FloatMsg {
  role: 'user' | 'assistant'
  content: string
  trace?: string[]
}
</script>

<template>
  <div v-if="!hidden" class="float-chat">
    <!-- 面板：会话抽屉 + 消息区 + 全功能 composer -->
    <Transition name="fc-panel">
      <div v-if="open" class="fc-panel" :style="panelStyle">
        <div class="fc-head">
          <button
            class="fc-icon-btn"
            type="button"
            :title="drawerOpen ? '收起历史记录' : '展开历史记录'"
            :aria-label="drawerOpen ? '收起历史记录' : '展开历史记录'"
            @click="drawerOpen = !drawerOpen"
          >
            <AppIcon :name="drawerOpen ? 'panel-left-close' : 'panel-left-open'" :size="15" />
          </button>
          <span class="fc-title">快问 AI</span>
          <span class="fc-sub">与「智能问答」实时同步</span>
          <button class="fc-icon-btn" type="button" aria-label="收起" @click="closePanel">
            <AppIcon name="x" :size="15" />
          </button>
        </div>

        <div class="fc-body">
          <!-- 会话抽屉：常驻 DOM 以动画宽度展开/收起，不影响会话数据 -->
          <aside class="fc-drawer" :class="{ closed: !drawerOpen }" :aria-hidden="!drawerOpen">
            <div class="fc-drawer-in">
              <button class="fc-new" type="button" @click="newSession">
                <AppIcon name="plus" :size="13" /> 新增对话
              </button>
              <div class="fc-sessions">
                <template v-for="g in engineSessionGroups" :key="g.label">
                  <div class="fc-group-label">{{ g.label }}</div>
                  <div
                    v-for="s in g.items"
                    :key="s.id"
                    class="fc-session"
                    :class="{ active: s.id === engineActiveId }"
                    role="button"
                    tabindex="0"
                    @click="switchSession(s.id)"
                    @keydown.enter.prevent="switchSession(s.id)"
                  >
                    <AppIcon name="chat" :size="13" />
                    <span class="ellipsis">{{ s.title }}</span>
                    <button v-if="s.id !== engineActiveId" class="fc-s-del" type="button" :aria-label="'删除对话 ' + s.title" @click.stop="removeSession(s.id)">
                      <AppIcon name="x" :size="11" />
                    </button>
                  </div>
                </template>
                <div v-if="!engineSessionGroups.length" class="text-caption">没有对话</div>
              </div>
            </div>
          </aside>

          <!-- 消息区 -->
          <div ref="listRef" class="fc-list">
            <div v-if="!engineActiveMessages.length" class="fc-empty">
              <AppIcon name="spark" :size="22" />
              <p>{{ engineHasNotes ? '针对课堂内容，想问点什么？' : '有问题，尽管问' }}</p>
              <div class="fc-sugs">
                <button v-for="q in engineShownSuggestions" :key="q" class="fc-sug" type="button" @click="suggestionClick(q)">
                  <AppIcon name="chat" :size="12" /> {{ q }}
                </button>
              </div>
              <button class="fc-resample" type="button" @click="engine.resampleSuggestions()">
                <AppIcon name="refresh" :size="11" /> 换一批
              </button>
            </div>
            <div v-for="m in engineActiveMessages" :key="m.id" class="fc-msg" :class="m.role">
              <div v-if="m.attachments?.length" class="fc-atts">
                <span v-for="a in m.attachments" :key="a.id" class="fc-att">{{ a.name }}</span>
              </div>
              <div class="fc-bubble" v-html="renderMsg(m)"></div>
              <div v-if="m.trace?.length" class="fc-trace">
                <div v-for="(line, j) in traceLines(m)" :key="j">{{ line }}</div>
              </div>
              <div v-if="m.file" class="fc-file">
                <AppIcon name="file" :size="13" />
                <span class="ellipsis">{{ m.file.name }}</span>
                <button type="button" :disabled="fileDownloading[m.file.id]" @click="downloadFile(m)">
                  <AppIcon name="download" :size="11" /> {{ fileDownloading[m.file.id] ? '下载中' : '下载' }}
                </button>
              </div>
            </div>
            <div v-if="streaming && !streamingMsg?.content" class="fc-status">
              <span class="fc-dot"></span> {{ viewStage }}…
            </div>
          </div>
        </div>

        <!-- 语音聆听状态条 -->
        <div v-if="listening" class="fc-listen">
          <span class="fc-listen-dot"></span> 正在聆听，请说话…
        </div>

        <!-- 引用条 -->
        <div v-if="engine.quoteMsg.value" class="fc-quote">
          引用「{{ (engine.quoteMsg.value?.content || '').slice(0, 24) }}…」
          <button type="button" @click="engine.quoteMsg.value = null"><AppIcon name="x" :size="11" /></button>
        </div>

        <!-- Composer：附件 / 语音 / 输入 / 停止 -->
        <div class="fc-composer">
          <div class="fc-tools">
            <button class="fc-tool" type="button" title="附件（图片 / 文档）" @click="pickAttach">
              <AppIcon name="paperclip" :size="15" />
            </button>
            <button class="fc-tool" :class="{ listening }" type="button" :title="listening ? '停止语音' : '语音输入'" @click="toggleVoice">
              <AppIcon name="mic" :size="15" />
            </button>
            <span v-if="engine.attachTip.value" class="fc-attach-tip">{{ engine.attachTip.value }}</span>
            <span v-if="voiceTip" class="fc-attach-tip">{{ voiceTip }}</span>
          </div>
          <div class="fc-input-row">
            <textarea
              v-model="input"
              class="fc-text"
              rows="1"
              placeholder="输入问题，Enter 发送"
              :disabled="streaming"
              @keydown.enter.exact.prevent="send"
            ></textarea>
            <button v-if="streaming" class="fc-send stop" type="button" aria-label="停止" @click="stop">
              <AppIcon name="square" :size="13" />
            </button>
            <button v-else class="fc-send" type="button" aria-label="发送" :disabled="!input.trim() && !attachments.length" @click="send">
              <AppIcon name="send" :size="15" />
            </button>
          </div>
          <input ref="attachInput" type="file" multiple :accept="attachAccept" style="display: none" @change="onAttachChange" />
        </div>
      </div>
    </Transition>

    <!-- 面板打开时隐藏悬浮球：关闭入口统一到面板右上角，不再出现外部重复 X -->
    <Transition name="fc-ballfade">
      <button
        v-if="!open"
        ref="ballRef"
        class="fc-ball"
        :class="{ snapped: !!snap, animating: snapping, expanded }"
        :style="ballStyle"
        type="button"
        aria-label="打开快问"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerCancel"
        @mouseenter="hovered = true"
        @mouseleave="hovered = false"
        @focus="hovered = true"
        @blur="hovered = false"
      >
        <AppIcon name="fc-logo" :size="24" />
        <span class="fc-ball-label">快问</span>
      </button>
    </Transition>
  </div>
</template>

<style scoped>
/* 组件级主题变量层：亮色默认，夜间在下方覆盖；全部颜色/尺寸/动画走变量 */
.float-chat {
  --fc-ball-size: 56px;
  --fc-ball-radius: 18px;
  --fc-expand-w: 104px;
  --fc-head-h: 50px;
  --fc-drawer-w: 200px;
  --fc-line: var(--line, #e5e7eb);
  --fc-drawer-bg: var(--bg-soft, #f7f7f5);
  --fc-session-hover: color-mix(in srgb, var(--ink, #1f2937) 7%, transparent);
  --fc-session-active: color-mix(in srgb, var(--accent) 13%, transparent);
  --fc-ball-shadow: 0 10px 28px color-mix(in srgb, var(--accent) 30%, transparent), 0 2px 8px rgba(9, 20, 48, 0.18);
  --fc-ease: cubic-bezier(0.4, 0, 0.2, 1);
}
.float-chat { position: fixed; inset: 0; z-index: 90; pointer-events: none; }

/* ===== 悬浮球：56px 圆角方形品牌入口，悬停展开「快问」胶囊 ===== */
.fc-ball {
  position: fixed; width: var(--fc-ball-size); height: var(--fc-ball-size);
  border-radius: var(--fc-ball-radius); border: none; cursor: grab;
  color: var(--on-primary); background: var(--accent);
  box-shadow: var(--fc-ball-shadow);
  display: flex; align-items: center; gap: 7px; justify-content: flex-start;
  padding-left: 15px; box-sizing: border-box;
  transition: width 0.22s var(--fc-ease), transform 0.22s var(--fc-ease), box-shadow 0.15s ease;
  touch-action: none; pointer-events: auto; user-select: none; overflow: hidden;
}
.fc-ball:active { cursor: grabbing; }
.fc-ball.snapped { opacity: 0.92; }
.fc-ball.animating { transition: left 0.45s cubic-bezier(0.34, 1.35, 0.5, 1), top 0.45s cubic-bezier(0.34, 1.35, 0.5, 1), width 0.22s var(--fc-ease), transform 0.22s var(--fc-ease), opacity 0.3s ease; }
.fc-ball:hover { box-shadow: 0 14px 32px color-mix(in srgb, var(--accent) 42%, transparent), 0 3px 10px rgba(9, 20, 48, 0.2); transform: translateY(-2px); }
.fc-ball.expanded { width: var(--fc-expand-w); }
/* 展开位移由 ballStyle 内联 transform 控制（优先级高于 hover 的 translateY） */
.fc-ball-label {
  white-space: nowrap; font-size: 13.5px; font-weight: 700; color: #fff;
  opacity: 0; max-width: 0; overflow: hidden;
  transition: opacity 0.16s ease 0.05s, max-width 0.22s var(--fc-ease);
}
.fc-ball.expanded .fc-ball-label { opacity: 1; max-width: 44px; }
.fc-ballfade-enter-active, .fc-ballfade-leave-active { transition: opacity 0.15s ease, transform 0.15s ease; }
.fc-ballfade-enter-from, .fc-ballfade-leave-to { opacity: 0; transform: scale(0.85); }

/* ===== 面板 ===== */
.fc-panel { position: fixed; width: 420px; background: var(--surface); border-radius: 16px; border: 1px solid var(--fc-line); box-shadow: 0 18px 48px rgba(0, 0, 0, 0.28); display: flex; flex-direction: column; overflow: hidden; pointer-events: auto; }
.fc-head { display: flex; align-items: center; gap: 8px; padding: 0 12px; min-height: var(--fc-head-h); background: var(--accent); color: var(--on-primary); }
.fc-title { font-size: 13.5px; font-weight: 700; color: #fff; letter-spacing: 0.02em; }
.fc-sub { flex: 1; font-size: 11px; opacity: 0.85; text-align: right; }
.fc-icon-btn { background: rgba(255, 255, 255, 0.18); border: none; color: #fff; width: 26px; height: 26px; border-radius: 8px; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: background 0.15s ease; }
.fc-icon-btn:hover { background: rgba(255, 255, 255, 0.32); }
.fc-body { flex: 1; display: flex; min-height: 0; }

/* ===== 历史侧栏：宽度动画展开/收起，内容区随之扩展 ===== */
.fc-drawer {
  width: var(--fc-drawer-w); flex-shrink: 0;
  border-right: 1px solid var(--fc-line); background: var(--fc-drawer-bg);
  overflow: hidden; opacity: 1;
  transition: width 0.22s var(--fc-ease), opacity 0.22s var(--fc-ease), border-color 0.22s var(--fc-ease);
}
.fc-drawer.closed { width: 0; opacity: 0; border-right-color: transparent; }
.fc-drawer-in { width: var(--fc-drawer-w); height: 100%; box-sizing: border-box; display: flex; flex-direction: column; padding: 10px; }
.fc-new { display: flex; align-items: center; justify-content: center; gap: 5px; border: none; background: var(--accent); color: var(--on-primary); border-radius: 9px; padding: 8px 8px; font-size: 12px; font-weight: 700; cursor: pointer; margin-bottom: 8px; transition: opacity 0.15s ease; }
.fc-new:hover { opacity: 0.9; }
.fc-sessions { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 3px; }
.fc-group-label { font-size: 10px; color: var(--ink-2, #9ca3af); text-transform: uppercase; margin: 6px 4px 2px; }
.fc-session { display: flex; align-items: center; gap: 6px; padding: 7px 8px; border-radius: 8px; font-size: 12px; color: var(--ink, #1f2937); cursor: pointer; transition: background 0.15s ease; }
.fc-session:hover { background: var(--fc-session-hover); }
.fc-session.active { background: var(--fc-session-active); font-weight: 700; }
.fc-session span { flex: 1; min-width: 0; }
.fc-s-del { border: none; background: transparent; color: var(--ink-2, #9ca3af); cursor: pointer; padding: 2px; border-radius: 5px; opacity: 0; transition: opacity 0.15s ease, color 0.15s ease, background 0.15s ease; }
.fc-session:hover .fc-s-del, .fc-s-del:focus-visible { opacity: 1; }
.fc-s-del:hover { color: var(--danger, #dc2626); background: rgba(255, 107, 107, 0.12); }
.fc-list { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; background: var(--bg-soft, #f7f7f5); }
.fc-empty { margin: auto; text-align: center; color: var(--ink-2, #6b7280); font-size: 13px; display: flex; flex-direction: column; align-items: center; gap: 10px; }
.fc-sugs { display: flex; flex-direction: column; gap: 6px; width: 100%; }
.fc-sug { border: 1px solid var(--line, #d1d5db); background: var(--surface); border-radius: 10px; padding: 8px 10px; font-size: 12px; color: var(--ink, #1f2937); cursor: pointer; text-align: left; }
.fc-sug:hover { border-color: var(--ink-2, #6b7280); }
.fc-msg { display: flex; flex-direction: column; align-items: flex-end; }
.fc-msg.assistant { align-items: flex-start; }
.fc-atts { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 4px; }
.fc-att { font-size: 11px; background: var(--surface); border: 1px solid var(--line, #d1d5db); border-radius: 7px; padding: 2px 7px; color: var(--ink-2, #4b5563); }
.fc-bubble { max-width: 92%; padding: 9px 13px; border-radius: 14px; font-size: 13px; line-height: 1.6; white-space: pre-wrap; word-break: break-word; }
.fc-msg.user .fc-bubble { background: var(--accent); color: var(--on-primary); border-bottom-right-radius: 4px; }
.fc-msg.assistant .fc-bubble { background: var(--surface); border: 1px solid var(--line, #e5e7eb); border-bottom-left-radius: 4px; }
.fc-trace { margin-top: 6px; padding: 7px 10px; background: var(--surface); border: 1px dashed var(--line, #d1d5db); border-radius: 10px; font-size: 11px; color: var(--ink-2, #6b7280); display: flex; flex-direction: column; gap: 3px; max-width: 92%; }
.fc-status { display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--ink-2, #6b7280); padding: 6px 0; }
.fc-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ink-2, #6b7280); animation: fc-pulse 1.4s ease-in-out infinite; }
@keyframes fc-pulse { 0%, 100% { opacity: 0.35; } 50% { opacity: 1; } }
.fc-file { display: flex; align-items: center; gap: 8px; border: 1px solid var(--line, #d1d5db); background: var(--surface); border-radius: 10px; padding: 7px 10px; font-size: 12px; color: var(--ink, #1f2937); max-width: 92%; }
.fc-file span { flex: 1; min-width: 0; }
.fc-file button { display: inline-flex; align-items: center; gap: 4px; border: 1px solid var(--ink, #1f2937); background: #1f2937; color: #fff; border-radius: 8px; padding: 5px 10px; font-size: 11px; cursor: pointer; }
.fc-file button:disabled { opacity: 0.6; }
.fc-listen { display: flex; align-items: center; gap: 8px; margin: 0 10px 6px; padding: 8px 12px; background: var(--brand-soft, #f2f0ff); border-radius: 10px; font-size: 12px; color: var(--brand, var(--accent)); font-weight: 600; }
.fc-listen-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--accent); animation: fc-pulse 1.2s ease-in-out infinite; }
.fc-quote { display: flex; align-items: center; gap: 8px; margin: 0 10px 6px; padding: 7px 10px; background: var(--surface); border-left: 3px solid var(--ink-2, #6b7280); border-radius: 8px; font-size: 12px; color: var(--ink-2, #4b5563); }
.fc-quote button { margin-left: auto; border: none; background: transparent; cursor: pointer; color: var(--ink-2, #6b7280); display: flex; }
.fc-composer { border-top: 1px solid var(--line, #e5e7eb); background: var(--surface); padding: 8px 10px 10px; }
.fc-tools { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; min-height: 18px; }
.fc-tool { border: none; background: transparent; color: var(--ink-2, #4b5563); width: 28px; height: 28px; border-radius: 8px; cursor: pointer; display: flex; align-items: center; justify-content: center; }
.fc-tool:hover, .fc-tool.listening { background: var(--brand-soft, #f2f0ff); color: var(--brand, var(--accent)); }
.fc-tool.listening { color: var(--accent); }
.fc-tool.listening { animation: fc-pulse 1.4s ease-in-out infinite; }
.fc-attach-tip { font-size: 11px; color: var(--ink-2, #6b7280); }
.fc-input-row { display: flex; gap: 8px; }
.fc-text { flex: 1; resize: none; border: 1px solid var(--line, #d1d5db); border-radius: 12px; padding: 9px 12px; font-size: 13px; font-family: inherit; line-height: 1.5; outline: none; background: transparent; color: var(--ink, #1f2937); transition: border-color 0.15s ease, box-shadow 0.15s ease; }
.fc-text:focus { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 14%, transparent); }
.fc-text:disabled { opacity: 0.55; }
.fc-send { width: 38px; height: 38px; border-radius: 12px; border: none; background: var(--accent); color: var(--on-primary); cursor: pointer; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.fc-send:disabled { opacity: 0.4; cursor: not-allowed; }
.fc-send.stop { background: var(--danger, #dc2626); }
.fc-panel-enter-active, .fc-panel-leave-active { transition: opacity 0.18s ease, transform 0.18s ease; }
.fc-panel-enter-from, .fc-panel-leave-to { opacity: 0; transform: translateY(10px) scale(0.98); }

/* ===== 夜间主题适配：阴影减弱无白晕，层次用边框与背景明度区分 ===== */
[data-theme='dark'] .fc-ball { --fc-ball-shadow: 0 10px 26px rgba(0, 0, 0, 0.5), 0 2px 8px rgba(0, 0, 0, 0.4); }
[data-theme='dark'] .fc-ball:hover { box-shadow: 0 12px 30px rgba(0, 0, 0, 0.55); }
[data-theme='dark'] .fc-panel { border-color: rgba(255, 255, 255, 0.08); box-shadow: 0 18px 44px rgba(0, 0, 0, 0.55); }
</style>

<style scoped>
.fc-resample { border: 1px solid var(--line, #d1d5db); background: var(--surface); color: var(--ink-2, #4b5563); border-radius: 9px; padding: 5px 10px; font-size: 11px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; }
.fc-resample:hover { color: var(--ink, #1f2937); border-color: var(--ink-2, #6b7280); }
</style>

