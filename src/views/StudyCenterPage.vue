<script setup lang="ts">
/**
 * 学习中心：顶部导航三板块（课程表 / 学习计划 / AI 生成），切换丝滑过渡
 * - 课程表：自由大表格（表头/行列可增删、单元格编辑、Excel 导入、整表保存），AI 规划会读这张表
 * - 学习计划：学习画像速览 + AI 计划生成与打卡
 * - AI 生成：类 AI PPT 工具的独立工作台——纪要（可选）+ 需求描述 → Word/PPT/Excel 下载
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import AppIcon from '@/components/AppIcon.vue'
import {
  exportStudyFile,
  notesApi,
  studyApi,
  type ApiNote,
  type ApiStudyPlan,
  type ApiStudyProfile,
  type StudyExportKind,
  type StudyGrid,
} from '@/api'

const TABS = [
  { key: 'grid', label: '课程表', icon: 'layers' },
  { key: 'plan', label: '学习计划', icon: 'check' },
  { key: 'ai', label: 'AI 生成', icon: 'spark' },
] as const
const tab = ref<'grid' | 'plan' | 'ai'>('grid')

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

function addGridColumn() {
  const name = `列${grid.headers.length + 1}`
  grid.headers.push(name)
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
  // 行长度与表头对齐，避免历史数据错位
  for (const row of grid.rows) {
    while (row.length < grid.headers.length) row.push('')
    if (row.length > grid.headers.length) row.length = grid.headers.length
  }
}

async function saveGrid() {
  normalizeGrid()
  gridSaving.value = true
  try {
    const res = await studyApi.saveGrid({ headers: grid.headers, rows: grid.rows })
    grid.headers = res.grid.headers
    grid.rows = res.grid.rows
    ElMessage.success('课表已保存')
  } catch {
    ElMessage.error('保存失败，请稍后再试')
  } finally {
    gridSaving.value = false
  }
}

async function loadGrid() {
  gridLoading.value = true
  try {
    const res = await studyApi.grid()
    grid.headers = res.grid.headers ?? grid.headers
    grid.rows = res.grid.rows ?? grid.rows
    if (!grid.rows.length) addGridRow()
  } catch {
    /* 网络失败保留默认空表 */
  } finally {
    gridLoading.value = false
  }
}

function onImportExcel(file: File) {
  studyApi.importGrid(file)
    .then((res) => {
      grid.headers = res.grid.headers
      grid.rows = res.grid.rows
      ElMessage.success('导入成功，记得点「保存课表」')
    })
    .catch(() => ElMessage.error('导入失败：请上传 .xlsx 文件'))
  return false // 阻止 el-upload 自动上传的默认行为由 http-request 接管
}

// ---------- 学习计划 ----------
const plans = ref<ApiStudyPlan[]>([])
const planDays = ref(5)
const planMinutes = ref(90)
const generating = ref(false)
const PLAN_STEPS = ['正在读取课表与错题本…', '正在盘点已有纪要覆盖范围…', '正在核对每周安排…', 'AI 正在综合数据编排计划…']
const planStep = ref(0)
let planTimer: number | null = null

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

async function generatePlan() {
  if (generating.value) return
  generating.value = true
  startPlanSpin()
  try {
    const plan = await studyApi.generatePlan(planDays.value, planMinutes.value)
    plans.value = [plan, ...plans.value]
    ElMessage.success('计划已生成')
  } catch {
    ElMessage.error('生成失败：模型或服务暂不可用，请稍后再试')
  } finally {
    stopPlanSpin()
    generating.value = false
  }
}

async function removePlan(id: number) {
  await studyApi.removePlan(id)
  plans.value = plans.value.filter((p) => p.id !== id)
  doneMap.delete(String(id))
  persistDone()
}

// 打卡：按 planId 记「天-任务序号」集合，localStorage 持久化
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

function isDone(planId: number, day: number, index: number): boolean {
  return loadDone(planId).has(`${day}-${index}`)
}

function toggleDone(planId: number, day: number, index: number) {
  const set = loadDone(planId)
  const key = `${day}-${index}`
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
    (sum, d) => sum + d.tasks.filter((_, i) => isDone(plan.id, d.day, i)).length,
    0,
  )
  return Math.round((done / total) * 100)
}

