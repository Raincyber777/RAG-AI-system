<script setup lang="ts">
/**
 * 工作区弱星域背景（Canvas 2D）：登录页星域的"退成弱背景"延续。
 * ambient 常驻低透明度；boost() 短暂增强（身份切换到达时），随后回落。
 */
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { WARP_PARAMS } from '@/state/spaceWarp'

const host = ref<HTMLCanvasElement | null>(null)
const wrap = ref<HTMLDivElement | null>(null)
let ctx: CanvasRenderingContext2D | null = null
let raf = 0
let W = 0
let H = 0
let stars: { x: number; y: number; z: number; r: number; tw: number; warm: boolean }[] = []
let boostUntil = 0
const pointer = { x: 0.5, y: 0.5 }

function resize() {
  if (!host.value || !ctx) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  W = window.innerWidth
  H = window.innerHeight
  host.value.width = Math.round(W * dpr)
  host.value.height = Math.round(H * dpr)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  const n = Math.min(Math.round((W * H) / 16000), 130)
  stars = Array.from({ length: n }, () => ({
    x: Math.random() * W,
    y: Math.random() * H,
    z: 0.3 + Math.random() * 0.7,
    r: 0.5 + Math.random() * 1.2,
    tw: Math.random() * Math.PI * 2,
    warm: Math.random() < 0.18,
  }))
}

function step(t: number) {
  raf = requestAnimationFrame(step)
  if (!ctx) return
  ctx.clearRect(0, 0, W, H)
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const boosting = performance.now() < boostUntil
  for (const s of stars) {
    if (!reduced) {
      s.x += Math.sin(t * 0.00016 + s.tw) * 0.07 * s.z
      s.y += Math.cos(t * 0.00013 + s.tw) * 0.05 * s.z
      if (s.x < -10) s.x = W + 10
      if (s.x > W + 10) s.x = -10
      if (s.y < -10) s.y = H + 10
      if (s.y > H + 10) s.y = -10
    }
    const px = (pointer.x - 0.5) * 10 * s.z
    const py = (pointer.y - 0.5) * 8 * s.z
    const boost = boosting ? 1.9 : 1
    ctx.globalAlpha = Math.max(0.04, (0.42 + 0.34 * Math.sin(t * 0.0011 + s.tw)) * boost)
    ctx.fillStyle = s.warm ? '#ffb489' : '#dfe2ea'
    ctx.beginPath()
    ctx.arc(s.x + px, s.y + py, s.r, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.globalAlpha = 1
}

function onMove(e: PointerEvent) {
  pointer.x = e.clientX / window.innerWidth
  pointer.y = e.clientY / window.innerHeight
}

/** 星域短暂增强（身份切换到达）：1.4s 内回落到 backgroundFinalOpacity */
function boost() {
  boostUntil = performance.now() + 900
  if (wrap.value) {
    wrap.value.style.transition = 'opacity 1.4s ease'
    wrap.value.style.opacity = String(WARP_PARAMS.backgroundFinalOpacity * 2.4)
    window.setTimeout(() => {
      if (wrap.value) wrap.value.style.opacity = String(WARP_PARAMS.backgroundFinalOpacity)
    }, 60)
  }
}

onMounted(() => {
  ctx = host.value?.getContext('2d') ?? null
  resize()
  window.addEventListener('resize', resize)
  window.addEventListener('pointermove', onMove, { passive: true })
  raf = requestAnimationFrame(step)
  if (wrap.value) wrap.value.style.opacity = String(WARP_PARAMS.backgroundFinalOpacity)
})

onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  window.removeEventListener('resize', resize)
  window.removeEventListener('pointermove', onMove)
})

defineExpose({ boost })
</script>

<template>
  <div ref="wrap" class="ws-starfield" aria-hidden="true">
    <canvas ref="host" class="ws-starfield-canvas"></canvas>
  </div>
</template>

<style>
.ws-starfield { position: fixed; inset: 0; z-index: 0; pointer-events: none; opacity: 0.08; }
.ws-starfield-canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
</style>
