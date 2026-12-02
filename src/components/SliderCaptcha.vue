<script setup lang="ts">
/**
 * 滑块拼图验证码：拖到 90% 以上松手即通过，否则回弹
 * pointerdown/move/up 同时覆盖鼠标与触摸，滑块用 translateX 定位
 */
import { ref, computed, onBeforeUnmount } from 'vue'

const emit = defineEmits<{ (e: 'verified'): void }>()

const track = ref<HTMLElement | null>(null)
const dragging = ref(false)
const offset = ref(0)
const verified = ref(false)
let startX = 0
let maxOffset = 0

function onDown(e: PointerEvent) {
  if (verified.value) return
  dragging.value = true
  startX = e.clientX
  maxOffset = (track.value?.clientWidth ?? 0) - 44
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
}
function onMove(e: PointerEvent) {
  if (!dragging.value) return
  offset.value = Math.min(Math.max(e.clientX - startX, 0), maxOffset)
}
function onUp() {
  window.removeEventListener('pointermove', onMove)
  window.removeEventListener('pointerup', onUp)
  dragging.value = false
  if (maxOffset > 0 && offset.value >= maxOffset * 0.9) {
    offset.value = maxOffset
    verified.value = true
    emit('verified')
  } else {
    offset.value = 0
  }
}
onBeforeUnmount(() => {
  window.removeEventListener('pointermove', onMove)
  window.removeEventListener('pointerup', onUp)
})

const fillWidth = computed(() => `${offset.value + 44}px`)
</script>

<template>
  <div ref="track" class="slider-track" :class="{ dragging, verified }">
    <div class="track-fill" :style="{ width: fillWidth }"></div>
    <span class="track-hint">{{ verified ? '验证通过' : '按住滑块，拖动到最右侧' }}</span>
    <div class="slider-handle" :style="{ transform: `translateX(${offset}px)` }" @pointerdown.prevent="onDown">
      <svg v-if="!verified" viewBox="0 0 24 24" width="18" height="18">
        <path d="M9 5l7 7-7 7" stroke="#fff" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
      <svg v-else viewBox="0 0 24 24" width="18" height="18">
        <path d="M5 13l4 4L19 7" stroke="#fff" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </div>
  </div>
</template>

<style scoped>
.slider-track {
  position: relative; height: 44px; border-radius: 4px;
  background: rgba(255, 255, 255, 0.06); overflow: hidden; touch-action: none;
}
.track-fill {
  position: absolute; left: 0; top: 0; bottom: 0;
  background: rgba(255, 107, 53, 0.2);
}
.track-hint {
  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
  font-size: 12px; color: rgba(255, 255, 255, 0.35); letter-spacing: 0.08em; pointer-events: none;
}
.slider-track.verified .track-hint { color: #ff6b35; }
.slider-handle {
  position: absolute; left: 0; top: 0; width: 44px; height: 44px;
  background: #ff6b35; border-radius: 4px;
  display: flex; align-items: center; justify-content: center;
  transform: translateX(0);
  transition: transform 0.3s cubic-bezier(0.4, 0, 0.2, 1);
}
.slider-track.dragging .slider-handle { transition: none; }
</style>
