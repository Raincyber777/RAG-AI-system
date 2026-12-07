import { createApp } from 'vue'
import { applyThemeToDom } from './utils/theme'
import ElementPlus from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import 'element-plus/dist/index.css'
import App from './App.vue'
import router from './router'
import './assets/design.css'
import './styles/globalCursor.css'

applyThemeToDom()
createApp(App).use(router).use(ElementPlus, { locale: zhCn }).mount('#app')
