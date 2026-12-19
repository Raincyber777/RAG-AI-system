<script setup lang="ts">
/**
 * 会员中心弹窗：选择套餐（默认年卡）→ 扫码支付区（虚拟二维码，演示不接真实支付）→
 * 点「我已完成支付」调后端开通/续期（已是会员再购买按续费处理，到期日在现有基础上顺延）→ 成功弹层带关闭按钮。
 * 管理员账号全功能开放，不显示购买流程。打开入口：配额超额引导（SafetyModal quota 态）与侧边栏「会员中心」。
 */
import { computed, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import { authApi, type ApiUser, type MembershipStatus } from '@/api'
import { isGuest, updateCurrentUser } from '@/store/auth'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()

const PLANS = [
  { key: 'month', name: '月卡', price: 18, days: 30, tag: '' },
  { key: 'quarter', name: '季卡', price: 48, days: 90, tag: '推荐' },
  { key: 'year', name: '年卡', price: 128, days: 365, tag: '超值' },
] as const

const BENEFITS = [
  { icon: 'chat', text: '智能问答不限次数' },
  { icon: 'book', text: '纪要生成不限份数' },
  { icon: 'layers', text: '解锁视频纪要（抽帧 + 图像理解）' },
  { icon: 'spark', text: 'AI 学习规划专属功能' },
  { icon: 'file', text: 'PPT / 文档 / 提纲一键生成' },
]

const selected = ref<string>('year')
const paying = ref(false)
const done = ref(false)
const error = ref('')

const status = ref<MembershipStatus | null>(null)

async function loadStatus() {
  if (isGuest.value) return
  try {
    status.value = await authApi.membership()
  } catch {
    status.value = null
  }
}

watch(() => props.open, (v) => {
  if (v) {
    paying.value = false
    done.value = false
    error.value = ''
    void loadStatus()
  }
})

const isAdmin = computed(() => status.value?.is_admin ?? false)
const expireText = computed(() => status.value?.vip_expire_at || '')

function pick(key: string) {
  if (!paying.value) selected.value = key
}

const currentPlan = computed(() => PLANS.find((p) => p.key === selected.value) ?? PLANS[2])

/** 已是会员时的续费提示：新到期日 = max(现有到期, 今天) + 套餐天数（与后端顺延口径一致） */
function fmtDate(d: Date) {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
const renewDate = computed(() => {
  const m = status.value
  if (!m?.vip_active) return ''
  let base = new Date()
  if (m.vip_expire_at) {
    // 'YYYY-MM-DD' 手动按段解析（避免 Date 构造的时区偏移），解析失败则按今天起算
    const parts = m.vip_expire_at.split('-')
    const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]))
    if (!isNaN(d.getTime()) && d.getTime() > Date.now()) base = d
  }
  const end = new Date(base)
  end.setDate(end.getDate() + currentPlan.value.days)
  return fmtDate(end)
})

/** 虚拟二维码（演示，不可真实扫码）：内容固定不变。按标准 QR 结构绘制——
 * 三个 7×7 定位角 + 白色分隔圈 + 第 6 行/列黑白交替 timing 线 + 右下 5×5 对齐块 + 暗模块。
 * 结构模块（方块深色）与数据模块（圆点渐变，2×2 块状偏置的伪随机分布）分开返回，收款码美化风格 */
