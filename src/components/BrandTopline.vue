<script setup lang="ts">
/** 全局品牌渐变细线（色板取自首页 ZXJY 光泽渐变），两端顶部统一标识 */
</script>

<template>
  <div class="brand-topline" aria-hidden="true"></div>
</template>

<style>
.brand-topline {
  position: fixed; top: 0; left: 0; right: 0; height: 2px; z-index: 2100;
  pointer-events: none;
  background: linear-gradient(100deg, #ff6b35 0%, #ff8c5a 20%, #ffd5c2 45%, #ff6b35 55%, #ff6b35 100%);
}
</style>
