<script setup lang="ts">
// 应用根组件：挂载路由视图 + 翻页路由过渡层（每次路由切换播放一次翻页动画）
import FlipOverlay from '@/components/FlipOverlay.vue'
</script>

<template>
  <router-view v-slot="{ Component }">
    <FlipOverlay />
    <component :is="Component" />
  </router-view>
</template>

<style scoped></style>
