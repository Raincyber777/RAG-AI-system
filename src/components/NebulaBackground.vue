<script setup lang="ts">
/**
 * 全局常驻星域背景层（App 级单例）：路由切换不销毁、不重建。
 * /login = 完整交互星域（opacity 1、全量粒子、节点标签可点）；
 * 其余路由 = 弱背景（opacity 0.07、粒子减半、连线保留、标签隐藏、指针穿透）。
 */
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRoute } from 'vue-router'
import { useNebulaNav } from '@/composables/useNebulaNav'
import { NAV_NODES } from '@/config/nebulaNav'
import { getNebulaHandlers, setNebulaApi, setScrollOffset, getScrollOffset } from '@/state/nebulaService'
import { theme, type Theme } from '@/utils/theme'
import { VIEW_ANCHORS } from '@/config/nebulaNav'

const route = useRoute()
const host = ref<HTMLElement | null>(null)
const isLogin = computed(() => route.path === '/login')
const opacity = computed(() => {
  if (isLogin.value) return 1
  void theme.value // 主题切换时重算
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--star-opacity'))
  return isNaN(v) ? 0.28 : v
})

let inst: ReturnType<typeof useNebulaNav> | null = null

// 主题切换：星域换色（装饰点灰化/连线暗化/雾色跟随）
watch(theme, (t) => {
  inst?.applyTheme(t as Theme)
})

// 路由切换 = 相机飞往该功能的星域锚点（同一 3D 空间内移动）
watch(() => route.path, (p) => {
  if (!inst || p === '/login') return
  const a = VIEW_ANCHORS[p] ?? VIEW_ANCHORS['default']!
  inst.focusView(a.pos, a.look, 950)
})

watch(isLogin, (v) => {
  if (!inst) return
  inst.setDensity(1) // 工作区星域是主角：全量粒子
  inst.setSpaceMode(v) // 工作区=纹理模式（透明清屏），登录页=完整深空
  inst.setUiLocked(false)
  // 退出回登录页（无 node 参数时）：相机回总览漂移
  if (v && !route.query.node) inst.goOverview()
})

onMounted(() => {
  if (!host.value) return
  inst = useNebulaNav({
    host: host.value,
    nodes: NAV_NODES,
    interactive: () => route.path === '/login',
    onArrive: (n) => getNebulaHandlers()?.onArrive?.(n),
    onLeave: () => getNebulaHandlers()?.onLeave?.(),
    onBlocked: (n) => getNebulaHandlers()?.onBlocked?.(n),
    isAuthed: () => getNebulaHandlers()?.isAuthed?.() ?? false,
    getScrollOffset: () => getScrollOffset(),
  })
  inst.applyTheme(theme.value as Theme)
  setNebulaApi({
    focusNode: (node, instant, duration, ease) => inst?.focusNode(node, instant, duration, ease),
    goOverview: (instant) => inst?.goOverview(instant),
    pulseStars: () => inst?.pulseStars(),
    setDensity: (fraction, ms) => inst?.setDensity(fraction, ms),
    projectNode: (node) => inst?.projectNode(node) ?? null,
    setUiLocked: (v) => inst?.setUiLocked(v),
    setScrollOffset: (v) => setScrollOffset(v),
    isBusy: () => inst?.isBusy() ?? false,
  })
})

onBeforeUnmount(() => {
  inst?.dispose()
  inst = null
  setNebulaApi(null)
})
</script>

<template>
  <div class="nebula-bg" :class="{ 'is-interactive': isLogin }" :style="{ opacity }" aria-hidden="true">
    <div ref="host" class="nebula-bg-host"></div>
  </div>
</template>

<style>
.nebula-bg {
  position: fixed; inset: 0; z-index: 0;
  pointer-events: none;
  transition: opacity 0.4s ease;
}
.nebula-bg-host { position: absolute; inset: 0; }
/* 登录路由：星域画布可接收拖拽/悬停 */
.nebula-bg.is-interactive .nebula-bg-host { pointer-events: auto; }
/* WebGL 上下文丢失：隐藏死画布，body 底色透出（静态浅色降级） */
.webgl-lost .nebula-bg-host { visibility: hidden; }
</style>
