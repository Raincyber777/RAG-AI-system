<script setup lang="ts">
/**
 * 数据看板：学习数据总览（全部实时数据）
 * - 指标卡：课堂总数 / 累计追问 / 练习题量 / 错题记录
 * - 每日追问趋势（近 14 天折线）· 上传类型占比（环形）· 高频知识点 TOP10（条形）· 热门追问词云
 * 以上均来自 /stats/summary/ 个人统计的实时聚合，无数据时展示空态提示
 */
import { ref, computed, nextTick, onMounted, onBeforeUnmount } from 'vue'
import * as echarts from 'echarts'
import AppIcon from '@/components/AppIcon.vue'
import { theme, chartColors, CHART_COLORS } from '@/utils/theme'
import { watch as vueWatch } from 'vue'
import { statsApi, type DashboardCharts } from '@/api'
import { isGuest } from '@/store/auth'

// ---------- 指标卡（数值来自 /stats/summary/ 个人统计，未加载 / 加载失败时按 0 展示） ----------
const metrics = ref([
  { label: '课堂总数', value: '0', unit: '节', delta: '我的全部课堂纪要', tint: 'tint-lavender', icon: 'book' },
  { label: '累计追问', value: '0', unit: '次', delta: '全部课堂问答记录', tint: 'tint-lavender', icon: 'headphones' },
  { label: '练习题量', value: '0', unit: '题', delta: '题库中的自创题总数', tint: 'tint-lavender', icon: 'edit' },
  { label: '错题记录', value: '0', unit: '题', delta: '错题本中的待巩固题目', tint: 'tint-lavender', icon: 'flag' },
])

// ---------- 图表实时数据（summary 返回的 charts 聚合；null = 未加载 / 加载失败 → 空态） ----------
const chartsData = ref<DashboardCharts | null>(null)
const trendDelta = computed(() => chartsData.value?.trend_delta ?? null)
const trendEmpty = computed(() => !chartsData.value || chartsData.value.daily.every((d) => !d.count))
const pieEmpty = computed(() => !chartsData.value || chartsData.value.materials.every((m) => !m.value))
const barEmpty = computed(() => !chartsData.value || !chartsData.value.top_points.length)
const cloudEmpty = computed(() => !chartsData.value || !chartsData.value.cloud.length)

const NOTION_PALETTE = ['#315EFB', '#7666D8', '#14B8A6', '#D9A441', '#94A3B8', '#64748B']

/** hex → rgba（带 alpha），echarts 渐变用（echarts 不识别 CSS color-mix） */
function accentRgba(a: number) {
  const h = chartColors().accent.replace('#', '')
  const r = parseInt(h.slice(0, 2), 16)
  const g = parseInt(h.slice(2, 4), 16)
  const b = parseInt(h.slice(4, 6), 16)
  return `rgba(${r},${g},${b},${a})`
}

/** tooltip 跟随主题（暗色下深底浅字，浅色白底深字） */
function tooltipStyle() {
  const cc = chartColors()
  return {
    backgroundColor: cc.card,
    borderColor: cc.border,
    textStyle: { color: cc.label },
  }
}

// 词云：字号按「行模拟 + 二分搜索」精确求解——模拟浏览器逐词换行，找到能装进固定
// 高度的最大字号上限（fMax），冷词按比例取小号；重要程度（命中占比）决定每个词的
// 字号、颜色深浅与字重——热度越高字号越大、颜色越深、字重越粗
const CLOUD_TIERS = CHART_COLORS.dark.cloud
const cloudW = ref(312) // 词云内容区宽度（fitCloud 实测回填，初始为 1200 版心的估算值）
const cloudWords = computed(() => {
  const list = [...(chartsData.value?.cloud ?? [])].sort((a, b) => b.count - a.count)
  const max = Math.max(...list.map((w) => w.count), 1)
  const W = Math.max(220, cloudW.value)
  const H = Math.max(160, cloudHeight.value - 14)
  const GAP_X = 14
  const ROW_LH = 1.28
  const ROW_GAP = 6
  const PAD_Y = 10
  const FONT_MIN = 11.5 // 可读性下限：冷词不小于此（词云层级比会随空间自动收紧）
  // 逐字符估宽：CJK 全宽 1.0em，拉丁/数字/半角标点 ≈ 0.58em（估算与真实渲染接近）
  const textW = (t: string, f: number) => {
    let w = 0
    for (const ch of t) w += (/[⺀-鿿豈-﫿！-～　-〿]/.test(ch) ? 1 : 0.58) * f
    return w
  }
  // 给定最大字号 fMax（冷词字号按占比插值但不低于下限），模拟换行估算总高度
  const estHeight = (fMax: number) => {
    let lines = 1
    let x = 0
    for (const w of list) {
      const f = Math.max(FONT_MIN, fMax * (0.62 + (w.count / max) * 0.38))
      const wd = textW(w.text, f)
      if (x > 0 && x + GAP_X + wd > W) { lines++; x = Math.min(wd, W) }
      else x = x > 0 ? x + GAP_X + wd : wd
    }
    return lines * fMax * ROW_LH + (lines - 1) * ROW_GAP + PAD_Y
  }
  // 二分搜索最大的可行 fMax（估算高度恰好 ≤ 容器高度）
  let lo = 11
  let hi = 26
  for (let i = 0; i < 10; i++) {
    const mid = (lo + hi) / 2
    if (estHeight(mid) <= H) lo = mid
    else hi = mid
  }
  const fMax = Math.max(FONT_MIN, lo)
  const fMin = Math.max(FONT_MIN, fMax * 0.62)
  return list.map((w) => {
    const heat = w.count / max
    const tier = heat > 0.6 ? 0 : heat > 0.35 ? 1 : heat > 0.15 ? 2 : 3
    return {
      t: w.text,
      s: Math.round(Math.max(FONT_MIN, fMin + heat * (fMax - fMin))),
      c: chartColors().cloud[tier]!,
      bold: heat > 0.35,
    }
  })
})

