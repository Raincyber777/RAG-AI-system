/**
 * 智能问答共享引擎（模块级单例 store）：
 * 智能问答页面与悬浮球快问共用同一份会话/消息/流式任务状态——
 * 任一表面的操作（发问 / 停止 / 切换会话 / 生成中状态）对另一个表面实时可见。
 *
 * 表面（QAPage / FloatingChat）各自持有：composer 输入、待发附件、引用条、语音识别实例、
 * 消息区滚动容器——这些是表面私有 UI 态；其余全部在本 store。
 */
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { classNotes, ensureNotesLoaded } from '@/store/study'
import { currentUser, isGuest } from '@/store/auth'
import {
  downloadGeneratedFile,
  qaApi,
  streamAsk,
  type ApiQaRecord,
} from '@/api'
import { BASE, getToken } from '@/api/http'
import type { ChatAttachment, ChatMessage, Citation } from '@/mock/data'
import { demoReply } from '@/mock/data'
import { detectUploadKind, formatFileSize, UPLOAD_MAX_MB } from '@/utils/uploadFormats'

export interface QaSession {
  id: string
  title: string
  pinned?: boolean
  pinnedAt?: number
  noteId?: string
}


interface AskBuf {
  text: string
  error: string | null
  blocked: string | null
  record: ApiQaRecord | null
}

export interface AskTask {
  sid: string
  phase: 'typing' | 'streaming'
  buf: AskBuf
  promise: Promise<ApiQaRecord | null> | null
  abort: AbortController
  msg: ChatMessage | null
  stage: string | null
  stageTimers: number[]
  streamLaunch: number | null
  stageCycle: number | null
  backendStage: boolean
  refineRound: number
  reveal: number
  lastMoveAt: number
  timer: number | null
}

const NGROK_SKIP = { 'ngrok-skip-browser-warning': '1' }