const QR_SIZE = 21
const { struct: qrStructCells, data: qrDataCells } = (() => {
  const N = QR_SIZE
  const struct: Array<{ x: number; y: number }> = []
  const data: Array<{ x: number; y: number }> = []
  // 7×7 定位角：外圈与中心 3×3 实、次圈空
  const finder = (dx: number, dy: number) => Math.max(Math.abs(dx - 3), Math.abs(dy - 3)) !== 2
  // 5×5 对齐块：外圈与中心 3×3 实、次圈空（dx/dy 为相对中心 -2..2）
  const align = (dx: number, dy: number) => Math.max(Math.abs(dx), Math.abs(dy)) !== 1
  // 定位角 8×8 区域（含周围一圈强制留白即分隔符）
  const inFinder8 = (x: number, y: number) =>
    (x < 8 && y < 8) || (x >= N - 8 && y < 8) || (x < 8 && y >= N - 8)
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let on: boolean
      let structural = false
      if (x < 7 && y < 7) { on = finder(x, y); structural = true }
      else if (x >= N - 7 && y < 7) { on = finder(x - (N - 7), y); structural = true }
      else if (x < 7 && y >= N - 7) { on = finder(x, y - (N - 7)); structural = true }
      else if (inFinder8(x, y)) { on = false; structural = true }
      else if ((x === 6 && y >= 8 && y <= N - 9) || (y === 6 && x >= 8 && x <= N - 9)) { on = (x + y) % 2 === 0; structural = true }
      else if (x >= N - 9 && x <= N - 5 && y >= N - 9 && y <= N - 5) { on = align(x - (N - 7), y - (N - 7)); structural = true }
      else if (x === N - 8 && y === 8) { on = true; structural = true } // 暗模块（版本 1 固定位置）
      else {
        // 2×2 块状偏置 + 坐标哈希：让数据点成对成块，接近真实编码观感
        const h = Math.imul(x * 374761393 + y * 668265263 + 2654435761, 1274126177)
        const hb = Math.imul((x >> 1) * 374761393 + (y >> 1) * 668265263 + 1876543211, 1274126177)
        const bias = ((hb >>> 20) & 1023) / 1024 < 0.5 ? 0.66 : 0.34
        on = ((h >>> 20) & 1023) / 1024 < bias
      }
      if (on) (structural ? struct : data).push({ x, y })
    }
  }
  return { struct, data }
})()

/** 「我已完成支付」：模拟支付回调，直接调后端开通/续期接口 */
async function confirmPay() {
  if (paying.value) return
  paying.value = true
  error.value = ''
  try {
    const res = await authApi.purchaseMembership(selected.value as 'month' | 'quarter' | 'year')
    const u: ApiUser | undefined = res.user
    if (u) updateCurrentUser(u)
    status.value = { plan: res.plan, vip_active: res.vip_active, is_admin: res.is_admin, vip_expire_at: res.vip_expire_at, qa_used: res.qa_used, qa_limit: res.qa_limit, notes_used: res.notes_used, notes_limit: res.notes_limit }
    done.value = true
  } catch (e) {
    error.value = e instanceof Error ? e.message : '支付确认失败，请稍后再试'
  } finally {
    paying.value = false
  }
}
</script>

