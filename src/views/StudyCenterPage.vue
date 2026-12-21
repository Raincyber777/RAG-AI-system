<script setup lang="ts">
/**
 * 学习中心：顶部导航三板块（课程表 / 学习计划 / 生成计划），切换丝滑过渡
 * - 课程表：自由大表格（行列可增删、单元格编辑、Excel 导入即覆盖、备份体系），生成计划会读这张表
 * - 学习计划：已生成计划的库（查看详情 / 打卡 / 删除），我的纪要页面同款交互
 * - 生成计划：素材纪要（单选必选）+ 起止日期 + 每天时长（小时/分钟，≤24h）
 *   → 可中断（abort），刷新不打断（后台继续生成，回来轮询认领）
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import AppIcon from '@/components/AppIcon.vue'
import {
  gridBackupApi,
  notesApi,
  studyApi,
  type ApiGridBackup,
  type ApiNote,
  type ApiStudyPlan,
  type ApiStudyProfile,
  type StudyGrid,
} from '@/api'

const TABS = [
  { key: 'grid', label: '课程表', icon: 'layers' },
  { key: 'library', label: '学习计划', icon: 'check' },
  { key: 'generate', label: '生成计划', icon: 'spark' },
] as const
const tab = ref<'grid' | 'library' | 'generate'>('grid')

// ---------- 学习画像（学习计划板块顶部速览） ----------
const profile = ref<ApiStudyProfile | null>(null)
const profileLoading = ref(true)
const weakPoints = computed(() => profile.value?.wrongbook.weak_points ?? [])
const wrongByCourse = computed(() => Object.entries(profile.value?.wrongbook.by_course ?? {}))
const wrongMax = computed(() => Math.max(...wrongByCourse.value.map(([, c]) => c), 1))
const coverageByCourse = computed(() => Object.entries(profile.value?.coverage.by_course ?? {}))

// ---------- 课程表：自由大表格 ----------
const grid = reactive<StudyGrid>({ headers: ['时间', '周一', '周二', '周三', '周四', '周五'], rows: [['第1节', '', '', '', '', '']] })
const gridLoading = ref(true)
const gridSaving = ref(false)
const gridDirty = ref(false)

function addGridColumn() {
  grid.headers.push(`列${grid.headers.length + 1}`)
  for (const row of grid.rows) row.push('')
}

function removeGridColumn(index: number) {
  if (grid.headers.length <= 1) return
  grid.headers.splice(index, 1)
  for (const row of grid.rows) row.splice(index, 1)
}

function addGridRow() {
  grid.rows.push(new Array(grid.headers.length).fill(''))
}

function removeGridRow(index: number) {
  grid.rows.splice(index, 1)
}

function onGridCell(r: number, c: number, value: string) {
  const row = grid.rows[r]
  if (row) row[c] = value
}

function normalizeGrid() {
  for (const row of grid.rows) {
    while (row.length < grid.headers.length) row.push('')
    if (row.length > grid.headers.length) row.length = grid.headers.length
  }
}

// 刷新保现场：编辑即存草稿，加载时草稿优先于服务端（保存成功后清草稿）
function saveGridDraft() {
  localStorage.setItem('grid-draft', JSON.stringify({ headers: grid.headers, rows: grid.rows }))
}

const autoSavedAt = ref('')

async function saveGrid(silent = true) {
  normalizeGrid()
  gridSaving.value = true
  try {
    const res = await studyApi.saveGrid({ headers: grid.headers, rows: grid.rows })
    grid.headers = res.grid.headers
    grid.rows = res.grid.rows
    localStorage.removeItem('grid-draft')
    gridDirty.value = false
    autoSavedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
  } catch {
    if (!silent) ElMessage.error('保存失败，请稍后再试')
  } finally {
    gridSaving.value = false
  }
}

// 自动保存：编辑停止 0.9 秒后静默落库（刷新原样恢复）；备份作为命名快照
let autoSaveTimer: number | null = null
watch(grid, () => {
  if (gridLoading.value) return
  gridDirty.value = true
  saveGridDraft()
  if (autoSaveTimer) window.clearTimeout(autoSaveTimer)
  autoSaveTimer = window.setTimeout(() => { void saveGrid(true) }, 900)
}, { deep: true })

async function loadGrid() {
  gridLoading.value = true
  try {
    const res = await studyApi.grid()
    grid.headers = res.grid.headers ?? grid.headers
    grid.rows = res.grid.rows ?? grid.rows
  } catch {
    /* 网络失败保留默认空表 */
  } finally {
    try {
      const draft = JSON.parse(localStorage.getItem('grid-draft') || 'null') as StudyGrid | null
      if (draft?.headers?.length) {
        grid.headers = draft.headers
        grid.rows = draft.rows
        gridDirty.value = true // 有未保存的本地修改（自动保存会落库）
      }
    } catch {
      /* 草稿损坏忽略 */
    }
    if (!grid.rows.length) addGridRow()
    gridLoading.value = false
  }
}