function now() {
  const d = new Date()
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

// ---------- 会话状态 ----------
export const qaSessions = ref<QaSession[]>([])
export const sessionSearch = ref('')
export const activeSessionId = ref('')
export const editId = ref<string | null>(null)
export const editTitle = ref('')
export const deleteTarget = ref<QaSession | null>(null)
export function confirmDelete() {
  if (deleteTarget.value) removeSession(deleteTarget.value)
  deleteTarget.value = null
}

const messageStore = reactive<Record<string, ChatMessage[]>>({})
const loadedSessions = new Set<string>()
export const askTasks = reactive(new Map<string, AskTask>())

export const activeTask = computed<AskTask | null>(() => askTasks.get(activeSessionId.value) ?? null)
export const isTyping = computed(() => activeTask.value?.phase === 'typing')
export const isStreaming = computed(() => activeTask.value?.phase === 'streaming')
export const viewStage = computed(() => activeTask.value?.stage ?? null)
export const viewStreamingId = computed(() => activeTask.value?.msg?.id ?? '')
export const viewRefineRound = computed(() => activeTask.value?.refineRound ?? 0)

export type AiStage = 'searching' | 'thinking' | 'composing' | 'validating' | 'refining'
export const STAGE_TEXT: Record<AiStage, string> = {
  searching: '正在检索课堂知识库',
  thinking: '正在思考',
  composing: '正在组织回答',
  validating: '正在校验引用来源',
  refining: '正在修正回答',
}
export const STAGE_ICON: Record<AiStage, string> = {
  searching: 'database',
  thinking: 'spark',
  composing: 'edit',
  validating: 'shield',
  refining: 'refresh',
}
export function stageText(stage: AiStage, refineRound: number) {
  return stage === 'refining' && refineRound > 1
    ? `${STAGE_TEXT[stage]}（第 ${refineRound} 轮）`
    : STAGE_TEXT[stage]
}
export interface SafetyNoticeState { kind: 'blocked' | 'political' | 'health_block' | 'quota'; text: string }
export const safetyNotice = ref<SafetyNoticeState | null>(null)
export const healthTip = ref('')
export const personalized = ref<string[] | null>(null)
export const scrollTick = ref(0)

// 只读调试钩子（跨表面同步排障用；生产可保留，体积可忽略）
if (typeof window !== 'undefined') {
  (window as any).__qaChat = {
    get sessions() { return qaSessions.value.map((s) => ({ id: s.id, title: s.title.slice(0, 24), noteId: s.noteId, pinned: !!s.pinned })) },
    get active() { return activeSessionId.value },
    get tasks() { return Array.from(askTasks.keys()) },
    get msgCounts() { return Object.fromEntries(Object.entries(messageStore).map(([k, v]) => [k, v.length])) },
  }
}

// ---------- 待发附件（双表面共享；图片/文档，≤8 个） ----------
export const MAX_ATTACH = 8
export const attachments = ref<ChatAttachment[]>([])
export const attachTip = ref('')
let attachTipTimer: number | null = null

export function flashAttachTip(msg: string) {
  attachTip.value = msg
  if (attachTipTimer) window.clearTimeout(attachTipTimer)
  attachTipTimer = window.setTimeout(() => { attachTip.value = '' }, 2600)
}

export function handleAttachFiles(list: FileList | File[] | null | undefined) {
  if (!list) return
  let accepted = 0
  let dupCount = 0
  let badFormat = ''
  let tooBig = ''
  let blocked = ''
  for (const f of Array.from(list)) {
    if (attachments.value.length >= MAX_ATTACH) {
      flashAttachTip(`最多同时上传 ${MAX_ATTACH} 个文件，超出部分未添加`)
      break
    }
    const kind = detectUploadKind(f.name)
    if (!kind) {
      badFormat = badFormat ? `${badFormat}、${f.name}` : f.name
      continue
    }
    const isZip = f.name.toLowerCase().endsWith('.zip')
    if (kind === 'audio' || kind === 'video' || isZip) {
      blocked = blocked ? `${blocked}、${f.name}` : f.name
      continue
    }
    if (f.size > UPLOAD_MAX_MB[kind] * 1024 * 1024) {
      tooBig = tooBig ? `${tooBig}、${f.name}` : f.name
      continue
    }
    if (attachments.value.some((x) => x.name === f.name && x.size === formatFileSize(f.size))) {
      dupCount++
      continue
    }
    attachments.value.push({
      id: 'a' + Date.now() + Math.random().toString(36).slice(2, 5),
      name: f.name,
      kind,
      size: formatFileSize(f.size),
      preview: kind === 'image' ? URL.createObjectURL(f) : undefined,
      file: f,
    })
    accepted++
  }
  if (blocked) flashAttachTip(`智能问答附件仅支持图片与文档（PDF / Word / PPT / 文本）：${blocked}；音视频 / 压缩包请到「课堂纪要」上传后再提问`)
  else if (badFormat) flashAttachTip(`暂不支持此格式文件：${badFormat}`)
  else if (tooBig) flashAttachTip(`文件过大：${tooBig}，请压缩后再试`)
  else if (accepted === 0 && attachments.value.length < MAX_ATTACH) {
    flashAttachTip(dupCount > 0 ? '所选文件已在附件中' : '暂不支持此格式文件')
  }
}

export function removeAttachment(id: string) {
  const idx = attachments.value.findIndex((a) => a.id === id)
  if (idx >= 0) {
    const item = attachments.value[idx]
    if (item?.preview) URL.revokeObjectURL(item.preview)
    attachments.value.splice(idx, 1)
  }
}

export function revokeAllAttachPreviews() {
  for (const a of attachments.value) {
    if (a.preview) URL.revokeObjectURL(a.preview)
  }
  for (const list of Object.values(messageStore)) {
    for (const m of list) {
      for (const a of m.attachments ?? []) {
        if (a.preview) URL.revokeObjectURL(a.preview)
      }
    }
  }
}

export function requestScroll() {
  scrollTick.value++
}

const uidKey = () => `${currentUser.value?.id ?? 'guest'}`

function loadFreeSessions(): QaSession[] {
  try {
    const arr = JSON.parse(localStorage.getItem(`zy_qa_sessions:${uidKey()}`) || '[]') as QaSession[]
    return Array.isArray(arr) ? arr.filter((s) => s && typeof s.id === 'string' && typeof s.title === 'string') : []
  } catch {
    return []
  }
}

function persistFreeSessions() {
  localStorage.setItem(`zy_qa_sessions:${uidKey()}`, JSON.stringify(qaSessions.value.filter((s) => !s.noteId && !isEmptyNew(s))))
}

watch(qaSessions, persistFreeSessions, { deep: true })

watch(activeSessionId, (v) => {
  localStorage.setItem(`zy_qa_active:${uidKey()}`, v || '')
})

// 纪要被删除 → 对应课内对话条目同步移除
watch(
  () => classNotes.value.map((n) => n.id).join('|'),
  () => {
    qaSessions.value = qaSessions.value.filter((s) => !s.noteId || classNotes.value.some((n) => n.id === s.noteId))
  },
)

export const doneNotes = computed(() => classNotes.value.filter((n) => n.status === 'done'))
export const totalChunks = computed(() => doneNotes.value.reduce((s, n) => s + n.chunkCount, 0))

const dayStr = (offset: number) => {
  const d = new Date(Date.now() - offset * 86400000)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const todayStr = dayStr(0)
const yestStr = dayStr(1)

function groupOf(s: QaSession): '今天' | '昨天' | '更早' {
  if (!s.noteId) return '今天'
  const note = classNotes.value.find((n) => n.id === s.noteId)
  const day = note ? note.date.slice(0, 10) : todayStr
  if (day === todayStr) return '今天'
  if (day === yestStr) return '昨天'
  return '更早'
}

function noteSessionTitle(noteId: string, fallback: string): string {
  return classNotes.value.find((n) => n.id === noteId)?.title || fallback
}

export function ensureNoteSession(noteId: string, fallbackTitle = '课内对话') {
  if (!noteId || qaSessions.value.some((s) => s.id === noteId)) return
  qaSessions.value.push({ id: noteId, title: noteSessionTitle(noteId, fallbackTitle), noteId })
}

async function syncNoteSessions() {
  if (isGuest.value) return
  try {
    for (const s of await qaApi.sessions()) {
      if (s.question_count <= 0) continue // 没真实发生过问答的空壳不入目录
      // 课内对话以纪要 id 为条目 id；自由对话（note=null）以 ref 为条目 id——
      // 后端目录即自愈源：本地目录丢失（换浏览器/清缓存/历史 bug 清空）时可从库里找回，
      // 已删除的会话在后端是软删且连带清记录，不会误恢复
      const id = s.note ? String(s.note) : s.ref
      if (qaSessions.value.some((x) => x.id === id)) continue
      qaSessions.value.push({
        id,
        title: s.note ? noteSessionTitle(id, s.title) : s.title,
        noteId: s.note ? String(s.note) : undefined,
        pinned: !!s.pinned,
        pinnedAt: s.pinned_at ? new Date(s.pinned_at).getTime() : undefined,
      })
    }
  } catch { /* 目录拉取失败不阻塞页面 */ }
}

const isEmptyNew = (s: QaSession) => s.title === '新的对话' && !(messageStore[s.id]?.length)

export const sessionGroups = computed(() => {
  const q = sessionSearch.value.trim()
  const match = (s: QaSession) => (s.noteId ? noteSessionTitle(s.noteId, s.title) : s.title).includes(q)
  const groups: { label: string; items: QaSession[] }[] = []
  const pinned = qaSessions.value
    .filter((s) => s.pinned && match(s) && !isEmptyNew(s))
    .sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0))
  if (pinned.length) groups.push({ label: '置顶', items: pinned })
  for (const g of ['今天', '昨天', '更早'] as const) {
    const items = qaSessions.value
      .filter((s) => !s.pinned && match(s) && groupOf(s) === g && !isEmptyNew(s))
      .map((s) => (s.noteId ? { ...s, title: noteSessionTitle(s.noteId, s.title) } : s))
    if (items.length) groups.push({ label: g, items })
  }
  return groups
})

