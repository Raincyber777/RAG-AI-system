import { reactive } from 'vue'

/** 全局自定义光标状态：composable（WebGL 悬停）与组件（DOM 悬停）共同写入，NebulaCursor 读取渲染 */
export const cursorState = reactive({
  /** 悬停可点击元素/功能节点 */
  active: false,
  /** 按下 */
  pressed: false,
  /** 悬停输入框：隐藏箭头显示文字插入符 */
  text: false,
})