watch(grid, () => {
  if (!gridLoading.value) {
    gridDirty.value = true
    saveGridDraft()
  }
}, { deep: true })

function onImportExcel(file: File) {
  studyApi.importGrid(file)
    .then((res) => {
      grid.headers = res.grid.headers
      grid.rows = res.grid.rows
      localStorage.removeItem('grid-draft')
      gridDirty.value = false
      ElMessage.success('已导入并覆盖当前课表（想留存当前版本可先「备份课表」）')
    })
    .catch(() => ElMessage.error('导入失败：请上传 .xlsx 文件'))
  return false // 阻止 el-upload 自动上传的默认行为由 http-request 接管
}

// ---------- 课表备份 ----------
const backups = ref<ApiGridBackup[]>([])
const backupsDialog = ref(false)
const backupsLoading = ref(false)

async function refreshBackups() {
  backupsLoading.value = true
  try {
    backups.value = await gridBackupApi.list()
  } catch {
    ElMessage.error('备份列表加载失败')
  } finally {
    backupsLoading.value = false
  }
}

async function openBackups() {
  backupsDialog.value = true
  await refreshBackups()
}

async function createBackup() {
  let name = ''
  try {
    const { value } = await ElMessageBox.prompt(
      '备份会记录当前课表的完整内容，之后可以随时恢复。',
      '备份课表',
      {
        inputValue: `课表备份 ${new Date().toLocaleDateString('zh-CN')}`,
        inputPattern: /\S+/,
        inputErrorMessage: '名称不能为空',
        confirmButtonText: '确认备份',
        cancelButtonText: '取消',
      },
    )
    name = value.trim()
  } catch {
    return // 用户取消
  }
  try {
    const res = await gridBackupApi.create(name)
    ElMessage.success(res.overwritten ? `已覆盖旧命名备份「${name}」` : '备份成功')
    await refreshBackups()
  } catch (err) {
    const apiErr = err as { status?: number; data?: { code?: string; existing_id?: number }; message?: string }
    if (apiErr?.status === 409 && apiErr.data?.code === 'duplicate') {
      ElMessage.info(apiErr.message || '该表格已经备份过了')
      return
    }
    if (apiErr?.status === 409 && apiErr.data?.code === 'rename_confirm') {
      try {
        await ElMessageBox.confirm(
          `${apiErr.message}。要用新名字「${name}」覆盖这份旧备份吗？`,
          '表格此前已备份',
          { confirmButtonText: '覆盖旧命名', cancelButtonText: '不备份了', type: 'warning' },
        )
        await gridBackupApi.create(name, apiErr.data?.existing_id)
        ElMessage.success(`已用「${name}」覆盖旧备份`)
        await refreshBackups()
      } catch (confirmErr) {
        if (confirmErr !== 'cancel' && (confirmErr as Error)?.message) ElMessage.error((confirmErr as Error).message)
      }
      return
    }
    ElMessage.error(apiErr?.message || '备份失败，请稍后再试')
  }
}

async function useBackup(id: number) {
  try {
    const res = await gridBackupApi.use(id)
    grid.headers = res.grid.headers
    grid.rows = res.grid.rows
    localStorage.removeItem('grid-draft')
    gridDirty.value = false
    backupsDialog.value = false
    ElMessage.success('已用备份覆盖当前课表')
  } catch {
    ElMessage.error('恢复失败，请稍后再试')
  }
}

async function renameBackup(id: number, oldName: string) {
  try {
    const { value } = await ElMessageBox.prompt('修改备份名称', '重命名备份', {
      inputValue: oldName,
      inputPattern: /\S+/,
      inputErrorMessage: '名称不能为空',
      confirmButtonText: '确认',
      cancelButtonText: '取消',
    })
    await gridBackupApi.rename(id, value.trim())
    await refreshBackups()
    ElMessage.success('已重命名')
  } catch (err) {
    if ((err as Error)?.message && err !== 'cancel') ElMessage.error((err as Error).message)
  }
}

async function deleteBackup(id: number) {
  try {
    await ElMessageBox.confirm('删除后不可恢复，确定删除这份备份吗？', '删除备份', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      type: 'warning',
    })
    await gridBackupApi.remove(id)
    await refreshBackups()
    ElMessage.success('已删除')
  } catch (err) {
    if (err !== 'cancel' && (err as Error)?.message) ElMessage.error((err as Error).message)
  }
}

// ---------- 素材纪要（仅已成功生成的纪要，单选必选） ----------
const myNotes = ref<ApiNote[]>([])
const planNoteId = ref<number | null>(null)

// ---------- 生成计划（起止日期 + 时长 + 可中断 + 刷新保现场） ----------
const planStart = ref('')
const planEnd = ref('')
const planCourseFilter = ref('')
const planHours = ref(1)
const planMinutes = ref(30)
const plans = ref<ApiStudyPlan[]>([])
const generating = ref(false)
const planError = ref('')
const PLAN_STEPS = ['正在读取课表与错题本…', '正在分析素材纪要内容…', '正在按时间范围均匀编排阶段…', 'AI 正在综合数据撰写计划…']
const planStep = ref(0)
let planTimer: number | null = null