export function createSession() {
  // 已有未发言的「新的对话」空会话：直接切过去，不无限新增
  const empty = qaSessions.value.find((s) => s.title === '新的对话' && !(messageStore[s.id]?.length))
  if (empty) {
    activeSessionId.value = empty.id
    messagesFor(empty.id)
    return
  }
  const s: QaSession = { id: 'qa' + Date.now(), title: '新的对话' }
  qaSessions.value.unshift(s)
  activeSessionId.value = s.id
  messagesFor(s.id)
}

export function togglePin(s: QaSession) {
  // s 可能是 sessionGroups 展开的副本（课内对话条目经 map 重建）——必须回写 qaSessions 原条目，
  // 否则课内对话的置顶只改了副本、原数组不动，表现为"点了一次没反应/刷新就丢"
  const target = qaSessions.value.find((x) => x.id === s.id)
  if (!target) return
  if (target.pinned) {
    target.pinned = false
    target.pinnedAt = undefined
  } else {
    target.pinned = true
    target.pinnedAt = Date.now()
  }
  if (target.noteId) void qaApi.updateSession(target.noteId, { pinned: target.pinned }).catch(() => {})
}

export function startRename(s: QaSession) {
  editId.value = s.id
  editTitle.value = s.title
  nextTick(() => {
    const el = document.querySelector('.rename-input') as HTMLInputElement | null
    el?.focus()
    el?.select()
  })
}

export function commitRename() {
  // 同 togglePin：编辑的可能是 sessionGroups 的副本，回写 qaSessions 原条目
  const target = qaSessions.value.find((x) => x.id === editId.value)
  const t = editTitle.value.trim()
  if (target && t) {
    target.title = t
    if (target.noteId) void qaApi.updateSession(target.noteId, { title: t }).catch(() => {})
  }
  editId.value = null
}

export function cancelRename() {
  editId.value = null
}

