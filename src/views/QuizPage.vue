<script setup lang="ts">
/**
 * 自创题练习：基于已完成的课堂纪要生成练习题并作答
 * 错题本口径（2026-12-21）：用户手动管理——答错不入本、答对不出本，加入 / 移出均由用户显式操作
 * 流程：筛选（课程 / 章节 / 题型 / 难度 / 题量；选择题大类随机生成单选 / 多选 / 不定项）
 *      → 生成（题目来自后端题库 /quiz/；所选范围暂无题目时先调 /quiz/generate 出题入库）
 *      → 逐题作答（单选 / 多选 / 不定项 / 判断 / 填空 / 简答）→ 批改（对错 / 正确答案 / 解析 / 知识点）
 *      → 批改（对错 / 正确答案 / 解析 / 知识点）；错题本由用户手动管理（加入 / 移出均为显式操作）
 *      → 错题本支持按课程 / 章节筛选重练，点击错题卡片可查看题目详情，列表分页展示
 */
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { ElMessage } from 'element-plus'
import AppIcon from '@/components/AppIcon.vue'
import AppSelect from '@/components/AppSelect.vue'
import { classNotes, ensureNotesLoaded } from '@/store/study'
import { isGuest, currentUser } from '@/store/auth'
import { quizApi } from '@/api'
import { ApiError } from '@/api/http'
import {
  QUIZ_TYPE_TEXT,
  QUIZ_TYPE_GROUP_TEXT,
  expandTypeGroups,
  sourceLabel,
  quizFromApi,
  pickQuestions,
  type QuizQuestion,
  type QuizType,
  type QuizTypeGroup,
  type QuizDifficulty,
  type QuizFilter,
} from '@/mock/quiz'
import { wrongBook, newWrongIds, markWrongBookRead, addToWrongBook, removeFromWrongBook, refreshWrongBook, saveQuizSession, loadQuizSession, type WrongBookItem } from '@/store/quiz'

// ---------- 顶部页签 ----------
// 组件名固定：AppLayout 的 keep-alive include 依赖它，路由切走再回来保持练习现场
defineOptions({ name: 'QuizPage' })
const tab = ref<'practice' | 'wrong'>('practice')
/** 页签角标：只显示新错题（练习中新做错）的个数，进入错题本查看后清零消失 */
const newWrongCount = computed(() => newWrongIds.value.length)
watch(tab, (t) => {
  if (t === 'wrong') markWrongBookRead()
})

// ---------- 可选课程 / 章节（仅已完成课堂可出题） ----------
const doneNotes = computed(() => classNotes.value.filter((n) => n.status === 'done'))
const courses = computed(() => [...new Set(doneNotes.value.map((n) => n.course))])
const notesOfCourse = computed(() => doneNotes.value.filter((n) => n.course === courseId.value))
const courseOptions = computed(() => courses.value.map((c) => ({ label: c, value: c })))
// 章节选项依赖已选课程：未选课程时为空（下拉禁用显示「请选择」），选好课程后给出「全部章节」与具体章节
const noteOptions = computed(() =>
  courseId.value
    ? [{ label: '全部章节', value: 'all' }, ...notesOfCourse.value.map((n) => ({ label: n.title, value: n.id }))]
    : [],
)

// ---------- 筛选条件（题型按大类筛选，选择题大类随机包含单选 / 多选 / 不定项） ----------
const QUIZ_TYPE_GROUPS: QuizTypeGroup[] = ['choice', 'judge', 'blank', 'short']
const DIFFICULTIES: (QuizDifficulty | '全部')[] = ['全部', '简单', '中等', '困难']
const COUNTS = [5, 10, 15]

// 课程 / 章节初始不预选（下拉显示「请选择」），两个都选好后才能生成题目
const courseId = ref('')
const noteId = ref('')
const types = ref<QuizTypeGroup[]>(['choice', 'judge', 'blank'])
// 难度多选：空数组=全部（「全部」按钮或三档全选都归位为空，即不限难度）
const difficulties = ref<QuizDifficulty[]>([])
const count = ref(10)

/** 出题范围是否已选好：课程与章节 / 知识点缺一不可 */
const scopeReady = computed(() => !!(courseId.value && noteId.value))

watch(courseId, () => {
  noteId.value = ''
})

function toggleType(t: QuizTypeGroup) {
  if (genState.value === 'generating') return
  const i = types.value.indexOf(t)
  if (i >= 0) {
    if (types.value.length > 1) types.value.splice(i, 1) // 至少保留一种题型
  } else {
    types.value.push(t)
  }
}

/** 难度多选：点「全部」清空子集；三档全选等同于全部（自动归位），难度子集按原样传递给后端 */
function toggleDiff(d: QuizDifficulty | '全部') {
  if (genState.value === 'generating') return
  if (d === '全部') {
    difficulties.value = []
    return
  }
  const i = difficulties.value.indexOf(d)
  if (i >= 0) {
    difficulties.value.splice(i, 1)
  } else {
    difficulties.value.push(d)
    if (difficulties.value.length === 3) difficulties.value = [] // 三档全选 = 不限难度
  }
}

// ---------- 生成（题库来自后端 /api/quiz/，本地按条件抽题；进度动画期间并行拉取） ----------
const GEN_STEPS = ['正在检索课堂知识片段…', '正在提炼可考点…', '正在生成交互题目…', '正在匹配来源引用…']
const genState = ref<'idle' | 'generating' | 'error'>('idle')
const progress = ref(0)
const genStep = ref(GEN_STEPS[0])
const errorMsg = ref('')
let progressTimer: number | undefined
let finishTimer: number | undefined

const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms))

// ---------- 题库（后端题目映射为页面题目模型，抽题数量不足时逐级放宽） ----------
const pool = ref<QuizQuestion[]>([])
let poolLoaded = false
/** 本会话已按该「章节|题型|难度」组合补出过题，避免同条件重复调 LLM */
const generatedKeys = new Set<string>()
async function ensurePoolLoaded(): Promise<QuizQuestion[]> {
  if (isGuest.value) return []
  if (!poolLoaded) {
    poolLoaded = true
    try {
      const items = await quizApi.list()
      pool.value = items.map(quizFromApi)
    } catch {
      poolLoaded = false // 拉取失败：下次重新拉取
    }
  }
  return pool.value
}
onMounted(() => {
  void ensureNotesLoaded()
  void ensurePoolLoaded()
  // 恢复现场：正在练习的会话（题目 / 作答 / 批改 / 当前题号）、出题守卫与筛选条件
  // （生成中刷新的情况只恢复守卫与筛选——出题请求后端已照常完成，题库重新拉取即包含新题，不会重复出题）
  const saved = loadQuizSession(persistUid.value)
  if (!saved) return
  generatedKeys.clear()
  for (const k of saved.generatedKeys) generatedKeys.add(k)
  if (saved.filters) {
    courseId.value = saved.filters.courseId
    noteId.value = saved.filters.noteId
    types.value = (saved.filters.types as QuizTypeGroup[]) ?? types.value
    difficulties.value = (saved.filters.difficulties as QuizDifficulty[]) ?? difficulties.value
    count.value = saved.filters.count ?? 10
  }
  if (!saved.questions.length) return
  questions.value = saved.questions
  for (const k of Object.keys(answers)) delete answers[k]
  Object.assign(answers, saved.answers)
  for (const k of Object.keys(graded)) delete graded[k]
  Object.assign(graded, saved.graded)
  sessionMode.value = saved.mode
  current.value = Math.min(Math.max(saved.current, 0), saved.questions.length - 1)
})

