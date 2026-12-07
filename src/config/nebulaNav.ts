export interface NebulaNode {
  name: string
  label: string
  icon?: string
  pos: [number, number, number]
  route?: string
  auth?: boolean
}

export const NAV_NODES: NebulaNode[] = [
  { name: 'product', label: '产品功能', pos: [-105, 55, -15] },
  { name: 'how', label: '使用流程', pos: [110, 50, -30] },
  { name: 'faq', label: '常见问题', pos: [-95, -50, 20] },
  { name: 'login', label: '登录 / 注册', pos: [140, 0, 0] },
]

/** 工作区路由的相机锚点：每个功能对应星域中一个视角，路由切换 = 相机飞行 */
export const VIEW_ANCHORS: Record<string, { pos: [number, number, number]; look: [number, number, number] }> = {
  '/studio': { pos: [0, 8, 96], look: [0, 4, 0] },
  '/qa': { pos: [-72, 28, 92], look: [-24, 6, 0] },
  '/notes': { pos: [76, 24, 94], look: [30, 4, 0] },
  '/quiz': { pos: [-44, -28, 100], look: [-12, -8, 0] },
  '/study': { pos: [42, -24, 102], look: [12, -6, 0] },
  '/dashboard': { pos: [0, 58, 132], look: [0, 0, 0] },
  '/announcements': { pos: [60, 40, 100], look: [20, 10, 0] },
  '/settings': { pos: [-60, 35, 98], look: [-20, 8, 0] },
  '/feedback': { pos: [-30, -34, 98], look: [-8, -10, 0] },
  '/guide': { pos: [30, 38, 96], look: [8, 10, 0] },
  default: { pos: [0, 25, 110], look: [0, 6, 0] },
}
