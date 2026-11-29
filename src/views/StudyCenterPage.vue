<script setup lang="ts">
/**
 * 学习中心：学习画像（错题/覆盖/活跃度）+ 每周课表 + AI 学习计划
 * - 画像与课表来自 /study/* 实时聚合；计划由后端 Agent 调用工具（查错题/纪要覆盖/课表）后生成
 * - 打卡状态存 localStorage（key=study-done-{planId}，值=「天-序号」集合），刷新保现场
 */
import { computed, onMounted, reactive, ref } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import {
  exportStudyFile,
  notesApi,
  studyApi,
  type ApiNote,
  type ApiStudyPlan,
  type ApiStudyProfile,
  type ApiTimetableSlot,
  type StudyExportKind,
} from '@/api'

const WEEKDAYS = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const

// ---------- 学习画像 ----------
const profile = ref<ApiStudyProfile | null>(null)
const profileLoading = ref(true)
const weakPoints = computed(() => profile.value?.wrongbook.weak_points ?? [])
const wrongByCourse = computed(() => Object.entries(profile.value?.wrongbook.by_course ?? {}))
const wrongMax = computed(() => Math.max(...wrongByCourse.value.map(([, c]) => c), 1))
const coverageByCourse = computed(() => Object.entries(profile.value?.coverage.by_course ?? {}))

// ---------- 每周课表 ----------
const slots = ref<ApiTimetableSlot[]>([])
const slotsByDay = computed(() =>
  [1, 2, 3, 4, 5, 6, 7]
    .map((d) => ({ day: d, items: slots.value.filter((s) => s.weekday === d) }))
    .filter((g) => g.items.length),
)
const slotForm = reactive({ weekday: 1, start_time: '08:00', end_time: '09:40', course: '', location: '' })
const slotError = ref('')

async function addSlot() {
  slotError.value = ''
  if (!slotForm.course.trim()) {
    slotError.value = '请填写课程名'
    return
  }
  if (slotForm.end_time <= slotForm.start_time) {
    slotError.value = '结束时间需晚于开始时间'
    return
  }
  try {
    const created = await studyApi.addSlot({ ...slotForm, course: slotForm.course.trim() })
    slots.value = [...slots.value, created].sort((a, b) => a.weekday - b.weekday || a.start_time.localeCompare(b.start_time))
    slotForm.course = ''
    slotForm.location = ''
  } catch {
    slotError.value = '添加失败，请稍后再试'
  }
}

async function removeSlot(id: number) {
  await studyApi.removeSlot(id)
  slots.value = slots.value.filter((s) => s.id !== id)
}