// 条形图高度随数据行数自适应：高频知识点卡片底部贴住内容，不再被词云撑高留白
const barRows = computed(() => chartsData.value?.top_points.length ?? 0)
const barHeight = computed(() => (barRows.value ? Math.max(120, Math.min(260, barRows.value * 30 + 12)) : 260))
const cloudHeight = computed(() => barHeight.value)

// 词云溢出自适应兜底：外层固定高度居中裁切，内层（测量目标，顶端对齐）scrollHeight 即真实内容
// 高度——此前直接量居中容器，顶部溢出不计入 scrollHeight，导致首尾行永远裁半个词。
// 同时实测容器宽度回填 cloudW（响应式下宽度变化带动字号重算）。
// 双 rAF 二次测量：首帧布局（字体/图表挂载）可能晚于首次测量，最后一帧后再确认一次
const cloudRef = ref<HTMLDivElement>()
const cloudScale = ref(1)
function fitCloud() {
  const inner = cloudRef.value
  const outer = inner?.parentElement
  if (!inner || !outer) return
  if (outer.clientWidth) cloudW.value = outer.clientWidth
  const avail = outer.clientHeight
  const need = inner.scrollHeight
  cloudScale.value = need > avail && need > 0 ? Math.max(0.6, (avail / need) * 0.98) : 1
}
function fitCloudSoon() {
  void nextTick(() => {
    fitCloud()
    requestAnimationFrame(() => requestAnimationFrame(fitCloud))
  })
}
vueWatch(cloudWords, fitCloudSoon)

// ---------- ECharts：先建空实例保证布局，真实数据由 applyCharts 灌入 ----------
const trendRef = ref<HTMLDivElement>()
const pieRef = ref<HTMLDivElement>()
const barRef = ref<HTMLDivElement>()
let charts: echarts.ECharts[] = []

function initCharts() {
  if (trendRef.value) charts.push(echarts.init(trendRef.value))
  if (pieRef.value) charts.push(echarts.init(pieRef.value))
  if (barRef.value) charts.push(echarts.init(barRef.value))
}