const planMinutesPerDay = computed(() => planHours.value * 60 + planMinutes.value)
const planSpanDays = computed(() => {
  if (!planStart.value || !planEnd.value) return 0
  const s = new Date(planStart.value).getTime()
  const e = new Date(planEnd.value).getTime()
  return Number.isNaN(s) || Number.isNaN(e) ? 0 : Math.floor((e - s) / 86400000) + 1
})
const courseOptions = computed(() => [...new Set(myNotes.value.map((n) => n.course))])
const themeOptions = computed(() => myNotes.value.filter((n) => !planCourseFilter.value || n.course === planCourseFilter.value))

// 刷新保现场：表单与生成态持久化
function persistPlanForm() {
  localStorage.setItem('plan-form', JSON.stringify({
    noteId: planNoteId.value, course: planCourseFilter.value,
    start: planStart.value, end: planEnd.value,
    hours: planHours.value, minutes: planMinutes.value,
  }))
}

function restorePlanForm() {
  try {
    const form = JSON.parse(localStorage.getItem('plan-form') || 'null') as
      { noteId?: number; course?: string; start?: string; end?: string; hours?: number; minutes?: number } | null
    if (!form) return
    if (form.noteId) planNoteId.value = form.noteId
    if (form.course) planCourseFilter.value = form.course
    if (form.start) planStart.value = form.start
    if (form.end) planEnd.value = form.end
    if (typeof form.hours === 'number') planHours.value = form.hours
    if (typeof form.minutes === 'number') planMinutes.value = form.minutes
  } catch {
    /* 损坏忽略 */
  }
}

let abort: AbortController | null = null

function startPlanSpin() {
  planStep.value = 0
  planTimer = window.setInterval(() => {
    planStep.value = Math.min(planStep.value + 1, PLAN_STEPS.length - 1)
  }, 4000)
}

function stopPlanSpin() {
  if (planTimer !== null) {
    window.clearInterval(planTimer)
    planTimer = null
  }
}

function validatePlanForm(): string {
  if (!planNoteId.value) return '请先选择素材纪要（只能选择已成功生成的纪要）'
  if (!planStart.value || !planEnd.value) return '请选择计划的开始与结束日期'
  if (planSpanDays.value < 1) return '结束日期不能早于开始日期'
  if (planSpanDays.value > 366) return '计划时间范围最长 366 天'
  if (planMinutesPerDay.value <= 0) return '每天时长不能为 0'
  if (planMinutesPerDay.value > 1440) return '每天时长最多 24 小时'
  return ''
}

async function generatePlan() {
  const problem = validatePlanForm()
  if (problem) {
    ElMessageBox.alert(problem, '无法开始生成', { confirmButtonText: '知道了', type: 'warning' })
    return
  }
  generating.value = true
  planError.value = ''
  persistPlanForm()
  localStorage.setItem('plan-gen', JSON.stringify({ ts: Date.now() }))
  startPlanSpin()
  abort = new AbortController()
  try {
    const plan = await studyApi.generatePlan({
      noteId: planNoteId.value!,
      startDate: planStart.value,
      endDate: planEnd.value,
      minutesPerDay: planMinutesPerDay.value,
    }, abort.signal)
    plans.value = [plan, ...plans.value]
    localStorage.removeItem('plan-gen')
    ElMessage.success('计划已生成，可在「学习计划」中查看')
    tab.value = 'library'
  } catch (err) {
    localStorage.removeItem('plan-gen')
    const apiErr = err as { name?: string; message?: string }
    if (apiErr?.name === 'AbortError') {
      ElMessageBox.alert('生成已被中断。', '已中断', { confirmButtonText: '知道了' })
    } else {
      ElMessage.error(apiErr?.message || '生成失败：模型或服务暂不可用，请稍后再试')
    }
  } finally {
    stopPlanSpin()
    generating.value = false
    abort = null
  }
}

function interruptPlan() {
  abort?.abort() // 触发 generatePlan 的 catch：恢复原样 + 「生成已被中断」弹窗
}

// 刷新保现场：页面刷新后若此前正在生成（后台仍会完成），恢复转圈并轮询认领新计划
let pollTimer: number | null = null