function filterObj(): QuizFilter {
  // 选择题大类先展开为具体题型（单选 / 多选 / 不定项），再按条件抽题
  return { courseId: courseId.value, noteId: noteId.value, types: expandTypeGroups([...types.value]), difficulties: [...difficulties.value], count: count.value }
}

function startGenerate() {
  if (genState.value === 'generating' || !scopeReady.value) return
  clearTimers()
  genState.value = 'generating'
  progress.value = 0
  errorMsg.value = ''
  const startedAt = Date.now()
  progressTimer = window.setInterval(() => {
    progress.value = Math.min(96, progress.value + 4)
    genStep.value = GEN_STEPS[Math.min(GEN_STEPS.length - 1, Math.floor(progress.value / 26))] ?? GEN_STEPS[0]
  }, 120)

  void (async () => {
    try {
      const f = filterObj()
      await ensurePoolLoaded()
      let picked = pickQuestions(pool.value, f)
      // 范围内题量不足（含指定难度后不足）时按当前题型 + 难度调后端补一批入库；
      // 同「章节|题型|难度」组合一次会话只补一次，避免反复点击重复出题
      const typeNames = expandTypeGroups([...types.value])
      const genNoteId = f.noteId !== 'all' ? f.noteId : (notesOfCourse.value[0]?.id ?? '')
      const genKey = `${genNoteId}|${typeNames.join(',')}|${f.difficulties.join(',')}`
      if (picked.length < f.count && genNoteId && !isGuest.value && !generatedKeys.has(genKey)) {
        generatedKeys.add(genKey)
        // 难度子集透传给后端，出题即按所选难度生成（多选时三档混合）
        const items = await quizApi.generate(
          genNoteId,
          Math.max(f.count, 5),
          typeNames,
          f.difficulties.length ? f.difficulties : undefined,
        )
        const mapped = items.map(quizFromApi)
        pool.value = [...pool.value, ...mapped.filter((m) => !pool.value.some((p) => p.id === m.id))]
        picked = pickQuestions(pool.value, f)
      }
      if (!picked.length) {
        clearTimers()
        genState.value = 'error'
        errorMsg.value = '题库暂无可用题目，请先在「课堂纪要」完成一节课的纪要生成后再试'
        return
      }
      // 进度动画至少走 800ms，观感完整
      const elapsed = Date.now() - startedAt
      if (elapsed < 800) await wait(800 - elapsed)
      clearTimers()
      loadSession(picked, 'normal')
      genState.value = 'idle'
    } catch (e) {
      clearTimers()
      genState.value = 'error'
      errorMsg.value = e instanceof ApiError ? e.message : '题目生成失败，请确认后端已启动'
    }
  })()
}

/** 「重新生成题目」：清掉同范围只补一批的守卫，强制真正调后端出新题（而不是旧池里重挑一遍） */
function regenerateNow() {
  generatedKeys.clear()
  startGenerate()
}

function clearTimers() {
  if (progressTimer) {
    window.clearInterval(progressTimer)
    progressTimer = undefined
  }
  if (finishTimer) {
    window.clearTimeout(finishTimer)
    finishTimer = undefined
  }
}
onBeforeUnmount(clearTimers)

// ---------- 答题会话 ----------
const questions = ref<QuizQuestion[]>([])
const sessionMode = ref<'normal' | 'wrongbook'>('normal')
const answers = reactive<Record<string, string>>({})
const graded = reactive<Record<string, { right: boolean | null; my: string }>>({})
const current = ref(0)

// ---------- 刷新 / 跳页保现场：练习会话 + 出题守卫 + 筛选条件按 uid 落 localStorage ----------
const persistUid = computed(() => currentUser.value?.id ?? null)
watch(
  [questions, answers, graded, current, sessionMode, genState],
  () => {
    if (persistUid.value == null) return
    saveQuizSession(persistUid.value, {
      questions: questions.value,
      answers: { ...answers },
      graded: { ...graded },
      current: current.value,
      mode: sessionMode.value,
      generatedKeys: [...generatedKeys],
      filters: {
        courseId: courseId.value,
        noteId: noteId.value,
        types: [...types.value],
        difficulties: [...difficulties.value],
        count: count.value,
      },
      genWasRunning: genState.value === 'generating',
    })
  },
  { deep: true },
)

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F']
const letter = (i: number) => LETTERS[i] ?? ''
const optText = (opt: string) => opt.replace(/^[A-F]\.\s*/, '')
const diffTag: Record<QuizDifficulty, string> = { 简单: 'tag-green', 中等: 'tag-orange', 困难: 'tag-red' }
const sourceIcon = (cite: string) => (cite.startsWith('录音') ? 'headphones' : cite.startsWith('PPT') ? 'file' : 'edit')

const curQ = computed(() => questions.value[current.value])
const submittedCount = computed(() => questions.value.filter((q) => !!graded[q.id]).length)
const rightCount = computed(() => questions.value.filter((q) => graded[q.id]?.right === true).length)
const wrongCount = computed(() => questions.value.filter((q) => graded[q.id]?.right === false).length)
const allGraded = computed(() => questions.value.length > 0 && questions.value.every((q) => !!graded[q.id]))
const allAnswered = computed(() => questions.value.length > 0 && questions.value.every((q) => !!(answers[q.id] ?? '').trim()))
/** 「提交全部答案」出现时机：多题会话且全部答完（单题只用「提交本题」，答完即批改） */
const showSubmitAll = computed(() => {
  if (questions.value.length <= 1 || allGraded.value) return false
  return sessionMode.value === 'wrongbook' ? allAnswered.value : true
})
const accuracy = computed(() => {
  const total = rightCount.value + wrongCount.value
  return total ? Math.round((rightCount.value / total) * 100) : null
})

/** 载入一组题目开始作答（重置作答与批改记录） */
function loadSession(qs: QuizQuestion[], mode: 'normal' | 'wrongbook') {
  questions.value = qs
  sessionMode.value = mode
  for (const k of Object.keys(answers)) delete answers[k]
  for (const k of Object.keys(graded)) delete graded[k]
  current.value = 0
}

// ---------- 作答与批改 ----------
function isGraded(q: QuizQuestion) {
  return !!graded[q.id]
}
function canGradeOne(q: QuizQuestion) {
  return !!(answers[q.id] ?? '').trim()
}
/** 多选 / 不定项答案归一：提取 A-F 字母、去重、按字母序排列后比较 */
const normLetters = (s: string) => [...new Set(s.toUpperCase().match(/[A-F]/g) ?? [])].sort().join('')
/** 判分：单选 / 判断精确匹配；多选 / 不定项按字母集合比较（漏选、错选均判为答错）；填空题忽略空格大小写并接受等价答案 */
function checkAnswer(q: QuizQuestion, my: string): boolean {
  if (q.type === 'single' || q.type === 'judge') return my === q.answer
  if (q.type === 'multi' || q.type === 'indefinite') return normLetters(my) === normLetters(q.answer)
  const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase().replace(/₂/g, '2')
  const mine = norm(my)
  const truth = norm(q.answer)
  if (mine === truth) return true
  if ((q.accept ?? []).some((a) => norm(a) === mine)) return true
  // 与后端 _is_correct 口径对齐：填空答案互相包含也算对（如“def” ↔ “def 关键字”），
  // 避免前端判错入错题本、后端判对删记录——表现为错题本“存了又丢”
  return !!mine && !!truth && (mine.includes(truth) || truth.includes(mine))
}
/** 写入批改结果。错题本为用户手动管理（2026-12-21 口径）：
 * 答错不再自动入本、答对不再自动移出——加入走 addWrong（/quiz/wrong/add/），移出走 mastered（已掌握按钮） */