function applyCharts(d: DashboardCharts) {
  const [trend, pie, bar] = charts

  // 折线：每日追问量趋势（近 14 天，缺的日子已由后端补 0）
  trend?.setOption({
    grid: { top: 36, left: 44, right: 16, bottom: 28 },
    tooltip: { trigger: 'axis', ...tooltipStyle() },
    xAxis: { type: 'category', data: d.daily.map((p) => p.date), axisLine: { lineStyle: { color: chartColors().grid } }, axisLabel: { color: chartColors().axis } },
    yAxis: { type: 'value', minInterval: 1, splitLine: { lineStyle: { color: chartColors().grid } }, axisLabel: { color: chartColors().axis } },
    series: [
      {
        name: '追问量',
        type: 'line',
        data: d.daily.map((p) => p.count),
        smooth: true,
        symbolSize: 7,
        lineStyle: { width: 3, color: chartColors().accent },
        itemStyle: { color: chartColors().accent },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: accentRgba(0.25) },
            { offset: 1, color: accentRgba(0.02) },
          ]),
        },
      },
    ],
  })

  // 环形：上传材料类型占比（0 值类不进图，避免空扇区与图例噪音）。
  // 无任何数据时清空画布不渲染圆环——空态提示文字单独展示，不再出现灰色占位圆圈
  if (!d.materials.some((m) => m.value > 0)) {
    pie?.clear()
  } else {
    pie?.setOption({
      tooltip: { trigger: 'item', formatter: '{b}: {c} 份 ({d}%)', ...tooltipStyle() },
      legend: { bottom: 0, icon: 'circle', textStyle: { color: chartColors().label, fontSize: 12 } },
      color: NOTION_PALETTE,
      series: [
        {
          type: 'pie',
          radius: ['52%', '74%'],
          center: ['50%', '44%'],
          itemStyle: { borderColor: chartColors().border, borderWidth: 2, borderRadius: 6 },
          label: { show: false },
          data: d.materials.filter((m) => m.value > 0),
        },
      ],
    })
  }

  // 条形：高频知识点 TOP10（标签超长截短，完整名看 tooltip）
  bar?.setOption({
    grid: { top: 8, left: 104, right: 30, bottom: 8, containLabel: false },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, ...tooltipStyle() },
    xAxis: { type: 'value', show: false },
    yAxis: {
      type: 'category',
      data: d.top_points.map((p) => p.label),
      inverse: true,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: chartColors().label, fontSize: 12.5, formatter: (v: string) => (v.length > 8 ? v.slice(0, 8) + '…' : v) },
    },
    series: [
      {
        type: 'bar',
        data: d.top_points.map((p) => p.count),
        barWidth: 14,
        itemStyle: { borderRadius: 7, color: chartColors().accent },
        showBackground: true,
        backgroundStyle: { color: chartColors().track, borderRadius: 7 },
      },
    ],
  })
  // 高度随行数变化，setOption 后需要 resize 让画布对齐新容器高度
  void nextTick(() => bar?.resize())
}

// 主题切换：图表换色重刷
vueWatch(theme, () => {
  if (!chartsData.value) return
  applyCharts(chartsData.value)
})

function handleResize() {
  charts.forEach((c) => c.resize())
  fitCloud()
}

onMounted(async () => {
  initCharts()
  window.addEventListener('resize', handleResize)
  // 指标卡与四张图表均接入后端个人统计
  if (isGuest.value) return
  try {
    const s = await statsApi.summary()
    if (s.scope !== 'personal') return
    metrics.value[0]!.value = String(s.notes)
    metrics.value[1]!.value = String(s.qa_records)
    metrics.value[2]!.value = String(s.quiz_items)
    metrics.value[3]!.value = String(s.wrong_records)
    if (s.charts) {
      chartsData.value = s.charts
      applyCharts(s.charts)
    }
  } catch {
    // 后端不可达时保持空态
  }
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', handleResize)
  charts.forEach((c) => c.dispose())
  charts = []
})
</script>