function resumeGenerating() {
  try {
    const state = JSON.parse(localStorage.getItem('plan-gen') || 'null') as { ts: number } | null
    if (!state || Date.now() - state.ts > 5 * 60 * 1000) {
      localStorage.removeItem('plan-gen')
      return
    }
    generating.value = true
    startPlanSpin()
    const knownIds = new Set(plans.value.map((p) => p.id))
    pollTimer = window.setInterval(async () => {
      if (Date.now() - state.ts > 6 * 60 * 1000) {
        stopResume()
        return
      }
      try {
        const list = await studyApi.plans()
        const fresh = list.find((p) => !knownIds.has(p.id))
        if (fresh) {
          stopResume()
          plans.value = [fresh, ...list.filter((p) => p.id !== fresh.id)]
          localStorage.removeItem('plan-gen')
          generating.value = false
          ElMessage.success('学习计划已在后台生成完成')
        }
      } catch {
        /* 轮询失败下一轮再试 */
      }
    }, 6000)
  } catch {
    localStorage.removeItem('plan-gen')
  }
}

function stopResume() {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer)
    pollTimer = null
  }
  stopPlanSpin()
  generating.value = false
}

watch([planNoteId, planCourseFilter, planStart, planEnd, planHours, planMinutes], persistPlanForm)

// ---------- 学习计划库（我的纪要页面同款交互：列表 + 详情） ----------
const selectedPlan = ref<ApiStudyPlan | null>(null)

function openPlan(plan: ApiStudyPlan) {
  selectedPlan.value = plan
}

function backToLibrary() {
  selectedPlan.value = null
}

const doneMap = reactive(new Map<string, Set<string>>())
const doneKey = (planId: number) => `study-done-${planId}`

function loadDone(planId: number): Set<string> {
  const key = doneKey(planId)
  if (!doneMap.has(key)) {
    try {
      doneMap.set(key, new Set(JSON.parse(localStorage.getItem(key) || '[]') as string[]))
    } catch {
      doneMap.set(key, new Set())
    }
  }
  return doneMap.get(key)!
}

function isDone(planId: number, label: string, index: number): boolean {
  return loadDone(planId).has(`${label}-${index}`)
}

function toggleDone(planId: number, label: string, index: number) {
  const set = loadDone(planId)
  const key = `${label}-${index}`
  if (set.has(key)) set.delete(key)
  else set.add(key)
  persistDone()
}

function persistDone() {
  for (const plan of plans.value) {
    const set = doneMap.get(doneKey(plan.id))
    if (set) localStorage.setItem(doneKey(plan.id), JSON.stringify([...set]))
  }
}

function planProgress(plan: ApiStudyPlan): number {
  const total = plan.days.reduce((sum, d) => sum + d.tasks.length, 0)
  if (!total) return 0
  const done = plan.days.reduce(
    (sum, d) => sum + d.tasks.filter((_, i) => isDone(plan.id, d.label, i)).length,
    0,
  )
  return Math.round((done / total) * 100)
}

async function removePlan(id: number) {
  try {
    await ElMessageBox.confirm('删除后不可恢复，确定删除这份学习计划吗？', '删除学习计划', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      type: 'warning',
    })
    await studyApi.removePlan(id)
    plans.value = plans.value.filter((p) => p.id !== id)
    if (selectedPlan.value?.id === id) selectedPlan.value = null
    doneMap.delete(String(id))
    persistDone()
    ElMessage.success('已删除')
  } catch (err) {
    if (err !== 'cancel' && (err as Error)?.message) ElMessage.error((err as Error).message)
  }
}

