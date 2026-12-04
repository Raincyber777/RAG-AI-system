<script setup lang="ts">
// 应用根组件：挂载路由视图 + 翻页路由过渡层 + 全局自定义光标（单例，不随路由销毁）+ 进站转场层
import FlipOverlay from '@/components/FlipOverlay.vue'
import NebulaCursor from '@/components/NebulaCursor.vue'
import SpaceWarpLayer from '@/components/SpaceWarpLayer.vue'
</script>

<template>
  <router-view v-slot="{ Component }">
    <FlipOverlay />
    <component :is="Component" />
  </router-view>
  <SpaceWarpLayer />
  <NebulaCursor />
</template>

<style scoped></style>
