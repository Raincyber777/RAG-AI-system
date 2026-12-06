import { reactive } from 'vue'

/** 转场可调参数（集中管理，安静版：汇聚→交叉淡化→沉淀，无闪光） */
export const WARP_PARAMS = {
  enterDuration: 850,          // 登录/注册进站总时长（A 汇聚 220 + B 交叉 360 + C 沉淀 270）
  convergeMs: 220,             // 阶段A：汇聚
  crossMs: 360,                // 阶段B：交叉淡化（路由在暗纱铺满时切换）
  switchDuration: 520,         // 身份切换总时长
  exitDuration: 420,           // 退出总时长
  jumpDelayMs: 380,            // 跨端跳转前暗纱铺满时刻
  starConvergence: 0.32,       // 暗纱峰值强度（视觉重心收紧，绝不遮死画面）
  backgroundFinalOpacity: 0.08, // 工作区星域最终透明度
  pageEnterOffset: 14,         // 页面进入位移 px
  staggerDelay: [0, 40, 80],   // 壳层三段入场延迟（侧栏/顶栏/主内容）
}

/** 转场状态：veil=中性暗纱渐入（旧页同步淡出，交叉期），settle=暗纱淡出（新页进入） */
export const spaceWarp = reactive({
  phase: 'idle' as 'idle' | 'veil' | 'settle',
})

let watchdog: ReturnType<typeof setTimeout> | null = null
let lastWarpAt = 0

function armWatchdog() {
  if (watchdog) clearTimeout(watchdog)
  watchdog = setTimeout(() => { spaceWarp.phase = 'idle' }, 5000)
}

/** 登录/注册进站：暗纱渐入，380ms 后由调用方切路由并 settle */
export function beginEnter() {
  spaceWarp.phase = 'veil'
  armWatchdog()
}

/** 身份切换/跨端跳转：暗纱渐入，jumpDelayMs 后由调用方跳转 */
export function dimJump() {
  spaceWarp.phase = 'veil'
  armWatchdog()
}

/** 路由已切换：暗纱淡出，进入沉淀阶段 */
export function settleWarp() {
  spaceWarp.phase = 'settle'
  lastWarpAt = Date.now()
  armWatchdog()
}

/** 刚完成一次进站转场（供落地页触发入场动画；窗口覆盖挂载延迟） */
export function recentlyWarped() {
  return Date.now() - lastWarpAt < 4500
}
