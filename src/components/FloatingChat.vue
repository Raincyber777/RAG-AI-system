<script setup lang="ts">
/**
 * 悬浮球快问：任意页面（除问答页本身）唤起轻量对话面板，不必切换页面。
 * - 走自由对话链路（note=null，服务端跨纪要 user_kb 召回照常生效），流式输出
 * - 独立消息列表与会话内记忆；trace 复用问答页的思考轨迹渲染
 */
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import AppIcon from '@/components/AppIcon.vue'
import { streamAsk, type ApiQaRecord } from '@/api'

const route = useRoute()
const open = ref(false)
const input = ref('')
const streaming = ref(false)
const trace = ref<string[]>([])
const listRef = ref<HTMLElement | null>(null)

// 问答页本身已提供完整对话界面，悬浮球只服务其他页面
const hidden = computed(() => route.path === '/qa')

interface FloatMsg {
  role: 'user' | 'assistant'
  content: string
  trace?: string[]
}

const messages = reactive<FloatMsg[]>([])
const buf = reactive({ text: '', error: null as string | null })
let abort: AbortController | null = null

function toggle() {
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

// stage 帧转一句话轨迹（与问答页口径一致；此处轻量版不含 planning/analyzing）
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

watch(() => route.path, () => {
  if (hidden.value) open.value = false // 进入问答页时收起，避免双输入框
})

onBeforeUnmount(() => abort?.abort())
</script>

<template>
  <div v-if="!hidden" class="float-chat">
    <Transition name="fc-panel">
      <div v-if="open" class="fc-panel">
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
    <button class="fc-ball" type="button" :aria-label="open ? '收起快问' : '打开快问'" @click="toggle">
      <AppIcon :name="open ? 'x' : 'spark'" :size="22" />
    </button>
  </div>
</template>

<style scoped>
.float-chat { position: fixed; right: 22px; bottom: 22px; z-index: 90; display: flex; flex-direction: column; align-items: flex-end; gap: 12px; }
.fc-ball { width: 52px; height: 52px; border-radius: 50%; border: none; cursor: pointer; color: #fff; background: linear-gradient(135deg, #5645d4, #7b3ff2); box-shadow: 0 8px 24px rgba(86, 69, 212, 0.4); display: flex; align-items: center; justify-content: center; transition: transform 0.15s ease, box-shadow 0.15s ease; }
.fc-ball:hover { transform: translateY(-2px); box-shadow: 0 12px 28px rgba(86, 69, 212, 0.5); }
.fc-panel { width: 380px; height: 540px; background: #fff; border-radius: 18px; box-shadow: 0 18px 48px rgba(17, 24, 39, 0.18); display: flex; flex-direction: column; overflow: hidden; }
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