// ---------- AI 学习计划 ----------
const plans = ref<ApiStudyPlan[]>([])
const planDays = ref(5)
const planMinutes = ref(90)
const generating = ref(false)
const planError = ref('')
const PLAN_STEPS = ['正在读取错题本与薄弱知识点…', '正在盘点已有纪要覆盖范围…', '正在核对每周课表安排…', 'AI 正在综合数据编排计划…']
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
  planError.value = ''
  startPlanSpin()
  try {
    const plan = await studyApi.generatePlan(planDays.value, planMinutes.value)
    plans.value = [plan, ...plans.value]
  } catch (err) {
    planError.value = err instanceof Error && err.message ? err.message : '生成失败，请稍后再试'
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

// ---------- AI 导出（Word 提纲 / PPT 汇报 / 分析报告 / Excel 统计） ----------
const myNotes = ref<ApiNote[]>([])
const exportNoteId = ref<number | null>(null)
const exporting = ref<StudyExportKind | null>(null)
const exportError = ref('')

const EXPORTS: { kind: StudyExportKind; label: string; icon: string; needsNote: boolean }[] = [
  { kind: 'docx-outline', label: '复习提纲 Word', icon: 'file', needsNote: true },
  { kind: 'pptx-report', label: '汇报 PPT', icon: 'layers', needsNote: true },
  { kind: 'docx-report', label: '学习分析报告', icon: 'edit', needsNote: false },
  { kind: 'xlsx-wrongbook', label: '错题统计 Excel', icon: 'chart', needsNote: false },
]

async function doExport(item: (typeof EXPORTS)[number]) {
  if (exporting.value) return
  if (item.needsNote && !exportNoteId.value) {
    exportError.value = '先选择一份纪要再导出'
    return
  }
  exporting.value = item.kind
  exportError.value = ''
  try {
    await exportStudyFile(item.kind, item.needsNote ? exportNoteId.value! : undefined)
  } catch (err) {
    exportError.value = (err as Error).message || '导出失败，请稍后再试'
  } finally {
    exporting.value = null
  }
}

onMounted(async () => {
  const jobs = [
    studyApi.profile().then((p) => (profile.value = p)).catch(() => {}),
    studyApi.timetable().then((s) => (slots.value = s)).catch(() => {}),
    studyApi.plans().then((p) => (plans.value = p)).catch(() => {}),
    notesApi.list().then((all) => {
      myNotes.value = all
      if (all.length) exportNoteId.value = all[0]!.id
    }).catch(() => {}),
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
        <p class="text-sm">你的学习画像、每周课表，和一份 AI 帮你排好的计划</p>
      </div>
    </header>

    <!-- 学习画像 -->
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
        <div class="profile-rows">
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
          <div v-if="coverageByCourse.length" class="profile-row">
            <span class="profile-key">纪要覆盖课程</span>
            <div class="weak-chips">
              <span v-for="[course, count] in coverageByCourse" :key="course" class="tag tag-purple">{{ course }}<em>×{{ count }}</em></span>
            </div>
          </div>
        </div>
      </template>
      <div v-else class="text-caption">暂无画像数据，先去上传材料、刷几道题吧</div>
    </section>

    <div class="split-grid">
      <!-- 每周课表 -->
      <section class="card">
        <div class="h4 mb-sm">每周课表</div>
        <div v-if="slotsByDay.length" class="slot-groups">
          <div v-for="group in slotsByDay" :key="group.day" class="slot-group">
            <span class="slot-day">{{ WEEKDAYS[group.day] }}</span>
            <div class="slot-items">
              <div v-for="slot in group.items" :key="slot.id" class="slot-item">
                <span class="slot-time">{{ slot.start_time }}–{{ slot.end_time }}</span>
                <span class="slot-course">{{ slot.course }}</span>
                <span v-if="slot.location" class="slot-loc">{{ slot.location }}</span>
                <button class="icon-btn danger" type="button" aria-label="删除该时段" @click="removeSlot(slot.id)">
                  <AppIcon name="trash" :size="14" />
                </button>
              </div>
            </div>
          </div>
        </div>
        <div v-else class="text-caption mb-sm">还没添加课程。填几门课，AI 排计划时会避开上课时间。</div>
        <div class="slot-form">
          <select v-model.number="slotForm.weekday" class="input" aria-label="星期">
            <option v-for="label in WEEKDAYS.slice(1)" :key="label" :value="WEEKDAYS.indexOf(label)">{{ label }}</option>
          </select>
          <input v-model="slotForm.start_time" type="time" class="input" aria-label="开始时间" />
          <input v-model="slotForm.end_time" type="time" class="input" aria-label="结束时间" />
          <input v-model="slotForm.course" class="input" placeholder="课程名" maxlength="50" />
          <input v-model="slotForm.location" class="input" placeholder="地点（选填）" maxlength="50" />
          <button class="btn btn-primary btn-sm" type="button" @click="addSlot">添加</button>
        </div>
        <p v-if="slotError" class="field-hint error">{{ slotError }}</p>
      </section>

      <!-- AI 导出 -->
      <section class="card">
        <div class="h4 mb-sm">AI 导出</div>
        <p class="text-caption mb-sm">纪要一键变提纲和幻灯，学习数据导出成表格。</p>
        <label class="plan-ctl mb-sm">
          <span>选择纪要（提纲 / PPT 用）</span>
          <select v-model.number="exportNoteId" class="input export-select">
            <option v-for="n in myNotes" :key="n.id" :value="n.id">{{ n.course }} · {{ n.title }}</option>
          </select>
        </label>
        <div class="export-btns">
          <button
            v-for="item in EXPORTS"
            :key="item.kind"
            class="btn btn-secondary btn-sm"
            type="button"
            :disabled="exporting !== null"
            @click="doExport(item)"
          >
            <AppIcon :name="item.icon" :size="14" />
            {{ exporting === item.kind ? '生成中…' : item.label }}
          </button>
        </div>
        <p v-if="exportError" class="field-hint error">{{ exportError }}</p>
      </section>

      <!-- AI 学习计划 -->
      <section class="card">
        <div class="h4 mb-sm">AI 学习计划</div>
        <p class="text-caption mb-sm">AI 会先查你的错题本、纪要覆盖和课表，再排出一份可直接执行的计划。</p>
        <div class="plan-controls">
          <label class="plan-ctl">
            <span>计划天数</span>
            <input v-model.number="planDays" type="number" min="1" max="14" class="input" />
          </label>
          <label class="plan-ctl">
            <span>每天时长（分钟）</span>
            <select v-model.number="planMinutes" class="input">
              <option :value="30">30</option>
              <option :value="45">45</option>
              <option :value="60">60</option>
              <option :value="90">90</option>
              <option :value="120">120</option>
            </select>
          </label>
          <button class="btn btn-primary" type="button" :disabled="generating" @click="generatePlan">
            <AppIcon name="spark" :size="15" />
            {{ generating ? '规划中…' : '生成计划' }}
          </button>
        </div>
        <p v-if="generating" class="field-hint">{{ PLAN_STEPS[planStep] }}</p>
        <p v-if="planError" class="field-hint error">{{ planError }}</p>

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
                <input
                  type="checkbox"
                  :checked="isDone(plan.id, day.day, i)"
                  @change="toggleDone(plan.id, day.day, i)"
                />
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
    </div>
  </div>
</template>

<style scoped>
.profile-card { margin-bottom: 18px; }
.profile-metrics { display: flex; gap: 28px; margin-bottom: 14px; flex-wrap: wrap; }
.pm { display: flex; align-items: baseline; gap: 8px; }
.pm-num { font-size: 26px; font-weight: 800; letter-spacing: -0.5px; }
.pm-label { font-size: 13px; color: var(--ink-2, #6b7280); }
.profile-rows { display: flex; flex-direction: column; gap: 12px; }
.profile-row { display: flex; gap: 14px; align-items: flex-start; }
.profile-key { flex-shrink: 0; width: 96px; font-size: 13px; font-weight: 600; color: var(--ink-2, #374151); padding-top: 3px; }
.weak-chips { display: flex; flex-wrap: wrap; gap: 8px; }
.weak-chips .tag em { font-style: normal; opacity: 0.75; margin-left: 4px; font-size: 11px; }
.mini-bars { flex: 1; display: flex; flex-direction: column; gap: 6px; }
.mini-bar-row { display: flex; align-items: center; gap: 10px; }
.mini-bar-name { width: 110px; font-size: 12px; color: var(--ink-2, #374151); text-align: right; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mini-bar-track { flex: 1; height: 10px; background: var(--bg-soft, #f3f4f6); border-radius: 5px; overflow: hidden; }
.mini-bar-fill { height: 100%; background: var(--brand, #5645d4); border-radius: 5px; }
.mini-bar-num { width: 26px; font-size: 12px; color: var(--ink-2, #6b7280); }
.split-grid { display: grid; grid-template-columns: 1fr 1.4fr; gap: 18px; align-items: start; }
@media (max-width: 900px) { .split-grid { grid-template-columns: 1fr; } }
.slot-groups { display: flex; flex-direction: column; gap: 12px; margin-bottom: 14px; }
.slot-group { display: flex; gap: 12px; align-items: flex-start; }
.slot-day { flex-shrink: 0; width: 40px; font-size: 13px; font-weight: 700; padding-top: 6px; }
.slot-items { flex: 1; display: flex; flex-direction: column; gap: 6px; }
.slot-item { display: flex; align-items: center; gap: 10px; background: var(--bg-soft, #f8fafc); border-radius: 10px; padding: 7px 12px; }
.slot-time { font-size: 12px; color: var(--ink-2, #6b7280); font-variant-numeric: tabular-nums; }
.slot-course { font-size: 13px; font-weight: 600; flex: 1; }
.slot-loc { font-size: 12px; color: var(--ink-2, #6b7280); }
.slot-form { display: grid; grid-template-columns: 72px 1fr 1fr 1.4fr 1.2fr auto; gap: 8px; align-items: center; }
@media (max-width: 700px) { .slot-form { grid-template-columns: 1fr 1fr; } }
.field-hint { font-size: 12px; color: var(--ink-2, #6b7280); margin-top: 8px; }
.field-hint.error { color: var(--danger, #dc2626); }
.plan-controls { display: flex; gap: 12px; align-items: flex-end; flex-wrap: wrap; margin-bottom: 12px; }
.plan-ctl { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--ink-2, #374151); }
.plan-ctl .input { width: 110px; }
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
.export-select { width: 100%; max-width: 320px; }
.export-btns { display: flex; flex-wrap: wrap; gap: 8px; }
.mb-sm { margin-bottom: 12px; }
</style>