function applyGrade(q: QuizQuestion, right: boolean | null, my: string) {
  graded[q.id] = { right, my }
}
function gradeOne(q: QuizQuestion) {
  if (graded[q.id]) return
  const my = (answers[q.id] ?? '').trim()
  if (!my) return
  applyGrade(q, q.type === 'short' ? null : checkAnswer(q, my), my)
}
function submitAll() {
  for (const q of questions.value) {
    if (graded[q.id]) continue
    const my = (answers[q.id] ?? '').trim()
    applyGrade(q, q.type === 'short' ? null : my ? checkAnswer(q, my) : false, my)
  }
}

function resultClass(q: QuizQuestion) {
  const r = graded[q.id]?.right
  if (r === true) return 'rp-right'
  if (r === false) return 'rp-wrong'
  return 'rp-pending'
}
function resultText(q: QuizQuestion) {
  const g = graded[q.id]
  if (!g) return ''
  if (g.right === null) return '已提交，请对照参考答案'
  if (g.right === true) return '回答正确'
  return g.my ? '回答错误' : '未作答'
}
function choiceClass(q: QuizQuestion, val: string) {
  const g = graded[q.id]
  const my = answers[q.id] ?? ''
  // 多选 / 不定项：批改后正确选项标绿、自己选错的标红；作答前按选中态高亮
  if (q.type === 'multi' || q.type === 'indefinite') {
    const ansSet = new Set(normLetters(q.answer).split(''))
    const mySet = new Set(normLetters(my).split(''))
    if (g) {
      if (ansSet.has(val)) return 'correct'
      if (mySet.has(val)) return 'incorrect'
      return ''
    }
    return mySet.has(val) ? 'selected' : ''
  }
  if (g) {
    if (val === q.answer) return 'correct'
    if (my === val) return 'incorrect'
    return ''
  }
  return my === val ? 'selected' : ''
}
/** 是否选择题：单选 / 多选 / 不定项共用选项列表 */
const isChoice = (t: QuizType) => t === 'single' || t === 'multi' || t === 'indefinite'
/** 选项点击：单选直接选中；多选 / 不定项切换选中状态（字母按序组合，作答后不可更改） */
function pickChoice(q: QuizQuestion, val: string) {
  if (isGraded(q)) return
  if (q.type === 'multi' || q.type === 'indefinite') {
    const set = new Set((answers[q.id] ?? '').split(''))
    if (set.has(val)) set.delete(val)
    else set.add(val)
    answers[q.id] = [...set].sort().join('')
  } else {
    answers[q.id] = val
  }
}
function pillClass(q: QuizQuestion, i: number) {
  const g = graded[q.id]
  return {
    active: i === current.value,
    right: g?.right === true,
    wrong: g?.right === false,
    pending: g?.right === null,
    answered: !g && !!(answers[q.id] ?? '').trim(),
  }
}

// ---------- 错题本联动 ----------
const inBookIds = computed(() => new Set(wrongBook.value.map((w) => w.question.id)))
const isWrongAdded = (q: QuizQuestion) => inBookIds.value.has(q.id)
const wrongCountOf = (id: string) => wrongBook.value.find((w) => w.question.id === id)?.wrongCount ?? 0
/** 手动加入错题本：本地即时呈现 → 调后端入本 → 成功后对账刷新；失败回滚本地并提示。
 * 刷新必须等 POST 成功后再发起——过早刷新会拿回不含新记录的旧列表，把刚加入的项覆盖掉 */
function addWrong(q: QuizQuestion) {
  if (isGuest.value || !Number.isFinite(Number(q.id))) return
  const my = graded[q.id]?.my ?? ''
  addToWrongBook(q, my)
  void quizApi
    .wrongAdd(Number(q.id), my)
    .then(() => refreshWrongBook())
    .catch(() => {
      removeFromWrongBook(q.id) // 入本失败：回滚本地乐观状态，保持与后端一致
      ElMessage.error('加入错题本失败，请稍后重试')
    })
}
function mastered(q: QuizQuestion) {
  removeFromWrongBook(q.id)
}

// ---------- 错题重练 ----------
function practiceItems(items: WrongBookItem[]) {
  if (!items.length) return
  loadSession(
    items.map((w) => w.question),
    'wrongbook',
  )
  tab.value = 'practice'
}
function retrySession() {
  loadSession([...questions.value], sessionMode.value)
}

/** 清除全部：清空当前答题会话（题目 / 作答 / 批改 / 进度），回到生成筛选空态，便于占位新题目；
 * 错题本记录不受影响（那是用户手动管理的独立数据） */
function clearSession() {
  loadSession([], sessionMode.value)
  genState.value = 'idle'
  errorMsg.value = ''
}
const showClearConfirm = ref(false)
function confirmClear() {
  showClearConfirm.value = false
  clearSession()
}