export function removeSession(s: QaSession) {
  const route = useRouteSafe()
  const idx = qaSessions.value.findIndex((x) => x.id === s.id)
  if (idx !== -1) qaSessions.value.splice(idx, 1)
  delete messageStore[s.id]
  loadedSessions.delete(s.id)
  const task = askTasks.get(s.id)
  if (task) stopTask(task)
  if (s.noteId) {
    // 课内对话：后端会话 ref 即纪要 id，按 ref 软删（目录同步不会再找回）
    void qaApi.deleteSession(s.noteId).catch(() => {})
    if (route?.query.note === s.noteId) void routeReplace({ query: { ...route.query, note: undefined } })
  } else {
    // 自由对话：本地会话 id 就是后端 ref——漏调后端删除的话，目录同步（自愈）会把已删会话找回来
    void qaApi.deleteSession(s.id).catch(() => {})
  }
  if (activeSessionId.value === s.id) {
    const first = qaSessions.value[0]
    if (first) {
      activeSessionId.value = first.id
      messagesFor(first.id)
    } else {
      activeSessionId.value = ''
    }
  }
}

// ---------- 纪要删除联动：纪要没了（我的纪要删除 / 覆盖重新生成 / 删课程）时，它的问答会话一并清场 ----------
// 后端已级联删除会话记录；课内对话的 session id 即纪要 id，这里同步清掉本地消息表与任务，
// 正在查看的对话回到空态，避免「左侧列表空了、右侧对话还挂着」的撕裂状态
let knownNoteIds = new Set(classNotes.value.map((n) => n.id))
watch(classNotes, (notes) => {
  const ids = new Set(notes.map((n) => n.id))
  const removed = [...knownNoteIds].filter((id) => !ids.has(id))
  knownNoteIds = ids
  if (!removed.length) return
  const route = useRouteSafe()
  let touchedActive = false
  for (const noteId of removed) {
    delete messageStore[noteId]
    loadedSessions.delete(noteId)
    const task = askTasks.get(noteId)
    if (task) stopTask(task)
    qaSessions.value = qaSessions.value.filter((s) => s.id !== noteId)
    if (route?.query.note === noteId) void routeReplace({ query: { ...route.query, note: undefined } })
    if (activeSessionId.value === noteId) touchedActive = true
  }
  if (touchedActive) {
    const first = qaSessions.value[0]
    if (first) {
      activeSessionId.value = first.id
      messagesFor(first.id)
    } else {
      activeSessionId.value = ''
    }
  }
}, { deep: true })

// 路由实例延迟注入（store 脱离组件树也可工作；App.vue 挂载后由 QAPage/FloatingChat 注入）
let _route: ReturnType<typeof useRoute> | null = null
let _router: ReturnType<typeof useRouter> | null = null
export function injectRouter(route: ReturnType<typeof useRoute>, router: ReturnType<typeof useRouter>) {
  _route = route
  _router = router
}
function useRouteSafe() {
  return _route
}
function routeReplace(loc: Parameters<ReturnType<typeof useRouter>['replace']>[0]) {
  void _router?.replace(loc)
}

// ---------- 消息（按对话隔离） ----------

export function messagesFor(id: string): ChatMessage[] {
  if (!messageStore[id]) messageStore[id] = []
  return messageStore[id]
}

export const activeMessages = computed<ChatMessage[]>(() =>
  activeSessionId.value ? (messageStore[activeSessionId.value] ?? []) : [],
)

export const activeSession = computed<QaSession | null>(() =>
  qaSessions.value.find((x) => x.id === activeSessionId.value) ?? null,
)

export const activeNote = computed(() =>
  activeSession.value?.noteId ? classNotes.value.find((n) => n.id === activeSession.value?.noteId) : undefined,
)

export async function loadHistory(id: string) {
  if (loadedSessions.has(id) || isGuest.value) return
  const s = qaSessions.value.find((x) => x.id === id)
  if (!s) return
  loadedSessions.add(id)
  try {
    const records = await (s.noteId ? qaApi.list(s.noteId) : qaApi.list(undefined, id))
    messagesFor(id).push(...records.reverse().flatMap(recordToMessages))
    requestScroll()
  } catch {
    loadedSessions.delete(id)
  }
}

export function switchSession(id: string) {
  if (id === activeSessionId.value) return
  activeSessionId.value = id
  messagesFor(id)
  void loadHistory(id)
  requestScroll()
}

function recordToMessages(r: ApiQaRecord): ChatMessage[] {
  const citations = toCitations(r.references, r.note_title)
  const time = r.created_at.slice(11, 16) || now()
  return [
    { id: 'q' + r.id, role: 'user', content: r.question, time },
    {
      id: 'a' + r.id, role: 'assistant', content: r.answer,
      citations, followups: r.followups, qaId: r.id, file: r.file, time,
    },
  ]
}