function fmtTime(value: string): string {
  return new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

onMounted(async () => {
  restorePlanForm()
  const jobs = [
    studyApi.profile().then((p) => (profile.value = p)).catch(() => {}),
    studyApi.plans().then((p) => {
      plans.value = p
      resumeGenerating()
    }).catch(() => {}),
    loadGrid(),
    notesApi.list().then((all) => {
      myNotes.value = all.filter((n) => n.status === 'done')
      if (!planNoteId.value && myNotes.value.length) planNoteId.value = myNotes.value[0]!.id
    }).catch(() => {}),
  ]
  await Promise.allSettled(jobs)
  profileLoading.value = false
})

onBeforeUnmount(() => {
  abort?.abort()
  stopResume()
  stopPlanSpin()
})
</script>

<template>
  <div class="page">
    <header class="page-head study-head">
      <div>
        <h1 class="h2">学习中心</h1>
        <p class="text-sm">课表、计划，和学习数据一站式管理</p>
      </div>
      <nav class="study-tabs">
        <button
          v-for="t in TABS"
          :key="t.key"
          class="study-tab"
          :class="{ active: tab === t.key }"
          type="button"
          @click="tab = t.key"
        >
          <AppIcon :name="t.icon" :size="16" />
          {{ t.label }}
        </button>
      </nav>
    </header>

    <Transition name="tab-fade" mode="out-in">
      <!-- ======== 课程表：自由大表格 ======== -->
      <section v-if="tab === 'grid'" key="grid" class="card tab-panel">
        <div class="panel-head">
          <div>
            <div class="h4">课程表</div>
            <div class="text-caption">行列都能加，单元格直接点着改；Excel 排好的课表一键导入即覆盖。{{ gridDirty ? '有未保存的修改。' : '' }}</div>
          </div>
          <div class="panel-actions">
            <el-upload :show-file-list="false" accept=".xlsx,.xlsm" :auto-upload="false" :on-change="(f: any) => f.raw && onImportExcel(f.raw)">
              <button class="btn btn-primary btn-sm" type="button">
                <AppIcon name="download" :size="13" style="margin-right: 5px" />
                导入 Excel
              </button>
            </el-upload>
            <button class="btn btn-secondary btn-sm" type="button" @click="createBackup">备份课表</button>
            <button class="btn btn-secondary btn-sm" type="button" @click="openBackups">查看备份</button>
            <button class="btn btn-secondary btn-sm" type="button" @click="addGridRow">＋ 添加行</button>
            <button class="btn btn-secondary btn-sm" type="button" @click="addGridColumn">＋ 添加列</button>
          </div>
        </div>

        <div v-if="gridLoading" class="text-caption">加载中…</div>
        <div v-else class="grid-scroll">
          <table class="grid-table">
            <thead>
              <tr>
                <th v-for="(h, c) in grid.headers" :key="'h' + c" class="grid-head-cell">
                  <input v-model="grid.headers[c]" class="grid-head-input" :placeholder="`列${c + 1}`" />
                  <button class="grid-del" type="button" title="删除此列" @click="removeGridColumn(c)">×</button>
                </th>
                <th class="grid-corner"></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, r) in grid.rows" :key="'r' + r">
                <td v-for="(cell, c) in row" :key="c" class="grid-cell">
                  <input :value="cell" class="grid-cell-input" placeholder="…" @input="onGridCell(r, c, ($event.target as HTMLInputElement).value)" />
                </td>
                <td class="grid-row-del">
                  <button class="grid-del" type="button" title="删除此行" @click="removeGridRow(r)">×</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="text-caption mt-sm">修改后自动保存{{ autoSavedAt ? `（已自动保存 ${autoSavedAt}）` : '' }}；「生成计划」里的 AI 会直接读这张表来排时间。</p>
      </section>

      <!-- ======== 学习计划：已生成计划库 ======== -->
      <section v-else-if="tab === 'library'" key="library" class="tab-panel">
        <section class="card profile-card">
          <div class="h4 mb-sm">学习画像</div>
          <div v-if="profileLoading" class="text-caption">加载中…</div>
          <template v-else-if="profile">
            <div class="profile-metrics">
              <div class="pm"><span class="pm-num">{{ profile.wrongbook.total }}</span><span class="pm-label">错题记录</span></div>
              <div class="pm"><span class="pm-num">{{ weakPoints.length }}</span><span class="pm-label">薄弱知识点</span></div>
              <div class="pm"><span class="pm-num">{{ coverageByCourse.length }}</span><span class="pm-label">覆盖课程</span></div>
              <div class="pm"><span class="pm-num">{{ profile.qa_total }}</span><span class="pm-label">累计提问</span></div>
            </div>
            <div v-if="weakPoints.length" class="profile-row">
              <span class="profile-key">薄弱知识点</span>
              <div class="weak-chips">
                <span v-for="w in weakPoints" :key="w.knowledge" class="tag tag-rose" :title="`错题 ${w.count} 次`">
                  {{ w.knowledge }}<em>×{{ w.count }}</em>
                </span>
              </div>
            </div>
            <div v-if="wrongByCourse.length" class="profile-row">
              <span class="profile-key">错题课程分布</span>
              <div class="mini-bars">
                <div v-for="[course, count] in wrongByCourse" :key="course" class="mini-bar-row">
                  <span class="mini-bar-name">{{ course }}</span>
                  <div class="mini-bar-track"><div class="mini-bar-fill" :style="{ width: (count / wrongMax) * 100 + '%' }"></div></div>
                  <span class="mini-bar-num">{{ count }}</span>
                </div>
              </div>
            </div>
          </template>
          <div v-else class="text-caption">暂无画像数据，先去上传材料、刷几道题吧</div>
        </section>

        <section class="card">
          <template v-if="selectedPlan">
            <button class="btn btn-secondary btn-sm" type="button" @click="backToLibrary">
              ← 返回列表
            </button>
            <div class="plan-card">
              <div class="plan-head">
                <div>
                  <div class="plan-summary">{{ selectedPlan.summary || '我的学习计划' }}</div>
                  <div class="text-caption">生成于 {{ fmtTime(selectedPlan.created_at) }}</div>
                </div>
                <div class="plan-head-right">
                  <el-progress type="dashboard" :percentage="planProgress(selectedPlan)" :width="56" :stroke-width="7" color="var(--accent)" />
                  <button class="plan-del" type="button" aria-label="删除计划" @click="removePlan(selectedPlan.id)">
                    <AppIcon name="trash" :size="16" />
                    删除
                  </button>
                </div>
              </div>
              <div class="plan-days">
                <div v-for="day in selectedPlan.days" :key="day.label" class="plan-day">
                  <div class="plan-day-head">
                    <span class="plan-day-label">{{ day.label }}</span>
                    <span class="plan-day-theme">{{ day.theme }}</span>
                  </div>
                  <label
                    v-for="(task, i) in day.tasks"
                    :key="i"
                    class="plan-task"
                    :class="{ done: isDone(selectedPlan.id, day.label, i) }"
                  >
                    <input type="checkbox" :checked="isDone(selectedPlan.id, day.label, i)" @change="toggleDone(selectedPlan.id, day.label, i)" />
                    <span class="plan-task-text">
                      {{ task.text }}
                      <em v-if="task.minutes" class="plan-task-min">约 {{ task.minutes }} 分钟</em>
                      <em v-if="task.ref" class="plan-task-ref">{{ task.ref }}</em>
                    </span>
                  </label>
                </div>
              </div>
            </div>
          </template>

          <template v-else>
            <div class="h4 mb-sm">已生成的学习计划</div>
            <div v-if="!plans.length" class="text-caption">还没有学习计划。去「生成计划」板块让 AI 排一份。</div>
            <div v-for="plan in plans" :key="plan.id" class="plan-row" @click="openPlan(plan)">
              <div class="plan-row-main">
                <div class="plan-summary">{{ plan.summary || '我的学习计划' }}</div>
                <div class="text-caption">{{ fmtTime(plan.created_at) }} · {{ plan.days.length }} 个阶段</div>
              </div>
              <div class="plan-row-side">
                <el-progress :percentage="planProgress(plan)" :stroke-width="9" color="var(--accent)" style="width: 170px" />
                <button class="plan-del" type="button" aria-label="删除计划" @click.stop="removePlan(plan.id)">
                  <AppIcon name="trash" :size="15" />
                </button>
              </div>
            </div>
          </template>
        </section>
      </section>

      <!-- ======== 生成计划：表单 + 可中断 + 刷新保现场 ======== -->
      <section v-else key="generate" class="card tab-panel">
        <div class="h4 mb-sm">生成学习计划</div>
        <p class="text-caption mb-sm">
          选一份已生成的纪要做素材，定好时间范围和每天投入，AI 会查你的课表和错题本后均匀排布整个时间范围。
        </p>

        <div class="field-label">所属课程（筛选）</div>
        <el-select v-model="planCourseFilter" clearable filterable placeholder="全部课程" style="width: 100%">
          <el-option v-for="c in courseOptions" :key="c" :value="c" :label="c" />
        </el-select>

        <div class="field-label mt-sm">课堂主题（选择纪要）</div>
        <el-select v-model="planNoteId" filterable placeholder="选择纪要" style="width: 100%">
          <el-option v-for="n in themeOptions" :key="n.id" :value="n.id" :label="n.title" />
        </el-select>

        <div class="field-label mt-sm">开始日期</div>
        <el-date-picker v-model="planStart" type="date" value-format="YYYY-MM-DD" placeholder="开始日期" style="width: 100%" />
        <div class="field-label mt-sm">结束日期</div>
        <el-date-picker v-model="planEnd" type="date" value-format="YYYY-MM-DD" placeholder="结束日期" style="width: 100%" />
        <p v-if="planSpanDays > 0" class="field-tip">共 {{ planSpanDays }} 天，AI 会把学习内容均匀分布到每个阶段（长跨度自动按周分阶段）。</p>

        <div class="field-label mt-sm">每天学习时长（最多 24 小时）</div>
        <div class="duration-row">
          <el-input-number v-model="planHours" :min="0" :max="24" /> 小时
          <el-input-number v-model="planMinutes" :min="0" :max="59" :step="5" /> 分钟
        </div>

        <div class="gen-actions">
          <button class="btn btn-primary gen-btn" type="button" :disabled="generating" @click="generatePlan">
            <AppIcon name="spark" :size="15" />
            {{ generating ? '生成中…' : '生成计划' }}
          </button>
          <button v-if="generating" class="btn btn-danger gen-btn interrupt-btn" type="button" @click="interruptPlan">
            中断生成
          </button>
        </div>
        <p v-if="generating" class="field-hint">{{ PLAN_STEPS[planStep] }}（页面刷新不会中断后台生成，回来会自动认领结果）</p>
        <p v-if="planError" class="field-hint error">{{ planError }}</p>
      </section>
    </Transition>

    <!-- 课表备份弹窗：查看 / 使用 / 重命名 / 删除 -->
    <el-dialog v-model="backupsDialog" title="课表备份" width="720px">
      <div v-if="backupsLoading" class="text-caption">加载中…</div>
      <div v-else-if="!backups.length" class="text-caption">还没有备份。点「备份课表」把当前课表存一份。</div>
      <div v-else class="backup-list">
        <div v-for="b in backups" :key="b.id" class="backup-row">
          <div class="backup-info">
            <div class="backup-name">{{ b.name }}</div>
            <div class="backup-meta">{{ fmtTime(b.created_at) }} · {{ b.row_count }} 行 × {{ b.headers.length }} 列</div>
          </div>
          <div class="backup-actions">
            <el-button type="primary" size="small" plain @click="useBackup(b.id)">使用</el-button>
            <el-button size="small" plain @click="renameBackup(b.id, b.name)">重命名</el-button>
            <el-button type="danger" size="small" plain @click="deleteBackup(b.id)">删除</el-button>
          </div>
        </div>
      </div>
      <template #footer>
        <el-button @click="backupsDialog = false">关闭</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.page { padding: 28px 32px 48px; max-width: 1200px; width: 100%; margin: 0 auto; }
