import * as THREE from 'three'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import type { NebulaNode } from '@/config/nebulaNav'
import { cursorState } from '@/store/cursor'
import { theme } from '@/utils/theme'

/**
 * 3D 星云导航核心 composable（双主题：浅色知识宇宙 / 深空星域）
 * 均匀散布点网（节点为网络一员）/ 拖拽惯性旋转 / 鼠标视差 / 点击飞行
 * BokehPass 景深 / 悬停聚焦线 / 粒子汇聚入场 / 自定义光标
 * 浅色板使用 NormalBlending（加色混合在浅底上会饱和成白）；浅色下 Bloom 关闭（辉光由光晕贴图承担）
 */
export interface NebulaNavOptions {
  host: HTMLElement
  nodes: NebulaNode[]
  onArrive: (node: NebulaNode) => void
  onLeave: () => void
  onBlocked?: (node: NebulaNode) => void
  isAuthed?: () => boolean
  reducedMotion?: () => boolean
  /** 星域可交互性（登录路由 true）：false 时节点标签隐藏且不响应指针 */
  interactive?: () => boolean
  /** 工作区滚动偏移（px）：相机随内容滚动轻微升降，形成纵深视差 */
  getScrollOffset?: () => number
}

/** 双主题 3D 调色板：light = Light Knowledge Universe（雾白底 + 蓝粒子 + 智慧蓝节点），dark = 深空星域 */
const PALETTES = {
  light: {
    bg: '#f4f7fb',
    star: '#a8bce0',
    node: '#315efb',
    node2: '#7fa3ff',
    line: '#8da8d5',
    bright: 1.25,
    ringOp: 0.65,
    glowOp: 0.42,
  },
  dark: {
    bg: '#0b1220',
    star: '#9db2dd',
    node: '#829bff',
    node2: '#b3bed0',
    line: '#afc1ff',
    bright: 1.3,
    ringOp: 0.65,
    glowOp: 0.55,
  },
} as const
type PaletteName = keyof typeof PALETTES
type Palette = (typeof PALETTES)[PaletteName]
const isLightP = (p: Palette): p is typeof PALETTES.light => p === PALETTES.light
/** 初始调色板跟随当前主题（构造后 NebulaBackground 仍会调一次 applyTheme 对齐） */
let P: Palette = PALETTES[(theme.value === 'dark' ? 'dark' : 'light') as PaletteName]
const LINE_THRESHOLD = 32

/** 性能参数：DPR 封顶 / 待机 30fps 分级（飞行期间全帧率） */
const DPR_CAP = 1.5
const FRAME_MS = 1000 / 30

/** 自适应画质三档（rAF 回调率评估——GPU 饱和时浏览器延迟 rAF 回调，是帧预算爆掉的真信号；
 *  renderMs 只测 CPU 提交，GPU 排队时它看不出去，待机 30fps 限流跳过的是渲染不是 rAF）
 *  HIGH 全量（网络层+远尘层）/ MEDIUM 仅网络层 / LOW 稀疏网络+DPR 1
 *  后处理是最贵的帧开销（夜间比白天卡的主因）：泛光仅 HIGH 档开启，
 *  MEDIUM/LOW 的辉光由节点光晕贴图承担（视觉几乎无损）；景深两主题常关（柔雾不可辨但每帧全屏深度模糊）
 *  档位切换复用 uCutoff 剔除粒子（免重建），连线按可见端点过滤重建 */
const TIERS = {
  low: { fraction: 0.4, dpr: 1, bloom: false },
  medium: { fraction: 0.76, dpr: 1.25, bloom: false },
  high: { fraction: 1, dpr: DPR_CAP, bloom: true },
} as const
type TierName = keyof typeof TIERS
const TIER_ORDER: TierName[] = ['low', 'medium', 'high']
/** 评估参数：2s 滑动窗口；rAF < 45/s 立即降档；> 55/s 且渲染余量足才谨慎升档 + 12s 冷却防抖 */
const ADAPT = { windowMs: 2000, minRafFps: 45, goodRafFps: 55, upMs: 11, upStreakNeed: 3, cooldownMs: 12000, warmupMs: 4000 }

const HOME_POS = new THREE.Vector3(0, 25, 110)
const HOME_LOOK = new THREE.Vector3(0, 6, 0)
const INTRO_MS = 1500
const easeOutExpo = (t: number) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t))
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3)
/** 首尾减速：板块导航菜单跳转相机动画用 */
export const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
type EaseFn = (t: number) => number

/** 光晕贴图：径向渐变（中心 0.35 → 0.4 处 0.12 → 边缘 0） */
function createGlowTexture(colorHex: string, size = 256): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = c.height = size
  const g = c.getContext('2d')!
  const col = new THREE.Color(colorHex)
  const rgba = (a: number) => `rgba(${Math.round(col.r * 255)},${Math.round(col.g * 255)},${Math.round(col.b * 255)},${a})`
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
  grad.addColorStop(0, rgba(0.35))
  grad.addColorStop(0.4, rgba(0.12))
  grad.addColorStop(1, rgba(0))
  g.fillStyle = grad
  g.fillRect(0, 0, size, size)
  const tex = new THREE.CanvasTexture(c)
  tex.minFilter = THREE.LinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.needsUpdate = true
  return tex
}

function makeGlowTexture(): THREE.Texture {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')!
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32)
  grad.addColorStop(0, 'rgba(255,255,255,1)')
  grad.addColorStop(0.25, 'rgba(255,255,255,0.6)')
  grad.addColorStop(0.55, 'rgba(255,255,255,0.16)')
  grad.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, 64, 64)
  const tex = new THREE.CanvasTexture(c)
  tex.needsUpdate = true
  return tex
}

