<script setup lang="ts">
/**
 * 智能问答：基于课堂纪要知识库的多轮问答（核心前台）
 * 对话引擎已抽至 store/qaChat（模块级单例）：本页面与悬浮球快问共享同一份
 * 会话 / 消息 / 流式任务状态——任意一端的操作与生成状态对另一端实时可见。
 * 本文件仅保留：页面私有 UI（侧栏开合 / 附件菜单 / 语音识别实例 / 滚动容器）与模板装配。
 */
import { ref, reactive, nextTick, computed, watch, onMounted, onBeforeUnmount, onDeactivated, onActivated } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import AppIcon from '@/components/AppIcon.vue'
import SparkMark from '@/components/SparkMark.vue'
import { classNotes, ensureNotesLoaded } from '@/store/study'
import { currentUser, isGuest, membershipModalOpen } from '@/store/auth'
import * as engine from '@/store/qaChat'
import type { AiStage } from '@/store/qaChat'
import { downloadGeneratedFile, qaApi } from '@/api'
import { BASE, getToken } from '@/api/http'
import SafetyModal, { type SafetyNotice } from '@/components/SafetyModal.vue'
import { demoReply, type ChatMessage, type ChatAttachment, type Citation } from '@/mock/data'
import { UPLOAD_ACCEPT, UPLOAD_KIND_META, UPLOAD_MAX_MB, detectUploadKind, formatFileSize, type UploadKind } from '@/utils/uploadFormats'

const route = useRoute()
const router = useRouter()

defineOptions({ name: 'QAPage' })

// ---------- 共享引擎委托（模板绑定别名：与抽取前同名，模板零改动） ----------
const qaSessions = engine.qaSessions
const sessionSearch = engine.sessionSearch
const activeSessionId = engine.activeSessionId
const editId = engine.editId
const editTitle = engine.editTitle
const deleteTarget = engine.deleteTarget
const sessionGroups = engine.sessionGroups
const activeMessages = engine.activeMessages
const activeSession = engine.activeSession
const activeNote = engine.activeNote
const messageStore = engine.messagesFor
const messagesFor = engine.messagesFor
const askTasks = engine.askTasks
const activeTask = engine.activeTask
const isTyping = engine.isTyping
const isStreaming = engine.isStreaming
const viewStage = computed(() => (engine.viewStage.value as AiStage) ?? null)
const viewStreamingId = engine.viewStreamingId
const viewRefineRound = engine.viewRefineRound
const doneNotes = engine.doneNotes
const totalChunks = engine.totalChunks
const hasNotes = engine.hasNotes
const shownSuggestions = engine.shownSuggestions
const suggestions = engine.suggestions
const safetyNotice = engine.safetyNotice
const healthTip = engine.healthTip
const quoteMsg = engine.quoteMsg
const rollbackTarget = engine.rollbackTarget
const rollbackBusy = engine.rollbackBusy
const rollbackError = engine.rollbackError
const attachments = engine.attachments
const attachTip = engine.attachTip
const createSession = engine.createSession
const switchSession = engine.switchSession
const togglePin = engine.togglePin
const startRename = engine.startRename
const commitRename = engine.commitRename
const cancelRename = engine.cancelRename
const confirmDelete = engine.confirmDelete
const loadHistory = engine.loadHistory
const ensureNoteSession = engine.ensureNoteSession
const removeAttachment = engine.removeAttachment
const handleAttachFiles = engine.handleAttachFiles
const flashAttachTip = engine.flashAttachTip
const copyMessage = engine.copyMessage
const quoteFor = engine.quoteFor
const askRollback = engine.askRollback
const confirmRollback = engine.confirmRollback
const regenerate = engine.regenerate
const stopActiveTask = engine.stopActiveTask
const renderAnswer = engine.renderAnswer
const STAGE_ICON = engine.STAGE_ICON
const MAX_ATTACH = engine.MAX_ATTACH
const downloadMsgFile = (msg: ChatMessage) => {
  if (!msg.file) return
  void engine.downloadMsgFile(msg.file.id, msg.file.name)
}
const segLevel = (score: number) => Math.min(10, Math.max(1, Math.round(score * 10)))
const citeIcon = (c: Citation) => (c.kind === 'audio' ? 'headphones' : c.kind === 'external' ? 'globe' : c.kind === 'kb' || c.kind === 'doc' ? 'file' : 'image')
const citeMarkText = (c: Citation) => (c.kind === 'audio' ? `录音 ${c.mark}` : c.kind === 'external' ? '外部来源' : c.mark)
function stageText(stage: AiStage) {
  return engine.stageText(stage, engine.viewRefineRound.value)
}

// ---------- 页面私有 UI：侧栏开合 ----------
const SIDEBAR_KEY = 'zy_qa_sidebar_open'
const sessionsOpen = ref(localStorage.getItem(SIDEBAR_KEY) !== '0')
watch(sessionsOpen, (v) => localStorage.setItem(SIDEBAR_KEY, v ? '1' : '0'))

// ---------- 侧栏删除确认 ----------
function confirmRemove(s: typeof qaSessions.value[number]) {
  engine.confirmDelete()
  void s
}
function askDelete(s: typeof qaSessions.value[number]) {
  deleteTarget.value = s
}

// ---------- 提问记录导航（千问式右缘悬浮） ----------
const messagesEl = ref<HTMLDivElement>()
function scrollToBottom(instant = false) {
  nextTick(() => {
    const el = messagesEl.value
    el?.scrollTo({ top: el.scrollHeight, behavior: instant ? 'auto' : 'smooth' })
  })
}
// 引擎内容变化 → 本页面消息区跟随滚动（悬浮球同样监听 tick 滚动自己的列表）
watch(engine.scrollTick, () => scrollToBottom())

const showToBottom = ref(false)
function onMessagesScroll() {
  const el = messagesEl.value
  if (!el) return
  showToBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight > 240
}
function toBottom() {
  const el = messagesEl.value
  el?.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
}

const flashId = ref('')
let flashTimer: number | null = null
const outline = computed(() =>
  activeMessages.value.filter((m) => m.role === 'user').map((m) => ({ id: m.id, text: m.content })),
)

function jumpTo(id: string) {
  flashId.value = id
  nextTick(() => {
    messagesEl.value
      ?.querySelector(`[data-mid="${id}"]`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  })
  if (flashTimer) window.clearTimeout(flashTimer)
  flashTimer = window.setTimeout(() => { flashId.value = '' }, 1400)
}

// ---------- 附件菜单（页面私有 DOM 交互；附件数据在 store） ----------
const attachMenuOpen = ref(false)
const attachMenuRoot = ref<HTMLElement>()
const attachInput = ref<HTMLInputElement>()
const attachAccept = ref('')
const attachDragover = ref(false)
let dragDepth = 0

function toggleAttachMenu() {
  attachMenuOpen.value = !attachMenuOpen.value
}
function closeAttachMenu() {
  attachMenuOpen.value = false
}
function pickAttach(kind: 'image' | 'doc') {
  if (attachments.value.length >= engine.MAX_ATTACH) {
    flashAttachTip(`最多同时上传 ${engine.MAX_ATTACH} 个文件，请先移除部分附件`)
    closeAttachMenu()
    return
  }
  attachAccept.value = UPLOAD_ACCEPT[kind]
  closeAttachMenu()
  nextTick(() => attachInput.value?.click())
}
function onAttachChange(e: Event) {
  handleAttachFiles((e.target as HTMLInputElement).files)
  ;(e.target as HTMLInputElement).value = ''
}
function onDocClick(e: MouseEvent) {
  if (attachMenuOpen.value && attachMenuRoot.value && !attachMenuRoot.value.contains(e.target as Node)) {
    attachMenuOpen.value = false
  }
}
function onDocKey(e: KeyboardEvent) {
  if (e.key === 'Escape') closeAttachMenu()
}
function onComposerDragEnter(e: DragEvent) {
  if (!e.dataTransfer?.types.includes('Files')) return
  dragDepth++
  attachDragover.value = true
}
function onComposerDragOver(e: DragEvent) {
  if (!e.dataTransfer?.types.includes('Files')) return
  e.preventDefault()
  e.dataTransfer.dropEffect = 'copy'
}
function onComposerDragLeave() {
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) attachDragover.value = false
}
function onComposerDrop(e: DragEvent) {
  dragDepth = 0
  attachDragover.value = false
  handleAttachFiles(e.dataTransfer?.files)
}
function onComposerPaste(e: ClipboardEvent) {
  const files = e.clipboardData?.files
  if (files && files.length) {
    e.preventDefault()
    handleAttachFiles(files)
  }
}