<template>
  <Teleport to="body">
    <Transition name="mem-fade">
      <div v-if="open" class="mem-mask" @click.self="!paying && emit('close')">
        <div class="mem-card" role="dialog" aria-modal="true" aria-label="会员中心">
          <button class="mem-x" type="button" aria-label="关闭" :disabled="paying" @click="emit('close')">
            <AppIcon name="x" :size="15" />
          </button>

          <div class="mem-head">
            <div class="mem-crown"><AppIcon name="crown" :size="20" /></div>
            <div>
              <div class="mem-title">会员中心</div>
              <div class="mem-sub">解锁智学纪要全部进阶能力</div>
            </div>
            <span class="mem-tag">{{ isAdmin ? '管理员全功能' : status?.vip_active ? `会员 · ${expireText} 到期` : '免费版' }}</span>
          </div>

          <!-- 管理员：全功能开放，无购买流程 -->
          <div v-if="isAdmin" class="mem-admin">
            <AppIcon name="check" :size="20" />
            <p>管理员账号全功能开放，无需开通会员。</p>
          </div>

          <template v-else>
            <!-- 权益清单 -->
            <ul class="mem-benefits">
              <li v-for="b in BENEFITS" :key="b.text">
                <AppIcon :name="b.icon" :size="14" />
                <span>{{ b.text }}</span>
                <em class="mem-free-vs">{{ status?.vip_active ? '已解锁' : '会员' }}</em>
              </li>
            </ul>

            <!-- 套餐选择 -->
            <div class="mem-plans">
              <button
                v-for="p in PLANS" :key="p.key"
                class="mem-plan" :class="{ on: selected === p.key }"
                type="button" :disabled="paying"
                @click="pick(p.key)"
              >
                <span v-if="p.tag" class="mem-plan-tag">{{ p.tag }}</span>
                <b>{{ p.name }}</b>
                <span class="mem-price">¥{{ p.price }}</span>
                <span class="mem-days">{{ p.days }} 天</span>
              </button>
            </div>

            <p v-if="error" class="mem-err">{{ error }}</p>

            <!-- 扫码支付区：手机扫码支付完成后，点右侧按钮同步开通状态 -->
            <div class="mem-payrow">
              <div class="mem-payinfo">
                <div class="mem-pay-label">{{ status?.vip_active ? '扫码续费' : '扫码支付' }}</div>
                <div class="mem-pay-plan">{{ currentPlan.name }} · {{ currentPlan.days }} 天</div>
                <div class="mem-pay-price">¥{{ currentPlan.price }}</div>
                <p v-if="renewDate" class="mem-pay-renew">已是会员：再次购买按续费处理，到期日顺延至 {{ renewDate }}</p>
                <p class="mem-pay-tip">请使用微信或支付宝「扫一扫」，支付完成后点击右侧按钮同步开通状态。</p>
              </div>
              <div class="mem-qrwrap">
                <div class="mem-qr">
                  <i class="qr-corner tl" aria-hidden="true"></i>
                  <i class="qr-corner tr" aria-hidden="true"></i>
                  <i class="qr-corner bl" aria-hidden="true"></i>
                  <i class="qr-corner br" aria-hidden="true"></i>
                  <svg viewBox="0 0 21 21" width="128" height="128" aria-hidden="true">
                    <defs>
                      <linearGradient id="mem-qr-grad" x1="0" y1="0" x2="1" y2="1">
                        <stop offset="0" stop-color="#2b5cf0" />
                        <stop offset="1" stop-color="#5b8cff" />
                      </linearGradient>
                    </defs>
                    <rect width="21" height="21" fill="#fff" />
                    <!-- 结构模块（定位角 / timing / 对齐块 / 暗模块）：深色方块 -->
                    <rect v-for="(c, i) in qrStructCells" :key="i" :x="c.x" :y="c.y" width="1" height="1" fill="#0d1b3e" />
                    <!-- 数据模块：圆点，蓝色渐变（收款码美化风格） -->
                    <circle v-for="(c, i) in qrDataCells" :key="'d' + i" :cx="c.x + 0.5" :cy="c.y + 0.5" r="0.45" fill="url(#mem-qr-grad)" />
                  </svg>
                  <span class="qr-scanline" aria-hidden="true"></span>
                </div>
                <button class="mem-confirm" type="button" :disabled="paying" @click="confirmPay">
                  <span v-if="paying" class="mem-spinner"></span>
                  {{ paying ? '正在确认…' : '我已完成支付' }}
                </button>
              </div>
            </div>

            <!-- 支付成功弹层：带关闭按钮，不自动消失 -->
            <div v-if="done" class="mem-done">
              <span class="mem-done-ico"><AppIcon name="check" :size="26" /></span>
              <div class="mem-done-title">支付成功</div>
              <p class="mem-done-sub">会员已开通{{ expireText ? `，有效期至 ${expireText}` : '' }}</p>
              <button class="mem-done-btn" type="button" @click="emit('close')">完成</button>
            </div>
          </template>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.mem-mask {
  position: fixed; inset: 0; z-index: 300;
  background: rgba(10, 16, 32, 0.55); backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px);
  display: flex; padding: 24px; overflow-y: auto;
}
.mem-card {
  width: 560px; max-width: 100%; margin: auto; position: relative;
  background: var(--canvas); border-radius: 20px; padding: 24px 28px 22px;
  border: 1px solid var(--hairline); box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
  display: flex; flex-direction: column;
}
.mem-x {
  position: absolute; top: 14px; right: 14px; width: 30px; height: 30px; border-radius: 50%;
  border: none; background: var(--surface-soft); color: var(--steel); cursor: pointer;
  display: flex; align-items: center; justify-content: center;
}
.mem-x:hover { background: var(--hairline); color: var(--ink); }