function fmtTime(value: string): string {
  return new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

// ---------- AI 生成（独立工作台） ----------
const myNotes = ref<ApiNote[]>([])
const exportKind = ref<StudyExportKind>('pptx-report')
const exportNoteId = ref<number | null>(null)
const exportTopic = ref('')
const exporting = ref(false)

const KINDS: { kind: StudyExportKind; label: string; desc: string; icon: string }[] = [
  { kind: 'pptx-report', label: '汇报 PPT', desc: '自动排版封面与要点页', icon: 'layers' },
  { kind: 'docx-outline', label: '复习提纲 Word', desc: '章节化提纲，可直接打印', icon: 'file' },
  { kind: 'docx-report', label: '学习分析报告', desc: '基于你的错题与覆盖数据', icon: 'edit' },
  { kind: 'xlsx-wrongbook', label: '错题统计 Excel', desc: '错题明细/薄弱点/课表三张表', icon: 'chart' },
]

const needsSource = computed(() => exportKind.value !== 'xlsx-wrongbook')

async function doExport() {
  if (exporting.value) return
  const noteId = needsSource.value ? exportNoteId.value ?? undefined : undefined
  const topic = exportTopic.value.trim()
  if (!noteId && !topic && exportKind.value !== 'xlsx-wrongbook') {
    ElMessage.warning('选择一份纪要，或写几句需求描述')
    return
  }
  exporting.value = true
  try {
    await exportStudyFile(exportKind.value, { noteId, topic })
    ElMessage.success('已生成并开始下载')
  } catch (err) {
    ElMessage.error((err as Error).message || '导出失败，请稍后再试')
  } finally {
    exporting.value = false
  }
}

onMounted(async () => {
  const jobs = [
    studyApi.profile().then((p) => (profile.value = p)).catch(() => {}),
    studyApi.plans().then((p) => (plans.value = p)).catch(() => {}),
    loadGrid(),
    notesApi.list().then((all) => (myNotes.value = all)).catch(() => {}),
  ]
  await Promise.allSettled(jobs)
  profileLoading.value = false
})
</script>

<template>
  <div class="page">
    <header class="page-head">
      <div>
        <h1 class="h2">学习中心</h1>
        <p class="text-sm">课表、计划，和像 AI 助手一样帮你把想法变成文件</p>
      </div>
    </header>

    <!-- 顶部板块导航 -->
    <nav class="study-tabs">
      <button
        v-for="t in TABS"
        :key="t.key"
        class="study-tab"
        :class="{ active: tab === t.key }"
        type="button"
        @click="tab = t.key"
      >
        <AppIcon :name="t.icon" :size="15" />
        {{ t.label }}
      </button>
    </nav>

    <Transition name="tab-fade" mode="out-in">
      <!-- ======== 课程表：自由大表格 ======== -->
      <section v-if="tab === 'grid'" key="grid" class="card tab-panel">
        <div class="panel-head">
          <div>
            <div class="h4">课程表</div>
            <div class="text-caption">行列都能加，单元格直接点着改；Excel 排好的课表也能一键导入。</div>
          </div>
          <div class="panel-actions">
            <el-upload :show-file-list="false" accept=".xlsx,.xlsm" :auto-upload="false" :on-change="(f: any) => f.raw && onImportExcel(f.raw)">
              <el-button type="info" plain size="small">导入 Excel</el-button>
            </el-upload>
            <button class="btn btn-secondary btn-sm" type="button" @click="addGridColumn">＋ 添加列</button>
            <button class="btn btn-secondary btn-sm" type="button" @click="addGridRow">＋ 添加行</button>
            <button class="btn btn-primary btn-sm" type="button" :disabled="gridSaving" @click="saveGrid">
              {{ gridSaving ? '保存中…' : '保存课表' }}
            </button>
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
        <p class="text-caption mt-sm">保存后，「学习计划」里的 AI 会直接读这张表来排时间。</p>
      </section>

      <!-- ======== 学习计划 ======== -->
      <section v-else-if="tab === 'plan'" key="plan" class="tab-panel">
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
          <div class="h4 mb-sm">AI 学习计划</div>
          <p class="text-caption mb-sm">AI 会先查你的课表、错题本和纪要覆盖，再排出一份可直接执行的计划。</p>
          <div class="plan-controls">
            <label class="plan-ctl">
              <span>计划天数</span>
              <el-input-number v-model="planDays" :min="1" :max="14" />
            </label>
            <label class="plan-ctl">
              <span>每天时长（分钟）</span>
              <el-select v-model="planMinutes" style="width: 130px">
                <el-option v-for="m in [30, 45, 60, 90, 120]" :key="m" :value="m" :label="String(m)" />
              </el-select>
            </label>
            <button class="btn btn-primary" type="button" :disabled="generating" @click="generatePlan">
              <AppIcon name="spark" :size="15" />
              {{ generating ? '规划中…' : '生成计划' }}
            </button>
          </div>
          <p v-if="generating" class="field-hint">{{ PLAN_STEPS[planStep] }}</p>

          <div v-for="plan in plans" :key="plan.id" class="plan-card">
            <div class="plan-head">
              <div>
                <div class="plan-summary">{{ plan.summary || '我的学习计划' }}</div>
                <div class="text-caption">{{ fmtTime(plan.created_at) }} · {{ plan.days.length }} 天</div>
              </div>
              <div class="plan-head-right">
                <span class="tag tag-purple">完成 {{ planProgress(plan) }}%</span>
                <button class="icon-btn danger" type="button" aria-label="删除计划" @click="removePlan(plan.id)">
                  <AppIcon name="trash" :size="14" />
                </button>
              </div>
            </div>
            <div class="plan-days">
              <div v-for="day in plan.days" :key="day.day" class="plan-day">
                <div class="plan-day-head">
                  <span class="plan-day-num">第 {{ day.day }} 天</span>
                  <span class="plan-day-theme">{{ day.theme }}</span>
                </div>
                <label
                  v-for="(task, i) in day.tasks"
                  :key="i"
                  class="plan-task"
                  :class="{ done: isDone(plan.id, day.day, i) }"
                >
                  <input type="checkbox" :checked="isDone(plan.id, day.day, i)" @change="toggleDone(plan.id, day.day, i)" />
                  <span class="plan-task-text">
                    {{ task.text }}
                    <em v-if="task.minutes" class="plan-task-min">约 {{ task.minutes }} 分钟</em>
                    <em v-if="task.ref" class="plan-task-ref">{{ task.ref }}</em>
                  </span>
                </label>
              </div>
            </div>
          </div>
          <div v-if="!plans.length && !generating" class="text-caption">还没有计划。设定天数，点「生成计划」让 AI 排一份。</div>
        </section>
      </section>

      <!-- ======== AI 生成（独立工作台） ======== -->
      <section v-else key="ai" class="card tab-panel">
        <div class="h4 mb-sm">AI 生成</div>
        <p class="text-caption mb-sm">像 AI 文档助手一样：说清你要什么，选一份纪要当素材（也可以不选，纯靠需求描述），生成后自动下载。</p>

        <div class="kind-grid">
          <button
            v-for="k in KINDS"
            :key="k.kind"
            class="kind-card"
            :class="{ active: exportKind === k.kind }"
            type="button"
            @click="exportKind = k.kind"
          >
            <AppIcon :name="k.icon" :size="18" />
            <span class="kind-label">{{ k.label }}</span>
            <span class="kind-desc">{{ k.desc }}</span>
          </button>
        </div>

        <div v-if="needsSource" class="ai-form">
          <div class="field-label">素材纪要（可选，选了内容更贴合课堂）</div>
          <el-select v-model="exportNoteId" clearable filterable placeholder="选择纪要" style="width: 100%">
            <el-option v-for="n in myNotes" :key="n.id" :value="n.id" :label="`${n.course} · ${n.title}`" />
          </el-select>
          <div class="field-label mt-sm">需求描述</div>
          <el-input
            v-model="exportTopic"
            type="textarea"
            :rows="4"
            maxlength="1500"
            show-word-limit
            placeholder="例如：帮我做一份《数据库系统》第 5 讲 B+ 树的课堂汇报，10 页左右，面向同学讲解，最后加一页总结与提问。"
          />
          <p class="field-tip">纪要和需求描述可以只用一个，也可以组合：AI 会把两者结合着生成。</p>
        </div>
        <div v-else class="ai-form">
          <p class="field-tip">错题统计直接从你的学习数据聚合生成，无需描述。</p>
        </div>

        <button class="btn btn-primary gen-btn" type="button" :disabled="exporting" @click="doExport">
          <AppIcon name="spark" :size="15" />
          {{ exporting ? 'AI 生成中…（约 1~2 分钟）' : '生成并下载' }}
        </button>
      </section>
    </Transition>
  </div>
</template>

<style scoped>
.study-tabs { display: flex; gap: 8px; margin-bottom: 16px; background: var(--bg-soft, #f7f7f5); padding: 6px; border-radius: 14px; width: fit-content; }
.study-tab { display: flex; align-items: center; gap: 6px; border: none; background: transparent; padding: 9px 18px; border-radius: 10px; font-size: 14px; font-weight: 600; color: var(--ink-2, #4b5563); cursor: pointer; transition: all 0.18s ease; }
.study-tab:hover { color: var(--brand, #5645d4); }
.study-tab.active { background: #fff; color: var(--brand, #5645d4); box-shadow: 0 2px 8px rgba(17, 24, 39, 0.08); }
.tab-panel { margin: 0; }
.tab-fade-enter-active, .tab-fade-leave-active { transition: opacity 0.22s ease, transform 0.22s ease; }
.tab-fade-enter-from, .tab-fade-leave-to { opacity: 0; transform: translateY(10px); }
.panel-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 14px; flex-wrap: wrap; }
.panel-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.grid-scroll { overflow-x: auto; border: 1px solid var(--line, #e5e7eb); border-radius: 12px; }
.grid-table { border-collapse: collapse; width: 100%; min-width: 640px; }
.grid-table th, .grid-table td { border: 1px solid var(--line, #e5e7eb); padding: 0; position: relative; }
.grid-head-cell { background: var(--bg-soft, #f7f7f5); }
.grid-head-input { border: none; background: transparent; width: 100%; min-width: 110px; padding: 9px 12px; font-size: 13px; font-weight: 700; outline: none; }
.grid-cell-input { border: none; background: transparent; width: 100%; min-width: 110px; padding: 9px 12px; font-size: 13px; outline: none; }
.grid-cell-input:focus, .grid-head-input:focus { background: var(--brand-soft, #f2f0ff); }
.grid-del { position: absolute; top: 2px; right: 2px; width: 18px; height: 18px; border: none; border-radius: 6px; background: transparent; color: var(--ink-2, #9ca3af); font-size: 14px; line-height: 1; cursor: pointer; opacity: 0; transition: opacity 0.12s; }
.grid-table th:hover .grid-del, .grid-table td:hover .grid-del { opacity: 1; }
.grid-del:hover { background: var(--danger-soft, #fee2e2); color: var(--danger, #dc2626); }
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
.mini-bar-fill { height: 100%; background: var(--brand, #5645d4); border-radius: 5px; }
.mini-bar-num { width: 26px; font-size: 12px; color: var(--ink-2, #6b7280); }
.plan-controls { display: flex; gap: 12px; align-items: flex-end; flex-wrap: wrap; margin-bottom: 12px; }
.plan-ctl { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--ink-2, #374151); }
.field-hint { font-size: 12px; color: var(--ink-2, #6b7280); margin-top: 8px; }
.plan-card { border: 1px solid var(--line, #e5e7eb); border-radius: 14px; padding: 14px 16px; margin-top: 12px; }
.plan-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; margin-bottom: 10px; }
.plan-summary { font-size: 15px; font-weight: 700; }
.plan-head-right { display: flex; align-items: center; gap: 8px; }
.plan-days { display: flex; flex-direction: column; gap: 12px; }
.plan-day { background: var(--bg-soft, #f8fafc); border-radius: 12px; padding: 10px 14px; }
.plan-day-head { display: flex; gap: 10px; align-items: baseline; margin-bottom: 6px; }
.plan-day-num { font-size: 13px; font-weight: 800; color: var(--brand, #5645d4); white-space: nowrap; }
.plan-day-theme { font-size: 13px; font-weight: 600; }
.plan-task { display: flex; gap: 10px; align-items: flex-start; padding: 5px 0; cursor: pointer; }
.plan-task input { margin-top: 3px; accent-color: var(--brand, #5645d4); }
.plan-task-text { font-size: 13px; line-height: 1.5; }
.plan-task.done .plan-task-text { text-decoration: line-through; opacity: 0.55; }
.plan-task-min, .plan-task-ref { font-style: normal; font-size: 11px; color: var(--ink-2, #6b7280); margin-left: 6px; }
.kind-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-bottom: 16px; }
.kind-card { display: flex; flex-direction: column; gap: 4px; align-items: flex-start; text-align: left; border: 1.5px solid var(--line, #e5e7eb); background: #fff; border-radius: 14px; padding: 14px 16px; cursor: pointer; transition: all 0.15s ease; color: var(--ink, #1f2937); }
.kind-card:hover { border-color: var(--brand, #5645d4); transform: translateY(-1px); }
.kind-card.active { border-color: var(--brand, #5645d4); background: var(--brand-soft, #f2f0ff); }
.kind-label { font-size: 14px; font-weight: 700; }
.kind-desc { font-size: 12px; color: var(--ink-2, #6b7280); }
.ai-form { margin-bottom: 14px; }
.field-label { font-size: 13px; font-weight: 600; color: var(--ink-2, #374151); margin-bottom: 6px; }
.field-tip { font-size: 12px; color: var(--ink-2, #9ca3af); margin-top: 6px; }
.gen-btn { width: 100%; padding: 12px; font-size: 15px; }
</style>
