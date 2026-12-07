import { ref } from 'vue'

/** 主题系统：localStorage 持久化 + <html data-theme> 驱动 + 图表色对象 */
export type Theme = 'dark' | 'light'
const KEY = 'zy_theme'

export const theme = ref<Theme>((localStorage.getItem(KEY) as Theme) || 'light')

export function getTheme(): Theme {
  return theme.value
}

export function setTheme(t: Theme) {
  theme.value = t
  localStorage.setItem(KEY, t)
  document.documentElement.dataset.theme = t
}

export function toggleTheme() {
  setTheme(theme.value === 'light' ? 'dark' : 'light')
}

export function applyThemeToDom() {
  document.documentElement.dataset.theme = theme.value
}

/** 图表色（echarts 不读 CSS 变量，按主题给 JS 值） */
export const CHART_COLORS: Record<Theme, {
  accent: string; blue: string; green: string; yellow: string
  grid: string; axis: string; track: string; label: string; border: string
  cloud: string[]
}> = {
  dark: {
    accent: '#FF6B35', blue: '#5B8DD9', green: '#4CAF7D', yellow: '#D9A441',
    grid: 'rgba(255, 255, 255, 0.08)', axis: '#7a7a7a', track: 'rgba(255, 255, 255, 0.06)',
    label: '#9a9a9a', border: '#26262b',
    cloud: ['#FF6B35', '#FF8F66', '#FFB399', '#9A9A9A'],
  },
  light: {
    accent: '#E85D2A', blue: '#4A7BC8', green: '#3E9E6E', yellow: '#C8912F',
    grid: 'rgba(0, 0, 0, 0.08)', axis: '#7a7a7a', track: 'rgba(0, 0, 0, 0.06)',
    label: '#6b6b6b', border: '#ffffff',
    cloud: ['#E85D2A', '#F0754F', '#F49B6B', '#9A9A9A'],
  },
}

export function chartColors() {
  return CHART_COLORS[theme.value]
}