.mem-head { display: flex; align-items: center; gap: 12px; margin-bottom: 16px; }
.mem-crown {
  width: 44px; height: 44px; border-radius: 12px; flex-shrink: 0;
  background: var(--accent-soft); color: var(--primary);
  display: flex; align-items: center; justify-content: center;
}
.mem-title { font-size: 18px; font-weight: 800; color: var(--ink); }
.mem-sub { font-size: 12px; color: var(--stone); margin-top: 2px; }
.mem-tag {
  margin-left: auto; font-size: 12px; font-weight: 700;
  color: var(--primary); background: var(--accent-soft);
  border-radius: 999px; padding: 4px 10px;
}

.mem-benefits { list-style: none; margin: 0 0 14px; padding: 12px 14px; display: flex; flex-direction: column; gap: 9px;
  background: var(--surface-soft); border-radius: 12px; }
.mem-benefits li { display: flex; align-items: center; gap: 9px; font-size: 13px; color: var(--ink); }
.mem-benefits li svg { color: var(--accent); flex-shrink: 0; }
.mem-free-vs { margin-left: auto; font-style: normal; font-size: 11px; color: var(--stone); }

.mem-plans { display: flex; gap: 10px; margin-bottom: 14px; }
.mem-plan {
  position: relative; flex: 1; cursor: pointer; text-align: center;
  border: 1.5px solid var(--hairline); background: var(--surface); border-radius: 12px;
  padding: 12px 8px 10px; display: flex; flex-direction: column; gap: 3px; align-items: center;
  transition: border-color 0.15s ease, box-shadow 0.15s ease, transform 0.15s ease;
}
.mem-plan:hover { transform: translateY(-2px); }
.mem-plan.on { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 14%, transparent); }
.mem-plan b { font-size: 14px; color: var(--ink); }
.mem-price { font-size: 19px; font-weight: 800; color: var(--accent); }
.mem-days { font-size: 11px; color: var(--stone); }
.mem-plan-tag {
  position: absolute; top: -9px; right: 8px;
  font-size: 10px; font-weight: 700; color: #fff;
  background: var(--primary); border-radius: 999px; padding: 2px 8px;
}

