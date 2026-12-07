<script setup lang="ts">
// 应用根组件：全局星域背景（常驻单例）+ 路由视图 + 翻页过渡层 + 进站转场层 + 品牌线 + 自定义光标
import NebulaBackground from '@/components/NebulaBackground.vue'
import FlipOverlay from '@/components/FlipOverlay.vue'
import NebulaCursor from '@/components/NebulaCursor.vue'
import SpaceWarpLayer from '@/components/SpaceWarpLayer.vue'
import BrandTopline from '@/components/BrandTopline.vue'
</script>

<template>
  <NebulaBackground />
  <router-view v-slot="{ Component }">
    <FlipOverlay />
    <component :is="Component" />
  </router-view>
  <SpaceWarpLayer />
  <BrandTopline />
  <NebulaCursor />
</template>

<style scoped></style>
