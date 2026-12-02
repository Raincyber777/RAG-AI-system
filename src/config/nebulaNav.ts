export interface NebulaNode {
  name: string
  label: string
  icon?: string
  pos: [number, number, number]
  route: string
  auth?: boolean
}

export const NAV_NODES: NebulaNode[] = [
  { name: 'studio', label: '课堂纪要', pos: [-105, 55, -15], route: '/studio', auth: true },
  { name: 'qa', label: '智能问答', pos: [110, 50, -30], route: '/qa' },
  { name: 'notes', label: '我的纪要', pos: [-95, -50, 20], route: '/notes', auth: true },
  { name: 'dashboard', label: '数据看板', pos: [100, -55, -10], route: '/dashboard', auth: true },
  { name: 'login', label: '登录 / 注册', pos: [140, 0, 0], route: '/login' },
]