.study-head { margin-bottom: 20px; padding-bottom: 6px; }
.study-tabs { display: flex; gap: 8px; margin-top: 18px; background: var(--bg-soft, #f7f7f5); padding: 6px; border-radius: 14px; width: fit-content; }
.study-tab { display: flex; align-items: center; gap: 7px; border: none; background: transparent; padding: 10px 24px; border-radius: 11px; font-size: 14.5px; font-weight: 600; color: var(--ink-2, #4b5563); cursor: pointer; transition: all 0.18s ease; }
.study-tab:hover { color: var(--brand, var(--accent)); }
.study-tab.active { background: var(--surface); color: var(--brand, var(--accent)); box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4); }
.tab-panel { margin: 0; }
.tab-fade-enter-active, .tab-fade-leave-active { transition: opacity 0.22s ease, transform 0.22s ease; }
.tab-fade-enter-from, .tab-fade-leave-to { opacity: 0; transform: translateY(10px); }
.panel-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 14px; flex-wrap: wrap; }
.panel-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.grid-scroll { overflow: auto; max-height: 580px; border: 1px solid var(--line, #e5e7eb); border-radius: 12px; }
.grid-table { border-collapse: collapse; width: 100%; min-width: 760px; }
.grid-table th, .grid-table td { border: 1px solid var(--line, #e5e7eb); padding: 0; position: relative; }
.grid-head-cell { background: var(--bg-soft, #f7f7f5); }
.grid-head-input { border: none; background: transparent; width: 100%; min-width: 160px; padding: 13px 16px; font-size: 14px; font-weight: 700; color: var(--ink); outline: none; }
.grid-cell-input { border: none; background: transparent; width: 100%; min-width: 160px; padding: 12px 16px; font-size: 14px; color: var(--ink); outline: none; }
.grid-table td { height: 46px; }
.grid-cell-input:focus, .grid-head-input:focus { background: var(--brand-soft, #f2f0ff); }
.grid-del { position: absolute; top: 2px; right: 2px; width: 20px; height: 20px; border: none; border-radius: 6px; background: transparent; color: var(--ink-2, #9ca3af); font-size: 15px; line-height: 1; cursor: pointer; opacity: 0; transition: opacity 0.12s; }
.grid-table th:hover .grid-del, .grid-table td:hover .grid-del { opacity: 1; }
.grid-del:hover { background: var(--danger-soft, rgba(255, 107, 107, 0.12)); color: var(--danger, #dc2626); }
.grid-corner { width: 26px; background: var(--bg-soft, #f7f7f5); }
.grid-row-del { width: 26px; text-align: center; background: var(--bg-soft, #f7f7f5); }
.grid-row-del .grid-del { position: static; opacity: 1; }
.mt-sm { margin-top: 10px; }
.profile-card { margin-bottom: 18px; }
.profile-metrics { display: flex; gap: 28px; margin-bottom: 14px; flex-wrap: wrap; }
.pm { display: flex; align-items: baseline; gap: 8px; }
.pm-num { font-size: 26px; font-weight: 800; letter-spacing: -0.5px; }
.pm-label { font-size: 13px; color: var(--ink-2, #6b7280); }
.profile-row { display: flex; gap: 14px; align-items: flex-start; margin-bottom: 10px; }
.profile-key { flex-shrink: 0; width: 96px; font-size: 13px; font-weight: 600; color: var(--ink-2, #374151); padding-top: 3px; }
.weak-chips { display: flex; flex-wrap: wrap; gap: 8px; }
.weak-chips .tag em { font-style: normal; opacity: 0.75; margin-left: 4px; font-size: 11px; }
.mini-bars { flex: 1; display: flex; flex-direction: column; gap: 6px; }
.mini-bar-row { display: flex; align-items: center; gap: 10px; }
.mini-bar-name { width: 110px; font-size: 12px; color: var(--ink-2, #374151); text-align: right; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mini-bar-track { flex: 1; height: 10px; background: var(--bg-soft, #f3f4f6); border-radius: 5px; overflow: hidden; }
.mini-bar-fill { height: 100%; background: var(--brand, var(--accent)); border-radius: 5px; }
.mini-bar-num { width: 26px; font-size: 12px; color: var(--ink-2, #6b7280); }
.plan-row { display: flex; justify-content: space-between; align-items: center; gap: 14px; border: 1px solid var(--line, #e5e7eb); border-radius: 14px; padding: 14px 18px; margin-bottom: 12px; cursor: pointer; transition: all 0.15s ease; }
.plan-row:hover { border-color: var(--brand, var(--accent)); box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35); }
.plan-row-main { min-width: 0; }
.plan-summary { font-size: 15px; font-weight: 700; }
.plan-row-side { display: flex; align-items: center; gap: 12px; flex-shrink: 0; }
.plan-del { display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--line, #e5e7eb); background: var(--surface); color: var(--danger, #dc2626); border-radius: 10px; padding: 8px 12px; font-size: 13px; cursor: pointer; white-space: nowrap; flex-shrink: 0; }
.plan-del:hover { background: var(--danger-soft, rgba(255, 107, 107, 0.12)); border-color: var(--danger, #dc2626); }
.plan-card { border: 1px solid var(--line, #e5e7eb); border-radius: 14px; padding: 16px 18px; margin-top: 12px; }
.plan-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 14px; margin-bottom: 12px; }
.plan-summary { font-size: 16px; font-weight: 700; }
.plan-head-right { display: flex; align-items: center; gap: 12px; }
.plan-days { display: flex; flex-direction: column; gap: 12px; }
.plan-day { background: var(--bg-soft, #f8fafc); border-radius: 12px; padding: 11px 14px; }
.plan-day-head { display: flex; gap: 10px; align-items: baseline; margin-bottom: 6px; flex-wrap: wrap; }
.plan-day-label { font-size: 13px; font-weight: 800; color: var(--brand, var(--accent)); white-space: nowrap; }
.plan-day-theme { font-size: 13px; font-weight: 600; }
.plan-task { display: flex; gap: 10px; align-items: flex-start; padding: 5px 0; cursor: pointer; }
.plan-task input { margin-top: 3px; accent-color: var(--brand, var(--accent)); }
.plan-task-text { font-size: 13px; line-height: 1.5; }
.plan-task.done .plan-task-text { text-decoration: line-through; opacity: 0.55; }
.plan-task-min, .plan-task-ref { font-style: normal; font-size: 11px; color: var(--ink-2, #6b7280); margin-left: 6px; }
.field-label { font-size: 13px; font-weight: 600; color: var(--ink-2, #374151); margin-bottom: 6px; margin-top: 14px; }
.mt-sm { margin-top: 12px; }
.field-hint { font-size: 12px; color: var(--ink-2, #6b7280); margin-top: 8px; }
.field-hint.error { color: var(--danger, #dc2626); }

/* EP 控件适配：单环跟随主题（默认灰环 / hover 蓝环 / 聚焦蓝环），压制 EP 自带白底与多环叠加 */
:deep(.el-select__wrapper),
:deep(.el-input__wrapper),
:deep(.el-date-editor.el-input__wrapper) {
  --el-fill-color-blank: transparent;
  --el-input-bg-color: transparent;
  --el-text-color-regular: var(--ink);
  color: var(--ink);
  background: transparent !important;
  border: none !important;
  outline: none !important;
  border-radius: 10px;
  box-shadow: 0 0 0 1px var(--hairline-strong) inset !important;
}
:deep(.el-select__wrapper.is-focused),
:deep(.el-select__wrapper.is-focused:hover),
:deep(.el-input__wrapper.is-focus),
:deep(.el-date-editor.el-input__wrapper.is-focus) {
  box-shadow: 0 0 0 1px var(--primary) inset !important;
}
:deep(.el-select__wrapper:hover:not(.is-focused)),
:deep(.el-input__wrapper:hover:not(.is-focus)) {
  box-shadow: 0 0 0 1px var(--steel) inset !important;
}
/* EP 新版选择器 / 数字步进器内嵌的输入层：一律去框去环——外层单环即唯一边框，消除双框 */
:deep(.el-select .el-input__wrapper),
:deep(.el-select .el-select__input),
:deep(.el-input-number .el-input__wrapper),
:deep(.el-select__wrapper.is-focused .el-select__input) {
  box-shadow: none !important;
  border: none !important;
  outline: none !important;
}
/* 数字步进器 −/+ 按钮：白底上要看得清边界，hover 给蓝色反馈 */
:deep(.el-input-number__decrease),
:deep(.el-input-number__increase) {
  background: var(--surface-soft) !important;
  color: var(--steel) !important;
}
:deep(.el-input-number__decrease:hover),
:deep(.el-input-number__increase:hover) {
  color: var(--primary) !important;
  background: var(--accent-soft) !important;
}
:deep(.el-input__inner) {
  color: var(--ink);
}
.duration-row { display: flex; align-items: center; gap: 10px; font-size: 13px; color: var(--ink-2, #374151); }
.gen-actions { display: flex; gap: 10px; margin-top: 16px; }
.gen-btn { flex: 1; padding: 12px; font-size: 15px; }
.interrupt-btn { flex: 0 0 140px; }
.mb-sm { margin-bottom: 12px; }
</style>

