<script setup lang="ts">
/**
 * 全局自定义光标（App.vue 单例挂载，不随路由销毁）
 * Teleport 到 body 直接子级；28px 橙色 SVG 箭头 + 多态（is-active / is-pressed / is-text / is-blocked）
 * 原生滚动条反推跟随：Chromium 拖动原生滚动条期间吞掉 pointermove 事件，此时由 scroll 事件
 * 反推指针位置（拖动中指针钉在滑块的抓握点上，scroll 照常派发），自定义光标全程跟随；
 * Firefox 拖动期间仍派发 move，收到 move 即自动回退真实事件跟踪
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
let nativeDrag = false // 正在拖动原生滚动条：Chromium 吞掉 move 事件，改由滚动位移反推光标坐标
/** 拖动上下文：按下时缓存的滚动容器轨道几何。拖动中指针始终钉在滑块的抓握点上，
 * 由 scrollTop 反算滑块位置 + 抓握偏移即可还原指针坐标（scroll 事件在拖动期间照常派发） */
let dragCtx: {
  el: HTMLElement
  grabX: number
  grabY: number
  trackLeft: number
  trackTop: number
  trackLenX: number
  trackLenY: number
} | null = null

function onMove(e: PointerEvent) {
  // 移出视口（系统 UI 上）时隐藏光标且不更新位置
  if (e.clientX < 0 || e.clientY < 0 || e.clientX > window.innerWidth || e.clientY > window.innerHeight) {
    el.value?.classList.add('is-hidden')
    return
  }
  el.value?.classList.remove('is-hidden')
  // Firefox 拖滚动条期间仍派发 move：收到 move 即无需反推，交回真实事件跟踪（Chromium 拖动中收不到，松开后恢复）
  if (nativeDrag) {
    nativeDrag = false
    dragCtx = null
  }
  tx = e.clientX
  ty = e.clientY
}
/** 命中测试：指针是否位于目标的原生滚动条区域（竖向右缘 / 横向下缘；html/body/document 视为窗口滚动条） */
function isOnScrollbar(e: PointerEvent | MouseEvent): boolean {
  const t: EventTarget | null = e.target
  if (t === document || t === document.documentElement || t === document.body) {
    const w = window.innerWidth - document.documentElement.clientWidth
    const h = window.innerHeight - document.documentElement.clientHeight
    return e.clientX >= window.innerWidth - w - 1 || e.clientY >= window.innerHeight - h - 1
  }
  if (!(t instanceof HTMLElement)) return false
  const sw = t.offsetWidth - t.clientWidth
  const sh = t.offsetHeight - t.clientHeight
  if (sw <= 0 && sh <= 0) return false
  const rect = t.getBoundingClientRect()
  if (sw > 0 && t.scrollHeight > t.clientHeight && e.clientX >= rect.right - sw) return true
  if (sh > 0 && t.scrollWidth > t.clientWidth && e.clientY >= rect.bottom - sh) return true
  return false
}
/** 原生滚动条按下：缓存轨道几何与抓握偏移，进入反推跟随模式 */
function beginScrollbarDrag(e: PointerEvent | MouseEvent) {
  const t = e.target
  // 窗口滚动条统一按 documentElement 计算（其 rect 随滚动变化，改用视口作轨道）
  const el: HTMLElement =
    t === document || t === document.body || t === document.documentElement
      ? document.documentElement
      : (t as HTMLElement)
  const isWindow = el === document.documentElement
  const vert = el.scrollHeight > el.clientHeight
  const horz = el.scrollWidth > el.clientWidth
  if (!vert && !horz) return
  const rect = isWindow ? null : el.getBoundingClientRect()
  const style = getComputedStyle(el)
  const bt = parseFloat(style.borderTopWidth) || 0
  const bb = parseFloat(style.borderBottomWidth) || 0
  const bl = parseFloat(style.borderLeftWidth) || 0
  const br = parseFloat(style.borderRightWidth) || 0
  // 另一方向滚动条占用的厚度（存在时本方向轨道需扣除）
  const hsbH = horz && !isWindow ? Math.max(0, el.offsetHeight - el.clientHeight - bt - bb) : 0
  const vsbW = vert && !isWindow ? Math.max(0, el.offsetWidth - el.clientWidth - bl - br) : 0
  const trackTop = rect ? rect.top + bt : 0
  const trackLenY = (rect ? rect.height - bt - bb : window.innerHeight) - hsbH
  const trackLeft = rect ? rect.left + bl : 0
  const trackLenX = (rect ? rect.width - bl - br : window.innerWidth) - vsbW
  const denY = Math.max(1, el.scrollHeight - el.clientHeight)
  const denX = Math.max(1, el.scrollWidth - el.clientWidth)
  const fY = vert ? Math.min(1, el.scrollTop / denY) : 0
  const fX = horz ? Math.min(1, el.scrollLeft / denX) : 0
  const thumbLenY = vert ? trackLenY * (el.clientHeight / Math.max(1, el.scrollHeight)) : 0
  const thumbLenX = horz ? trackLenX * (el.clientWidth / Math.max(1, el.scrollWidth)) : 0
  nativeDrag = true
  dragCtx = {
    el,
    trackTop,
    trackLeft,
    trackLenY,
    trackLenX,
    grabY: vert ? e.clientY - (trackTop + fY * (trackLenY - thumbLenY)) : 0,
    grabX: horz ? e.clientX - (trackLeft + fX * (trackLenX - thumbLenX)) : 0,
  }
  // 按下瞬间位置精确已知，直接作为插值目标（松开后由 move 事件接管）
  tx = e.clientX
  ty = e.clientY
}
/** 拖动原生滚动条期间：由滚动位移反推指针位置（指针 = 滑块当前位置 + 按下时的抓握偏移） */
function onScroll(e: Event) {
  if (!nativeDrag || !dragCtx) return
  const target = e.target
  if (target !== dragCtx.el && target !== document) return // 仅响应被拖容器自身的滚动
  const el = dragCtx.el
  const denY = Math.max(1, el.scrollHeight - el.clientHeight)
  const denX = Math.max(1, el.scrollWidth - el.clientWidth)
  if (el.scrollHeight > el.clientHeight) {
    const fY = Math.min(1, Math.max(0, el.scrollTop / denY))
    const thumbLenY = dragCtx.trackLenY * (el.clientHeight / Math.max(1, el.scrollHeight))
    ty = dragCtx.trackTop + fY * (dragCtx.trackLenY - thumbLenY) + dragCtx.grabY
  }
  if (el.scrollWidth > el.clientWidth) {
    const fX = Math.min(1, Math.max(0, el.scrollLeft / denX))
    const thumbLenX = dragCtx.trackLenX * (el.clientWidth / Math.max(1, el.scrollWidth))
    tx = dragCtx.trackLeft + fX * (dragCtx.trackLenX - thumbLenX) + dragCtx.grabX
  }
}
function onDown(e: PointerEvent | MouseEvent) {
  cursorState.pressed = true
  // 原生滚动条按下：进入反推跟随（Chromium 拖动期间吞掉 move 事件，事件跟踪失效）
  if (isOnScrollbar(e)) beginScrollbarDrag(e)
}
function onUp() {
  cursorState.pressed = false
  nativeDrag = false
  dragCtx = null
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
  // 滚动条按下兼听 mousedown（部分浏览器滚动条交互只走鼠标事件管道，不一定派发 pointer 事件）
  window.addEventListener('pointerdown', onDown)
  window.addEventListener('mousedown', onDown)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('mouseup', onUp)
  // 拖动原生滚动条期间：捕获所有容器的 scroll 事件用于反推指针位置（scroll 不冒泡但捕获可达）
  window.addEventListener('scroll', onScroll, { capture: true, passive: true })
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
  window.removeEventListener('mousedown', onDown)
  window.removeEventListener('pointerup', onUp)
  window.removeEventListener('mouseup', onUp)
  window.removeEventListener('scroll', onScroll, { capture: true })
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
