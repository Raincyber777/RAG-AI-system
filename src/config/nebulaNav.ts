export interface NebulaNode {
  name: string
  label: string
  icon?: string
  pos: [number, number, number]
  route: string
  auth?: boolean
}

export const NAV_NODES: NebulaNode[] = [
  { name: 'studio', label: '课堂纪要', pos: [-55, 22, -10], route: '/studio', auth: true },
  { name: 'qa', label: '智能问答', pos: [58, 26, -25], route: '/qa' },
  { name: 'notes', label: '我的纪要', pos: [-48, -28, 15], route: '/notes', auth: true },
  { name: 'dashboard', label: '数据看板', pos: [52, -24, -5], route: '/dashboard', auth: true },
  { name: 'login', label: '登录 / 注册', pos: [0, -50, -15], route: '/login' },
]
