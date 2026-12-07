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
import { getNebulaHandlers, setNebulaApi } from '@/state/nebulaService'

const route = useRoute()
const host = ref<HTMLElement | null>(null)
const isLogin = computed(() => route.path === '/login')
const opacity = computed(() => (isLogin.value ? 1 : 0.07))

let inst: ReturnType<typeof useNebulaNav> | null = null

watch(isLogin, (v) => {
  if (!inst) return
  inst.setDensity(v ? 1 : 0.5) // 粒子减半：着色器剔除补间，连线保留
  if (!v) {
    inst.setUiLocked(false)
    inst.goOverview() // 回总览漂移，与工作台淡入并行
  }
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
  })
  setNebulaApi({
    focusNode: (node, instant, duration, ease) => inst?.focusNode(node, instant, duration, ease),
    goOverview: (instant) => inst?.goOverview(instant),
    pulseStars: () => inst?.pulseStars(),
    setDensity: (fraction, ms) => inst?.setDensity(fraction, ms),
    projectNode: (node) => inst?.projectNode(node) ?? null,
    setUiLocked: (v) => inst?.setUiLocked(v),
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
</style>
