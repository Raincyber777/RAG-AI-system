<script setup lang="ts">
import { watch, onBeforeUnmount } from 'vue'
import { spaceWarp } from '@/state/spaceWarp'

let t: ReturnType<typeof setTimeout> | null = null
watch(
  () => spaceWarp.phase,
  (p) => {
    if (p === 'fade') {
      if (t) clearTimeout(t)
      t = setTimeout(() => { spaceWarp.phase = 'idle' }, 560)
    }
  },
)
onBeforeUnmount(() => { if (t) clearTimeout(t) })
</script>

<template>
  <div v-if="spaceWarp.phase !== 'idle'" class="space-warp" :class="spaceWarp.phase" :style="{ '--wc': spaceWarp.color }" aria-hidden="true"></div>
</template>

<style>
.space-warp { position: fixed; inset: 0; z-index: 950; pointer-events: auto; }
.space-warp.dive {
  background: radial-gradient(circle at 50% 46%, transparent 0%, rgba(4, 4, 8, 0.26) 56%, rgba(4, 4, 8, 0.6) 100%);
  animation: warp-vig-in 0.45s ease both;
}
.space-warp.ramp,
.space-warp.flash,
.space-warp.fade {
  background: radial-gradient(circle at 50% 46%,
    color-mix(in srgb, var(--wc) 55%, white) 0%,
    var(--wc) 22%,
    color-mix(in srgb, var(--wc) 30%, rgba(6, 7, 11, 0.94)) 52%,
    rgba(4, 4, 9, 0.98) 100%);
}
.space-warp.ramp { animation: warp-ramp-in 0.42s ease both; }
.space-warp.flash { animation: warp-full-in 0.12s ease both; }
.space-warp.fade { animation: warp-out 0.52s ease both; pointer-events: none; }
@keyframes warp-vig-in { from { opacity: 0; } to { opacity: 1; } }
@keyframes warp-ramp-in { from { opacity: 0; } to { opacity: 1; } }
@keyframes warp-full-in { from { opacity: 0.55; } to { opacity: 1; } }
@keyframes warp-out { from { opacity: 1; } to { opacity: 0; } }
@media (prefers-reduced-motion: reduce) {
  .space-warp.dive, .space-warp.ramp, .space-warp.flash, .space-warp.fade { animation-duration: 0.15s; }
}
</style>