// ---------- 错题本筛选（章节与练习页的「章节 / 知识点」口径一致：按纪要章节归类） ----------
const wCourse = ref('')
const wChapter = ref('')
const wCourses = computed(() => [...new Set(wrongBook.value.map((w) => w.question.course))])
const wChapters = computed(() => {
  const pool = wCourse.value ? wrongBook.value.filter((w) => w.question.course === wCourse.value) : wrongBook.value
  return [...new Set(pool.map((w) => w.question.chapter))]
})
const wFiltered = computed(() =>
  wrongBook.value.filter(
    (w) => (!wCourse.value || w.question.course === wCourse.value) && (!wChapter.value || w.question.chapter === wChapter.value),
  ),
)
const wCourseOptions = computed(() => [{ label: '全部课程', value: '' }, ...wCourses.value.map((c) => ({ label: c, value: c }))])
const wChapterOptions = computed(() => [{ label: '全部章节', value: '' }, ...wChapters.value.map((k) => ({ label: k, value: k }))])
// ---------- 错题本批量选择重练 ----------
const wSelectedIds = ref(new Set<string>())
function toggleWSelect(id: string) {
  const next = new Set(wSelectedIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  wSelectedIds.value = next
}
const wPageAllSelected = computed(
  () => wPaged.value.length > 0 && wPaged.value.every((w) => wSelectedIds.value.has(w.question.id)),
)
function toggleWSelectAll() {
  const next = new Set(wSelectedIds.value)
  const all = wPageAllSelected.value
  for (const w of wPaged.value) {
    if (all) next.delete(w.question.id)
    else next.add(w.question.id)
  }
  wSelectedIds.value = next
}
function practiceSelected() {
  const items = wrongBook.value.filter((w) => wSelectedIds.value.has(w.question.id))
  if (!items.length) return
  practiceItems(items)
  wSelectedIds.value = new Set()
}

watch(wCourse, () => {
  wChapter.value = ''
  wSelectedIds.value = new Set()
})

// ---------- 移出错题本（确认弹窗） ----------
const removeTarget = ref<WrongBookItem | null>(null)
function confirmRemove() {
  if (removeTarget.value) removeFromWrongBook(removeTarget.value.question.id)
  removeTarget.value = null
}

// ---------- 错题本分页（错题记录会越来越多，每页 10 / 20 / 30 条） ----------
const W_PAGE_SIZES = [10, 20, 30]
const wPage = ref(1)
const wPageSize = ref(10)
const wTotalPages = computed(() => Math.max(1, Math.ceil(wFiltered.value.length / wPageSize.value)))
const wPaged = computed(() => {
  const start = (wPage.value - 1) * wPageSize.value
  return wFiltered.value.slice(start, start + wPageSize.value)
})
// 切换筛选条件回到第一页；换每页条数或删减错题后页码越界则收敛到最后一页
watch([wCourse, wChapter], () => {
  wPage.value = 1
})
watch([wPageSize, () => wFiltered.value.length], () => {
  if (wPage.value > wTotalPages.value) wPage.value = wTotalPages.value
})
// 页码按钮序列：页数多时用省略号折叠
const wPageNums = computed<(number | '…')[]>(() => {
  const t = wTotalPages.value
  const c = wPage.value
  if (t <= 7) return Array.from({ length: t }, (_, i) => i + 1)
  const picked = [...new Set([1, 2, c - 1, c, c + 1, t - 1, t])].filter((n) => n >= 1 && n <= t).sort((a, b) => a - b)
  const out: (number | '…')[] = []
  let prev = 0
  for (const n of picked) {
    if (n - prev > 1) out.push('…')
    out.push(n)
    prev = n
  }
  return out
})

// ---------- 错题详情（点击错题卡片任意处查看，内容与练习中的题目详情一致） ----------
const detailTarget = ref<WrongBookItem | null>(null)
/** 详情中的选项高亮：正确选项标绿，自己上次选错的标红 */
function wChoiceClass(w: WrongBookItem, val: string) {
  const q = w.question
  if (q.type === 'judge') {
    if (val === q.answer) return 'correct'
    if (val === w.myAnswer) return 'incorrect'
    return ''
  }
  const ansSet = new Set(normLetters(q.answer).split(''))
  const mySet = new Set(normLetters(w.myAnswer).split(''))
  if (ansSet.has(val)) return 'correct'
  if (mySet.has(val)) return 'incorrect'
  return ''
}
/** 详情中直接重练这道题 */
function detailPractice() {
  if (!detailTarget.value) return
  practiceItems([detailTarget.value])
  detailTarget.value = null
}
/** 详情中发起移出（进入确认弹窗） */
function detailRemove() {
  if (!detailTarget.value) return
  removeTarget.value = detailTarget.value
  detailTarget.value = null
}
</script>

<template>
  <div class="page">
    <header class="mb-md">
      <h1 class="h2">自创题练习</h1>
      <p class="text-sm">基于已完成的课堂纪要自动出题，作答后立即查看解析，错题一键加入错题本</p>
    </header>

    <div class="stack">
      <!-- 页签：练习 / 错题本 -->
      <div class="quiz-tabs">
        <button class="qtab" :class="{ active: tab === 'practice' }" type="button" @click="tab = 'practice'">
          <AppIcon name="edit" :size="15" /> 练习
        </button>
        <button class="qtab" :class="{ active: tab === 'wrong' }" type="button" @click="tab = 'wrong'">
          <AppIcon name="book" :size="15" /> 错题本
          <span v-if="newWrongCount" class="qtab-badge">{{ newWrongCount }}</span>
        </button>
      </div>

      <!-- ==================== 练习 ==================== -->
      <template v-if="tab === 'practice'">
        <!-- 顶部筛选区 -->
        <section class="card card-lg">
          <div class="h4 mb-sm"><AppIcon name="sliders" :size="16" /> 出题范围</div>
          <div class="filter-grid">
            <div class="field">
              <label class="field-label">课程</label>
              <AppSelect v-model="courseId" :options="courseOptions" :disabled="genState === 'generating'" aria-label="选择课程" />
              <p v-if="!courseOptions.length" class="field-tip">还没有课程：题目依据本人纪要生成，请先到「课堂纪要」上传材料并新建课程</p>
            </div>
            <div class="field">
              <label class="field-label">章节 / 知识点</label>
              <AppSelect
                v-model="noteId" :options="noteOptions" placeholder="请选择"
                :disabled="!courseId || genState === 'generating'" aria-label="选择章节 / 知识点"
              />
            </div>
            <div class="field span-2">
              <label class="field-label">题型（可多选，选择题随机生成单选 / 多选 / 不定项）</label>
              <div class="pill-tabs">
                <button
                  v-for="g in QUIZ_TYPE_GROUPS"
                  :key="g"
                  class="pill-tab"
                  :class="{ active: types.includes(g) }"
                  type="button"
                  :disabled="genState === 'generating'"
                  @click="toggleType(g)"
                >{{ QUIZ_TYPE_GROUP_TEXT[g] }}</button>
              </div>
            </div>
            <div class="field span-2 f-row">
              <div>
                <label class="field-label">难度</label>
                <div class="pill-tabs">
                  <button
                    v-for="d in DIFFICULTIES"
                    :key="d"
                    class="pill-tab"
                    :class="{ active: d === '全部' ? !difficulties.length : difficulties.includes(d) }"
                    type="button"
                    :disabled="genState === 'generating'"
                    @click="toggleDiff(d)"
                  >{{ d }}</button>
                </div>
              </div>
              <div>
                <label class="field-label">题量</label>
                <div class="pill-tabs">
                  <button
                    v-for="c in COUNTS"
                    :key="c"
                    class="pill-tab"
                    :class="{ active: count === c }"
                    type="button"
                    :disabled="genState === 'generating'"
                    @click="count = c"
                  >{{ c }} 题</button>
                </div>
              </div>
            </div>
          </div>
          <div class="gen-row">
            <p v-if="!scopeReady" class="field-hint warn">请先选择课程与章节 / 知识点，再点击「生成题目」</p>
            <p v-else class="field-hint">题目基于所选课堂的纪要内容生成，作答后立即批改并同步错题本</p>
            <button class="btn btn-primary" type="button" :disabled="genState === 'generating' || !scopeReady" @click="startGenerate()">
              <AppIcon name="spark" :size="15" /> 生成题目
            </button>
          </div>
        </section>

        <!-- 题目生成状态区：加载动画 / 失败重试 / 空态提示 -->
        <section v-if="genState === 'generating'" class="card card-lg gen-status">
          <span class="spinner spinner-lg"></span>
          <div class="gs-main">
            <div class="gs-title">正在生成题目</div>
            <div class="gs-step text-sm">{{ genStep }}</div>
            <div class="bar"><div class="bar-fill" :style="{ width: progress + '%' }"></div></div>
          </div>
          <span class="gs-pct text-caption">{{ Math.round(progress) }}%</span>
        </section>
        <section v-else-if="genState === 'error'" class="card card-lg gen-error">
          <div class="ge-ico"><AppIcon name="alert" :size="20" /></div>
          <div class="gs-main">
            <div class="gs-title">题目生成失败</div>
            <p class="text-sm">{{ errorMsg }}（可点击重试）</p>
          </div>
          <button class="btn btn-primary" type="button" @click="startGenerate()">
            <AppIcon name="refresh" :size="14" /> 重试
          </button>
        </section>
        <section v-else-if="!questions.length" class="card card-lg empty-hint">
          <div class="eh-ico"><AppIcon name="edit" :size="20" /></div>
          <div class="gs-main">
            <div class="gs-title">还没有题目</div>
            <p class="text-sm">选择课程、章节与题型后点击「生成题目」，题目会基于对应课堂的纪要内容生成并标注来源。</p>
          </div>
        </section>

        <!-- 题目列表区 -->
        <template v-else>
          <!-- 进度条与题号导航 -->
          <section class="card quiz-progress">
            <div class="qp-pills">
              <button
                v-for="(q, i) in questions"
                :key="q.id"
                class="qpill"
                :class="pillClass(q, i)"
                type="button"
                :aria-label="'跳转到第 ' + (i + 1) + ' 题'"
                @click="current = i"
              >{{ i + 1 }}</button>
            </div>
            <div class="qp-meta">
              <span class="text-caption">已提交 {{ submittedCount }} / {{ questions.length }}</span>
              <span v-if="sessionMode === 'wrongbook'" class="tag tag-blue">错题重练</span>
              <button v-else class="btn btn-secondary btn-sm" type="button" @click="regenerateNow()">
                <AppIcon name="refresh" :size="13" /> 重新生成题目
              </button>
              <button class="btn btn-secondary btn-sm" type="button" title="清空当前答题会话，错题本不受影响" @click="showClearConfirm = true">
                <AppIcon name="trash" :size="13" /> 清除全部
              </button>
            </div>
          </section>

          <!-- 当前题目 -->
          <section v-if="curQ" class="card card-lg q-card">
            <div class="q-top">
              <span class="q-no">第 {{ current + 1 }} / {{ questions.length }} 题</span>
              <span class="tag tag-purple">{{ QUIZ_TYPE_TEXT[curQ.type] }}</span>
              <span class="tag" :class="diffTag[curQ.difficulty]">{{ curQ.difficulty }}</span>
            </div>
            <div class="q-stem">{{ curQ.stem }}</div>
            <div class="q-source">
              <AppIcon :name="sourceIcon(curQ.cite)" :size="12" />
              {{ sourceLabel(curQ.cite) }} · 来自「{{ curQ.chapter }}」
            </div>

            <!-- 选择题：单选点击即选中；多选 / 不定项点击切换，字母按序组合 -->
            <div v-if="isChoice(curQ.type)" class="opt-list">
              <div v-if="curQ.type !== 'single'" class="choice-hint">
                <AppIcon name="info" :size="13" />
                <span>
                  {{ curQ.type === 'multi' ? '多选题：选出所有正确选项，漏选、错选均判为答错' : '不定项选择题：正确选项可能为一个或多个，漏选、错选均判为答错' }}
                  <template v-if="!isGraded(curQ)">· 已选 {{ (answers[curQ.id] ?? '').length }} 项</template>
                </span>
              </div>
              <button
                v-for="(opt, oi) in curQ.options ?? []"
                :key="oi"
                class="opt"
                :class="choiceClass(curQ, letter(oi))"
                type="button"
                :disabled="isGraded(curQ)"
                @click="pickChoice(curQ, letter(oi))"
              >
                <span class="opt-letter">{{ letter(oi) }}</span>
                <span>{{ optText(opt) }}</span>
              </button>
            </div>

            <!-- 判断题 -->
            <div v-else-if="curQ.type === 'judge'" class="opt-list judge-list">
              <button
                v-for="v in ['对', '错']"
                :key="v"
                class="opt judge-opt"
                :class="choiceClass(curQ, v)"
                type="button"
                :disabled="isGraded(curQ)"
                @click="answers[curQ.id] = v"
              >
                <AppIcon :name="v === '对' ? 'check' : 'x'" :size="15" /> {{ v }}
              </button>
            </div>

            <!-- 填空题 -->
            <input
              v-else-if="curQ.type === 'blank'"
              v-model="answers[curQ.id]"
              class="input blank-input"
              placeholder="输入你的答案，回车提交本题"
              :disabled="isGraded(curQ)"
              @keydown.enter.prevent="gradeOne(curQ)"
            />

            <!-- 简答题 -->
            <textarea
              v-else
              v-model="answers[curQ.id]"
              class="textarea"
              rows="4"
              placeholder="写下你的答案，提交后对照参考答案"
              :disabled="isGraded(curQ)"
            ></textarea>

            <!-- 切换与提交：单题会话只保留「提交本题」；多题会话显示翻题导航，全部答完才出现「提交全部答案」 -->
            <div class="q-nav">
              <button
                v-if="questions.length > 1"
                class="btn btn-secondary"
                type="button"
                :disabled="current === 0"
                @click="current--"
              >
                <AppIcon name="chevron-left" :size="14" /> 上一题
              </button>
              <div class="q-nav-right">
                <button
                  v-if="questions.length > 1 && current < questions.length - 1"
                  class="btn btn-secondary"
                  type="button"
                  @click="current++"
                >
                  下一题 <AppIcon name="chevron-right" :size="14" />
                </button>
                <button v-if="!isGraded(curQ)" class="btn btn-primary" type="button" :disabled="!canGradeOne(curQ)" @click="gradeOne(curQ)">
                  提交本题
                </button>
                <button v-if="showSubmitAll" class="btn btn-secondary" type="button" @click="submitAll">提交全部答案</button>
              </div>
            </div>

            <!-- 答题结果区：对错 / 正确答案 / 解析 / 知识点 / 错题本 -->
            <div v-if="isGraded(curQ)" class="result-panel" :class="resultClass(curQ)">
              <div class="rp-head">
                <span class="rp-badge">
                  <AppIcon :name="graded[curQ.id]?.right === true ? 'check' : graded[curQ.id]?.right === false ? 'x' : 'edit'" :size="14" />
                  {{ resultText(curQ) }}
                </span>
                <span class="tag tag-purple">{{ curQ.knowledge }}</span>
              </div>

              <div class="rp-grid" :class="{ stacked: curQ.type === 'short' }">
                <div>
                  <div class="rp-label">{{ curQ.type === 'short' ? '我的作答' : '我的答案' }}</div>
                  <div class="rp-value" :class="{ empty: !graded[curQ.id]?.my }">{{ graded[curQ.id]?.my || '未作答' }}</div>
                </div>
                <div>
                  <div class="rp-label">{{ curQ.type === 'short' ? '参考答案' : '正确答案' }}</div>
                  <div class="rp-value strong">{{ curQ.answer }}</div>
                </div>
              </div>

              <div>
                <div class="rp-label">解析</div>
                <p class="rp-analysis">{{ curQ.analysis }}</p>
              </div>

              <div class="rp-foot">
                <span class="q-source">
                  <AppIcon :name="sourceIcon(curQ.cite)" :size="12" />
                  {{ sourceLabel(curQ.cite) }} · {{ curQ.chapter }}
                </span>
                <!-- 答完的题（答对 / 答错均可）由用户自己决定是否加入错题本：点击后按钮消失，变为已加入标记 -->
                <button
                  v-if="isGraded(curQ) && !isWrongAdded(curQ)"
                  class="btn btn-secondary btn-sm"
                  type="button"
                  @click="addWrong(curQ)"
                >
                  <AppIcon name="plus" :size="13" /> 加入错题本
                </button>
                <span v-if="isGraded(curQ) && isWrongAdded(curQ)" class="wb-added text-caption">
                  <AppIcon name="check" :size="13" /> 已加入错题本
                </span>
                <!-- 错题本为用户手动管理：错题重练中任何时候都可移出 -->
                <button
                  v-if="sessionMode === 'wrongbook' && isWrongAdded(curQ)"
                  class="btn btn-secondary btn-sm"
                  type="button"
                  @click="mastered(curQ)"
                >
                  <AppIcon name="check" :size="13" /> 已掌握，移出错题本
                </button>
              </div>
            </div>
          </section>

          <!-- 成绩横幅 -->
          <section v-if="allGraded" class="card card-lg banner">
            <div>
              <div class="bn-title"><AppIcon name="flag" :size="16" /> 本次练习完成</div>
              <div class="bn-stats text-sm">
                答对 <b class="c-ok">{{ rightCount }}</b> 题 · 答错 <b class="c-err">{{ wrongCount }}</b> 题
                <template v-if="accuracy !== null"> · 正确率 <b>{{ accuracy }}%</b></template>
              </div>
            </div>
            <div class="bn-actions">
              <template v-if="sessionMode === 'normal'">
                <button class="btn btn-primary" type="button" @click="regenerateNow()">
                  <AppIcon name="refresh" :size="14" /> 重新生成题目
                </button>
              </template>
              <template v-else>
                <button class="btn btn-secondary" type="button" @click="tab = 'wrong'">返回错题本</button>
                <button class="btn btn-primary" type="button" @click="retrySession">
                  <AppIcon name="refresh" :size="14" /> 再练一遍
                </button>
              </template>
            </div>
          </section>
        </template>
      </template>

      <!-- ==================== 错题本 ==================== -->
      <template v-else>
        <section class="card card-lg">
          <div class="w-head">
            <div class="h4"><AppIcon name="book" :size="16" /> 错题本</div>
            <button v-if="wFiltered.length" class="btn btn-primary btn-sm" type="button" @click="practiceItems(wFiltered)">
              <AppIcon name="refresh" :size="13" /> 重练全部（{{ wFiltered.length }} 题）
            </button>
          </div>
          <div class="w-filters">
            <AppSelect v-model="wCourse" :options="wCourseOptions" class="w-select" aria-label="按课程筛选错题" />
            <AppSelect v-model="wChapter" :options="wChapterOptions" class="w-select" aria-label="按章节筛选错题" />
          </div>

          <!-- 批量选择重练：勾选错题 → 一键进入重练会话 -->
          <div v-if="wFiltered.length" class="w-batch-bar">
            <label class="w-check">
              <input type="checkbox" :checked="wPageAllSelected" @change="toggleWSelectAll" />
              <span>全选本页</span>
            </label>
            <span class="text-caption">已选 {{ wSelectedIds.size }} / {{ wFiltered.length }} 题</span>
            <button class="btn btn-primary btn-sm" type="button" :disabled="!wSelectedIds.size" @click="practiceSelected">
              <AppIcon name="refresh" :size="13" /> 重练选中（{{ wSelectedIds.size }} 题）
            </button>
          </div>

          <div v-if="wFiltered.length" class="w-list">
            <!-- 点击卡片任意处查看题目详情（内部按钮除外） -->
            <div
              v-for="w in wPaged"
              :key="w.question.id"
              class="w-item"
              role="button"
              tabindex="0"
              aria-label="查看错题详情"
              @click="detailTarget = w"
              @keydown.enter="detailTarget = w"
            >
              <div class="w-top">
                <div class="flex items-center gap-xs flex-wrap">
                  <label class="w-check" title="选择重练" @click.stop>
                    <input type="checkbox" :checked="wSelectedIds.has(w.question.id)" @change="toggleWSelect(w.question.id)" @click.stop />
                  </label>
                  <span class="tag">{{ QUIZ_TYPE_TEXT[w.question.type] }}</span>
                  <span class="tag" :class="diffTag[w.question.difficulty]">{{ w.question.difficulty }}</span>
                </div>
                <div class="flex items-center gap-xs">
                  <span class="text-caption">已错 {{ w.wrongCount }} 次</span>
                  <button class="icon-btn danger" type="button" title="移出错题本" @click.stop="removeTarget = w">
                    <AppIcon name="trash" :size="14" />
                  </button>
                </div>
              </div>
              <div class="w-stem">{{ w.question.stem }}</div>
              <div class="w-ans text-sm">
                <span class="w-mine">我的答案：{{ w.myAnswer || '未作答' }}</span>
                <span class="w-right">正确答案：{{ w.question.answer }}</span>
              </div>
              <div class="w-foot">
                <span class="q-source">
                  <AppIcon :name="sourceIcon(w.question.cite)" :size="12" />
                  {{ sourceLabel(w.question.cite) }} · {{ w.question.chapter }}
                </span>
                <div class="flex items-center gap-sm">
                  <span class="text-caption">{{ w.addedTime }}</span>
                  <button class="btn btn-secondary btn-sm" type="button" @click.stop="practiceItems([w])">
                    <AppIcon name="refresh" :size="13" /> 重新练习
                  </button>
                </div>
              </div>
            </div>
          </div>

          <!-- 分页：每页 10 / 20 / 30 条 -->
          <div v-if="wFiltered.length" class="pager">
            <div class="pager-size">
              <span class="text-caption">每页</span>
              <div class="pill-tabs">
                <button
                  v-for="s in W_PAGE_SIZES"
                  :key="s"
                  type="button"
                  class="pill-tab"
                  :class="{ active: wPageSize === s }"
                  @click="wPageSize = s"
                >{{ s }}</button>
              </div>
              <span class="text-caption">共 {{ wFiltered.length }} 条 · 第 {{ wPage }}/{{ wTotalPages }} 页</span>
            </div>
            <div v-if="wTotalPages > 1" class="pager-nav">
              <button class="pager-btn" type="button" :disabled="wPage === 1" aria-label="上一页" @click="wPage--">
                <AppIcon name="chevron-left" :size="14" />
              </button>
              <template v-for="(n, i) in wPageNums" :key="i">
                <span v-if="n === '…'" class="pager-dots">…</span>
                <button v-else class="pager-num" type="button" :class="{ active: n === wPage }" @click="wPage = n">{{ n }}</button>
              </template>
              <button class="pager-btn" type="button" :disabled="wPage === wTotalPages" aria-label="下一页" @click="wPage++">
                <AppIcon name="chevron-right" :size="14" />
              </button>
            </div>
          </div>
          <p v-else-if="wrongBook.length" class="text-sm empty-tip">当前筛选条件下没有错题，换一个课程或章节试试</p>
          <div v-else class="empty-state">
            <div class="empty-ico"><AppIcon name="book" :size="24" /></div>
            <p class="h4">错题本还是空的</p>
            <p class="text-sm muted">练习中答错的题可以一键加入错题本，支持按课程 / 章节筛选重练</p>
          </div>
        </section>
      </template>
    </div>

    <!-- 移出错题本确认弹窗 -->
    <div v-if="removeTarget" class="modal-mask" @click.self="removeTarget = null">
      <div class="modal modal-sm">
        <div class="modal-title">移出错题本</div>
        <p class="modal-sub">确定移出这道{{ QUIZ_TYPE_TEXT[removeTarget.question.type] }}吗？移出后如果再做错，会重新加入错题本。</p>
        <div class="modal-actions">
          <button class="btn btn-secondary" type="button" @click="removeTarget = null">取消</button>
          <button class="btn btn-danger" type="button" @click="confirmRemove">确认移出</button>
        </div>
      </div>
    </div>

    <!-- 清除全部确认弹窗：清空会话不可恢复，先确认再动手 -->
    <div v-if="showClearConfirm" class="modal-mask" @click.self="showClearConfirm = false">
      <div class="modal modal-sm">
        <div class="modal-title">清除全部练习</div>
        <p class="modal-sub">将清空当前会话的全部题目、作答与批改进度（不影响错题本），回到生成筛选空态。此操作不可恢复。</p>
        <div class="modal-actions">
          <button class="btn btn-secondary" type="button" @click="showClearConfirm = false">再想想</button>
          <button class="btn btn-danger" type="button" @click="confirmClear">确认清空</button>
        </div>
      </div>
    </div>

    <!-- 错题详情弹窗：点击错题卡片任意处打开，内容与练习中的题目详情一致 -->
    <div v-if="detailTarget" class="modal-mask" @click.self="detailTarget = null">
      <div class="modal modal-lg">
        <div class="wd-head">
          <div class="flex items-center gap-xs flex-wrap">
            <span class="tag">{{ QUIZ_TYPE_TEXT[detailTarget.question.type] }}</span>
            <span class="tag" :class="diffTag[detailTarget.question.difficulty]">{{ detailTarget.question.difficulty }}</span>
            <span class="tag tag-purple">{{ detailTarget.question.knowledge }}</span>
          </div>
          <button class="icon-btn" type="button" aria-label="关闭详情" @click="detailTarget = null">
            <AppIcon name="x" :size="15" />
          </button>
        </div>
        <div class="q-stem">{{ detailTarget.question.stem }}</div>
        <div class="q-source">
          <AppIcon :name="sourceIcon(detailTarget.question.cite)" :size="12" />
          {{ sourceLabel(detailTarget.question.cite) }} · 来自「{{ detailTarget.question.chapter }}」
        </div>

        <!-- 选择题选项：正确选项标绿，自己上次选错的标红 -->
        <div v-if="isChoice(detailTarget.question.type)" class="opt-list">
          <button
            v-for="(opt, oi) in detailTarget.question.options ?? []"
            :key="oi"
            class="opt"
            :class="wChoiceClass(detailTarget, letter(oi))"
            type="button"
            disabled
          >
            <span class="opt-letter">{{ letter(oi) }}</span>
            <span>{{ optText(opt) }}</span>
          </button>
        </div>
        <!-- 判断题选项 -->
        <div v-else-if="detailTarget.question.type === 'judge'" class="opt-list judge-list">
          <button
            v-for="v in ['对', '错']"
            :key="v"
            class="opt judge-opt"
            :class="wChoiceClass(detailTarget, v)"
            type="button"
            disabled
          >
            <AppIcon :name="v === '对' ? 'check' : 'x'" :size="15" /> {{ v }}
          </button>
        </div>

        <div class="rp-grid" :class="{ stacked: detailTarget.question.type === 'short' }">
          <div>
            <div class="rp-label">{{ detailTarget.question.type === 'short' ? '我的作答' : '我的答案' }}</div>
            <div class="rp-value" :class="{ empty: !detailTarget.myAnswer }">{{ detailTarget.myAnswer || '未作答' }}</div>
          </div>
          <div>
            <div class="rp-label">{{ detailTarget.question.type === 'short' ? '参考答案' : '正确答案' }}</div>
            <div class="rp-value strong">{{ detailTarget.question.answer }}</div>
          </div>
        </div>

        <div>
          <div class="rp-label">解析</div>
          <p class="rp-analysis">{{ detailTarget.question.analysis }}</p>
        </div>

        <div class="wd-foot">
          <span class="text-caption">已错 {{ detailTarget.wrongCount }} 次 · 记入于 {{ detailTarget.addedTime }}</span>
          <div class="flex items-center gap-sm">
            <button class="btn btn-danger btn-sm" type="button" @click="detailRemove">
              <AppIcon name="trash" :size="13" /> 移出错题本
            </button>
            <button class="btn btn-primary btn-sm" type="button" @click="detailPractice">
              <AppIcon name="refresh" :size="13" /> 重新练习
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.page { padding: 28px 32px 48px; max-width: 1080px; width: 100%; margin: 0 auto; }
.stack { display: flex; flex-direction: column; gap: 16px; }

/* 页签 */
.quiz-tabs { display: flex; gap: 6px; padding: 4px; background: var(--surface-soft); border-radius: var(--radius-md); width: fit-content; }
.qtab {
  display: flex; align-items: center; gap: 6px;
  border: none; background: transparent; color: var(--slate);
  font-size: 13.5px; font-weight: 500; padding: 8px 16px;
  border-radius: var(--radius-sm); cursor: pointer; transition: all 0.15s ease;
}
.qtab:hover { color: var(--ink); }
.qtab.active { background: var(--surface); color: var(--ink); box-shadow: var(--shadow-card); font-weight: 600; }
.qtab-badge {
  min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px;
  background: var(--primary); color: var(--on-primary, #fff);
  font-size: 11px; font-weight: 600;
  display: inline-flex; align-items: center; justify-content: center;
}

/* 筛选区（行距加大：课程 / 题型 / 难度三行之间留出呼吸感） */
.filter-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 18px 20px; }
.filter-grid .field { margin: 0; }
.span-2 { grid-column: span 2; }
.f-row { display: grid; grid-template-columns: 1fr 1fr; gap: 18px 20px; }
.field-hint.warn { color: var(--brand-orange); }
.gen-row {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--hairline-soft);
}
.pill-tab:disabled { opacity: 0.5; cursor: not-allowed; }
.ok-hint { color: var(--success); display: flex; align-items: center; gap: 4px; }

