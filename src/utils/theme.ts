import { ref } from 'vue'

/** 主题系统：localStorage 持久化（用户手动选择优先）+ 首访跟随系统 + <html data-theme> 驱动 + 图表色对象 */
export type Theme = 'dark' | 'light'
const KEY = 'zy_theme'

function initialTheme(): Theme {
  const saved = localStorage.getItem(KEY) as Theme | null
  if (saved === 'dark' || saved === 'light') return saved
  // 首次访问跟随系统主题（手动选择后以 localStorage 为准）
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export const theme = ref<Theme>(initialTheme())

export function getTheme(): Theme {
  return theme.value
}

export function setTheme(t: Theme) {
  theme.value = t
  localStorage.setItem(KEY, t)
  document.documentElement.dataset.theme = t
}

/** 切换主题：短暂柔和的颜色过渡（reduced-motion 用户直接切换） */
export function toggleTheme() {
  if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    const root = document.documentElement
    root.classList.add('theme-fading')
    window.setTimeout(() => root.classList.remove('theme-fading'), 320)
  }
  setTheme(theme.value === 'light' ? 'dark' : 'light')
}

export function applyThemeToDom() {
  document.documentElement.dataset.theme = theme.value
}

/** 图表色（echarts 不读 CSS 变量，按主题给 JS 值）
 *  暗色板：Midnight Indigo 冰川蓝主系列；浅色板：智慧蓝主 / 科技紫辅 / 青绿正向 */
export const CHART_COLORS: Record<Theme, {
  accent: string; blue: string; green: string; yellow: string
  grid: string; axis: string; track: string; label: string; border: string
  card: string
  cloud: string[]
}> = {
  dark: {
    accent: '#829BFF', blue: '#6FA0E8', green: '#43D19E', yellow: '#E8B45C',
    grid: 'rgba(237, 242, 248, 0.08)', axis: '#8998AE', track: 'rgba(237, 242, 248, 0.06)',
    label: '#B3BED0', border: '#1B2940', card: '#1B2940',
    cloud: ['#A0B2FF', '#829BFF', '#6D89F5', '#78869B'],
  },
  light: {
    accent: '#315EFB', blue: '#8B7CF6', green: '#27B99A', yellow: '#D9A441',
    grid: 'rgba(23, 43, 77, 0.08)', axis: '#94A3B8', track: 'rgba(23, 43, 77, 0.06)',
    label: '#64748B', border: '#E6EBF2', card: '#FFFFFF',
    cloud: ['#315EFB', '#5B82E8', '#8DA8D5', '#94A3B8'],
  },
}

export function chartColors() {
  return CHART_COLORS[theme.value]
}