// ---------- 语音输入（页面私有实例；悬浮球有自己的实例） ----------
const composerInput = ref<HTMLTextAreaElement | null>(null)
const listening = ref(false)
const voiceTip = ref('')
let voiceTipTimer: number | null = null
const SpeechRecognitionCtor =
  (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
let recognition: any = null

function showVoiceTip(text: string) {
  voiceTip.value = text
  if (voiceTipTimer) window.clearTimeout(voiceTipTimer)
  voiceTipTimer = window.setTimeout(() => { voiceTip.value = '' }, 2600)
}

function toggleVoice() {
  if (!SpeechRecognitionCtor) {
    showVoiceTip('当前浏览器不支持语音识别，部署 HTTPS 证书后即可使用')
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

// ---------- 发送（组装本表面 composer 状态后委托引擎） ----------
const input = ref('')
/** 生成中且输入框为空 → 显示停止按钮；一旦开始输入（或挂上附件）就切回发送按钮，
 * 此时发送会先中断当前任务再执行新提问；清空输入则按钮又变回停止 */
const busyIdle = computed(() => (isTyping.value || isStreaming.value) && !input.value.trim() && !attachments.value.length)
function send() {
  const text = input.value.trim()
  if (!text && !attachments.value.length) return
  engine.reportDwell()
  // 生成中发送：先中断当前任务（流式中的回答原地标记「已停止生成」），再立即执行新提问
  if (isTyping.value || isStreaming.value) stopActiveTask()
  if (!activeSessionId.value) createSession()
  if (!activeSessionId.value) createSession()
  const full = engine.withQuote(text)
  const imgFiles = attachments.value.filter((a) => a.kind === 'image').map((a) => a.file).filter((f): f is File => !!f)
  const docFiles = attachments.value.filter((a) => a.kind !== 'image').map((a) => a.file).filter((f): f is File => !!f)
  const echo = attachments.value.map((a) => ({ id: a.id, name: a.name, kind: a.kind, size: a.size, preview: a.preview })) as ChatAttachment[]
  attachments.value = []
  input.value = ''
  scrollToBottom()
  engine.askQuestion(activeSessionId.value || '', activeSession.value?.noteId ?? null, full, echo, imgFiles, docFiles)
}

function suggestionClick(q: string) {
  input.value = q
  send()
}

function withQuoteLocal(text: string) {
  return engine.withQuote(text)
}
void withQuoteLocal

// 停止当前生成
function stopGenerating() {
  stopActiveTask()
}

// 引用消息：composer 上方引用条聚焦
function focusComposer() {
  nextTick(() => composerInput.value?.focus())
}
watch(quoteMsg, (q) => {
  if (q) focusComposer()
})

// 健康提示（composer 内联 toast；数据来自引擎）
let healthTipTimer: number | null = null
watch(healthTip, (v) => {
  if (healthTipTimer) window.clearTimeout(healthTipTimer)
  if (v) healthTipTimer = window.setTimeout(() => { engine.healthTip.value = '' }, 3200)
})

// 文件下载（页面内卡片）
const fileDownloading = reactive<Record<string, boolean>>({})
function clearQuote() {
  quoteMsg.value = null
}
async function downloadMsgFileLocal(msg: ChatMessage) {
  if (!msg.file || fileDownloading[msg.id]) return
  fileDownloading[msg.id] = true
  try {
    await downloadGeneratedFile(msg.file.id, msg.file.name)
    ElMessage.success('已开始下载')
  } catch (err) {
    ElMessage.error((err as Error).message || '下载失败，请稍后再试')
  } finally {
    fileDownloading[msg.id] = false
  }
}
const isFileDownloading = (id: string) => !!fileDownloading[id]

// 引用面板开合（页面私有 UI 状态）
const openCitations = reactive<Record<string, boolean>>({})
function toggleCitation(id: string) {
  openCitations[id] = !openCitations[id]
}
const openTraces = reactive<Record<string, boolean | undefined>>({})
function toggleTrace(id: string) {
  openTraces[id] = openTraces[id] === false ? undefined : false
}

// 消息操作回滚弹窗 UI（数据在引擎）
function cancelRollback() {
  engine.rollbackTarget.value = null
}

// ---------- 初始化（引擎单例初始化只跑一次） ----------
onMounted(async () => {
  engine.injectRouter(route, router)
  document.addEventListener('click', onDocClick)
  document.addEventListener('keydown', onDocKey)
  window.addEventListener('pagehide', engine.reportDwellKeepalive)
  await engine.initEngine()
  const q = route.query.note
  const id = typeof q === 'string' ? q : ''
  if (id) void engine.openNoteSession(id)
  void scrollToBottom(true)
})

onActivated(async () => {
  const q = route.query.note
  const id = typeof q === 'string' ? q : ''
  if (!id || !/^\d+$/.test(id)) return
  await engine.openNoteSession(id)
})

onBeforeUnmount(() => {
  document.removeEventListener('click', onDocClick)
  document.removeEventListener('keydown', onDocKey)
  window.removeEventListener('pagehide', engine.reportDwellKeepalive)
})

onDeactivated(() => {
  engine.reportDwell()
})

// 演示回答（游客态模板仍引用）
const demo = demoReply
void demo
</script>

<template>
  <div class="chat-shell">
    <!-- 左侧对话列表 -->
    <aside class="sessions" :class="{ collapsed: !sessionsOpen }">
      <button class="btn btn-primary btn-block" @click="createSession">
        <AppIcon name="plus" :size="16" /> 新增对话
      </button>
      <div class="search-box">
        <AppIcon name="search" :size="15" />
        <input v-model="sessionSearch" placeholder="搜索对话" class="search-input" />
      </div>

      <div class="session-scroll">
        <template v-for="g in sessionGroups" :key="g.label">
          <div class="text-uppercase group-label">{{ g.label }}</div>
          <div
            v-for="s in g.items"
            :key="s.id"
            class="session-item"
            :class="{ active: s.id === activeSessionId, pinned: s.pinned }"
            role="button"
            tabindex="0"
            @click="switchSession(s.id)"
            @keydown.enter.prevent="switchSession(s.id)"
          >
            <AppIcon name="chat" :size="14" />
            <input
              v-if="editId === s.id"
              v-model="editTitle"
              class="rename-input"
              aria-label="重命名对话"
              @click.stop
              @keydown.enter.prevent="commitRename"
              @keydown.esc="cancelRename"
              @blur="commitRename"
            />
            <span v-else class="ellipsis">{{ s.title }}</span>
            <span v-if="editId !== s.id" class="item-actions">
              <button
                class="item-act"
                :class="{ on: s.pinned }"
                :title="s.pinned ? '取消置顶' : '置顶'"
                :aria-label="s.pinned ? '取消置顶' : '置顶'"
                @click.stop="togglePin(s)"
              ><AppIcon name="pin" :size="13" /></button>
              <button class="item-act" title="重命名" aria-label="重命名" @click.stop="startRename(s)">
                <AppIcon name="edit" :size="13" />
              </button>
              <button class="item-act danger" title="删除" aria-label="删除" @click.stop="deleteTarget = s">
                <AppIcon name="trash" :size="13" />
              </button>
            </span>
          </div>
        </template>
        <div v-if="sessionGroups.length === 0" class="session-empty">没有匹配的对话</div>
      </div>

      <div class="kb-notice">
        <AppIcon name="database" :size="15" />
        <span>已接入 {{ doneNotes.length }} 个课堂 · {{ totalChunks }} 个知识片段</span>
      </div>
    </aside>

    <!-- 折叠标志 -->
    <button
      class="rail-toggle"
      :title="sessionsOpen ? '收起对话列表' : '展开对话列表'"
      :aria-label="sessionsOpen ? '收起对话列表' : '展开对话列表'"
      @click="sessionsOpen = !sessionsOpen"
    >
      <AppIcon :name="sessionsOpen ? 'chevron-left' : 'chevron-right'" :size="14" />
    </button>

    <!-- 右侧聊天窗口 -->
    <section class="chat-main">
      <div class="chat-head">
        <span class="head-title ellipsis">{{ activeSession?.title || '' }}</span>
      </div>

      <!-- 消息区 -->
      <div class="messages-wrap">
        <div ref="messagesEl" class="messages" @scroll.passive="onMessagesScroll">
          <!-- 空状态 -->
          <div v-if="!activeMessages.length" class="welcome fade-in">
            <!-- 欢迎标：logo 同款四角星（白紫渐变流动 + 边缘水晶扫光） -->
            <div class="welcome-logo"><SparkMark :size="36" /></div>
            <h2 class="h2">{{ hasNotes ? '针对课堂内容，想问点什么？' : '有问题，尽管问' }}</h2>
            <p class="text-md muted">{{ hasNotes ? '回答基于课堂纪要、转写稿与板书生成，每句话都能溯源到录音时间点或图片。' : '还没上传课堂资料也没关系：回答结合全网资料生成，并标注来源与依据。' }}</p>
            <div class="sug-head">
              <span class="sug-head-label">试试这样问</span>
              <button class="sug-refresh" type="button" title="换一批推荐" @click="engine.resampleSuggestions()">
                <AppIcon name="refresh" :size="12" /> 换一批
              </button>
            </div>
            <div class="sug-grid">
              <button v-for="q in shownSuggestions" :key="q" class="sug-card" @click="suggestionClick(q)">
                <AppIcon name="chat" :size="15" />
                {{ q }}
              </button>
            </div>
            <router-link to="/guide" class="welcome-guide">
              <AppIcon name="star" :size="13" />   第一次使用？查看使用说明 →
            </router-link>
          </div>

          <!-- 消息列表 -->
          <template v-for="msg in activeMessages" :key="msg.id">
            <div
              v-if="msg.role === 'user'"
              class="row-user fade-in"
              :class="{ flash: flashId === msg.id }"
              :data-mid="msg.id"
            >
              <div class="user-col">
                <div class="bubble-user">
                  <div v-if="msg.attachments?.length" class="ba-list">
                    <span v-for="a in msg.attachments" :key="a.id" class="ba-chip">
                      <img v-if="a.preview" :src="a.preview" class="ba-thumb" alt="附件预览" />
                      <AppIcon v-else :name="UPLOAD_KIND_META[a.kind].icon" :size="11" />
                      <span class="ellipsis">{{ a.name }}</span>
                    </span>
                  </div>
                  <div v-if="msg.content" class="bubble-text">{{ msg.content }}</div>
                </div>
                <!-- 用户消息操作行：与 AI 消息同款（复制 / 引用 / 回滚） -->
                <div class="msg-actions user-actions">
                  <button class="action-btn" title="复制" aria-label="复制提问" @click="copyMessage(msg)"><AppIcon name="copy" :size="14" /></button>
                  <button class="action-btn" title="引用" aria-label="引用提问" @click="quoteFor(msg)"><AppIcon name="quote" :size="14" /></button>
                  <button class="action-btn" title="回滚到此处" aria-label="回滚到此处" @click="askRollback(msg)"><AppIcon name="undo" :size="14" /></button>
                  <span class="msg-time">{{ msg.time }}</span>
                </div>
              </div>
            </div>

            <div v-else class="row-ai fade-in" :data-mid="msg.id">
              <div class="ai-body">
                <!-- 流式等待期（检索 / 外部搜索中，首字未到）：显示阶段文案，绝不渲染无字空框 -->
                <div v-if="!msg.content && viewStage" class="ai-bubble typing">
                  <span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span>
                  <Transition name="stage" mode="out-in">
                    <span :key="viewStage" class="typing-stage">
                      <AppIcon :name="STAGE_ICON[viewStage]" :size="13" />
                      {{ stageText(viewStage) }}…
                    </span>
                  </Transition>
                </div>
                <div v-else class="ai-bubble" v-html="renderAnswer(msg.content)"></div>

                <!-- 校验 / 修正进度：正文已上屏但流水线仍在跑，小字提示避免「像卡住」 -->
                <div v-if="msg.content && (viewStage === 'validating' || viewStage === 'refining') && msg.id === viewStreamingId" class="stream-chip">
                  <AppIcon :name="STAGE_ICON[viewStage]" :size="12" />
                  {{ stageText(viewStage) }}…
                </div>

                <!-- AI 思考过程：status 帧轨迹（路由 / 检索得分 / 证据审阅 / 引用校验），可解释性可视化 -->
                <div v-if="msg.trace?.length" class="cite-panel trace-panel">
                  <button class="cite-toggle" @click="toggleTrace(msg.id)">
                    <AppIcon name="spark" :size="14" />
                    AI 思考过程
                    <AppIcon name="chevron-down" :size="13" :style="{ transform: openTraces[msg.id] === false ? 'rotate(-180deg)' : '' }" />
                  </button>
                  <div v-if="openTraces[msg.id] !== false" class="trace-list">
                    <div v-for="(line, i) in msg.trace" :key="i" class="trace-line">
                      <span class="trace-no">{{ i + 1 }}</span>{{ line }}
                    </div>
                  </div>
                </div>

                <!-- 问答内 AI 生成文件：千问/豆包式下载卡片 -->
                <div v-if="msg.file" class="file-card">
                  <AppIcon name="file" :size="16" />
                  <span class="file-name ellipsis">{{ msg.file.name }}</span>
                  <button class="file-dl" type="button" :disabled="fileDownloading[msg.id]" @click="downloadMsgFile(msg)">
                    <AppIcon name="download" :size="13" />
                    {{ fileDownloading[msg.id] ? '下载中…' : '下载' }}
                  </button>
                </div>

                <!-- 引用溯源：录音时间戳 / 图片来源 -->
                <div v-if="msg.citations?.length" class="cite-panel">
                  <button class="cite-toggle" @click="toggleCitation(msg.id)">
                    <AppIcon name="link" :size="14" />
                    引用来源 {{ msg.citations.length }}
                    <AppIcon name="chevron-down" :size="13" :style="{ transform: openCitations[msg.id] ? 'rotate(180deg)' : '' }" />
                  </button>
                  <div v-if="openCitations[msg.id]" class="cite-grid">
                    <div v-for="c in msg.citations" :key="c.no" class="cite-card">
                      <div class="cite-head">
                        <span class="cite-no">[{{ c.no }}]</span>
                        <span class="cite-kind" :class="c.kind">
                          <AppIcon :name="citeIcon(c)" :size="12" />
                          {{ citeMarkText(c) }}
                        </span>
                      </div>
                      <div class="cite-meta">
                        <span class="tag tag-gray ellipsis">{{ c.kind === 'external' ? c.mark : c.note }}</span>
                      </div>
                      <p class="cite-snippet">{{ c.snippet }}</p>
                      <a v-if="c.kind === 'external' && c.url" class="cite-link" :href="c.url" target="_blank" rel="noopener" :title="c.url">
                        <AppIcon name="link" :size="12" />
                        <span class="ellipsis">{{ c.url }}</span>
                      </a>
                      <div v-else class="cite-score">
                        <span>相关度</span>
                        <span class="score-segs" role="img" :aria-label="`相关度 ${(c.score * 100).toFixed(0)}%`">
                          <i v-for="n in 10" :key="n" :class="{ on: n <= segLevel(c.score) }"></i>
                        </span>
                        <b>{{ (c.score * 100).toFixed(0) }}%</b>
                      </div>
                    </div>
                  </div>
                </div>

                <!-- 追问建议：RAG 依据本条回答生成的下一步可问问题，点击即发送 -->
                <div v-if="msg.followups?.length" class="msg-followups">
                  <button v-for="q in msg.followups" :key="q" class="fu-chip" @click="suggestionClick(q)">
                    <AppIcon name="chat" :size="12" />
                    <span class="ellipsis">{{ q }}</span>
                  </button>
                </div>

                <div class="msg-actions">
                  <button class="action-btn" title="复制" aria-label="复制回答" @click="copyMessage(msg)"><AppIcon name="copy" :size="14" /></button>
                  <button class="action-btn" title="引用" aria-label="引用回答" @click="quoteFor(msg)"><AppIcon name="quote" :size="14" /></button>
                  <button class="action-btn" title="重新生成" aria-label="重新生成" @click="regenerate(msg)"><AppIcon name="refresh" :size="14" /></button>
                  <span class="msg-time">{{ msg.time }}</span>
                </div>
              </div>
            </div>
          </template>

          <!-- AI 处理状态 -->
          <div v-if="isTyping && viewStage" class="row-ai fade-in">
            <div class="ai-bubble typing">
              <span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span>
              <Transition name="stage" mode="out-in">
                <span :key="viewStage" class="typing-stage">
                  <AppIcon :name="STAGE_ICON[viewStage]" :size="13" />
                  {{ stageText(viewStage) }}…
                </span>
              </Transition>
            </div>
          </div>
        </div>

        <!-- 提问记录导航：千问式，悬停展开，点击定位（位于滚动条左侧，不遮挡） -->
        <div v-if="outline.length" class="msg-nav">
          <button class="nav-handle" type="button" title="提问记录导航" aria-label="提问记录导航">
            <AppIcon name="menu" :size="14" />
          </button>
          <div class="nav-list">
            <button
              v-for="o in outline"
              :key="o.id"
              class="nav-item"
              :title="o.text"
              @click="jumpTo(o.id)"
            >{{ o.text }}</button>
          </div>
        </div>

        <!-- 回到底部 -->
        <Transition name="fade-up">
          <button v-if="showToBottom" class="to-bottom" type="button" title="回到最新消息" aria-label="回到最新消息" @click="toBottom">
            <AppIcon name="chevron-down" :size="17" />
          </button>
        </Transition>
      </div>

      <!-- 输入区 -->
      <footer class="composer">
        <div
          class="composer-box"
          :class="{ dragover: attachDragover }"
          @dragenter="onComposerDragEnter"
          @dragover="onComposerDragOver"
          @dragleave="onComposerDragLeave"
          @drop.prevent="onComposerDrop"
        >
          <div v-if="attachDragover" class="drop-overlay">
            <AppIcon name="upload" :size="18" />
            <span>松开以添加附件（音频 / 图片 / 视频 / PPT / 文档，最多 {{ MAX_ATTACH }} 个）</span>
          </div>

          <!-- 左下角“+”：附件类型菜单 -->
          <div ref="attachMenuRoot" class="attach-wrap">
            <button
              type="button"
              class="attach-btn"
              :class="{ active: attachMenuOpen }"
              title="添加附件"
              aria-label="添加附件：上传音频、图片、视频、PPT 或文档"
              @click="toggleAttachMenu"
            >
              <AppIcon name="plus" :size="16" />
            </button>
            <Transition name="drop">
              <div v-if="attachMenuOpen" class="attach-menu" role="menu" aria-label="上传附件">
                <button type="button" class="attach-opt" role="menuitem" @click="pickAttach('image')">
                  <span class="ao-ico tint-mint"><AppIcon name="image" :size="14" /></span>
                  <span class="ao-text">
                    <b>上传图片</b>
                    <i>识别图片内容（板书 / 讲义截图等）</i>
                  </span>
                </button>
                <button type="button" class="attach-opt" role="menuitem" @click="pickAttach('doc')">
                  <span class="ao-ico tint-peach"><AppIcon name="file" :size="14" /></span>
                  <span class="ao-text">
                    <b>上传文档</b>
                    <i>PDF / Word / PPT / 文本，AI 直接阅读作答</i>
                  </span>
                </button>
              </div>
            </Transition>
          </div>

          <div class="composer-mid">
            <!-- 引用条：随下一次提问一并发送 -->
            <div v-if="quoteMsg" class="quote-chip">
              <AppIcon name="quote" :size="12" />
              <span class="quote-who">{{ quoteMsg.role === 'user' ? '引用我的提问' : '引用 AI 回答' }}</span>
              <span class="quote-text ellipsis">{{ quoteMsg.content }}</span>
              <button class="quote-x" aria-label="取消引用" @click="clearQuote()"><AppIcon name="x" :size="12" /></button>
            </div>
            <div v-if="attachments.length" class="attach-list">
              <div v-for="a in attachments" :key="a.id" class="attach-chip">
                <img v-if="a.preview" :src="a.preview" class="ac-thumb" alt="图片附件预览" />
                <span v-else class="ac-badge" :class="UPLOAD_KIND_META[a.kind as UploadKind].tint"><AppIcon :name="UPLOAD_KIND_META[a.kind as UploadKind].icon" :size="12" /></span>
                <span class="ac-name ellipsis" :title="a.name">{{ a.name }}</span>
                <span class="ac-size">{{ a.size }}</span>
                <button class="ac-x" :aria-label="'移除附件 ' + a.name" @click="removeAttachment(a.id)"><AppIcon name="x" :size="12" /></button>
              </div>
            </div>
            <textarea
              ref="composerInput"
              v-model="input"
              class="composer-input"
              :placeholder="listening ? '正在聆听，请说话…' : (hasNotes ? '向课堂知识库提问…' : '有任何问题都可以问…') + '（Enter 发送 / Shift+Enter 换行）'"
              rows="1"
              @keydown.enter.exact.prevent="send"
              @paste="onComposerPaste"
            ></textarea>
          </div>

          <button
            type="button"
            class="voice-btn"
            :class="{ listening }"
            :title="listening ? '停止语音输入' : '语音输入'"
            :aria-label="listening ? '停止语音输入' : '语音输入'"
            @click="toggleVoice"
          >
            <AppIcon name="mic" :size="16" />
          </button>
          <button v-if="busyIdle" class="send-btn stop" title="停止生成" aria-label="停止生成" @click="stopGenerating">
            <AppIcon name="square" :size="14" />
          </button>
          <button v-else class="send-btn" title="发送" aria-label="发送" :disabled="!input.trim() && !attachments.length" @click="send">
            <AppIcon name="send" :size="16" />
          </button>
        </div>
        <input ref="attachInput" type="file" multiple hidden :accept="attachAccept" @change="onAttachChange" />
        <p v-if="attachTip" class="composer-tip attach-tip"><AppIcon name="alert" :size="12" /> {{ attachTip }}</p>
        <p v-else-if="voiceTip" class="composer-tip voice-tip">{{ voiceTip }}</p>
        <p v-else-if="healthTip" class="composer-tip health-tip"><AppIcon name="shield" :size="12" /> {{ healthTip }}</p>
        <p v-else class="composer-tip">{{ hasNotes ? '回答由 AI 基于课堂纪要生成，请以引用原文为准' : '回答由 AI 结合全网资料生成，并标注来源与依据' }}</p>
      </footer>
    </section>

    <!-- 回滚确认：列出将删除的消息数，避免误删 -->
    <div v-if="rollbackTarget" class="modal-mask" @click.self="!rollbackBusy && (rollbackTarget = null)">
      <div class="modal modal-sm">
        <div class="modal-title">回滚到此处</div>
        <p class="modal-sub">
          将删除这条提问及其后的 {{ rollbackTarget.count }} 条消息（含配对回答与追问），对话回到提问前的状态，原问题会填回输入框。此操作不可恢复。
        </p>
        <p v-if="rollbackError" class="rollback-err">{{ rollbackError }}</p>
        <div class="modal-actions">
          <button class="btn btn-secondary" :disabled="rollbackBusy" @click="rollbackTarget = null">取消</button>
          <button class="btn btn-danger" :disabled="rollbackBusy" @click="confirmRollback">{{ rollbackBusy ? '回滚中…' : '确认回滚' }}</button>
        </div>
      </div>
    </div>

    <!-- 删除对话确认 -->
    <div v-if="deleteTarget" class="modal-mask" @click.self="deleteTarget = null">
      <div class="modal modal-sm">
        <div class="modal-title">删除对话</div>
        <p class="modal-sub">确定删除「{{ deleteTarget.title }}」吗？该对话的聊天记录将被清除，此操作不可恢复。</p>
        <div class="modal-actions">
          <button class="btn btn-secondary" @click="deleteTarget = null">取消</button>
          <button class="btn btn-danger" @click="confirmDelete">删除</button>
        </div>
      </div>
    </div>

    <!-- 安全提醒弹窗：违规拦截 / 政治引导 / 健康禁忌 -->
    <SafetyModal :notice="safetyNotice" @close="safetyNotice = null" @upgrade="membershipModalOpen = true; safetyNotice = null" />
  </div>
</template>

<style scoped>
.chat-shell { display: flex; height: 100%; min-height: 0; overflow: hidden; }

/* ---------- 对话列表 ---------- */
.sessions {
  width: 264px; flex-shrink: 0; display: flex; flex-direction: column; gap: 12px;
  padding: 16px 12px; background: var(--surface); border-right: 1px solid var(--hairline);
  transition: margin-left 0.2s ease, opacity 0.15s ease;
}
.sessions.collapsed { margin-left: -264px; opacity: 0; pointer-events: none; }

.rail-toggle {
  width: 22px; flex-shrink: 0; border: none; cursor: pointer;
  background: var(--surface); border-right: 1px solid var(--hairline);
  color: var(--stone); display: flex; align-items: center; justify-content: center;
  transition: background 0.15s ease, color 0.15s ease;
}
.rail-toggle:hover { background: var(--tint-lavender); color: var(--primary); }
.search-box {
  display: flex; align-items: center; gap: 8px; padding: 0 10px; height: 36px;
  background: var(--canvas); border: 1px solid var(--hairline); border-radius: var(--radius-md);
  color: var(--stone);
}
.search-input { border: none; outline: none; flex: 1; font-size: 13px; background: transparent; }
/* 常显滚动条（带轨道底色），一眼可见、方便滚动 */
.session-scroll {
  flex: 1; overflow-y: auto; min-height: 0;
  scrollbar-gutter: stable; scrollbar-width: auto;
  scrollbar-color: var(--stone) var(--hairline-soft);
  padding-right: 2px;
}
.session-scroll::-webkit-scrollbar { width: 8px; }
.session-scroll::-webkit-scrollbar-track { background: var(--hairline-soft); border-radius: 4px; }
.session-scroll::-webkit-scrollbar-thumb { background: var(--stone); border-radius: 4px; }
.session-scroll::-webkit-scrollbar-thumb:hover { background: var(--steel); }
.group-label { margin: 10px 6px 6px; }
.session-item {
  display: flex; align-items: center; gap: 8px; padding: 8px 10px;
  border-radius: var(--radius-md); font-size: 13px; color: var(--slate);
  cursor: pointer; margin-bottom: 2px; transition: all 0.15s ease;
}
.session-item:hover { background: var(--tint-gray); }
.session-item.active { background: var(--canvas); color: var(--ink); font-weight: 500; box-shadow: 0 1px 2px rgba(15,15,15,0.06); }
.session-item .ellipsis { flex: 1; min-width: 0; }
.session-item.pinned:not(.active) { background: var(--tint-lavender); color: var(--brand-purple-800); }
.session-empty { font-size: 12.5px; color: var(--muted); text-align: center; padding: 20px 0; }

/* 会话悬浮操作：置顶 / 重命名 / 删除 */
.item-actions {
  display: flex; gap: 2px; flex-shrink: 0;
  opacity: 0; transition: opacity 0.15s ease;
}
.session-item:hover .item-actions,
.session-item:focus-within .item-actions { opacity: 1; }
.item-act {
  border: none; background: transparent; color: var(--stone);
  padding: 3px; border-radius: var(--radius-sm); display: flex; cursor: pointer;
  transition: all 0.15s ease;
}
.item-act:hover { background: var(--surface); color: var(--ink); }
.item-act.on { color: var(--primary); }
.item-act.on:hover { background: var(--tint-lavender); }
.item-act.danger:hover { color: #d92d20; background: var(--tint-rose); }

/* 行内重命名输入框 */
.rename-input {
  flex: 1; min-width: 0; border: 1px solid var(--primary); border-radius: var(--radius-sm);
  background: var(--canvas); font-family: inherit; font-size: 13px; color: var(--ink);
  padding: 3px 7px; outline: none; box-shadow: 0 0 0 2px var(--tint-lavender);
}

.kb-notice {
  display: flex; align-items: center; gap: 7px; padding: 9px 10px;
  background: var(--tint-lavender); color: var(--brand-purple-800);
  border-radius: var(--radius-md); font-size: 12px; font-weight: 500;
}

/* ---------- 聊天主区 ---------- */
.chat-main {
  flex: 1; min-width: 0; display: flex; flex-direction: column; background: var(--canvas);
  overflow: hidden; /* 悬浮球贴边时裁掉滑出的一半，呈现「隐藏一半」效果 */
}
.chat-head {
  display: flex; align-items: center; gap: 10px; padding: 12px 24px;
  border-bottom: 1px solid var(--hairline-soft); background: var(--canvas);
}
.head-title { font-size: 14px; font-weight: 700; max-width: 50%; }

.messages-wrap { flex: 1; min-height: 0; display: flex; position: relative; }
/* 消息区滚动条：常显（8px 带轨道），右内边距相应收窄保持视觉对称；
   悬浮球的活动范围已避开这 8px 槽位，不会遮挡滚动条 */
.messages {
  flex: 1; min-width: 0; overflow-y: auto; overflow-x: hidden;
  padding: 26px 16px 26px 24px;
  scrollbar-gutter: stable; scrollbar-width: auto;
  scrollbar-color: var(--stone) var(--hairline-soft);
}
.messages::-webkit-scrollbar { width: 8px; }
.messages::-webkit-scrollbar-track { background: var(--hairline-soft); border-radius: 4px; }
.messages::-webkit-scrollbar-thumb { background: var(--stone); border-radius: 4px; }
.messages::-webkit-scrollbar-thumb:hover { background: var(--steel); }
.welcome { max-width: 560px; margin: 8vh auto 0; text-align: center; }
.welcome-logo {
  width: 60px; height: 60px; border-radius: 18px; margin: 0 auto 18px;
  background: var(--brand-navy); color: var(--brand-yellow);
  display: flex; align-items: center; justify-content: center;
}
.sug-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 26px; }
.sug-card {
  display: flex; align-items: center; gap: 8px; text-align: left;
  padding: 13px 15px; border: 1px solid var(--hairline); border-radius: var(--radius-lg);
  background: var(--canvas); font-size: 13px; color: var(--charcoal); transition: all 0.15s ease;
}
.sug-card:hover { border-color: var(--primary); background: var(--tint-lavender); color: var(--brand-purple-800); }
.sug-card svg { color: var(--stone); flex-shrink: 0; }
/* 回答下方追问建议 chips */
.msg-followups { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.fu-chip {
  display: inline-flex; align-items: center; gap: 6px;
  max-width: 100%; padding: 7px 12px; border: 1px solid var(--hairline);
  border-radius: 999px; background: var(--canvas);
  font-size: 13px; color: var(--charcoal); cursor: pointer; transition: all 0.15s ease;
}
.fu-chip:hover { border-color: var(--primary); background: var(--tint-lavender); color: var(--brand-purple-800); }
.fu-chip svg { color: var(--stone); flex-shrink: 0; }
.welcome-guide {
  display: inline-flex; align-items: center; gap: 5px;
  margin-top: 18px; font-size: 13px; font-weight: 500; color: var(--link-blue);
}
.welcome-guide:hover { text-decoration: underline; }

.row-user { display: flex; justify-content: flex-end; margin-bottom: 22px; }
.bubble-user {
  max-width: 100%; background: var(--primary); color: var(--on-primary);
  padding: 12px 16px; border-radius: 14px 14px 4px 14px; line-height: 1.6; white-space: pre-wrap;
  overflow-wrap: anywhere; /* 用户粘贴长链接同样不撑破气泡 */
}

.row-ai { margin-bottom: 26px; }
.ai-body { min-width: 0; }
.ai-bubble {
  display: inline-block; max-width: 100%;
  background: var(--surface-soft); border: 1px solid var(--hairline-soft);
  border-radius: 14px; padding: 14px 18px;
  line-height: 1.7; white-space: pre-wrap; color: var(--charcoal); font-size: 14.5px;
  /* 长链接等不可断字符串在气泡内强制换行，避免溢出气泡边框 */
  overflow-wrap: anywhere;
}
/* 来源说明分区（v-html 内容需 :deep）：小字弱化 + 分隔线，与正文区分主次 */
:deep(.src-note) {
  margin-top: 10px; padding-top: 8px; border-top: 1px dashed var(--hairline);
  font-size: 12.5px; line-height: 1.8; color: var(--steel);
}
:deep(.src-note-title) { font-weight: 600; color: var(--slate); margin-bottom: 2px; }
:deep(.cite-mark) {
  color: var(--primary); font-weight: 600; cursor: pointer; font-size: 11px;
  background: var(--tint-lavender); border-radius: 4px; padding: 0 3px; margin: 0 1px;
}
.typing { display: flex; align-items: center; gap: 5px; }
.typing-stage {
  display: inline-flex; align-items: center; gap: 5px;
  font-size: 13px; color: var(--primary); font-weight: 600; margin-left: 6px;
}
.typing-stage svg { animation: stage-icon-pulse 1.4s ease-in-out infinite; }
@keyframes stage-icon-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
.stage-enter-active, .stage-leave-active { transition: opacity 0.18s ease, transform 0.18s ease; }
.stage-enter-from { opacity: 0; transform: translateY(4px); }
.stage-leave-to { opacity: 0; transform: translateY(-4px); }

/* 校验进度小字：正文下方弱化展示（仅 agent 链路校验期间出现） */
.stream-chip {
  display: inline-flex; align-items: center; gap: 5px;
  margin-top: 6px; font-size: 12px; font-weight: 500; color: var(--steel);
}
.stream-chip svg { animation: stage-icon-pulse 1.4s ease-in-out infinite; }

/* ---------- 引用溯源 ---------- */
.cite-panel { margin-top: 10px; }
.trace-panel { margin-top: 8px; }
.trace-list { display: flex; flex-direction: column; gap: 5px; padding: 10px 12px; background: var(--bg-soft, #f8fafc); border-radius: 10px; margin-top: 8px; }
.trace-line { font-size: 12px; color: var(--ink-2, #4b5563); line-height: 1.5; display: flex; gap: 8px; align-items: baseline; }
.trace-no { flex-shrink: 0; width: 18px; height: 18px; border-radius: 50%; background: var(--brand-soft, #ede9fe); color: var(--brand, var(--accent)); font-size: 11px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; }
.cite-toggle {
  display: inline-flex; align-items: center; gap: 6px;
  font-size: 12.5px; font-weight: 600; color: var(--slate);
  background: var(--canvas); border: 1px solid var(--hairline);
  border-radius: var(--radius-full); padding: 5px 12px;
}
.cite-toggle:hover { border-color: var(--primary); color: var(--primary); }
.cite-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 10px; margin-top: 10px; }
.cite-card {
  background: var(--canvas); border: 1px solid var(--hairline);
  border-radius: var(--radius-md); padding: 12px 14px; font-size: 12.5px;
  display: flex; flex-direction: column; /* 等高卡片：片段伸展、底部对齐 */
}
.cite-head { display: flex; align-items: center; gap: 6px; margin-bottom: 7px; }
.cite-no { color: var(--primary); font-weight: 700; flex-shrink: 0; }
.cite-kind {
  display: inline-flex; align-items: center; gap: 4px;
  font-size: 11.5px; font-weight: 700; border-radius: var(--radius-full); padding: 2.5px 9px;
}
.cite-kind.audio { background: var(--tint-sky); color: var(--link-blue); }
.cite-kind.image { background: var(--tint-mint); color: var(--brand-green); }
.cite-kind.kb { background: var(--tint-peach); color: var(--brand-orange); }
.cite-kind.doc { background: var(--tint-yellow); color: var(--brand-orange); }
.cite-kind.external { background: var(--tint-lavender); color: var(--brand-purple-800); }
.cite-link {
  display: inline-flex; align-items: center; gap: 4px; max-width: 100%; margin-top: auto;
  font-size: 11.5px; font-weight: 600; color: var(--link-blue); text-decoration: none;
  overflow-wrap: anywhere;
}
.cite-link .ellipsis { flex: 1; min-width: 0; }
.cite-link:hover { text-decoration: underline; }
.content-link { color: var(--primary); word-break: break-all; }
.content-link:hover { text-decoration: underline; }
.cite-meta { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.cite-snippet {
  color: var(--slate); line-height: 1.6; margin-bottom: 9px; overflow-wrap: anywhere;
  flex: 1; overflow: hidden; /* 超出 5 行截断，卡片高度整齐 */
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 5;
}
.cite-score { display: flex; align-items: center; gap: 8px; font-size: 11px; color: var(--steel); margin-top: auto; }
.score-segs { display: inline-flex; gap: 2px; flex: 1; }
.score-segs i { flex: 1; height: 6px; border-radius: 1.5px; background: var(--hairline); }
.score-segs i.on { background: var(--primary); }

/* ---------- 反馈操作条 ---------- */
.msg-actions { display: flex; align-items: center; gap: 4px; margin-top: 8px; }
.action-btn {
  border: none; background: transparent; color: var(--stone);
  padding: 6px; border-radius: var(--radius-sm); display: flex; transition: all 0.15s ease;
}
.action-btn:hover { background: var(--surface); color: var(--ink); }
.action-btn.on { color: var(--primary); background: var(--tint-lavender); }
.msg-time { font-size: 11px; color: var(--muted); margin-left: 6px; }
/* 用户消息操作行：右对齐挂在气泡下（宽度上限移到列容器上） */
.user-col { display: flex; flex-direction: column; align-items: flex-end; max-width: 72%; }
.user-actions { justify-content: flex-end; }

/* 引用条：composer 内待发送的引用消息 */
.quote-chip {
  display: flex; align-items: center; gap: 6px;
  max-width: 100%; margin-bottom: 6px; padding: 5px 10px;
  background: var(--tint-lavender); border-radius: 8px;
  font-size: 12px; color: var(--slate);
}
.quote-chip > svg { flex-shrink: 0; color: var(--primary); }
.quote-who { flex-shrink: 0; font-weight: 600; color: var(--primary); }
.quote-text { flex: 1; min-width: 0; }
.quote-x { flex-shrink: 0; display: flex; cursor: pointer; color: var(--steel); background: none; border: none; padding: 2px; }
.quote-x:hover { color: var(--ink); }

/* 回滚报错（复制成功/失败提示走全局 ElMessage） */
.rollback-err { font-size: 13px; color: #d92d20; margin-bottom: 10px; }

/* ---------- 输入区 ---------- */
.composer { padding: 14px 24px 16px; border-top: 1px solid var(--hairline); background: var(--canvas); }

@property --beam {
  syntax: '<angle>';
  initial-value: 0deg;
  inherits: false;
}
.composer-box {
  position: relative;
  background: color-mix(in srgb, var(--bg-card) 90%, transparent);
  backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
  border-radius: 14px;
  display: flex; align-items: flex-end; gap: 8px;
  border: 1px solid var(--hairline-strong); border-radius: 16px;
  padding: 10px 12px; background: var(--canvas);
  max-width: 880px; margin: 0 auto;
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
}
.composer-box::before {
  content: ''; position: absolute; inset: -1px; border-radius: inherit;
  padding: 1.6px;
  background: conic-gradient(
    from var(--beam),
    color-mix(in srgb, var(--accent) 0%, transparent) 0deg,
    color-mix(in srgb, var(--accent) 0%, transparent) 210deg,
    color-mix(in srgb, var(--color-purple) 75%, transparent) 300deg,
    var(--accent) 335deg,
    color-mix(in srgb, var(--accent) 0%, transparent) 360deg
  );
  -webkit-mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
  -webkit-mask-composite: xor;
  mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
  mask-composite: exclude;
  opacity: 0; transition: opacity 0.35s ease;
  pointer-events: none;
}
.composer-box:focus-within { border-color: color-mix(in srgb, var(--accent) 40%, transparent); box-shadow: 0 0 0 3px var(--tint-lavender); }
.composer-box:focus-within::before { opacity: 1; animation: beam-spin 2.8s linear infinite; }
@keyframes beam-spin { to { --beam: 360deg; } }
.composer-input {
  flex: 1; border: none; outline: none; resize: none; font-family: inherit;
  font-size: 14.5px; line-height: 1.6; max-height: 160px; min-height: 66px;
  background: transparent; color: var(--ink); padding: 4px 2px;
}
.voice-btn {
  border: none; background: transparent; color: var(--steel); padding: 7px;
  border-radius: var(--radius-sm); display: flex; position: relative;
  transition: background 0.15s ease, color 0.15s ease;
}
.voice-btn:hover { background: var(--surface); color: var(--primary); }
.voice-btn.listening { color: #d92d20; }
.voice-btn.listening::after {
  content: ''; position: absolute; inset: 3px; border-radius: 50%;
  border: 2px solid rgba(217, 45, 32, 0.45);
  animation: voice-pulse 1.2s ease-out infinite;
}
@keyframes voice-pulse {
  from { transform: scale(0.75); opacity: 1; }
  to { transform: scale(1.45); opacity: 0; }
}
.send-btn {
  width: 38px; height: 38px; border-radius: var(--radius-md); border: none;
  background: var(--primary); color: var(--on-primary); display: flex; align-items: center; justify-content: center;
  transition: background 0.15s ease; flex-shrink: 0;
}
.send-btn:hover:not(:disabled) { background: var(--primary-pressed); }
.send-btn:disabled { background: var(--hairline); color: var(--muted); cursor: not-allowed; }
/* 停止态：danger 红调跟随主题（原 ink-deep 深底在夜间隐入背景，只剩一个黑方块） */
.send-btn.stop {
  background: var(--danger-soft); color: var(--danger);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--danger) 38%, transparent);
}
.send-btn.stop:hover { background: color-mix(in srgb, var(--danger) 20%, transparent); }
.composer-tip { text-align: center; font-size: 11.5px; color: var(--muted); margin-top: 8px; }
.voice-tip { color: var(--link-blue); font-weight: 500; }
.attach-tip { color: var(--error); font-weight: 500; display: flex; align-items: center; justify-content: center; gap: 4px; }

/* ---------- 附件：左下角“+”菜单 / 附件条 / 拖拽高亮 ---------- */
.attach-wrap { position: relative; flex-shrink: 0; }
.attach-btn {
  width: 38px; height: 38px; border: none; cursor: pointer;
  border-radius: var(--radius-md); background: transparent; color: var(--steel);
  display: flex; align-items: center; justify-content: center;
  transition: background 0.15s ease, color 0.15s ease;
}
.attach-btn:hover, .attach-btn.active { background: var(--tint-lavender); color: var(--primary); }
.attach-menu {
  position: absolute; bottom: calc(100% + 10px); left: 0; z-index: 40;
  width: 256px; padding: 5px;
  background: var(--canvas); border: 1px solid var(--hairline);
  border-radius: var(--radius-lg); box-shadow: var(--shadow-modal);
}
.attach-opt {
  display: flex; align-items: center; gap: 9px; width: 100%; text-align: left;
  font-family: inherit; border: none; background: transparent; cursor: pointer;
  padding: 8px 9px; border-radius: var(--radius-md); transition: background 0.12s ease;
}
.attach-opt:hover, .attach-opt:focus-visible { background: var(--surface-soft); outline: none; }
.ao-ico {
  width: 30px; height: 30px; border-radius: var(--radius-sm); flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
}
.ao-text { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.ao-text b { font-size: 13px; font-weight: 600; color: var(--ink); }
.ao-text i { font-style: normal; font-size: 11.5px; color: var(--stone); }
.drop-enter-active, .drop-leave-active { transition: opacity 0.15s ease, transform 0.15s ease; }
.drop-enter-from, .drop-leave-to { opacity: 0; transform: translateY(-5px); }

.composer-mid { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.attach-list { display: flex; flex-wrap: wrap; gap: 6px; }
.attach-chip {
  display: flex; align-items: center; gap: 6px; max-width: 210px;
  padding: 4px 6px; background: var(--surface-soft); border: 1px solid var(--hairline);
  border-radius: var(--radius-sm); font-size: 12px;
}
.ac-thumb { width: 24px; height: 24px; object-fit: cover; border-radius: 4px; flex-shrink: 0; }
.ac-badge {
  width: 24px; height: 24px; border-radius: 4px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
}
.ac-name { font-weight: 500; color: var(--ink); }
.ac-size { color: var(--muted); font-size: 11px; flex-shrink: 0; }
.ac-x {
  border: none; background: transparent; color: var(--stone); padding: 2px;
  border-radius: var(--radius-sm); display: flex; cursor: pointer; flex-shrink: 0;
  transition: all 0.12s ease;
}
.ac-x:hover { color: var(--error); background: rgba(255, 107, 107, 0.12); }

/* 拖拽文件悬停：输入框高亮 + 覆盖提示 */
.composer-box.dragover { border-color: var(--primary); box-shadow: 0 0 0 3px var(--tint-lavender); }
.drop-overlay {
  position: absolute; inset: 0; z-index: 5; border-radius: inherit;
  display: flex; align-items: center; justify-content: center; gap: 8px;
  background: var(--tint-lavender);
  font-size: 13px; font-weight: 600; color: var(--brand-purple-800);
  pointer-events: none;
}

/* 消息气泡里的附件 */
.ba-list { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 4px; }
.ba-chip {
  display: inline-flex; align-items: center; gap: 5px; max-width: 190px;
  background: rgba(255, 255, 255, 0.16); border-radius: var(--radius-sm);
  padding: 3px 8px; font-size: 12px;
}
.ba-chip .ellipsis { min-width: 0; }
.ba-thumb { width: 22px; height: 22px; object-fit: cover; border-radius: 4px; flex-shrink: 0; }

/* ---------- 回到底部 ---------- */
.to-bottom {
  position: absolute; right: 24px; bottom: 18px; z-index: 5;
  width: 38px; height: 38px; border-radius: 50%;
  background: var(--canvas); border: 1px solid var(--hairline);
  box-shadow: 0 4px 14px rgba(10, 21, 48, 0.14);
  color: var(--slate); display: flex; align-items: center; justify-content: center;
  transition: all 0.15s ease;
}
.to-bottom:hover { color: var(--primary); border-color: var(--primary); box-shadow: 0 4px 16px color-mix(in srgb, var(--accent) 20%, transparent); }
.fade-up-enter-active, .fade-up-leave-active { transition: opacity 0.2s ease, transform 0.2s ease; }
.fade-up-enter-from, .fade-up-leave-to { opacity: 0; transform: translateY(8px); }

/* ---------- 提问记录导航（千问式：悬停展开 / 点击定位） ---------- */
/* 固定在消息区右缘 right:16px：常显滚动条占 8px，导航与它之间留 8px 间隙，互不遮挡 */
.msg-nav {
  position: absolute; right: 16px; top: 50%; transform: translateY(-50%);
  z-index: 7; width: 40px; height: 40px;
  display: flex; flex-direction: column; overflow: hidden;
  background: var(--canvas); border: 1px solid var(--hairline);
  border-radius: 999px; box-shadow: 0 6px 20px rgba(10, 21, 48, 0.12);
  transition: width 0.22s ease, height 0.22s ease, border-radius 0.22s ease, border-color 0.22s ease, box-shadow 0.22s ease;
  user-select: none;
}
.msg-nav:hover,
.msg-nav:focus-within {
  /* 展开态固定高度（不随条目增减），内容超出时在 .nav-list 内部出竖直滚动条 */
  width: 268px; height: min(440px, 72vh); border-radius: var(--radius-lg);
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  box-shadow: 0 8px 26px color-mix(in srgb, var(--accent) 16%, transparent);
}
.nav-handle {
  width: 40px; height: 40px; flex-shrink: 0;
  border: none; background: transparent; color: var(--stone);
  display: flex; align-items: center; justify-content: center;
  cursor: pointer;
}
.msg-nav:hover .nav-handle, .msg-nav:focus-within .nav-handle { color: var(--primary); }
.nav-list {
  display: none; width: 268px; flex: 1; min-height: 0;
  overflow-y: auto; padding: 2px 6px 8px;
  scrollbar-width: thin; scrollbar-color: var(--hairline-strong) transparent;
}
.msg-nav:hover .nav-list, .msg-nav:focus-within .nav-list { display: block; }
.nav-item {
  display: block; width: 100%; text-align: left; font-family: inherit;
  font-size: 12.5px; line-height: 1.5; color: var(--slate);
  padding: 7px 10px; border-radius: var(--radius-md); border: none; background: transparent;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  transition: all 0.15s ease;
}
.nav-item:hover { background: var(--tint-lavender); color: var(--brand-purple-800); }

/* 导航定位高亮 */
.row-user, .row-ai { scroll-margin-top: 14px; }
@keyframes msg-flash {
  0% { box-shadow: 0 0 0 4px color-mix(in srgb, var(--accent) 35%, transparent); }
  100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--accent) 0%, transparent); }
}
.row-user.flash .bubble-user { animation: msg-flash 1.3s ease-out; }

/* ---------- 删除对话确认弹窗（危险按钮用全局 .btn-danger） ---------- */
.modal-sm { max-width: 420px; }
.modal-sub { color: var(--slate); line-height: 1.7; }

@media (max-width: 900px) {
  .sessions, .rail-toggle { display: none; }
  .sug-grid { grid-template-columns: 1fr; }
  .msg-nav { display: none; }
  .head-title { max-width: 60%; }
}
</style>

<style scoped>
.file-card { margin-top: 10px; display: flex; align-items: center; gap: 10px; border: 1px solid var(--line, #e5e7eb); background: var(--brand-soft, #f2f0ff); border-radius: 12px; padding: 10px 14px; max-width: 520px; color: var(--brand, var(--accent)); }
.file-name { flex: 1; font-size: 13px; font-weight: 600; color: var(--ink, #1f2937); min-width: 0; }
.file-dl { flex-shrink: 0; display: inline-flex; align-items: center; gap: 5px; border: none; background: var(--brand, var(--accent)); color: var(--on-primary); border-radius: 9px; padding: 7px 13px; font-size: 12px; font-weight: 600; cursor: pointer; }
.file-dl:disabled { opacity: 0.6; cursor: wait; }
</style>

<style scoped>
.sug-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 22px; margin-bottom: 10px; }
.sug-head-label { font-size: 13px; font-weight: 700; color: var(--ink-2, #374151); }
.sug-refresh { display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--line, #e5e7eb); background: var(--surface); color: var(--ink-2, #4b5563); border-radius: 9px; padding: 5px 12px; font-size: 12px; cursor: pointer; transition: all 0.15s ease; }
.sug-refresh:hover { color: var(--brand, var(--accent)); border-color: var(--brand, var(--accent)); }
.sug-refresh:hover { color: var(--brand, var(--accent)); border-color: var(--brand, var(--accent)); }
</style>