/* 生成状态区 */
.gen-status { display: flex; align-items: center; gap: 16px; }
.spinner-lg { width: 30px; height: 30px; border-width: 3px; }
.gs-main { flex: 1; min-width: 0; }
.gs-title { font-size: 14.5px; font-weight: 600; }
.gs-step { color: var(--slate); margin-top: 2px; }
.bar { height: 6px; background: var(--surface-soft); border-radius: 3px; overflow: hidden; margin-top: 10px; }
.bar-fill { height: 100%; background: var(--primary); border-radius: 3px; transition: width 0.12s linear; }
.gs-pct { color: var(--primary); font-weight: 600; font-variant-numeric: tabular-nums; }
.gen-error { display: flex; align-items: center; gap: 14px; border-color: rgba(255, 107, 107, 0.35); background: rgba(255, 107, 107, 0.08); }
.ge-ico {
  width: 40px; height: 40px; border-radius: var(--radius-md); flex-shrink: 0;
  background: rgba(255, 107, 107, 0.12); color: var(--error);
  display: flex; align-items: center; justify-content: center;
}
.empty-hint { display: flex; align-items: flex-start; gap: 14px; }
.eh-ico {
  width: 40px; height: 40px; border-radius: var(--radius-md); flex-shrink: 0;
  background: var(--tint-lavender); color: var(--primary);
  display: flex; align-items: center; justify-content: center;
}

