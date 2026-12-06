<script setup lang="ts">
import { watch, onBeforeUnmount } from 'vue'
import { spaceWarp, WARP_PARAMS } from '@/state/spaceWarp'

let t: ReturnType<typeof setTimeout> | null = null
watch(
  () => spaceWarp.phase,
  (p) => {
    if (p === 'settle') {
      if (t) clearTimeout(t)
      t = setTimeout(() => { spaceWarp.phase = 'idle' }, 460)
    }
  },
)
onBeforeUnmount(() => { if (t) clearTimeout(t) })
</script>

<template>
  <div
    v-if="spaceWarp.phase !== 'idle'"
    class="space-warp"
    :class="spaceWarp.phase"
    :style="{ '--peak': WARP_PARAMS.starConvergence }"
    aria-hidden="true"
  ></div>
</template>

<style>
/* 中性深色纱：峰值 0.32 透明度，只压暗重心、绝不遮死画面，无任何彩色闪光 */
.space-warp { position: fixed; inset: 0; z-index: 950; pointer-events: auto; background: #0a0a0b; }
.space-warp.veil { animation: warp-veil-in 0.38s ease both; }
.space-warp.settle { animation: warp-veil-out 0.44s ease both; pointer-events: none; }
@keyframes warp-veil-in { from { opacity: 0; } to { opacity: var(--peak, 0.32); } }
@keyframes warp-veil-out { from { opacity: var(--peak, 0.32); } to { opacity: 0; } }
@media (prefers-reduced-motion: reduce) {
  .space-warp.veil, .space-warp.settle { animation-duration: 0.25s; }
}
</style>
