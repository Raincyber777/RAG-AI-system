<script setup lang="ts">
/**
 * 3D 星云导航 Demo（/nebula · 公开演示路由）
 * 三层架构演示页：WebGL 层挂 host，DOM 叠加层承载占位内容，节点配置见 config/nebulaNav.ts
 * 后续接入真实页面时：往 NAV_NODES 加节点 + 在面板处渲染真实业务组件
 */
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import LogoMark from '@/components/LogoMark.vue'
import { NAV_NODES, type NebulaNode } from '@/config/nebulaNav'
import { useNebulaNav } from '@/composables/useNebulaNav'

const route = useRoute()
const router = useRouter()
const host = ref<HTMLElement | null>(null)
const active = ref<NebulaNode | null>(null)
let nav: ReturnType<typeof useNebulaNav> | null = null

const isAuthed = () => !!localStorage.getItem('zy_token') || !!localStorage.getItem('zy_guest')

function syncQuery(node: NebulaNode | null) {
  const q = { ...route.query }
  if (node) q.node = node.name
  else delete q.node
  router.replace({ query: q })
}

onMounted(() => {
  if (!host.value) return
  nav = useNebulaNav({
    host: host.value,
    nodes: NAV_NODES,
    isAuthed,
    onArrive: (n) => {
      active.value = n
      syncQuery(n)
    },
    onLeave: () => {
      active.value = null
      syncQuery(null)
    },
    onBlocked: (n) => {
      ElMessage.warning(`「${n.label}」需要登录后才能探索`)
    },
  })
  const q = typeof route.query.node === 'string' ? route.query.node : ''
  const target = NAV_NODES.find((n) => n.name === q)
  if (target) nav.focusNode(target, true)
})

onBeforeUnmount(() => {
  nav?.dispose()
  nav = null
})
</script>

<template>
  <div class="nebula-page">
    <div ref="host" class="nv-host"></div>

    <header class="nv-brand">
      <LogoMark :size="26" />
      <span class="nv-brand-name">智学纪要 · 星云导航</span>
      <span class="nv-brand-tag">Demo</span>
    </header>

    <div class="nv-hint">移动鼠标环视星域 · 拖拽旋转 · 点击星球进入页面</div>

    <Transition name="nv-fade">
      <section v-if="active" class="nv-panel">
        <p class="nv-panel-tag">已抵达节点</p>
        <h2 class="nv-panel-title">{{ active.label }}</h2>
        <p class="nv-panel-route">{{ active.route }}<span v-if="active.auth"> · 需登录</span></p>
        <p class="nv-panel-desc">占位内容：飞行抵达后 DOM 叠加层淡入。后续在此渲染真实业务页面组件。</p>
        <button class="nv-back" type="button" @click="nav?.goOverview()">返回总览</button>
      </section>
    </Transition>
  </div>
</template>

<style scoped>
.nebula-page { position: relative; width: 100vw; height: 100vh; overflow: hidden; background: #0a1628; }
@media (pointer: fine) {
  .nebula-page, .nebula-page * { cursor: none !important; }
}
.nv-host { position: absolute; inset: 0; }
.nv-brand { position: absolute; top: 0; left: 0; right: 0; display: flex; align-items: center; gap: 10px; padding: 18px 26px; z-index: 5; }
.nv-brand-name { font-size: 14px; font-weight: 700; color: #dcedf5; letter-spacing: 0.04em; }
.nv-brand-tag { font-size: 11px; color: #4dd0e1; border: 1px solid rgba(77, 208, 225, 0.45); border-radius: 999px; padding: 1px 9px; }
.nv-hint { position: absolute; left: 50%; bottom: 26px; transform: translateX(-50%); font-size: 12.5px; color: rgba(190, 224, 238, 0.5); letter-spacing: 0.12em; z-index: 5; pointer-events: none; }

.nv-panel {
  position: absolute; right: 6vw; top: 50%; transform: translateY(-50%); z-index: 6;
  width: min(380px, 86vw); box-sizing: border-box; padding: 28px 30px;
  background: rgba(8, 26, 44, 0.78); border: 1px solid rgba(77, 208, 225, 0.35);
  border-radius: 18px; backdrop-filter: blur(10px);
  box-shadow: 0 18px 60px rgba(0, 0, 0, 0.45);
}
.nv-panel-tag { font-size: 11px; letter-spacing: 0.28em; color: #4dd0e1; margin: 0 0 10px; }
.nv-panel-title { font-family: 'Noto Serif SC', 'STZhongsong', 'SimSun', serif; font-size: 26px; font-weight: 900; color: #fff; margin: 0 0 6px; }
.nv-panel-route { font-size: 12.5px; color: #6f9db0; margin: 0 0 14px; font-family: Consolas, monospace; }
.nv-panel-desc { font-size: 13px; line-height: 1.8; color: rgba(205, 233, 243, 0.75); margin: 0 0 20px; }
.nv-back {
  border: 1px solid rgba(77, 208, 225, 0.55); background: rgba(77, 208, 225, 0.14); color: #d3f1f7;
  border-radius: 999px; padding: 10px 22px; font-size: 13px; font-weight: 600; transition: all 0.18s ease;
}
.nv-back:hover { background: rgba(77, 208, 225, 0.3); }

.nv-fade-enter-active, .nv-fade-leave-active { transition: opacity 0.45s ease, transform 0.45s ease; }
.nv-fade-enter-from, .nv-fade-leave-to { opacity: 0; transform: translateY(calc(-50% + 14px)); }
</style>

<style>
/* CSS2D 动态元素拿不到 scoped 属性，用全局样式 */
.nv-label {
  display: inline-flex; align-items: center; gap: 5px;
  font-size: 12px; font-weight: 600; color: #cfeaf2; white-space: nowrap;
  background: rgba(10, 32, 50, 0.62); border: 1px solid rgba(77, 208, 225, 0.32);
  border-radius: 999px; padding: 3px 11px;
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.6);
  transition: all 0.15s ease;
  pointer-events: auto; user-select: none;
}
.nv-label.on { color: #fff; border-color: rgba(255, 183, 77, 0.85); background: rgba(255, 183, 77, 0.2); box-shadow: 0 0 14px rgba(255, 183, 77, 0.45); }

.nv-cursor {
  position: fixed; left: 0; top: 0; width: 12px; height: 12px; border-radius: 50%;
  pointer-events: none; z-index: 9999;
  background: radial-gradient(circle, #ffffff 0%, #7fdbf0 42%, rgba(77, 208, 225, 0) 74%);
  box-shadow: 0 0 10px rgba(77, 208, 225, 0.9), 0 0 24px rgba(77, 208, 225, 0.45);
  transition: width 0.15s ease, height 0.15s ease;
}
.nv-cursor.big { width: 28px; height: 28px; }
</style>
