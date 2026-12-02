export interface NebulaNode {
  name: string
  label: string
  icon?: string
  pos: [number, number, number]
  route: string
  auth?: boolean
  /** 隐藏标签：节点存在但不渲染文字标签（如登录节点由「开始使用」按钮承担入口） */
  hidden?: boolean
}

export const NAV_NODES: NebulaNode[] = [
  { name: 'studio', label: '课堂纪要', pos: [-105, 55, -15], route: '/studio', auth: true },
  { name: 'qa', label: '智能问答', pos: [110, 50, -30], route: '/qa' },
  { name: 'notes', label: '我的纪要', pos: [-95, -60, 20], route: '/notes', auth: true },
  { name: 'dashboard', label: '数据看板', pos: [100, -55, -10], route: '/dashboard', auth: true },
  { name: 'login', label: '登录 / 注册', pos: [10, -55, 0], route: '/login', hidden: true },
]
