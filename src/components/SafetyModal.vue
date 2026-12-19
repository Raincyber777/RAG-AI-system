<script setup lang="ts">
/**
 * 问答页安全提醒弹窗：违规拦截 / 政治引导 / 健康禁忌拦截 / 配额超额命中时弹出说明
 * 由 QAPage 传入 notice（null 关闭）；点「我知道了」回调关闭
 * quota 态（会员配额超额）额外提供「立即开通会员」按钮，点击冒泡 upgrade 由页面接会员中心弹窗
 * 根类名用 safety-mask：避开布局作用域的 .mask { display:none } 规则泄漏
 */
import { computed } from 'vue'
import AppIcon from '@/components/AppIcon.vue'

export interface SafetyNotice {
  kind: 'blocked' | 'political' | 'health_block' | 'quota'
  text: string
}

const props = defineProps<{ notice: SafetyNotice | null }>()
const emit = defineEmits<{ close: []; upgrade: [] }>()

const META = computed(() => {
  switch (props.notice?.kind) {
    case 'political':
      return { icon: 'info', tag: '温馨提醒', title: '我们换个话题吧' }
    case 'health_block':
      return { icon: 'shield', tag: '健康守护', title: '已按你的健康档案拦截' }
    case 'quota':
      return { icon: 'star', tag: '会员权益', title: '已达到免费额度上限' }
    default:
      return { icon: 'shield', tag: '安全提醒', title: '该内容无法回答' }
  }
})
</script>

<template>
  <Transition name="safety">
    <!-- 文档弹窗 120 / 登录弹窗 100，本层 95 保持在登录弹窗之下、页面之上 -->
    <div v-if="notice" class="safety-mask" @click.self="emit('close')">
      <div class="safety-card" role="dialog" aria-modal="true" aria-label="安全提醒">
        <span class="safety-tag" :class="`is-${notice.kind}`">
          <AppIcon :name="META.icon" :size="13" /> {{ META.tag }}
        </span>
        <h3 class="safety-title">{{ META.title }}</h3>
        <p class="safety-content">{{ notice.text }}</p>
        <button v-if="notice.kind === 'quota'" class="btn btn-gold btn-block" @click="emit('upgrade')">
          <AppIcon name="star" :size="15" /> 立即开通会员
        </button>
        <button class="btn btn-primary btn-block" :class="{ 'btn-ghost-after': notice.kind === 'quota' }" @click="emit('close')">
          我知道了
        </button>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.safety-mask {
  position: fixed; inset: 0; z-index: 95;
  background: rgba(10, 21, 48, 0.5); backdrop-filter: blur(5px); -webkit-backdrop-filter: blur(5px);
  display: flex; align-items: center; justify-content: center; padding: 24px;
}
.safety-card {
  width: 440px; max-width: 100%;
  background: var(--canvas); border-radius: 20px; padding: 24px 26px 22px;
  box-shadow: var(--shadow-modal);
}
.safety-tag {
  display: inline-flex; align-items: center; gap: 5px;
  font-size: 12px; font-weight: 700;
  padding: 4px 10px; border-radius: 999px;
}
.safety-tag.is-blocked { background: var(--tint-rose, #fdecec); color: #d64545; }
.safety-tag.is-political { background: var(--surface-soft); color: var(--primary); }
.safety-tag.is-health_block { background: var(--tint-peach, #fdf0e7); color: #d97a2b; }
.safety-tag.is-quota { background: rgba(245, 196, 81, 0.18); color: #b47b0e; }
[data-theme='dark'] .safety-tag.is-quota { color: #f0c75e; background: rgba(240, 199, 94, 0.14); }
.safety-title { font-size: 19px; font-weight: 800; color: var(--ink-deep); margin-top: 12px; letter-spacing: -0.3px; }
[data-theme='dark'] .safety-title { color: var(--text-primary); }
.safety-content {
  font-size: 13.5px; line-height: 1.9; color: var(--slate);
  margin-top: 12px; padding: 14px; border-radius: 12px;
  background: var(--surface-soft); white-space: pre-line;
}
.safety-card .btn-block { margin-top: 16px; width: 100%; }
/* 配额态：金色开通按钮 + 次按钮弱化 */
.safety-card .btn-gold {
  background: linear-gradient(135deg, #f5c451, #e89b2c); color: #fff;
  display: flex; align-items: center; justify-content: center; gap: 7px;
}
.safety-card .btn-gold:hover { filter: brightness(1.06); }
.safety-card .btn-ghost-after { margin-top: 9px; background: var(--surface-soft); color: var(--slate); }
.safety-card .btn-ghost-after:hover { background: var(--hairline); color: var(--ink); }

.safety-enter-active, .safety-leave-active { transition: opacity 0.18s ease; }
.safety-enter-active .safety-card, .safety-leave-active .safety-card { transition: transform 0.18s ease; }
.safety-enter-from, .safety-leave-to { opacity: 0; }
.safety-enter-from .safety-card, .safety-leave-to .safety-card { transform: translateY(10px) scale(0.98); }
</style>