// ---------- 引用 / 渲染助手（双表面共用） ----------
export function toCitations(refs: ApiQaRecord['references'], noteTitle: string): Citation[] {
  return (Array.isArray(refs) ? refs : []).map((ref, i) => {
    const ext = ref.kind === 'external'
    const doc = ref.kind === 'doc'
    return {
      no: i + 1,
      kind: ext ? 'external' : doc ? 'doc' : ref.time ? 'audio' : 'kb',
      mark: ext ? (ref.label || '外部来源') : doc ? (ref.label || '上传文档') : ref.time || ref.label,
      note: ext ? '网络检索' : doc ? '上传文档' : (ref.label || noteTitle),
      snippet: cleanSnippet(ref.detail ?? ''),
      score: ext ? 0 : Math.max(0.6, 0.92 - i * 0.08),
      url: ref.url,
    }
  })
}

function cleanSnippet(text: string) {
  return text
    .replace(/-+>/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([，。；、！？])/g, '$1')
    .replace(/。{2,}/g, '。')
    .trim()
    .replace(/^[^A-Za-z0-9一-鿿]+/, '')
}

export function renderContent(text: string) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\[(\d+)\]/g, '<sup class="cite-mark">[$1]</sup>')
    .replace(/https?:\/\/[^\s<>"'），。；、！？（()]+/g, (u) => `<a class="content-link" href="${u}" target="_blank" rel="noopener">${u}</a>`)
}

const SOURCE_MARK = '—— 来源说明 ——'
export function renderAnswer(text: string) {
  // 模型偶尔会在答案尾部自述“未能完成全部来源校验，仅供参考”等过程性注记——
  // 校验属于答案生成前的内部环节，按产品口径不在回答中呈现
  const cleaned = text.replace(/（注：[^）]*(?:来源校验|仅供参考)[^）]*）\n?/g, '')
  const i = cleaned.indexOf(SOURCE_MARK)
  if (i < 0) return renderContent(cleaned)
  const body = renderContent(cleaned.slice(0, i).replace(/\n+$/, ''))
  const src = renderContent(cleaned.slice(i + SOURCE_MARK.length).replace(/^\n+/, ''))
  return `${body}<div class="src-note"><div class="src-note-title">来源说明</div>${src}</div>`
}

export async function downloadMsgFile(id: number, name: string) {
  await downloadGeneratedFile(id, name)
  ElMessage.success('已开始下载')
}

// ---------- 流式任务引擎 ----------
function clearTaskTimers(t: AskTask) {
  while (t.stageTimers.length) {
    const id = t.stageTimers.pop()
    if (id !== undefined) window.clearTimeout(id)
  }
  if (t.streamLaunch !== null) { window.clearTimeout(t.streamLaunch); t.streamLaunch = null }
  if (t.stageCycle !== null) { window.clearInterval(t.stageCycle); t.stageCycle = null }
  if (t.timer !== null) { window.clearInterval(t.timer); t.timer = null }
}

export function stopTask(t: AskTask) {
  clearTaskTimers(t)
  t.abort.abort()
  if (askTasks.get(t.sid) === t) askTasks.delete(t.sid)
  if (t.msg) t.msg.content = (t.msg.content || '') + (t.msg.content ? '\n\n（已停止生成）' : '已停止生成')
}

export function stopActiveTask() {
  const t = askTasks.get(activeSessionId.value)
  if (t) stopTask(t)
}

function runStages(t: AskTask) {
  t.stage = 'searching'
  t.stageTimers.push(window.setTimeout(() => { t.stage = 'thinking' }, 1100))
  t.stageTimers.push(window.setTimeout(() => { t.stage = 'composing' }, 2400))
  t.streamLaunch = window.setTimeout(() => { startStream(t) }, 3300)
}

function startStageCycle(t: AskTask) {
  stopTaskCycle(t)
  t.stageCycle = window.setInterval(() => {
    t.stage = t.stage === 'thinking' ? 'composing' : 'thinking'
  }, 3500)
}

function stopTaskCycle(t: AskTask) {
  if (t.stageCycle !== null) { window.clearInterval(t.stageCycle); t.stageCycle = null }
}

function onTaskStatus(t: AskTask, stage: string, round?: number) {
  t.backendStage = true
  while (t.stageTimers.length) {
    const id = t.stageTimers.pop()
    if (id !== undefined) window.clearTimeout(id)
  }
  stopTaskCycle(t)
  if ((round ?? 0) > t.refineRound) t.refineRound = round!
  t.stage = stage === 'validating' ? 'validating'
    : stage === 'retrieving' ? 'searching'
    : stage === 'generating' ? 'composing'
    : (round ?? 1) > 1 ? 'refining' : 'thinking'
}

function buildReply() {
  const note = activeNote.value
  if (!note) return demoReply
  const prefix = `根据「${note.title}」的课堂纪要与转写稿，回答如下：\n\n`
  return { content: prefix + demoReply.content, citations: demoReply.citations as unknown as Citation[] }
}

/** 提问入口（双表面共用）：text 为组装后的完整提问正文（含引用摘录） */
export function askQuestion(
  sid: string,
  noteId: string | null,
  text: string,
  attachments: ChatAttachment[] = [],
  images?: File[],
  docs?: File[],
) {
  // 确定性保证：提问必须落在真实会话上——没有就现场建（自由对话），并把它设为当前会话
  let useSid = sid
  if (!useSid || !qaSessions.value.some((x) => x.id === useSid)) {
    createSession()
    useSid = activeSessionId.value
  }
  if (/^\d+$/.test(useSid)) ensureNoteSession(useSid)
  // 用户消息入库 + 附件回显 + 首条提问自愈标题（原各表面 send 的职责并入引擎）
  messagesFor(useSid).push({
    id: 'u' + Date.now(),
    role: 'user',
    content: text,
    attachments: attachments.length ? (attachments.map((a) => ({ id: a.id, name: a.name, kind: a.kind, size: a.size, preview: a.preview })) as ChatAttachment[]) : undefined,
    time: now(),
  })
  const cur = qaSessions.value.find((x) => x.id === useSid)
  if (cur && cur.title === '新的对话') cur.title = text.replace(/（引用[^」]*」）/, '').slice(0, 18)
  // 最后说话的会话即当前会话：/qa 恢复时从此处继续
  activeSessionId.value = useSid
  const t = reactive({
    sid,
    phase: 'typing',
    buf: { text: '', error: null, blocked: null, record: null },
    promise: null,
    abort: new AbortController(),
    msg: null,
    stage: null,
    stageTimers: [],
    streamLaunch: null,
    stageCycle: null,
    backendStage: false,
    refineRound: 0,
    reveal: 0,
    lastMoveAt: Date.now(),
    timer: null,
  }) as AskTask
  askTasks.set(useSid, t)
  runStages(t)
  requestScroll()
  if (isGuest.value) return
  t.promise = streamAsk(noteId ?? activeSession.value?.noteId ?? null, text, t.buf, useSid || undefined,
      (stage, round) => onTaskStatus(t, stage, round), images, docs, t.abort.signal)
    .then((record) => {
      t.buf.record = record
      return record
    })
    .catch((err: unknown): ApiQaRecord | null => {
      if ((err as Error)?.name !== 'AbortError' && !t.buf.error) t.buf.error = '网络异常，请稍后再试'
      return null
    })
}

function startStream(t: AskTask) {
  t.phase = 'streaming'
  t.stage = t.stage || 'composing'
  if (!t.backendStage) startStageCycle(t)
  const msg: ChatMessage = reactive({
    id: 'a' + Date.now(),
    role: 'assistant',
    content: '',
    time: now(),
  })
  t.msg = msg
  messagesFor(t.sid).push(msg)
  requestScroll()

  const pending = t.promise
  const buf = t.buf

  if (!pending || !buf) {
    const reply = buildReply()
    msg.citations = reply.citations
    let i = 0
    t.timer = window.setInterval(() => {
      i += 2 + Math.floor(Math.random() * 3)
      msg.content = reply.content.slice(0, i)
      if (i >= reply.content.length) {
        if (t.timer !== null) { window.clearInterval(t.timer); t.timer = null }
        t.stage = null
        stopTaskCycle(t)
        if (askTasks.get(t.sid) === t) askTasks.delete(t.sid)
      }
    }, 30)
    return
  }

  let settled = false
  void pending.finally(() => {
    settled = true
  })
  t.timer = window.setInterval(() => {
    if (buf.text.length < t.reveal) {
      t.reveal = buf.text.length
      msg.content = buf.text.slice(0, t.reveal)
      t.lastMoveAt = Date.now()
    }
    if (t.reveal < buf.text.length) {
      t.reveal = Math.min(buf.text.length, t.reveal + 2 + Math.floor(Math.random() * 3))
      msg.content = buf.text.slice(0, t.reveal)
      t.lastMoveAt = Date.now()
      requestScroll()
      return
    }
    if (!settled) {
      if (Date.now() - t.lastMoveAt < 90_000) return
      buf.error = buf.error || '回答超时，请检查网络后重试'
      settled = true
    }
    try {
      clearTaskTimers(t)
      t.stage = null
      if (buf.error) {
        msg.content = `回答生成失败：${buf.error}`
      } else {
        if (buf.blocked) safetyNotice.value = { kind: buf.blocked === 'quota' ? 'quota' : 'blocked', text: buf.text }
        const r = buf.record
        if (r) {
          msg.citations = toCitations(r.references, r.note_title)
          msg.qaId = r.id
          if (r.file) msg.file = r.file
          if (r.answer) msg.content = r.answer
          if (r.followups?.length) msg.followups = r.followups
          if (r.moderation === 'political' || r.moderation === 'health_block') {
            safetyNotice.value = { kind: r.moderation, text: r.answer }
          }
        }
      }
    } finally {
      if (askTasks.get(t.sid) === t) askTasks.delete(t.sid)
      requestScroll()
    }
  }, 30)
}

export function regenerate(msg: ChatMessage) {
  const sid = activeSessionId.value
  if (askTasks.get(sid) || !sid) return
  const list = messagesFor(sid)
  const idx = list.indexOf(msg)
  const question = [...list.slice(0, idx)].reverse().find((m) => m.role === 'user')?.content ?? ''
  if (msg.qaId) void qaApi.feedback(msg.qaId, 'reask', question.slice(0, 200)).catch(() => {})
  list.splice(idx, 1)
  askQuestion(sid, activeSession.value?.noteId ?? null, question)
}

// ---------- 消息操作 ----------
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch { /* 降级 */ }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none'
    document.body.appendChild(ta)
    ta.focus()
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  } catch {
    return false
  }
}

