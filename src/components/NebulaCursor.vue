<script setup lang="ts">
/**
 * 全局自定义光标（App.vue 单例挂载，不随路由销毁）
 * Teleport 到 body 直接子级；28px 橙色 SVG 箭头 + 三态（is-active / is-pressed / is-text）
 * 移动端（hover:none / pointer:coarse）不渲染，降级系统光标
 */
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { cursorState } from '@/store/cursor'

const el = ref<HTMLElement | null>(null)
const mobile = window.matchMedia('(hover: none), (pointer: coarse)').matches
let x = 0
let y = 0
let tx = 0
let ty = 0
let raf = 0

function onMove(e: PointerEvent) {
  // 移出视口（系统 UI 上）时隐藏光标且不更新位置
  if (e.clientX < 0 || e.clientY < 0 || e.clientX > window.innerWidth || e.clientY > window.innerHeight) {
    el.value?.classList.add('is-hidden')
    return
  }
  el.value?.classList.remove('is-hidden')
  tx = e.clientX
  ty = e.clientY
}
function onDown() {
  cursorState.pressed = true
}
function onUp() {
  cursorState.pressed = false
}
function onOver(e: PointerEvent) {
  const t = e.target as Element | null
  // 仅真正可编辑的文本输入框才切换文字插入符；checkbox/radio 等控件保持箭头（悬浮多选框变竖线的根因）；
  // readonly / disabled 的文本输入框（如个人设置的锁定手机号/邮箱）显示禁止光标，避免误导可输入
  const TEXT_INPUT =
    'input[type="text"], input[type="password"], input[type="email"], input[type="search"], input[type="tel"], input[type="number"], input[type="url"], input:not([type]), textarea, [contenteditable="true"], [contenteditable=""]'
  const textTarget = !!t?.closest?.(TEXT_INPUT)
  const editable = textTarget && !(t as HTMLInputElement).readOnly && !(t as HTMLInputElement).disabled
  cursorState.text = editable
  cursorState.blocked = textTarget && !editable
  if (!cursorState.text && !cursorState.blocked) {
    cursorState.active = !!t?.closest?.('button, a, .nv-label, [data-clickable]')
  }
}
/** 兜底：确保光标元素不被意外隐藏 */
function onFocusin() {
  if (el.value) el.value.style.display = ''
}
function onHide() {
  el.value?.classList.add('is-hidden')
}
function onShow() {
  el.value?.classList.remove('is-hidden')
}

function loop() {
  raf = requestAnimationFrame(loop)
  x += (tx - x) * 0.6
  y += (ty - y) * 0.6
  if (el.value) el.value.style.transform = `translate3d(${x - 5}px, ${y - 4}px, 0)`
}

onMounted(() => {
  if (mobile) return
  x = tx = window.innerWidth / 2
  y = ty = window.innerHeight / 2
  window.addEventListener('pointermove', onMove, { passive: true })
  window.addEventListener('pointerdown', onDown)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointerover', onOver, { passive: true })
  window.addEventListener('blur', onHide)
  window.addEventListener('focus', onShow)
  document.documentElement.addEventListener('mouseleave', onHide)
  document.documentElement.addEventListener('mouseenter', onShow)
  document.addEventListener('focusin', onFocusin)
  loop()
})

onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  window.removeEventListener('pointermove', onMove)
  window.removeEventListener('pointerdown', onDown)
  window.removeEventListener('pointerup', onUp)
  window.removeEventListener('pointerover', onOver)
  window.removeEventListener('blur', onHide)
  window.removeEventListener('focus', onShow)
  document.documentElement.removeEventListener('mouseleave', onHide)
  document.documentElement.removeEventListener('mouseenter', onShow)
  document.removeEventListener('focusin', onFocusin)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="!mobile"
      ref="el"
      class="nv-cursor"
      :class="{ 'is-active': cursorState.active && !cursorState.text && !cursorState.blocked, 'is-pressed': cursorState.pressed, 'is-text': cursorState.text, 'is-blocked': cursorState.blocked }"
    >
      <!-- 只读/禁用输入框：圆环斜杠禁止图形，替代箭头（提示不可直接编辑） -->
      <svg
        v-if="!cursorState.blocked"
        viewBox="0 0 24 24"
        width="28"
        height="28"
        aria-hidden="true"
      >
        <path
          d="M5.5 3.2 L5.5 20.5 L9.8 16.4 L12.6 22.5 L15.4 21.2 L12.6 15.2 L18.5 14.8 Z"
          fill="var(--accent)"
          stroke="#fff"
          stroke-width="1.5"
          stroke-linejoin="round"
        />
      </svg>
      <svg v-else class="blocked-glyph" viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
        <circle cx="12" cy="12" r="9" fill="rgba(255,255,255,0.85)" stroke="var(--danger, #d92d20)" stroke-width="2" />
        <line x1="6.2" y1="6.2" x2="17.8" y2="17.8" stroke="var(--danger, #d92d20)" stroke-width="2" stroke-linecap="round" />
      </svg>
      <i class="text-caret"></i>
    </div>
  </Teleport>
</template>