/* 题号进度 */
.quiz-progress { display: flex; align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap; padding: 12px 16px; }
.qp-pills { display: flex; gap: 6px; flex-wrap: wrap; }
.qpill {
  min-width: 30px; height: 30px; padding: 0 6px; border-radius: var(--radius-sm);
  border: 1px solid var(--hairline); background: var(--canvas); color: var(--slate);
  font-size: 12.5px; font-weight: 600; cursor: pointer; transition: all 0.15s ease;
}
.qpill:hover { border-color: var(--hairline-strong); color: var(--ink); }
.qpill.answered { background: var(--tint-lavender); border-color: transparent; color: var(--primary); }
.qpill.right { background: var(--tint-mint); border-color: transparent; color: var(--brand-green); }
.qpill.wrong { background: rgba(255, 107, 107, 0.12); border-color: transparent; color: var(--error); }
.qpill.pending { background: rgba(245, 215, 94, 0.12); border-color: transparent; color: #ffe18a; }
.qpill.active { outline: 2px solid var(--primary); outline-offset: 1px; }
.qp-meta { display: flex; align-items: center; gap: 12px; }

/* 题目卡片 */
.q-card { display: flex; flex-direction: column; gap: 14px; }
.q-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.q-no {
  font-size: 13px; font-weight: 700; color: var(--primary);
  background: var(--tint-lavender); padding: 4px 10px; border-radius: var(--radius-sm);
}
.q-stem { font-size: 15.5px; font-weight: 600; line-height: 1.7; color: var(--ink); }
.q-source { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--stone); }

