<script setup lang="ts">
/**
 * 卡内空白装饰：低透明度蜂窝簇（描边蜂窝 + 个别品牌色填充蜂窝）
 * 挂在内容卡内部（z-index -1：卡片底色之上、页面内容之下），只露在空白处
 * 颜色由主题变量驱动（--hex-line/--hex-fill/--hex-glow）：白天浅蓝、夜间冰川微荧光
 * flip = 水平镜像，让不同页面的簇形态有变化；随内容滚动固定在内容末尾空白处
 * pos = 'br' 右下（默认，向上渐隐）/ 'tl' 左上（向下渐隐）
 */
withDefaults(defineProps<{ flip?: boolean; pos?: 'br' | 'tl' }>(), { pos: 'br' })
</script>

<template>
  <div class="hex-decor" :class="{ flip, tl: pos === 'tl' }" aria-hidden="true">
    <svg viewBox="0 0 208 195" fill="none" xmlns="http://www.w3.org/2000/svg">
      <!-- 描边蜂窝 -->
      <g stroke="var(--hex-line)" stroke-width="1.4">
        <polygon points="26,0 52,15 52,45 26,60 0,45 0,15" />
        <polygon points="130,0 156,15 156,45 130,60 104,45 104,15" />
        <polygon points="0,45 26,60 26,90 0,105 -26,90 -26,60" />
        <polygon points="52,45 78,60 78,90 52,105 26,90 26,60" />
        <polygon points="104,45 130,60 130,90 104,105 78,90 78,60" />
        <polygon points="26,90 52,105 52,135 26,150 0,135 0,105" />
        <polygon points="78,90 104,105 104,135 78,150 52,135 52,105" />
        <polygon points="130,90 156,105 156,135 130,150 104,135 104,105" />
        <polygon points="52,135 78,150 78,180 52,195 26,180 26,150" />
        <polygon points="104,135 130,150 130,180 104,195 78,180 78,150" />
        <polygon points="156,135 182,150 182,180 156,195 130,180 130,150" />
      </g>
      <!-- 填充蜂窝：夜间为冰川微荧光（外圈低透明描边 = 不刺眼的柔光晕） -->
      <g stroke="var(--hex-glow)" stroke-width="6">
        <polygon points="78,0 104,15 104,45 78,60 52,45 52,15" />
        <polygon points="156,45 182,60 182,90 156,105 130,90 130,60" />
        <polygon points="182,90 208,105 208,135 182,150 156,135 156,105" />
      </g>
      <g fill="var(--hex-fill)">
        <polygon points="78,0 104,15 104,45 78,60 52,45 52,15" />
        <polygon points="156,45 182,60 182,90 156,105 130,90 130,60" />
        <polygon points="182,90 208,105 208,135 182,150 156,135 156,105" />
      </g>
    </svg>
  </div>
</template>

<style scoped>
.hex-decor {
  position: absolute; right: 2%; bottom: 0;
  width: min(46%, 560px);
  pointer-events: none; z-index: -1;
  -webkit-mask-image: linear-gradient(to top, #000 0%, rgba(0, 0, 0, 0.5) 55%, transparent 95%);
  mask-image: linear-gradient(to top, #000 0%, rgba(0, 0, 0, 0.5) 55%, transparent 95%);
}
.hex-decor svg { display: block; width: 100%; height: auto; }
.hex-decor.flip svg { transform: scaleX(-1); }
/* 左上档位：锚定卡片左上，向下方渐隐 */
.hex-decor.tl {
  left: 2%; right: auto; top: 0; bottom: auto;
  width: min(38%, 480px);
  -webkit-mask-image: linear-gradient(to bottom, #000 0%, rgba(0, 0, 0, 0.5) 55%, transparent 95%);
  mask-image: linear-gradient(to bottom, #000 0%, rgba(0, 0, 0, 0.5) 55%, transparent 95%);
}
@media (max-width: 720px) {
  .hex-decor { display: none; }
}
</style>
