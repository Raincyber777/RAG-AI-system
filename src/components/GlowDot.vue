<script setup lang="ts">
/** 发光节点（首页星云视觉语言的轻量复用）：size/颜色/脉冲可配 */
withDefaults(defineProps<{ size?: number; color?: string; pulse?: boolean; dim?: boolean }>(), {
  size: 6,
  color: 'var(--accent)',
  pulse: false,
  dim: false,
})
</script>

<template>
  <span
    class="glow-dot"
    :class="{ pulse, dim }"
    :style="{ width: size + 'px', height: size + 'px', '--gd-color': color }"
    aria-hidden="true"
  ></span>
</template>

<style>
.glow-dot {
  display: inline-block; flex-shrink: 0; border-radius: 50%;
  background: var(--gd-color);
  box-shadow: 0 0 6px var(--gd-color), 0 0 14px color-mix(in srgb, var(--gd-color) 55%, transparent);
}
.glow-dot.dim { opacity: 0.45; }
.glow-dot.pulse { animation: glow-dot-pulse 2.4s ease-in-out infinite; }
@keyframes glow-dot-pulse {
  0%, 100% { box-shadow: 0 0 6px var(--gd-color), 0 0 14px color-mix(in srgb, var(--gd-color) 55%, transparent); }
  50% { box-shadow: 0 0 10px var(--gd-color), 0 0 26px color-mix(in srgb, var(--gd-color) 70%, transparent); }
}
@media (prefers-reduced-motion: reduce) {
  .glow-dot.pulse { animation: none; }
}
</style>