export function useNebulaNav(opts: NebulaNavOptions) {
  const { host, nodes } = opts
  const isMobile = window.innerWidth < 900 || window.matchMedia('(pointer: coarse)').matches
  const reduced = () => opts.reducedMotion?.() ?? window.matchMedia('(prefers-reduced-motion: reduce)').matches

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, DPR_CAP))
  renderer.setSize(host.clientWidth || window.innerWidth, host.clientHeight || window.innerHeight)
  renderer.setClearColor(P.bg, 1)
  host.appendChild(renderer.domElement)
  renderer.domElement.style.display = 'block'

  const scene = new THREE.Scene()
  scene.fog = new THREE.FogExp2(P.bg, 0.0055)

  /** WebGL 上下文丢失：停掉渲染循环并隐藏死画布（页面底色自动透出，静态降级）；阻止浏览器默认的缓存释放提示弹窗 */
  const onContextLost = (e: Event) => {
    e.preventDefault()
    cancelAnimationFrame(raf)
    document.documentElement.classList.add('webgl-lost')
  }
  renderer.domElement.addEventListener('webglcontextlost', onContextLost)

  const camera = new THREE.PerspectiveCamera(70, (host.clientWidth || 1) / (host.clientHeight || 1), 0.1, 600)
  camera.position.copy(HOME_POS)

  const glowTex = makeGlowTexture()
  const nebulaGroup = new THREE.Group()
  scene.add(nebulaGroup)

  /* ---------- 点着色器：逐点尺寸 + 逐点颜色 + 呼吸 + 整体淡入 ---------- */
  const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP)
  const starVertex = `
      attribute float aSize;
      attribute float aOffset;
      attribute vec3 aColor;
      uniform float uTime;
      uniform float uPixelRatio;
      uniform float uScale;
      uniform float uCutoff;
      varying float vAlpha;
      varying vec3 vColor;
      void main() {
        if (aOffset > uCutoff) {
          gl_PointSize = 0.0;
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          return;
        }
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float breath = 0.75 + 0.25 * sin(uTime * 1.3 + aOffset);
        gl_PointSize = min(aSize * uPixelRatio * breath * (uScale / -mv.z), 26.0);
        vAlpha = 0.42 + 0.4 * sin(uTime * 1.3 + aOffset * 1.7);
        vColor = aColor;
        gl_Position = projectionMatrix * mv;
      }
    `
  const starFragment = `
      uniform sampler2D uTex;
      uniform float uBright;
      uniform float uOpacity;
      varying float vAlpha;
      varying vec3 vColor;
      void main() {
        vec4 t = texture2D(uTex, gl_PointCoord);
        gl_FragColor = vec4(t.rgb * vColor, t.a * vAlpha * uBright * uOpacity);
      }
    `
  function makeStarMaterial(bright: number, sizeScale: number) {
    return new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: isLightP(P) ? THREE.NormalBlending : THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uTex: { value: glowTex },
        uPixelRatio: { value: dpr },
        uBright: { value: bright },
        uScale: { value: sizeScale },
        uCutoff: { value: Math.PI * 2 },
        uOpacity: { value: reduced() ? 1 : 0 },
      },
      vertexShader: starVertex,
      fragmentShader: starFragment,
    })
  }

  /* ---------- 散布点网：网络层（预连线，aOffset ∈ [0,1.5π)）+ 远尘层（更深更淡，aOffset ∈ [1.5π,2π)，HIGH 档才显现）+ 4 功能节点 ---------- */
  const decorTotal = Math.round(Math.min(920, Math.max(480, (window.innerWidth * window.innerHeight) / 4200)))
  const netCount = Math.round(decorTotal * 0.62)
  const totalCount = decorTotal + nodes.length
  const starGeo = new THREE.BufferGeometry()
  const targetPositions = new Float32Array(totalCount * 3)
  const startPositions = new Float32Array(totalCount * 3)
  /** aOffset 常驻副本：档位切换时按可见性过滤连线 */
  const offsets = new Float32Array(totalCount)
  {
    const pos = new Float32Array(totalCount * 3)
    const size = new Float32Array(totalCount)
    const off = offsets
    const col = new Float32Array(totalCount * 3)
    const base = new THREE.Color(P.star)
    for (let i = 0; i < decorTotal; i++) {
      const isDust = i >= netCount
      targetPositions[i * 3] = (Math.random() - 0.5) * 260
      targetPositions[i * 3 + 1] = (Math.random() - 0.5) * 140
      targetPositions[i * 3 + 2] = (Math.random() - 0.5) * (isDust ? 150 : 160) - (isDust ? 70 : 15)
      size[i] = isDust ? 0.5 + Math.random() * 0.8 : 0.6 + Math.random() * 1.4
      off[i] = isDust ? Math.PI * 1.5 + Math.random() * Math.PI * 0.5 : Math.random() * Math.PI * 1.5
      const v = (isDust ? 0.55 : 0.75) + Math.random() * 0.35
      col[i * 3] = base.r * v
      col[i * 3 + 1] = base.g * v
      col[i * 3 + 2] = base.b * v
    }
    const nodeColor = new THREE.Color(P.node)
    nodes.forEach((n, k) => {
      const idx = decorTotal + k
      targetPositions[idx * 3] = n.pos[0]
      targetPositions[idx * 3 + 1] = n.pos[1]
      targetPositions[idx * 3 + 2] = n.pos[2]
      size[idx] = n.name === 'login' ? 7 : 4
      off[idx] = Math.PI * 2 + k * 0.1 // 功能节点永不参与密度剔除
      col[idx * 3] = nodeColor.r
      col[idx * 3 + 1] = nodeColor.g
      col[idx * 3 + 2] = nodeColor.b
    })
    // 入场：从随机远处飞向目标位置
    for (let i = 0; i < totalCount; i++) {
      const dx = targetPositions[i * 3] ?? 0
      const dy = targetPositions[i * 3 + 1] ?? 0
      const dz = targetPositions[i * 3 + 2] ?? 0
      const dir = new THREE.Vector3(dx, dy, dz).normalize()
      const dist = 60 + Math.random() * 160
      startPositions[i * 3] = dx + dir.x * dist + (Math.random() - 0.5) * 60
      startPositions[i * 3 + 1] = dy + dir.y * dist + (Math.random() - 0.5) * 60
      startPositions[i * 3 + 2] = dz + dir.z * dist + (Math.random() - 0.5) * 60
      pos[i * 3] = startPositions[i * 3]!
      pos[i * 3 + 1] = startPositions[i * 3 + 1]!
      pos[i * 3 + 2] = startPositions[i * 3 + 2]!
    }
    starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1))
    starGeo.setAttribute('aOffset', new THREE.BufferAttribute(off, 1))
    starGeo.setAttribute('aColor', new THREE.BufferAttribute(col, 3))
  }
  const starMat = makeStarMaterial(P.bright, 340)
  const stars = new THREE.Points(starGeo, starMat)
  nebulaGroup.add(stars)

  /* ---------- 功能节点 rig（球体+细环+光晕+标签+点击区，随 nebulaGroup 旋转） ---------- */
  interface NodeRig {
    def: NebulaNode
    group: THREE.Group
    hit: THREE.Mesh
    labelEl: HTMLElement
    labelPath: SVGPathElement | null
    labelDot: SVGCircleElement | null
    hitRadius: number
    ring: THREE.Mesh
    baseRingOp: number
    ringShrink: number
    glow: THREE.Sprite
    glowBase: number
    glowShrink: number
    pointIndex: number
  }

  /** 标签 DOM 层：定位由 updateLabels 手动驱动（CSS 变量），不用 CSS2DRenderer */
  const labelLayer = document.createElement('div')
  labelLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden;'
  host.appendChild(labelLayer)
  const rigs: NodeRig[] = []
  for (const [k, def] of nodes.entries()) {
    const isPrimary = def.name === 'login'
    const coreR = isPrimary ? 2.2 : 1.1
    const group = new THREE.Group()
    group.position.set(def.pos[0], def.pos[1], def.pos[2])

    // 球体（实心）：主节点品牌色 / 次节点次级色（随主题）
    const core = new THREE.Mesh(
      new THREE.SphereGeometry(coreR, 24, 24),
      new THREE.MeshBasicMaterial({ color: isPrimary ? P.node : P.node2 }),
    )
    group.add(core)

    // 细环（锐利）
    const ring = new THREE.Mesh(
      isPrimary ? new THREE.RingGeometry(5.7, 5.9, 128) : new THREE.RingGeometry(3.9, 4.05, 128),
      new THREE.MeshBasicMaterial({
        color: isPrimary ? P.node : P.node2,
        transparent: true,
        opacity: isPrimary ? P.ringOp : P.ringOp * 0.6,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    )
    group.add(ring)

    // 光晕（柔和外扩；白色径向贴图 × 材质着色，浅色下走普通混合）
    const glow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: createGlowTexture('#ffffff', 256),
        color: isPrimary ? P.node : P.node2,
        transparent: true,
        opacity: P.glowOp,
        depthWrite: false,
        blending: isLightP(P) ? THREE.NormalBlending : THREE.AdditiveBlending,
      }),
    )
    const glowScale = isPrimary ? 16 : 10
    glow.scale.set(glowScale, glowScale, 1)
    group.add(glow)

    const hitRadius = isMobile ? 7 : isPrimary ? 7 : 4.5
    const hit = new THREE.Mesh(new THREE.SphereGeometry(hitRadius, 12, 12), new THREE.MeshBasicMaterial({ visible: false }))
    hit.userData.name = def.name
    group.add(hit)

    const labelEl = document.createElement('div')
    labelEl.className = isPrimary ? 'nv-label is-primary' : 'nv-label'
    const labelSpan = document.createElement('span')
    labelSpan.className = 'label-text'
    labelSpan.textContent = def.label
    labelEl.appendChild(labelSpan)
    labelLayer.appendChild(labelEl)
    labelEl.addEventListener('click', (e) => {
      e.stopPropagation()
      focusNode(def)
    })

    nebulaGroup.add(group)
    const rig: NodeRig = {
      def,
      group,
      hit,
      labelEl,
      labelPath: null,
      labelDot: null,
      hitRadius,
      ring,
      baseRingOp: isPrimary ? 0.75 : 0.45,
      ringShrink: 1,
      glow,
      glowBase: glowScale,
      glowShrink: 1,
      pointIndex: decorTotal + k,
    }
    rigs.push(rig)
    labelEl.addEventListener('pointerenter', () => setHover(rig))
    labelEl.addEventListener('pointerleave', () => setHover(null))
  }

  /* ---------- 统一距离阈值连线（仅网络层参与；节点是网络普通一员）
     深色：加色混合，顶点色 = 白 × 强度；浅色：普通混合，顶点色预混合底色（模拟分段透明度） ---------- */
  const lineMat = new LineMaterial({
    vertexColors: true,
    linewidth: 1.2,
    transparent: true,
    opacity: reduced() ? 1 : 0,
    worldUnits: false,
    blending: isLightP(P) ? THREE.NormalBlending : THREE.AdditiveBlending,
    depthWrite: false,
  })
  lineMat.resolution.set(host.clientWidth || 1, host.clientHeight || 1)
  const lineGeo = new LineSegmentsGeometry()
  /** 全量网络层段元数据（档位切换时按端点可见性过滤出 segsLive 重建） */
  const segMeta: Array<{ a: number; b: number; f: number }> = []
  let segsLive: Array<{ a: number; b: number; f: number }> = []
  {
    const all: THREE.Vector3[] = []
    for (let i = 0; i < netCount; i++)
      all.push(new THREE.Vector3(targetPositions[i * 3], targetPositions[i * 3 + 1], targetPositions[i * 3 + 2]))
    nodes.forEach((n, k) => all.push(new THREE.Vector3(n.pos[0], n.pos[1], n.pos[2])))

    const pts: number[] = []
    const cols: number[] = []
    const segC = new THREE.Color()
    for (let i = 0; i < all.length; i++) {
      const va = all[i]!
      for (let j = i + 1; j < all.length; j++) {
        const vb = all[j]!
        const d = va.distanceTo(vb)
        if (d > LINE_THRESHOLD) continue
        const f = 0.06 + (1 - d / LINE_THRESHOLD) * 0.18
        if (isLightP(P)) segC.set(P.bg).lerp(new THREE.Color(P.line), Math.min(1, f * 2.8))
        else segC.setScalar(f)
        pts.push(va.x, va.y, va.z, vb.x, vb.y, vb.z)
        cols.push(segC.r, segC.g, segC.b, segC.r, segC.g, segC.b)
        segMeta.push({ a: i, b: j, f })
      }
    }
    lineGeo.setPositions(pts)
    lineGeo.setColors(cols)
    nebulaGroup.add(new LineSegments2(lineGeo, lineMat))
    segsLive = segMeta
  }

  /** 悬停聚焦：与节点相连的线提亮，其余压暗
   *  连线颜色存于 instanceColorStart/End 的交错缓冲（stride 6 = [start rgb][end rgb]）——
   *  几何体上没有 'instanceColor' 属性，getAttribute('instanceColor') 恒为空，
   *  旧写法导致主题切换/悬停重上色全部静默失效（初始色碰巧正确所以平时看不出） */
  const segTmp = new THREE.Color()
  const LINE_COL = new THREE.Color(PALETTES.light.line)
  const LIGHT_BG = new THREE.Color(PALETTES.light.bg)
  /** 按强度写顶点色：深色 = 白 × 强度（加色混合）；浅色 = 底色→蓝灰插值（普通混合下模拟分段透明度） */
  function segColorInto(c: THREE.Color, f: number) {
    if (isLightP(P)) c.copy(LIGHT_BG).lerp(LINE_COL, Math.min(1, f * 2.8))
    else c.setScalar(f)
  }
  let lineColorBuffer = (lineGeo.getAttribute('instanceColorStart') as THREE.InterleavedBufferAttribute | null)?.data as THREE.InstancedInterleavedBuffer | null
  function writeSegColor(si: number, f: number) {
    if (!lineColorBuffer) return
    segColorInto(segTmp, f)
    const a = si * 6
    const arr = lineColorBuffer.array as Float32Array
    arr[a] = segTmp.r; arr[a + 1] = segTmp.g; arr[a + 2] = segTmp.b
    arr[a + 3] = segTmp.r; arr[a + 4] = segTmp.g; arr[a + 5] = segTmp.b
    lineColorBuffer.needsUpdate = true
  }
  function applyLineFocus(hover: NodeRig | null) {
    const hitF = isLightP(P) ? 0.85 : 0.5
    for (let s = 0; s < segsLive.length; s++) {
      const m = segsLive[s]!
      const hitSeg = hover ? m.a === hover.pointIndex || m.b === hover.pointIndex : false
      writeSegColor(s, hover ? (hitSeg ? hitF : 0.05) : m.f)
    }
  }

  /* ---------- 后处理：Bokeh 景深 + 低强度泛光 ---------- */
  const composer = new EffectComposer(renderer)
  composer.addPass(new RenderPass(scene, camera))
  const bokeh = new BokehPass(scene, camera, { focus: 110, aperture: 0.00015, maxblur: 0.008 })
  // 景深保留（视觉一致）；自动降级模式触发时才关闭
  composer.addPass(bokeh)
  const bloom = new UnrealBloomPass(
    new THREE.Vector2(host.clientWidth || 1, host.clientHeight || 1),
    1.2,
    0.5,
    0.6,
  )
  composer.addPass(bloom)
  composer.addPass(new OutputPass())
  // 浅色板关闭 Bloom（浅底会整屏炸白）；景深两主题常关（maxblur 0.008 柔雾肉眼难辨，但每帧全屏深度模糊最贵）
  bloom.enabled = !isLightP(P)
  bokeh.enabled = false

  /* ---------- 状态机 ---------- */
  type Mode = 'overview' | 'flying' | 'focused' | 'anchored'
  let mode: Mode = 'overview'
  let hovered: NodeRig | null = null
  let focused: NodeRig | null = null
  let flight: {
    t0: number
    dur: number
    from: THREE.Vector3
    to: THREE.Vector3
    fromLook: THREE.Vector3
    toLook: THREE.Vector3
    rig: NodeRig | null
    ease: EaseFn
  } | null = null
  let lastInteract = performance.now()
  let uiLocked = false

  const mouse = { x: 0, y: 0 }
  const lookCur = HOME_LOOK.clone()
  const basePos = HOME_POS.clone()
  const anchorWorld = new THREE.Vector3()
  const camSpace = new THREE.Vector3()
  const raycaster = new THREE.Raycaster()
  const ndc = new THREE.Vector2()

  function setHover(rig: NodeRig | null) {
    if (hovered === rig) return
    if (hovered) {
      hovered.labelEl?.classList.remove('on')
      hovered.group.scale.setScalar(1)
    }
    hovered = rig
    if (rig) {
      rig.labelEl?.classList.add('on')
      rig.group.scale.setScalar(1.12)
    }
    cursorState.active = !!rig
    applyLineFocus(rig)
  }

  function startFlight(rig: NodeRig | null, instant: boolean, dur = 1000, ease: EaseFn = easeOutExpo) {
    const to = new THREE.Vector3()
    const toLook = new THREE.Vector3()
    if (rig) {
      rig.group.getWorldPosition(toLook)
      to.copy(toLook).add(new THREE.Vector3(0, 0, 12))
    } else {
      to.copy(HOME_POS)
      toLook.copy(HOME_LOOK)
    }
    if (instant || reduced()) {
      camera.position.copy(to)
      lookCur.copy(toLook)
      camera.lookAt(lookCur)
      flight = null
      if (rig) {
        mode = 'focused'
        focused = rig
        opts.onArrive(rig.def)
      } else {
        mode = 'overview'
        focused = null
        opts.onLeave()
      }
      return
    }
    mode = 'flying'
    flight = {
      t0: performance.now(),
      dur,
      from: camera.position.clone(),
      to,
      fromLook: lookCur.clone(),
      toLook,
      rig,
      ease,
    }
  }

  function focusNode(def: NebulaNode, instant = false, duration = 1000, ease?: EaseFn) {
    if (mode === 'flying') return
    pendingAnchor = null
    const rig = rigs.find((r) => r.def.name === def.name)
    if (!rig || rig === focused) return
    if (rig.def.auth && !opts.isAuthed?.()) {
      opts.onBlocked?.(rig.def)
      return
    }
    setHover(null)
    startFlight(rig, instant, duration, ease)
  }

  /** 工作区纹理模式：清屏透明（页面底色透出，星点浮于其上）；登录页为完整深空/雾白 */
  let spaceFull = false
  function setSpaceMode(full: boolean) {
    spaceFull = full
    renderer.setClearColor(P.bg, full ? 1 : 0)
  }

  /** 主题换色：粒子/连线/节点/光晕/雾/清屏全套跟随；浅色切普通混合并关 Bloom */
  function applyTheme(t: 'dark' | 'light') {
    P = PALETTES[t]
    const light = isLightP(P)
    starMat.blending = light ? THREE.NormalBlending : THREE.AdditiveBlending
    ;(starMat.uniforms.uBright as THREE.IUniform<number>).value = P.bright
    const col = new THREE.Color(P.star)
    const attr = starGeo.getAttribute('aColor') as THREE.BufferAttribute
    for (let i = 0; i < decorTotal; i++) {
      const v = 0.75 + ((i * 37) % 100) / 100 * 0.35
      attr.setXYZ(i, col.r * v, col.g * v, col.b * v)
    }
    attr.needsUpdate = true
    for (const rig of rigs) {
      const primary = rig.def.name === 'login'
      const nc = new THREE.Color(primary ? P.node : P.node2)
      const coreMat = (rig.group.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial
      coreMat.color.copy(nc)
      ;(rig.ring.material as THREE.MeshBasicMaterial).color.copy(nc)
      rig.baseRingOp = primary ? P.ringOp : P.ringOp * 0.6
      ;(rig.ring.material as THREE.MeshBasicMaterial).opacity = rig.baseRingOp
      const glowMat = rig.glow.material as THREE.SpriteMaterial
      glowMat.color.copy(nc)
      glowMat.blending = light ? THREE.NormalBlending : THREE.AdditiveBlending
      glowMat.opacity = P.glowOp
    }
    for (let si = 0; si < segsLive.length; si++) writeSegColor(si, segsLive[si]!.f)
    lineMat.blending = light ? THREE.NormalBlending : THREE.AdditiveBlending
    bloom.enabled = !light && TIERS[tier].bloom
    ;(scene.fog as THREE.FogExp2).color.set(P.bg)
    renderer.setClearColor(P.bg, spaceFull ? 1 : 0)
    // 切主题即重开采样窗口：新主题的帧开销 2s 内就能被评估，卡顿的机器几秒内自动降档
    adaptCostSum = 0
    adaptSamples = 0
    adaptRafTicks = 0
    adaptT0 = performance.now()
  }

  /** 相机飞往指定视角（工作区路由锚定）：与节点飞行同一套缓动系统 */
  let pendingAnchor: { pos: THREE.Vector3; look: THREE.Vector3 } | null = null
  function focusView(pos: [number, number, number], look: [number, number, number], duration = 950) {
    if (mode === 'flying') return
    setHover(null)
    mode = 'flying'
    pendingAnchor = { pos: new THREE.Vector3(pos[0], pos[1], pos[2]), look: new THREE.Vector3(look[0], look[1], look[2]) }
    flight = {
      t0: performance.now(),
      dur: duration,
      from: camera.position.clone(),
      to: pendingAnchor.pos.clone(),
      fromLook: lookCur.clone(),
      toLook: pendingAnchor.look.clone(),
      rig: null,
      ease: easeInOutCubic,
    }
  }

  /** 粒子密度（0~1，剔除比例 = 1-密度）：400ms 补间，功能节点永不剔除 */
  let cutoffTween = 0
  function setDensity(fraction: number, ms = 400) {
    cancelAnimationFrame(cutoffTween)
    const uCutoff = starMat.uniforms.uCutoff as THREE.IUniform<number>
    const from = uCutoff.value
    const to = Math.PI * 2 * Math.min(1, Math.max(0, fraction))
    const t0 = performance.now()
    const step = () => {
      const p = Math.min((performance.now() - t0) / ms, 1)
      uCutoff.value = from + (to - from) * p
      if (p < 1) cutoffTween = requestAnimationFrame(step)
    }
    cutoffTween = requestAnimationFrame(step)
  }

  /** 登录进站：星点亮度轻脉冲（克制增强，350ms 自回归零，无爆闪） */
  let pulseRaf = 0
  function pulseStars() {
    cancelAnimationFrame(pulseRaf)
    const uBright = starMat.uniforms.uBright as THREE.IUniform<number>
    const base = uBright.value
    const t0 = performance.now()
    const step = () => {
      const p = (performance.now() - t0) / 350
      if (p >= 1) {
        uBright.value = base
        return
      }
      uBright.value = base + 0.18 * Math.sin(p * Math.PI)
      pulseRaf = requestAnimationFrame(step)
    }
    pulseRaf = requestAnimationFrame(step)
  }

  /** 节点世界坐标投影到屏幕像素 */
  function projectNode(def: NebulaNode): { x: number; y: number } | null {
    const rig = rigs.find((r) => r.def.name === def.name)
    if (!rig) return null
    const wp = new THREE.Vector3()
    rig.group.getWorldPosition(wp)
    const v = wp.project(camera)
    return {
      x: (v.x * 0.5 + 0.5) * (host.clientWidth || window.innerWidth),
      y: (-v.y * 0.5 + 0.5) * (host.clientHeight || window.innerHeight),
    }
  }

  /** 气泡类 UI 打开时锁定自转与视差 */
  function setUiLocked(v: boolean) {
    uiLocked = v
  }

  function goOverview(instant = false) {
    if (mode === 'flying') return
    if (mode === 'overview' && !focused) return
    pendingAnchor = null
    setHover(null)
    startFlight(null, instant)
  }

  /* ---------- 拖拽旋转（>5px 判定拖拽，抑制点击） ---------- */
  const drag = { on: false, moved: false, sx: 0, sy: 0, x: 0, y: 0, vx: 0, vy: 0 }
  const onPointerDown = (e: PointerEvent) => {
    drag.on = true
    drag.moved = false
    drag.sx = drag.x = e.clientX
    drag.sy = drag.y = e.clientY
    drag.vx = drag.vy = 0
    lastInteract = performance.now()
    cursorState.pressed = true
  }
  const onPointerMove = (e: PointerEvent) => {
    lastInteract = performance.now()
    const rect = host.getBoundingClientRect()
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1
    const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1
    mouse.x = nx
    mouse.y = ny
    if (drag.on) {
      const dx = e.clientX - drag.x
      const dy = e.clientY - drag.y
      nebulaGroup.rotation.y += dx * 0.003
      nebulaGroup.rotation.x = THREE.MathUtils.clamp(nebulaGroup.rotation.x + dy * 0.003, -1.1, 1.1)
      drag.vx = dx * 0.003
      drag.vy = dy * 0.003
      if (Math.abs(e.clientX - drag.sx) > 5 || Math.abs(e.clientY - drag.sy) > 5) drag.moved = true
      drag.x = e.clientX
      drag.y = e.clientY
      setHover(null)
      return
    }
    ndc.set(nx, -ny)
    if (mode === 'overview') {
      if (e.target instanceof Element && e.target.closest('.nv-label')) return
      raycaster.setFromCamera(ndc, camera)
      const hits = raycaster.intersectObjects(rigs.map((r) => r.hit), false)
      const hitRig = hits.length ? rigs.find((r) => r.hit === hits[0]!.object) ?? null : null
      setHover(hitRig)
    } else setHover(null)
  }
  const onTouchMove = (e: TouchEvent) => {
    const touch = e.touches[0]
    if (!touch) return
    const rect = host.getBoundingClientRect()
    mouse.x = ((touch.clientX - rect.left) / rect.width) * 2 - 1
    mouse.y = ((touch.clientY - rect.top) / rect.height) * 2 - 1
    lastInteract = performance.now()
  }
  const onPointerUp = () => {
    drag.on = false
    cursorState.pressed = false
  }
  const onClick = () => {
    lastInteract = performance.now()
    if (drag.moved) return
    if (opts.interactive && !opts.interactive()) return
    if (mode === 'overview' && hovered) focusNode(hovered.def)
  }

  host.addEventListener('pointerdown', onPointerDown)
  host.addEventListener('pointermove', onPointerMove)
  host.addEventListener('pointerup', onPointerUp)
  host.addEventListener('pointerleave', onPointerUp)
  host.addEventListener('touchmove', onTouchMove, { passive: true })
  host.addEventListener('click', onClick)

  /* ---------- 尺寸 ---------- */
  const resize = () => {
    const w = host.clientWidth || 1
    const h = host.clientHeight || 1
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    renderer.setSize(w, h)
    composer.setSize(w, h)
    lineMat.resolution.set(w, h)
  }
  const ro = new ResizeObserver(resize)
  ro.observe(host)

  /* ---------- 渲染循环 ---------- */
  const clock = new THREE.Clock()
  let raf = 0
  let frame = 0
  const introStart = performance.now()
  let introDone = reduced()
  const uOpacity = starMat.uniforms.uOpacity as THREE.IUniform<number>
  const uTimeU = starMat.uniforms.uTime as THREE.IUniform<number>
  if (introDone) {
    ;(starGeo.getAttribute('position') as THREE.BufferAttribute).copyArray(targetPositions)
    ;(starGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true
    uOpacity.value = 1
    lineMat.opacity = 1
  }
  const posAttr = starGeo.getAttribute('position') as THREE.BufferAttribute
  const posArr = posAttr.array as Float32Array

  /** 标签定位：render 之后调用；刚性贴合节点（随节点同步移动），相机背面/视口外时剔除隐藏 */
  function updateLabels() {
    const hw = host.clientWidth || window.innerWidth
    const hh = host.clientHeight || window.innerHeight
    for (const rig of rigs) {
      rig.group.getWorldPosition(anchorWorld)
      camSpace.copy(anchorWorld).applyMatrix4(camera.matrixWorldInverse)
      const v = anchorWorld.project(camera)
      let tX = (v.x * 0.5 + 0.5) * hw
      let tY = (-v.y * 0.5 + 0.5) * hh
      // 视口钳制：窄屏下节点投影贴边时标签不裁切（锚点连线仍指向节点）
      const pad = rig.def.name === 'login' ? 118 : 78
      tX = Math.min(Math.max(tX, pad), hw - pad)
      tY = Math.min(Math.max(tY, 30), hh - 46)
      rig.labelEl.style.setProperty('--x', `${Math.round(tX)}px`)
      rig.labelEl.style.setProperty('--y', `${Math.round(tY)}px`)
      const nx = tX / hw
      const ny = tY / hh
      const interactive = opts.interactive?.() ?? true
      const hidden = !interactive || camSpace.z > 0 || v.x < -1.02 || v.x > 1.02 || v.y < -1.02 || v.y > 1.02
      const inside = nx > 0.3 && nx < 0.7 && ny > 0.25 && ny < 0.7
      const notTarget = flight !== null && flight.rig !== rig
      const target = hidden || inside || notTarget ? '0' : '1'
      if (rig.labelEl.style.opacity !== target) {
        rig.labelEl.style.opacity = target
        rig.labelEl.style.pointerEvents = target === '1' && interactive ? 'auto' : 'none'
      }
    }
  }

  /* ---------- 页面不可见暂停 + 帧率分级 + 自适应画质分档 ---------- */
  let hidden = false
  const onVisibility = () => {
    hidden = document.hidden
    if (!hidden) clock.getDelta() // 冲掉恢复时的时钟跳变，避免相位突进
  }
  document.addEventListener('visibilitychange', onVisibility)

  let lastRender = 0
  /** 档位状态：初始档按设备能力预估（核少/移动端从 MEDIUM 起步），运行中按渲染耗时滑动窗口升降 */
  const guessTier = (): TierName => {
    const cores = navigator.hardwareConcurrency || 8
    if (isMobile || cores <= 4) return 'medium'
    return 'high'
  }
  let tier: TierName = guessTier()
  const startTierIndex = TIER_ORDER.indexOf(tier)
  let lastAdaptAt = 0
  let adaptT0 = performance.now()
  let adaptSamples = 0
  let adaptCostSum = 0
  let adaptRafTicks = 0
  let upStreak = 0

  /** 按档位可见性过滤重建连线：端点任一不可见（aOffset > 截断）的段剔除 */
  function rebuildLinesForCutoff(cutoff: number) {
    const pts: number[] = []
    const cols: number[] = []
    segsLive = []
    for (const m of segMeta) {
      if ((offsets[m.a] ?? Math.PI * 3) > cutoff || (offsets[m.b] ?? Math.PI * 3) > cutoff) continue
      pts.push(
        targetPositions[m.a * 3]!, targetPositions[m.a * 3 + 1]!, targetPositions[m.a * 3 + 2]!,
        targetPositions[m.b * 3]!, targetPositions[m.b * 3 + 1]!, targetPositions[m.b * 3 + 2]!,
      )
      segColorInto(segTmp, m.f)
      cols.push(segTmp.r, segTmp.g, segTmp.b, segTmp.r, segTmp.g, segTmp.b)
      segsLive.push(m)
    }
    lineGeo.setPositions(pts)
    lineGeo.setColors(cols)
    lineColorBuffer = (lineGeo.getAttribute('instanceColorStart') as THREE.InterleavedBufferAttribute | null)?.data as THREE.InstancedInterleavedBuffer | null
  }

  /** 应用画质档位：uCutoff 补间剔除粒子（免重建）+ DPR + 景深 + 连线过滤 + CSS 玻璃降级 */
  function applyTier(t: TierName, immediate = false) {
    tier = t
    const cfg = TIERS[t]
    setDensity(cfg.fraction, immediate ? 0 : 600)
    const dpr = Math.min(cfg.dpr, DPR_CAP)
    renderer.setPixelRatio(dpr)
    composer.setPixelRatio(dpr)
    composer.setSize(host.clientWidth || 1, host.clientHeight || 1)
    bloom.enabled = cfg.bloom && !isLightP(P)
    rebuildLinesForCutoff(cfg.fraction * Math.PI * 2)
    document.documentElement.classList.toggle('perf-degraded', t === 'low')
  }

  /** 评估一次窗口：rAF 回调率是 GPU 饱和的真信号（掉到 45/s 以下 = 帧预算爆了，立即降档）；
   *  升档要求 rAF 健康（>55/s）+ 渲染余量足，连续 3 窗 + 12s 冷却防抖 */
  function evaluateWindow(avgMs: number, rafFps: number, now: number) {
    const idx = TIER_ORDER.indexOf(tier)
    if (rafFps < ADAPT.minRafFps && idx > 0) {
      upStreak = 0
      lastAdaptAt = now
      applyTier(TIER_ORDER[idx - 1]!)
      return
    }
    if (rafFps > ADAPT.goodRafFps && avgMs < ADAPT.upMs && idx < startTierIndex && now - lastAdaptAt > ADAPT.cooldownMs) {
      upStreak++
      if (upStreak >= ADAPT.upStreakNeed) {
        upStreak = 0
        lastAdaptAt = now
        applyTier(TIER_ORDER[idx + 1]!)
      }
      return
    }
    upStreak = 0
  }

  const loop = () => {
    raf = requestAnimationFrame(loop)
    if (hidden) return
    adaptRafTicks++ // rAF 回调率 = GPU 饱和探测信号（限流跳帧不影响计数）
    const now = performance.now()
    // 帧率分级：飞行/进站转场期间全帧率，其余 30fps（星域动作缓慢，视觉无差）
    const uncapped = !introDone || flight !== null || mode === 'flying'
    if (!uncapped && now - lastRender < FRAME_MS - 1) return
    lastRender = now
    frame++
    let flightP = 0
    const t = clock.getElapsedTime()

    if (!introDone) {
      const p = Math.min((performance.now() - introStart) / INTRO_MS, 1)
      const e = easeOutCubic(p)
      for (let i = 0; i < totalCount * 3; i++) {
        const sv = startPositions[i] ?? 0
        const tv = targetPositions[i] ?? 0
        posArr[i] = sv + (tv - sv) * e
      }
      posAttr.needsUpdate = true
      uOpacity.value = e
      lineMat.opacity = e
      if (p >= 1) introDone = true
    }

    if (!drag.on && !uiLocked && mode !== 'flying' && performance.now() - lastInteract > 2500) {
      nebulaGroup.rotation.y += 0.0004
    }
    if (!drag.on && (Math.abs(drag.vx) > 0.0001 || Math.abs(drag.vy) > 0.0001)) {
      nebulaGroup.rotation.y += drag.vx
      nebulaGroup.rotation.x = THREE.MathUtils.clamp(nebulaGroup.rotation.x + drag.vy, -1.1, 1.1)
      drag.vx *= 0.95
      drag.vy *= 0.95
    }

    if (flight) {
      const p = Math.min((performance.now() - flight.t0) / flight.dur, 1)
      flightP = p
      const e = flight.ease(p)
      camera.position.lerpVectors(flight.from, flight.to, e)
      lookCur.lerpVectors(flight.fromLook, flight.toLook, e)
      camera.fov = 70 + 15 * Math.sin(p * Math.PI)
      camera.updateProjectionMatrix()
      camera.lookAt(lookCur)
      if (p >= 1) {
        const rig = flight.rig
        const wasAnchor = pendingAnchor !== null && rig === null
        flight = null
        camera.fov = 70
        camera.updateProjectionMatrix()
        if (wasAnchor) {
          mode = 'anchored'
          focused = null
        } else if (rig) {
          mode = 'focused'
          focused = rig
          opts.onArrive(rig.def)
        } else {
          mode = 'overview'
          focused = null
          opts.onLeave()
        }
      }
    } else if (mode === 'focused' && focused && !reduced()) {
      focused.group.getWorldPosition(anchorWorld)
      const mx = uiLocked ? 0 : mouse.x
      const my = uiLocked ? 0 : mouse.y
      basePos.set(
        anchorWorld.x + Math.sin(t * 0.4) * 0.6 + mx * 8 * 0.4,
        anchorWorld.y + 1.2 + Math.cos(t * 0.32) * 0.45 + my * 5 * 0.4,
        anchorWorld.z + 12,
      )
      camera.position.lerp(basePos, 0.05)
      lookCur.lerp(anchorWorld, 0.05)
      camera.lookAt(lookCur)
    } else if (mode === 'anchored' && pendingAnchor) {
      const a = pendingAnchor
      const sc = opts.getScrollOffset?.() ?? 0
      const mx = uiLocked ? 0 : mouse.x
      const my = uiLocked ? 0 : mouse.y
      basePos.set(
        a.pos.x + Math.sin(t * 0.3) * 0.7 + mx * 2.2,
        a.pos.y + 0.4 + Math.cos(t * 0.26) * 0.5 + my * 1.6 - sc * 0.008,
        a.pos.z,
      )
      camera.position.lerp(basePos, 0.04)
      lookCur.lerp(a.look, 0.05)
      camera.lookAt(lookCur)
    } else if (mode === 'overview') {
      const mx = uiLocked ? 0 : mouse.x
      const my = uiLocked ? 0 : mouse.y
      basePos.set(HOME_POS.x + mx * 8, HOME_POS.y + my * 5, HOME_POS.z)
      camera.position.lerp(basePos, 0.05)
      lookCur.lerp(HOME_LOOK, 0.05)
      camera.lookAt(lookCur)
    }

    const frozen = reduced() ? 0 : t
    uTimeU.value = frozen

    for (const rig of rigs) {
      const target = rig === hovered ? 1.12 : 1
      const s = rig.group.scale.x + (target - rig.group.scale.x) * 0.15
      rig.group.scale.setScalar(s)
      const isLogin = rig.def.name === 'login'
      const spd = isLogin ? 2.5 : 1.5
      const amp = isLogin ? 0.15 : 0.08
      // 飞行/聚焦时光环收缩降透明，避免相机推近后屏幕上过度放大
      let shrink = 1
      let glowMul = 1
      let ringOpMul = 1
      let glowOpMul = 1
      if (flight) {
        shrink = 1 - flightP * 0.5
        glowMul = 1 - flightP * 0.4
        ringOpMul = 1 - flightP * 0.43
        glowOpMul = 1 - flightP * 0.43
      } else if (mode === 'focused' && focused === rig) {
        shrink = 0.5
        glowMul = 0.6
        ringOpMul = 0.57
      }
      rig.ringShrink += (shrink - rig.ringShrink) * 0.1
      rig.glowShrink += (glowMul - rig.glowShrink) * 0.1
      const pulse = 1 + Math.sin(frozen * spd) * amp
      rig.ring.scale.setScalar(rig.ringShrink * pulse * (flight ? 1 - flightP * 0.5 : 1))
      ;(rig.ring.material as THREE.MeshBasicMaterial).opacity = rig.baseRingOp * ringOpMul
      rig.glow.scale.setScalar(rig.glowBase * rig.glowShrink)
      ;(rig.glow.material as THREE.SpriteMaterial).opacity = (P.glowOp + Math.sin(frozen * spd) * 0.2) * glowOpMul
    }

    const tRender = performance.now()
    composer.render()
    // 自适应画质：预热后按滑动窗口统计 rAF 回调率 + 渲染耗时；rAF 掉档立即降档 / 恢复才谨慎升档
    if (introDone && mode !== 'flying' && performance.now() - introStart > ADAPT.warmupMs) {
      adaptCostSum += performance.now() - tRender
      adaptSamples++
      if (now - adaptT0 >= ADAPT.windowMs) {
        const avg = adaptCostSum / Math.max(adaptSamples, 1)
        const rafFps = (adaptRafTicks * 1000) / Math.max(now - adaptT0, 1)
        adaptCostSum = 0
        adaptSamples = 0
        adaptRafTicks = 0
        adaptT0 = now
        evaluateWindow(avg, rafFps, now)
      }
    }
    // 拖拽期间隔帧更新标签，进一步降低抖动
    if (!(drag.on && frame % 2 !== 0)) updateLabels()
  }
  // 初始档立即生效（无补间）
  applyTier(tier, true)
  loop()

  function dispose() {
    cancelAnimationFrame(raf)
    cancelAnimationFrame(pulseRaf)
    cancelAnimationFrame(cutoffTween)
    renderer.domElement.removeEventListener('webglcontextlost', onContextLost)
    document.removeEventListener('visibilitychange', onVisibility)
    ro.disconnect()
    host.removeEventListener('pointerdown', onPointerDown)
    host.removeEventListener('pointermove', onPointerMove)
    host.removeEventListener('pointerup', onPointerUp)
    host.removeEventListener('pointerleave', onPointerUp)
    host.removeEventListener('touchmove', onTouchMove)
    host.removeEventListener('click', onClick)
    scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (mesh.geometry) mesh.geometry.dispose()
      const mat = (mesh as unknown as { material?: THREE.Material | THREE.Material[] }).material
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose())
      else mat?.dispose()
      const css2d = obj as unknown as { element?: HTMLElement }
      css2d.element?.remove()
    })
    starGeo.dispose()
    starMat.dispose()
    lineGeo.dispose()
    lineMat.dispose()
    glowTex.dispose()
    bloom.dispose()
    bokeh.dispose()
    composer.dispose()
    renderer.dispose()
    renderer.domElement.remove()
    labelLayer.remove()
  }

  return { focusNode, focusView, goOverview, pulseStars, setDensity, setSpaceMode, applyTheme, dispose, isMobile, projectNode, setUiLocked, isBusy: () => mode === 'flying' }
}