export async function copyMessage(msg: ChatMessage) {
  const ok = await copyText(msg.content)
  // 复制反馈走全局 ElMessage（与「已开始下载 / 已回滚」同款），不再占用输入框下的提示行；
  // 共享引擎下悬浮球快问的复制也由此获得反馈
  if (ok) ElMessage.success('已复制到剪贴板')
  else ElMessage.error('复制失败，请手动选择文本复制')
  if (ok && msg.qaId) void qaApi.feedback(msg.qaId, 'copy').catch(() => {})
}

export const quoteMsg = ref<ChatMessage | null>(null)
export function quoteFor(msg: ChatMessage) {
  quoteMsg.value = msg
}

export function withQuote(text: string) {
  const q = quoteMsg.value
  quoteMsg.value = null
  if (!q) return text
  const excerpt = q.content.replace(/\s+/g, ' ').trim().slice(0, 120)
  const who = q.role === 'user' ? '我' : 'AI'
  return `（引用${who}此前的消息：「${excerpt}」）\n${text}`
}

export interface RollbackTarget {
  msg: ChatMessage
  idx: number
  count: number
  recordId?: number
}
export const rollbackTarget = ref<RollbackTarget | null>(null)
export const rollbackBusy = ref(false)
export const rollbackError = ref('')

