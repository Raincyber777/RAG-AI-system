import { reactive } from 'vue'

/** 进站/跨端转场状态：dive=视角冲入节点（登录），ramp=跨应用跳转前的全屏色彩渐入，flash=满屏闪光，fade=淡出 */
export const spaceWarp = reactive({
  phase: 'idle' as 'idle' | 'dive' | 'ramp' | 'flash' | 'fade',
  color: '#ff6b35',
})

export const WARP_USER = '#ff6b35'
export const WARP_ADMIN = '#5645d4'

let watchdog: ReturnType<typeof setTimeout> | null = null
let lastWarpAt = 0

function armWatchdog() {
  if (watchdog) clearTimeout(watchdog)
  watchdog = setTimeout(() => { spaceWarp.phase = 'idle' }, 5000)
}

export function beginWarp(color: string) {
  spaceWarp.color = color
  spaceWarp.phase = 'dive'
  armWatchdog()
}

export function rampWarp(color: string) {
  spaceWarp.color = color
  spaceWarp.phase = 'ramp'
  armWatchdog()
}

export function flashWarp() {
  spaceWarp.phase = 'flash'
  armWatchdog()
}

export function fadeWarp() {
  spaceWarp.phase = 'fade'
  lastWarpAt = Date.now()
  armWatchdog()
}

/** 刚完成一次进站转场（供落地页触发上移淡入入场；窗口需覆盖 FlipOverlay 的翻页挂载延迟） */
export function recentlyWarped() {
  return Date.now() - lastWarpAt < 4500
}
