export interface NebulaNode {
  name: string
  label: string
  icon?: string
  pos: [number, number, number]
  route: string
  auth?: boolean
}

export const NAV_NODES: NebulaNode[] = [
  { name: 'studio', label: '课堂纪要', pos: [-16, 3, -8], route: '/studio', auth: true },
  { name: 'qa', label: '智能问答', pos: [14, 5, -12], route: '/qa' },
  { name: 'notes', label: '我的纪要', pos: [-8, -4, -16], route: '/notes', auth: true },
  { name: 'dashboard', label: '数据看板', pos: [12, -3, -2], route: '/dashboard', auth: true },
]
