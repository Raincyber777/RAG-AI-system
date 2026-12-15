<script setup lang="ts">
/**
 * Canvas 图形验证码：4 位随机字符（去除易混淆 IO01），点击图片刷新
 * 通过 defineExpose 暴露当前验证码，父组件在提交时比对
 */
import { ref, onMounted } from 'vue'

const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const emit = defineEmits<{ (e: 'generated', code: string): void }>()
const canvas = ref<HTMLCanvasElement | null>(null)
const code = ref('')

function draw() {
  code.value = Array.from({ length: 4 }, () => CHARS[Math.floor(Math.random() * CHARS.length)]).join('')
  emit('generated', code.value)
  const c = canvas.value
  if (!c) return
  const g = c.getContext('2d')!
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#315efb'
  g.fillStyle = '#1c1c1e'
  g.fillRect(0, 0, 120, 44)
  for (let i = 0; i < 4; i++) {
    g.save()
    g.translate(14 + i * 28, 24 + (Math.random() - 0.5) * 8)
    g.rotate((Math.random() - 0.5) * 0.4)
    g.font = 'bold 24px Consolas, Monaco, monospace'
    g.fillStyle = accent
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillText(code.value[i] ?? '', 0, 0)
    g.restore()
  }
  for (let i = 0; i < 4; i++) {
    g.save()
    g.globalAlpha = 0.2 + Math.random() * 0.3
    g.strokeStyle = accent
    g.lineWidth = 1
    g.beginPath()
    g.moveTo(Math.random() * 120, Math.random() * 44)
    g.lineTo(Math.random() * 120, Math.random() * 44)
    g.stroke()
    g.restore()
  }
}

function refresh() {
  draw()
}

defineExpose({ code, refresh })

onMounted(draw)
</script>

<template>
  <canvas ref="canvas" class="captcha-canvas" width="120" height="44" :data-code="code" title="点击刷新验证码" @click="refresh"></canvas>
</template>

<style scoped>
.captcha-canvas {
  width: 120px;
  height: 44px;
  border-radius: 4px;
  flex-shrink: 0;
}
</style>
