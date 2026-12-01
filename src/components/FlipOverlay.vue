<script setup lang="ts">
/**
 * 翻页路由过渡层：路由切换时播放一次双折面翻页动画（弯折 + 动态阴影 + 页缘厚度）。
 * 纯视觉层：覆盖屏幕期间完成路由切换，展开后露出新页面；不参与任何业务逻辑。
 * 由 store/flipFx 的 flipFx.playing 驱动。
 */
import { watch, nextTick } from 'vue'
import { flipFx } from '@/store/flipFx'

const emit = defineEmits<{ (e: 'midpoint'): void }>()

watch(
  () => flipFx.playing,
  (playing) => {
    if (playing) {
      // 页面翻至半程（约 300ms，已完全遮住屏幕）时通知调用方切换路由
      window.setTimeout(() => emit('midpoint'), 300)
    }
  },
)
</script>

<template>
  <div class="flip-fx" :class="{ playing: flipFx.playing }" aria-hidden="true">
    <div class="fx-underlay"></div>
    <div class="fx-page">
      <div class="fx-face fx-front"></div>
      <div class="fx-face fx-back"></div>
      <div class="fx-shade"></div>
      <div class="fx-edge"></div>
    </div>
    <div class="fx-spine"></div>
  </div>
</template>

<style scoped>
.flip-fx { position: fixed; inset: 0; z-index: 2000; pointer-events: none; perspective: 2200px; opacity: 0; }
.flip-fx.playing { opacity: 1; }
/* 底衬：翻页全程垫在翻转页下方，遮住底层路由切换瞬间 */
.fx-underlay { position: absolute; inset: 0; background: var(--page-paper, #f4f2ec); opacity: 0; }
.flip-fx.playing .fx-underlay { animation: fx-underlay-fade 0.82s ease both; }
@keyframes fx-underlay-fade { 0% { opacity: 0; } 22% { opacity: 1; } 78% { opacity: 1; } 100% { opacity: 0; } }

/* 翻转页：铰链在左缘，rotateY 0 → -180 双折面 */
.fx-page { position: absolute; inset: 0; transform-style: preserve-3d; transform-origin: left center; opacity: 0; }
.flip-fx.playing .fx-page { animation: fx-turn 0.82s cubic-bezier(0.42, 0, 0.36, 1) both; }
@keyframes fx-turn { 0% { transform: rotateY(0deg); opacity: 0; } 12% { opacity: 1; transform: rotateY(-8deg); } 100% { transform: rotateY(-180deg); opacity: 1; } }

.fx-face { position: absolute; inset: 0; backface-visibility: hidden; }
/* 正面：旧页纸面（暖纸色 + 微纹理） */
.fx-front {
  background:
    linear-gradient(105deg, rgba(190, 183, 170, 0.16) 0%, rgba(190, 183, 170, 0) 34%),
    linear-gradient(180deg, #f7f4ec 0%, #f1ede2 100%);
}
/* 背面：翻过来后可见的纸背 */
.fx-back {
  transform: rotateY(180deg);
  background:
    radial-gradient(120% 90% at 78% 30%, rgba(255, 255, 255, 0.5) 0%, rgba(255, 255, 255, 0) 55%),
    linear-gradient(180deg, #efece3 0%, #e7e3d6 100%);
}
/* 动态阴影：随翻页角度在纸面上扫过的褶皱阴影 */
.fx-shade { position: absolute; inset: 0; }
.flip-fx.playing .fx-shade { animation: fx-shade-sweep 0.82s ease both; }
@keyframes fx-shade-sweep {
  0% { background: linear-gradient(90deg, rgba(31, 26, 18, 0) 0%, rgba(31, 26, 18, 0) 100%); }
  38% { background: linear-gradient(90deg, rgba(31, 26, 18, 0.22) 0%, rgba(31, 26, 18, 0.05) 45%, rgba(31, 26, 18, 0) 70%); }
  62% { background: linear-gradient(90deg, rgba(31, 26, 18, 0) 30%, rgba(31, 26, 18, 0.16) 72%, rgba(31, 26, 18, 0.3) 100%); }
  100% { background: linear-gradient(90deg, rgba(31, 26, 18, 0) 0%, rgba(31, 26, 18, 0) 100%); }
}
/* 页缘厚度：翻转页前缘的三层纸边 */
.fx-edge { position: absolute; top: 0; bottom: 0; right: 0; width: 9px; opacity: 0; }
.flip-fx.playing .fx-edge {
  animation: fx-edge-show 0.82s ease both;
  background: repeating-linear-gradient(180deg, #e8e4d8 0px, #d9d4c6 3px, #efece2 6px);
}
@keyframes fx-edge-show { 0% { opacity: 0; } 15% { opacity: 1; } 85% { opacity: 1; } 100% { opacity: 0; } }

/* 书脊凹槽：翻页时屏幕中线处的凹陷阴影 */
.fx-spine { position: absolute; top: 0; bottom: 0; left: 50%; width: 60px; transform: translateX(-50%); opacity: 0; }
.flip-fx.playing .fx-spine {
  animation: fx-spine-show 0.82s ease both;
  background: linear-gradient(90deg, rgba(31, 26, 18, 0) 0%, rgba(31, 26, 18, 0.12) 46%, rgba(31, 26, 18, 0.18) 50%, rgba(31, 26, 18, 0.1) 56%, rgba(31, 26, 18, 0) 100%);
}
@keyframes fx-spine-show { 0%, 100% { opacity: 0; } 50% { opacity: 1; } }
</style>