<template>
  <div class="page">
    <header class="page-head">
      <div>
        <h1 class="h2">数据看板</h1>
        <p class="text-sm">课堂处理量与追问活跃情况的实时展示</p>
      </div>
    </header>

    <!-- 指标卡 -->
    <div class="metric-grid">
      <div v-for="m in metrics" :key="m.label" class="metric-card card-hover" :class="m.tint">
        <div class="metric-icon"><AppIcon :name="m.icon" :size="20" /></div>
        <div class="metric-num">{{ m.value }}<span class="metric-unit">{{ m.unit }}</span></div>
        <div class="metric-label">{{ m.label }}</div>
        <div class="metric-delta">{{ m.delta }}</div>
      </div>
    </div>

    <!-- 图表区 -->
    <div class="chart-grid">
      <div class="card chart-card span-2">
        <div class="chart-head">
          <div>
            <div class="h4">每日追问量趋势</div>
            <div class="text-caption">近 14 天课堂追问次数</div>
          </div>
          <span v-if="trendDelta !== null" class="tag tag-purple">近7日 {{ trendDelta > 0 ? '+' : '' }}{{ trendDelta }}%</span>
        </div>
        <div class="chart-wrap">
          <div ref="trendRef" class="chart trend"></div>
          <div v-if="trendEmpty" class="chart-empty">
            <AppIcon name="chart" :size="22" class="empty-ico" />
            <span>{{ isGuest ? '登录后查看你的追问趋势' : '暂无追问数据，去「智能问答」提第一个问题吧' }}</span>
          </div>
        </div>
      </div>

      <div class="card chart-card">
        <div class="chart-head">
          <div>
            <div class="h4">上传材料类型占比</div>
            <div class="text-caption">音频 / 视频 / 图片 / PPT / 其他 的分布</div>
          </div>
        </div>
        <div class="chart-wrap">
          <div ref="pieRef" class="chart pie"></div>
          <div v-if="pieEmpty" class="chart-empty">
            <AppIcon name="upload" :size="22" class="empty-ico" />
            <span>{{ isGuest ? '登录后查看材料分布' : '暂无材料，先到工作台上传生成一份纪要吧' }}</span>
          </div>
        </div>
      </div>

      <div class="card chart-card span-2">
        <div class="chart-head">
          <div>
            <div class="h4">高频知识点 TOP10</div>
            <div class="text-caption">课堂追问中被检索最多的知识点</div>
          </div>
        </div>
        <div class="chart-wrap">
          <div ref="barRef" class="chart bar" :style="{ height: barHeight + 'px' }"></div>
          <div v-if="barEmpty" class="chart-empty">
            <AppIcon name="layers" :size="22" class="empty-ico" />
            <span>{{ isGuest ? '登录后查看高频知识点' : '暂无知识点命中，围绕纪要提问后自动统计' }}</span>
          </div>
        </div>
      </div>

      <div class="card chart-card tint-cream">
        <div class="chart-head">
          <div>
            <div class="h4">热门追问词云</div>
            <div class="text-caption">字号代表追问热度</div>
          </div>
          <AppIcon name="spark" :size="18" class="muted" />
        </div>
        <div class="chart-wrap cloud-wrap" :style="{ height: cloudHeight + 'px' }">
          <div v-if="cloudEmpty" class="chart-empty">
            <AppIcon name="chat" :size="22" class="empty-ico" />
            <span>{{ isGuest ? '登录后查看热门追问' : '暂无追问记录，词云将随提问自动生成' }}</span>
          </div>
          <div v-else class="cloud-center">
            <div ref="cloudRef" class="cloud" :style="{ transform: `scale(${cloudScale})` }">
              <span
                v-for="w in cloudWords"
                :key="w.t"
                class="cloud-word"
                :style="{ fontSize: w.s + 'px', color: w.c, fontWeight: w.bold ? 800 : 500 }"
              >{{ w.t }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.page { padding: 28px 32px 40px; max-width: 1200px; width: 100%; margin: 0 auto; }
.page-head { display: flex; align-items: flex-end; justify-content: space-between; flex-wrap: wrap; gap: 12px; margin-bottom: 22px; }

.metric-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; margin-bottom: 18px; }
.metric-card { border-radius: var(--radius-lg); padding: 20px; transition: all 0.15s ease; }
.metric-icon {
  width: 40px; height: 40px; border-radius: var(--radius-md);
  background: rgba(255, 255, 255, 0.55); display: flex; align-items: center; justify-content: center;
  color: var(--accent); margin-bottom: 14px;
}
[data-theme='dark'] .metric-icon { background: rgba(159, 177, 255, 0.14); color: #a0b2ff; }
.metric-num { font-size: 30px; font-weight: 700; letter-spacing: -1px; line-height: 1; }
.metric-unit { font-size: 13px; font-weight: 500; margin-left: 4px; color: var(--slate); }
.metric-label { font-size: 13px; font-weight: 600; margin-top: 8px; }
.metric-delta { font-size: 11.5px; color: var(--slate); margin-top: 2px; }

.chart-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
.chart-card { display: flex; flex-direction: column; }
.span-2 { grid-column: span 2; }
.chart-head { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 8px; }
.chart-wrap { position: relative; }
.chart { width: 100%; }
.chart.trend { height: 260px; }
.chart.pie { height: 260px; }
/* 条形图高度绑定数据行数（barHeight）：卡片底部贴住内容，不再被同行的词云撑高留白 */
.chart.bar { min-height: 120px; }
/* 无数据空态：盖在图表区上层的图标 + 居中提示 */
.chart-empty {
  position: absolute; inset: 0; display: flex; flex-direction: column; gap: 8px;
  align-items: center; justify-content: center;
  padding: 0 16px; text-align: center; line-height: 1.6;
  font-size: 13px; color: var(--stone);
}
.chart-empty .empty-ico { opacity: 0.75; }
.cloud-wrap { display: flex; }
/* 居中层：固定高度内上下居中裁切内层内容 */
.cloud-center { flex: 1; display: flex; align-items: center; justify-content: center; overflow: hidden; min-width: 0; }
/* 词云内层（测量目标，无固定高度）：左对齐紧凑流式排布，长短词互相填补空隙；
   超出时整体等比缩小（fitCloud），首尾行完整呈现 */
.cloud {
  width: 100%; display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-start;
  gap: 6px 14px; padding: 6px 12px; line-height: 1.3;
  transform-origin: center center; transition: transform 0.25s ease;
}
.cloud-word { transition: opacity 0.15s ease; cursor: default; }
.cloud-word:hover { opacity: 0.65; }

@media (max-width: 1024px) {
  .metric-grid { grid-template-columns: repeat(2, 1fr); }
  .chart-grid { grid-template-columns: 1fr; }
  .span-2 { grid-column: span 1; }
}
@media (max-width: 600px) {
  .page { padding: 20px 16px; }
  .metric-grid { grid-template-columns: 1fr; }
}
</style>
