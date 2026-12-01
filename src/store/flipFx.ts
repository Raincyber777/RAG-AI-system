/**
 * 翻页过渡特效总线（模块级单例）
 * 任意表面调用 playFlipRoute() 后，FlipOverlay 播放一次双折面翻页动画；
 * router.afterEach 里调用 playFlipRoute() 让每次路由切换都带翻页过渡。
 * 冷却窗口：900ms 内重复触发只播一次，避免连续导航叠动画。
 */
import { reactive } from 'vue'

export const flipFx = reactive({ playing: false, lastPlay: 0 })

export function playFlipRoute() {
  const now = Date.now()
  if (flipFx.playing || now - flipFx.lastPlay < 900) return
  flipFx.playing = true
  flipFx.lastPlay = now
  window.setTimeout(() => {
    flipFx.playing = false
  }, 820)
}