.mem-err { font-size: 12.5px; color: var(--danger, #d92d20); margin: 0 0 10px; }
/* 扫码支付区：左说明+金额，右二维码+确认按钮 */
.mem-payrow {
  display: flex; align-items: center; gap: 22px;
  padding: 16px 18px; margin-top: 2px;
  background: var(--surface-soft); border-radius: 14px;
}
.mem-payinfo { flex: 1; min-width: 0; }
.mem-pay-label { font-size: 13.5px; font-weight: 700; color: var(--ink); }
.mem-pay-plan { font-size: 12.5px; color: var(--stone); margin-top: 2px; }
.mem-pay-price { font-size: 30px; font-weight: 800; color: var(--accent); margin-top: 8px; letter-spacing: -0.02em; }
.mem-pay-tip { font-size: 12px; color: var(--stone); line-height: 1.7; margin: 8px 0 0; }
.mem-pay-renew { font-size: 12px; font-weight: 600; color: var(--primary); margin: 6px 0 0; }
.mem-qrwrap { flex-shrink: 0; display: flex; flex-direction: column; align-items: center; gap: 10px; }
.mem-qr { position: relative; overflow: hidden; background: #fff; border-radius: 10px; padding: 7px; border: 1px solid var(--hairline); }
/* 扫码取景框四角 + 上下扫动的扫描线（装饰特效，reduced-motion 下关闭） */
.qr-corner { position: absolute; width: 16px; height: 16px; border: 0 solid var(--primary); pointer-events: none; }
.qr-corner.tl { top: 3px; left: 3px; border-top-width: 2.5px; border-left-width: 2.5px; border-top-left-radius: 7px; }
.qr-corner.tr { top: 3px; right: 3px; border-top-width: 2.5px; border-right-width: 2.5px; border-top-right-radius: 7px; }
.qr-corner.bl { bottom: 3px; left: 3px; border-bottom-width: 2.5px; border-left-width: 2.5px; border-bottom-left-radius: 7px; }
.qr-corner.br { bottom: 3px; right: 3px; border-bottom-width: 2.5px; border-right-width: 2.5px; border-bottom-right-radius: 7px; }
.qr-scanline {
  position: absolute; left: 6px; right: 6px; top: 6px; height: 2px; border-radius: 2px;
  background: linear-gradient(90deg, transparent, var(--accent) 45%, var(--accent) 55%, transparent);
  box-shadow: 0 0 10px color-mix(in srgb, var(--accent) 55%, transparent);
  animation: qr-scan 2.8s ease-in-out infinite;
  pointer-events: none;
}
@keyframes qr-scan {
  0%, 100% { top: 6px; opacity: 0.35; }
  50% { top: calc(100% - 12px); opacity: 0.95; }
}
@media (prefers-reduced-motion: reduce) {
  .qr-scanline { display: none; }
}
.mem-confirm {
  width: 142px; border: none; cursor: pointer; border-radius: 11px; padding: 10px 12px;
  font-size: 13px; font-weight: 700; font-family: inherit; color: #fff; background: var(--primary);
  display: flex; align-items: center; justify-content: center; gap: 7px;
  transition: filter 0.15s ease;
}
.mem-confirm:hover:not(:disabled) { filter: brightness(1.08); }
.mem-confirm:disabled { opacity: 0.75; cursor: wait; }
.mem-spinner {
  width: 15px; height: 15px; border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.45); border-top-color: #fff;
  animation: mem-spin 0.8s linear infinite;
}
@keyframes mem-spin { to { transform: rotate(360deg); } }

.mem-done {
  position: absolute; inset: 0; z-index: 5;
  background: var(--canvas); border-radius: 20px;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px;
}
.mem-done-ico {
  width: 56px; height: 56px; border-radius: 50%;
  background: rgba(34, 181, 115, 0.12); color: #22b573;
  display: flex; align-items: center; justify-content: center;
}
.mem-done-title { font-size: 17px; font-weight: 800; color: var(--ink); }
.mem-done-sub { font-size: 13px; color: var(--stone); margin: 0; }
.mem-done-btn {
  margin-top: 8px; border: none; cursor: pointer; border-radius: 12px; padding: 11px 38px;
  font-size: 14px; font-weight: 700; font-family: inherit; color: #fff; background: var(--primary);
  transition: filter 0.15s ease;
}
.mem-done-btn:hover { filter: brightness(1.08); }

@media (max-width: 560px) {
  .mem-payrow { flex-direction: column; align-items: stretch; }
  .mem-qrwrap { width: 100%; }
  .mem-confirm { width: 100%; }
}

.mem-fade-enter-active, .mem-fade-leave-active { transition: opacity 0.18s ease; }
.mem-fade-enter-active .mem-card, .mem-fade-leave-active .mem-card { transition: transform 0.18s ease; }
.mem-fade-enter-from, .mem-fade-leave-to { opacity: 0; }
.mem-fade-enter-from .mem-card, .mem-fade-leave-to .mem-card { transform: translateY(10px) scale(0.98); }
</style>
