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
