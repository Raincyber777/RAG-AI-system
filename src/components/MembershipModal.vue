<script setup lang="ts">
/**
 * 会员中心弹窗（虚拟付费演示）：不接真实支付——选择套餐后走 1.5s 模拟支付，
 * 后端直接开通/续期会员。管理员账号全功能开放，不显示购买流程。
 * 打开入口：配额超额引导（SafetyModal quota 态）与个人设置的会员中心卡片。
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

async function pay() {
  if (paying.value) return
  paying.value = true
  error.value = ''
  try {
    // 模拟支付等待（虚拟付费：不接真实支付渠道）
    await new Promise((r) => setTimeout(r, 1500))
    const res = await authApi.purchaseMembership(selected.value as 'month' | 'quarter' | 'year')
    const u: ApiUser | undefined = res.user
    if (u) updateCurrentUser(u)
    status.value = { plan: res.plan, vip_active: res.vip_active, is_admin: res.is_admin, vip_expire_at: res.vip_expire_at, qa_used: res.qa_used, qa_limit: res.qa_limit, notes_used: res.notes_used, notes_limit: res.notes_limit }
    done.value = true
    setTimeout(() => emit('close'), 1400)
  } catch (e) {
    error.value = e instanceof Error ? e.message : '开通失败，请稍后再试'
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
            <div class="mem-crown"><AppIcon name="star" :size="18" /></div>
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

            <button class="mem-pay" type="button" :disabled="paying" @click="pay">
              <span v-if="paying" class="mem-spinner"></span>
              <AppIcon v-else name="spark" :size="16" />
              {{ paying ? '支付中…' : status?.vip_active ? '续费会员' : '立即开通' }}
            </button>
            <p class="mem-note">演示环境虚拟支付，不产生真实扣费</p>

            <div v-if="done" class="mem-done">
              <AppIcon name="check" :size="22" />
              <span>开通成功{{ expireText ? `，有效期至 ${expireText}` : '' }}</span>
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
  width: 460px; max-width: 100%; margin: auto; position: relative;
  background: var(--canvas); border-radius: 20px; padding: 22px 24px 18px;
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
  width: 42px; height: 42px; border-radius: 12px; flex-shrink: 0;
  background: linear-gradient(135deg, #f5c451, #e89b2c); color: #fff;
  display: flex; align-items: center; justify-content: center;
}
.mem-title { font-size: 18px; font-weight: 800; color: var(--ink); }
.mem-sub { font-size: 12px; color: var(--stone); margin-top: 2px; }
.mem-tag {
  margin-left: auto; font-size: 12px; font-weight: 700; color: #b47b0e;
  background: rgba(245, 196, 81, 0.18); border-radius: 999px; padding: 4px 10px;
}
[data-theme='dark'] .mem-tag { color: #f0c75e; background: rgba(240, 199, 94, 0.14); }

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
  background: linear-gradient(135deg, #f5c451, #e89b2c); border-radius: 999px; padding: 2px 8px;
}

.mem-err { font-size: 12.5px; color: var(--danger, #d92d20); margin: 0 0 10px; }
.mem-pay {
  width: 100%; border: none; cursor: pointer; border-radius: 12px; padding: 13px;
  font-size: 14.5px; font-weight: 700; color: #fff;
  background: linear-gradient(135deg, #f5c451, #e89b2c);
  display: flex; align-items: center; justify-content: center; gap: 8px;
  transition: filter 0.15s ease, transform 0.15s ease;
}
.mem-pay:hover:not(:disabled) { filter: brightness(1.06); transform: translateY(-1px); }
.mem-pay:disabled { opacity: 0.75; cursor: wait; }
.mem-spinner {
  width: 15px; height: 15px; border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.45); border-top-color: #fff;
  animation: mem-spin 0.8s linear infinite;
}
@keyframes mem-spin { to { transform: rotate(360deg); } }
.mem-note { font-size: 11px; color: var(--stone); text-align: center; margin: 9px 0 0; }

.mem-done {
  position: absolute; inset: 0; border-radius: 20px; z-index: 5;
  background: var(--canvas);
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px;
  font-size: 14px; font-weight: 700; color: var(--ink);
}
.mem-done svg { color: #22b573; }

.mem-fade-enter-active, .mem-fade-leave-active { transition: opacity 0.18s ease; }
.mem-fade-enter-active .mem-card, .mem-fade-leave-active .mem-card { transition: transform 0.18s ease; }
.mem-fade-enter-from, .mem-fade-leave-to { opacity: 0; }
.mem-fade-enter-from .mem-card, .mem-fade-leave-to .mem-card { transform: translateY(10px) scale(0.98); }
</style>
