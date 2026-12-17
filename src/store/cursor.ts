import { reactive } from 'vue'

/** 全局自定义光标状态：composable（WebGL 悬停）与组件（DOM 悬停）共同写入，NebulaCursor 读取渲染 */
export const cursorState = reactive({
  /** 悬停可点击元素/功能节点 */
  active: false,
  /** 按下 */
  pressed: false,
  /** 悬停可编辑输入框：隐藏箭头显示文字插入符 */
  text: false,
  /** 悬停只读/禁用的文本输入框：显示禁止光标（如个人设置的锁定手机号/邮箱） */
  blocked: false,
})