export function askRollback(msg: ChatMessage) {
  const sid = activeSessionId.value
  if (askTasks.get(sid) || !sid) return
  const list = messagesFor(sid)
  const idx = list.indexOf(msg)
  if (idx < 0) return
  rollbackTarget.value = {
    msg, idx,
    count: list.length - idx,
    recordId: list.slice(idx + 1).find((m) => m.role === 'assistant' && m.qaId)?.qaId,
  }
  rollbackBusy.value = false
  rollbackError.value = ''
}

export async function confirmRollback() {
  const t = rollbackTarget.value
  const sid = activeSessionId.value
  if (!t || rollbackBusy.value || !sid) return
  rollbackBusy.value = true
  rollbackError.value = ''
  try {
    if (!isGuest.value && t.recordId) await qaApi.rollback(sid, t.recordId)
    messagesFor(sid).splice(t.idx)
    rollbackTarget.value = null
    ElMessage.success(`已回滚 ${t.count} 条记录`)
  } catch (err) {
    rollbackError.value = (err as Error)?.message || '回滚失败，请稍后再试'
  } finally {
    rollbackBusy.value = false
  }
}

// ---------- 停留时长 ----------
export const lastAnswer = ref<{ qaId: number; shownAt: number } | null>(null)
export function reportDwell() {
  const la = lastAnswer.value
  lastAnswer.value = null
  if (!la) return
  const secs = Math.round((Date.now() - la.shownAt) / 1000)
  if (secs < 5) return
  void qaApi.feedback(la.qaId, 'dwell', String(secs)).catch(() => {})
}

