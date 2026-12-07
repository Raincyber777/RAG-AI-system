import type { NebulaNode } from '@/config/nebulaNav'

/**
 * 星域全局单例服务：实例由 App 级 NebulaBackground 创建并常驻，
 * 首页组件通过注册回调/调用 API 与其通信（路由切换不销毁、不叠加）。
 */

export interface NebulaHandlers {
  onArrive?: (node: NebulaNode) => void
  onLeave?: () => void
  onBlocked?: (node: NebulaNode) => void
  isAuthed?: () => boolean
}

export interface NebulaApi {
  focusNode: (node: NebulaNode, instant?: boolean, duration?: number, ease?: (t: number) => number) => void
  goOverview: (instant?: boolean) => void
  pulseStars: () => void
  setDensity: (fraction: number, ms?: number) => void
  projectNode: (node: NebulaNode) => { x: number; y: number } | null
  setUiLocked: (v: boolean) => void
  setScrollOffset: (v: number) => void
  isBusy: () => boolean
}

let handlers: NebulaHandlers | null = null
let api: NebulaApi | null = null
let scrollOffset = 0

export function setScrollOffset(v: number) {
  scrollOffset = v
}

export function getScrollOffset(): number {
  return scrollOffset
}

export function registerNebulaHandlers(h: NebulaHandlers | null) {
  handlers = h
}

export function getNebulaHandlers(): NebulaHandlers | null {
  return handlers
}

export function setNebulaApi(a: NebulaApi | null) {
  api = a
}

export function getNebula(): NebulaApi | null {
  return api
}