/* 选项 */
.opt-list { display: flex; flex-direction: column; gap: 10px; }
/* 多选 / 不定项作答提示 */
.choice-hint {
  display: flex; align-items: center; gap: 5px;
  font-size: 12px; color: var(--primary); background: var(--tint-lavender);
  padding: 7px 10px; border-radius: var(--radius-sm);
}
.judge-list { flex-direction: row; }
.judge-opt { justify-content: center; font-weight: 600; padding: 14px; flex: 1; max-width: 220px; }
.opt {
  display: flex; align-items: center; gap: 10px; text-align: left;
  padding: 12px 14px; border: 1px solid var(--hairline); border-radius: var(--radius-md);
  background: var(--canvas); color: var(--ink); font-size: 14px; line-height: 1.6;
  cursor: pointer; transition: all 0.15s ease;
}
.opt:hover:not(:disabled) { border-color: var(--primary); }
.opt:disabled { cursor: default; }
.opt.selected { border-color: var(--primary); background: var(--tint-lavender); font-weight: 500; }
.opt.selected .opt-letter { background: var(--primary); border-color: var(--primary); color: var(--on-primary, #fff); }
.opt.correct { border-color: var(--success); background: var(--tint-mint); }
.opt.correct .opt-letter { background: var(--success); border-color: var(--success); color: var(--on-primary); }
.opt.incorrect { border-color: rgba(255, 107, 107, 0.35); background: rgba(255, 107, 107, 0.12); }
.opt.incorrect .opt-letter { background: var(--error); border-color: var(--error); color: var(--on-primary); }
.opt-letter {
  width: 24px; height: 24px; border-radius: 50%; flex-shrink: 0;
  border: 1px solid var(--hairline-strong); color: var(--slate);
  display: inline-flex; align-items: center; justify-content: center;
  font-size: 12px; font-weight: 600;
}
.blank-input { max-width: 420px; }

/* 切换与提交 */
.q-nav { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.q-nav-right { display: flex; gap: 8px; flex-wrap: wrap; }

/* 答题结果区 */
.result-panel { border-radius: var(--radius-md); padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.rp-right { background: var(--tint-mint); }
.rp-wrong { background: rgba(255, 107, 107, 0.12); }
.rp-pending { background: rgba(245, 215, 94, 0.12); }
.rp-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.rp-badge { display: inline-flex; align-items: center; gap: 6px; font-size: 13.5px; font-weight: 700; }
.rp-right .rp-badge { color: var(--brand-green); }
.rp-wrong .rp-badge { color: var(--error); }
.rp-pending .rp-badge { color: #ffe18a; }
.rp-self { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.rp-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.rp-grid.stacked { grid-template-columns: 1fr; }
.rp-label { font-size: 12px; color: var(--slate); font-weight: 600; margin-bottom: 4px; }
.rp-value { font-size: 13.5px; line-height: 1.7; color: var(--ink); white-space: pre-wrap; }
.rp-value.empty { color: var(--stone); font-style: italic; }
.rp-value.strong { font-weight: 600; }
.rp-analysis { font-size: 13px; line-height: 1.8; color: var(--slate); margin: 0; }
.rp-foot {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
  border-top: 1px solid rgba(0, 0, 0, 0.06); padding-top: 10px;
}

/* 成绩横幅 */
.banner {
  display: flex; align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap;
  background: linear-gradient(135deg, var(--tint-lavender), var(--surface));
}
.bn-title { font-size: 14.5px; font-weight: 700; display: flex; align-items: center; gap: 6px; }
.bn-stats { color: var(--slate); margin-top: 4px; }
.bn-stats b { font-weight: 700; }
.c-ok { color: var(--brand-green); }
.c-err { color: var(--error); }
.bn-actions { display: flex; gap: 8px; flex-wrap: wrap; }

/* 错题本 */
.w-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; }
.w-filters { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 14px; }
.w-filters .w-select { width: 220px; }
.w-list { display: flex; flex-direction: column; gap: 12px; }
/* 卡片可点击查看详情 */
.w-item {
  border: 1px solid var(--hairline); border-radius: var(--radius-md); padding: 14px 16px;
  display: flex; flex-direction: column; gap: 8px;
  cursor: pointer; transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.w-item:hover { border-color: var(--hairline-strong); box-shadow: var(--shadow-card); }
.w-item:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
/* 批量选择重练：勾选框（视觉对齐 NotesPage 的 nc-check）+ 批量操作条 */
.w-check { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
.w-check input {
  appearance: none; -webkit-appearance: none; width: 18px; height: 18px; margin: 0;
  border: 1.5px solid var(--border-strong); border-radius: 5px;
  background: var(--canvas); cursor: pointer; flex-shrink: 0;
  transition: background 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
}
.w-check input:hover { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.w-check input:checked {
  background: var(--accent) url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='3.2' stroke-linecap='round' stroke-linejoin='round'><polyline points='20 6 9 17 4 12'/></svg>") center/12px no-repeat;
  border-color: var(--accent);
}
.w-batch-bar {
  display: flex; align-items: center; gap: 14px; flex-wrap: wrap;
  margin-top: 12px; padding: 10px 14px;
  border: 1px solid var(--hairline); border-radius: var(--radius-md); background: var(--surface-soft);
}
.w-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.w-stem { font-size: 14px; font-weight: 600; line-height: 1.65; color: var(--ink); }
.w-ans { display: flex; gap: 16px; flex-wrap: wrap; }
.w-mine { color: var(--error); }
.w-right { color: var(--brand-green); font-weight: 500; }
.w-foot {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
  border-top: 1px solid var(--hairline-soft); padding-top: 8px;
}
.icon-btn {
  border: none; background: transparent; color: var(--stone);
  padding: 6px; border-radius: var(--radius-sm); display: flex; cursor: pointer;
}
.icon-btn:hover { background: var(--surface); color: var(--ink); }
.icon-btn.danger:hover { color: var(--error); background: rgba(255, 107, 107, 0.12); }

/* 分页（每页 10 / 20 / 30 条） */
.pager { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; margin-top: 14px; }
.pager-size { display: flex; align-items: center; gap: 10px; }
.pager-nav { display: flex; align-items: center; gap: 4px; }
.pager-btn {
  border: 1px solid var(--hairline); background: var(--canvas); color: var(--slate);
  padding: 6px; border-radius: var(--radius-sm); display: flex; cursor: pointer; transition: all 0.15s ease;
}
.pager-btn:hover:not(:disabled) { background: var(--surface); color: var(--ink); }
.pager-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.pager-num {
  min-width: 30px; height: 30px; border: none; background: transparent;
  color: var(--slate); font-size: 13px; font-weight: 500; border-radius: var(--radius-sm);
  cursor: pointer; transition: all 0.15s ease;
}
.pager-num:hover { background: var(--surface); color: var(--ink); }
.pager-num.active { background: var(--primary); color: var(--on-primary, #fff); }
.pager-dots { color: var(--stone); padding: 0 2px; font-size: 13px; }

/* 错题详情弹窗 */
.modal-lg { max-width: 640px; display: flex; flex-direction: column; gap: 12px; }
.wd-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.wd-foot {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
  border-top: 1px solid var(--hairline-soft); padding-top: 10px; margin-top: 2px;
}
.empty-tip { color: var(--stone); padding: 24px 0; text-align: center; }
.empty-state { text-align: center; padding: 56px 20px; color: var(--slate); }
.empty-ico {
  width: 56px; height: 56px; margin: 0 auto 12px; border-radius: var(--radius-lg);
  background: var(--tint-lavender); color: var(--primary);
  display: flex; align-items: center; justify-content: center;
}

/* 弹窗（危险按钮用全局 .btn-danger 软色样式） */
.modal-sm { max-width: 420px; }
.modal-sub { color: var(--slate); line-height: 1.7; }

@media (max-width: 760px) {
  .page { padding: 20px 16px 40px; }
  .filter-grid { grid-template-columns: 1fr; }
  .span-2 { grid-column: auto; }
  .f-row { grid-template-columns: 1fr; }
  .gen-row { flex-direction: column; align-items: stretch; }
  .gen-row .btn { width: 100%; justify-content: center; }
  .judge-list { flex-direction: column; }
  .judge-opt { max-width: none; }
  .rp-grid, .rp-grid.stacked { grid-template-columns: 1fr; }
  .q-nav-right { width: 100%; }
  .q-nav-right .btn { flex: 1; justify-content: center; }
  .w-filters .w-select { width: 100%; }
  .banner { flex-direction: column; align-items: stretch; }
}
</style>