export function reportDwellKeepalive() {
  const la = lastAnswer.value
  lastAnswer.value = null
  if (!la) return
  const secs = Math.round((Date.now() - la.shownAt) / 1000)
  if (secs < 5) return
  void fetch(`${BASE}/qa/${la.qaId}/feedback/`, {
    method: 'POST',
    keepalive: true,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}` },
    body: JSON.stringify({ action: 'dwell', value: String(secs) }),
  }).catch(() => {})
}

export function setLastAnswer(qaId: number) {
  lastAnswer.value = { qaId, shownAt: Date.now() }
}

// ---------- 初始化（双表面共享；只跑一次） ----------
let initialized = false
export async function initEngine() {
  if (initialized) return
  initialized = true
  window.addEventListener('pagehide', reportDwellKeepalive)
  // 必须先恢复本地目录再拉纪要：classNotes 每次刷新都从空到有，
  // 会触发「纪要被删除→同步移除」watch 重赋值 qaSessions（新数组引用），
  // 深度持久化 watch 随即把目录写回 localStorage——若此刻还没恢复，
  // 用户会话目录会被空列表覆盖（刷新后对话全消失的根因）
  const restored = loadFreeSessions()
  if (restored.length) qaSessions.value = [...restored, ...qaSessions.value]
  await ensureNotesLoaded()
  if (!isGuest.value) {
    qaApi.suggestions()
      .then((d) => {
        if (Array.isArray(d.suggestions) && d.suggestions.length) personalized.value = d.suggestions
      })
      .catch(() => {})
  }
  await syncNoteSessions()
  const savedActive = localStorage.getItem(`zy_qa_active:${uidKey()}`) || ''
  activeSessionId.value = qaSessions.value.some((x) => x.id === savedActive)
    ? savedActive
    : (qaSessions.value[0]?.id ?? '')
  if (activeSessionId.value) void loadHistory(activeSessionId.value)
}

/** 工作台/悬浮球外部的「直达会话」入口：/qa?note=id 与工作台直达共用 */
export async function openNoteSession(noteId: string) {
  await ensureNotesLoaded()
  ensureNoteSession(noteId)
  if (activeSessionId.value === noteId) return
  activeSessionId.value = noteId
  messagesFor(noteId)
  void loadHistory(noteId)
  requestScroll()
}

// ---------- 建议（双表面共用） ----------
const GENERAL_SUGGESTIONS = [
  '用通俗的话解释什么是机器学习', '帮我制定高数期末复习计划', '英语四级作文有哪些万能句型？', '什么是毕达哥拉斯定理？',
  '光合作用和呼吸作用有什么区别？', '中国近代史从哪一年开始算？', '怎么快速背下圆周率前 30 位？', '篮球比赛里的挡拆是什么战术？',
  '编写简历时最容易被忽略的细节？', '咖啡为什么能让人保持清醒？', '量子纠缠用生活例子怎么理解？', '怎么高效准备一场课堂展示？',
]
const NOTE_QUESTION_TEMPLATES = [
  (t: string) => `「${t}」的重点是什么？`,
  () => '这节课布置了什么作业？',
  () => '把老师强调的考点整理一下',
  () => '老师课上回答过哪些问题？',
  (t: string) => `用大白话讲讲「${t}」讲了什么`,
  () => '帮我出 5 道这节课的自测题',
  () => '这节课有哪些容易混淆的概念？',
  () => '把老师画的重点串成复习清单',
]
export const hasNotes = computed(() => doneNotes.value.length > 0)
// 系统使用类推荐：让新用户发现产品能力。每条都必须命中 rag.py 的 _USAGE_PAT（元问题路由）
// 且对应真实存在的功能——新增/修改后要与 _SYSTEM_KNOWLEDGE 和 _USAGE_PAT 三方对齐
const USAGE_SUGGESTIONS = [
  '怎么上传课堂录音？', '怎么创建练习题？', '纪要支持哪些文件格式？', '怎么导入课程表？',
  '怎么使用错题本？', '怎么生成学习计划？', '怎么删除我的纪要？', '怎么上传课堂材料？',
]
export const suggestions = computed(() => {
  // 推荐池合并：纪要相关模板（绑定纪要时）+ 系统使用类 + 通用 + 个性化候选，随机抽 4 条
  const t = activeNote.value?.title
  const pool: string[] = []
  if (t) pool.push(...NOTE_QUESTION_TEMPLATES.map((f) => f(t)))
  pool.push(...USAGE_SUGGESTIONS)
  if (personalized.value) pool.unshift(...personalized.value)
  pool.push(...GENERAL_SUGGESTIONS)
  const seen = new Set<string>()
  return pool.filter((q) => (seen.has(q) ? false : (seen.add(q), true)))
})
export const sugShown = ref<string[]>([])
export function resampleSuggestions() {
  const arr = [...suggestions.value]
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const t = arr[i] ?? ''
    arr[i] = arr[j] ?? ''
    arr[j] = t
  }
  sugShown.value = arr.slice(0, 4)
}
export const shownSuggestions = computed(() => (sugShown.value.length ? sugShown.value : suggestions.value.slice(0, 4)))
watch(suggestions, () => { if (!activeMessages.value.length) resampleSuggestions() })
watch(() => activeMessages.value.length === 0, (isEmpty) => { if (isEmpty) resampleSuggestions() })
resampleSuggestions()
