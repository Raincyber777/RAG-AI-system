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

/**
 * 3D 星云导航核心 composable（黑白橙克制版）
 * 均匀散布点网（节点为网络一员）/ 拖拽惯性旋转 / 鼠标视差 / 点击飞行
 * BokehPass 景深 / 悬停聚焦线 / 粒子汇聚入场 / 自定义光标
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

const BG = 0x0b0f1c
const COL_STAR = 0xe8e8e8
const COL_NODE = 0xff6b35
const LINE_THRESHOLD = 32

/** 性能参数：DPR 封顶 / 待机 30fps 分级（飞行期间全帧率）/ 自动降级阈值 */
const DPR_CAP = 1.5
const FRAME_MS = 1000 / 30
const DEGRADE = { sampleFrames: 30, thresholdMs: 33, warmupMs: 3000, pixelRatio: 1 }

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
  renderer.setClearColor(BG, 1)
  host.appendChild(renderer.domElement)
  renderer.domElement.style.display = 'block'

  const scene = new THREE.Scene()
  scene.fog = new THREE.FogExp2(BG, 0.0055)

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
      blending: THREE.AdditiveBlending,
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

  /* ---------- 均匀散布点网：装饰点按屏幕面积自适应（130~260，密度对齐旧固定值）+ 4 功能节点 ---------- */
  const decorCount = Math.round(Math.min(260, Math.max(130, (window.innerWidth * window.innerHeight) / 6000)))
  const totalCount = decorCount + nodes.length
  const starGeo = new THREE.BufferGeometry()
  const targetPositions = new Float32Array(totalCount * 3)
  const startPositions = new Float32Array(totalCount * 3)
  {
    const pos = new Float32Array(totalCount * 3)
    const size = new Float32Array(totalCount)
    const off = new Float32Array(totalCount)
    const col = new Float32Array(totalCount * 3)
    const base = new THREE.Color(COL_STAR)
    for (let i = 0; i < decorCount; i++) {
      targetPositions[i * 3] = (Math.random() - 0.5) * 260
      targetPositions[i * 3 + 1] = (Math.random() - 0.5) * 140
      targetPositions[i * 3 + 2] = (Math.random() - 0.5) * 180 - 15
      size[i] = 0.6 + Math.random() * 1.4
      off[i] = Math.random() * Math.PI * 2
      const v = 0.75 + Math.random() * 0.35
      col[i * 3] = base.r * v
      col[i * 3 + 1] = base.g * v
      col[i * 3 + 2] = base.b * v
    }
    const nodeColor = new THREE.Color(COL_NODE)
    nodes.forEach((n, k) => {
      const idx = decorCount + k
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
  const starMat = makeStarMaterial(1.3, 340)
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

    // 球体（实心）
    const core = new THREE.Mesh(
      new THREE.SphereGeometry(coreR, 24, 24),
      new THREE.MeshBasicMaterial({ color: isPrimary ? 0xff6b35 : 0xe8e8e8 }),
    )
    group.add(core)

    // 细环（锐利）
    const ring = new THREE.Mesh(
      isPrimary ? new THREE.RingGeometry(5.7, 5.9, 128) : new THREE.RingGeometry(3.9, 4.05, 128),
      new THREE.MeshBasicMaterial({
        color: isPrimary ? 0xff6b35 : 0xffffff,
        transparent: true,
        opacity: isPrimary ? 0.75 : 0.45,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    )
    group.add(ring)

    // 光晕（柔和外扩，叠加混合）
    const glow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: createGlowTexture(isPrimary ? '#FF6B35' : '#E8E8E8', 256),
        color: 0xffffff,
        transparent: true,
        opacity: 0.6,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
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
      pointIndex: decorCount + k,
    }
    rigs.push(rig)
    labelEl.addEventListener('pointerenter', () => setHover(rig))
    labelEl.addEventListener('pointerleave', () => setHover(null))
  }

  /* ---------- 统一距离阈值连线（节点是网络普通一员） ---------- */
  const lineMat = new LineMaterial({
    vertexColors: true,
    linewidth: 1.2,
    transparent: true,
    opacity: reduced() ? 1 : 0,
    worldUnits: false,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  })
  lineMat.resolution.set(host.clientWidth || 1, host.clientHeight || 1)
  const lineGeo = new LineSegmentsGeometry()
  let segMeta: Array<{ a: number; b: number; f: number }> = []
  {
    const all: THREE.Vector3[] = []
    for (let i = 0; i < decorCount; i++)
      all.push(new THREE.Vector3(targetPositions[i * 3], targetPositions[i * 3 + 1], targetPositions[i * 3 + 2]))
    nodes.forEach((n, k) => all.push(new THREE.Vector3(n.pos[0], n.pos[1], n.pos[2])))

    const white = new THREE.Color(0xffffff)
    const pts: number[] = []
    const cols: number[] = []
    segMeta = []
    for (let i = 0; i < all.length; i++) {
      const va = all[i]!
      for (let j = i + 1; j < all.length; j++) {
        const vb = all[j]!
        const d = va.distanceTo(vb)
        if (d > LINE_THRESHOLD) continue
        const f = 0.06 + (1 - d / LINE_THRESHOLD) * 0.18
        pts.push(va.x, va.y, va.z, vb.x, vb.y, vb.z)
        cols.push(white.r * f, white.g * f, white.b * f, white.r * f, white.g * f, white.b * f)
        segMeta.push({ a: i, b: j, f })
      }
    }
    lineGeo.setPositions(pts)
    lineGeo.setColors(cols)
    nebulaGroup.add(new LineSegments2(lineGeo, lineMat))
  }

  /** 悬停聚焦：与节点相连的线提亮 0.5，其余压到 0.05 */
  const lineColorAttr = lineGeo.getAttribute('instanceColor') as THREE.InstancedBufferAttribute | null
  function applyLineFocus(hover: NodeRig | null) {
    if (!lineColorAttr) return
    for (let s = 0; s < segMeta.length; s++) {
      const m = segMeta[s]!
      const hitSeg = hover ? m.a === hover.pointIndex || m.b === hover.pointIndex : false
      const f = hover ? (hitSeg ? 0.5 : 0.05) : m.f
      lineColorAttr.setXYZ(s * 2, f, f, f)
      lineColorAttr.setXYZ(s * 2 + 1, f, f, f)
    }
    lineColorAttr.needsUpdate = true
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

  /** 工作区纹理模式：清屏透明（页面底色透出，星点浮于其上）；登录页为完整深空 */
  function setSpaceMode(full: boolean) {
    renderer.setClearColor(BG, full ? 1 : 0)
  }

  /** 主题换色：装饰星点灰化（light）/复原（dark），连线同步，雾色跟随页面底色 */
  function applyTheme(t: 'dark' | 'light') {
    const col = new THREE.Color(t === 'light' ? '#8a8a8a' : '#e8e8e8')
    const attr = starGeo.getAttribute('aColor') as THREE.BufferAttribute
    for (let i = 0; i < decorCount; i++) {
      const v = 0.75 + ((i * 37) % 100) / 100 * 0.35
      attr.setXYZ(i, col.r * v, col.g * v, col.b * v)
    }
    attr.needsUpdate = true
    if (lineColorAttr) {
      const lc = t === 'light' ? 0.32 : 1
      for (let si = 0; si < segMeta.length; si++) {
        const m = segMeta[si]!
        lineColorAttr.setXYZ(si * 2, m.f * lc, m.f * lc, m.f * lc)
        lineColorAttr.setXYZ(si * 2 + 1, m.f * lc, m.f * lc, m.f * lc)
      }
      lineColorAttr.needsUpdate = true
    }
    const fogColor = t === 'light' ? '#f7f6f4' : '#0b0f1c'
    ;(scene.fog as THREE.FogExp2).color.set(fogColor)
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
      const tX = (v.x * 0.5 + 0.5) * hw
      const tY = (-v.y * 0.5 + 0.5) * hh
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

  /* ---------- 页面不可见暂停 + 帧率分级 + 自动降级 ---------- */
  let hidden = false
  const onVisibility = () => {
    hidden = document.hidden
    if (!hidden) clock.getDelta() // 冲掉恢复时的时钟跳变，避免相位突进
  }
  document.addEventListener('visibilitychange', onVisibility)

  let lastRender = 0
  let degraded = false
  const renderSamples: number[] = []
  function degrade() {
    degraded = true
    document.documentElement.classList.add('perf-degraded') // CSS 侧降级毛玻璃
    bokeh.enabled = false // 低端机先砍最贵的景深
    renderer.setPixelRatio(DEGRADE.pixelRatio)
    composer.setPixelRatio(DEGRADE.pixelRatio)
    composer.setSize(host.clientWidth || 1, host.clientHeight || 1)
  }

  const loop = () => {
    raf = requestAnimationFrame(loop)
    if (hidden) return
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
      ;(rig.glow.material as THREE.SpriteMaterial).opacity = (0.6 + Math.sin(frozen * spd) * 0.2) * glowOpMul
    }

    const tRender = performance.now()
    composer.render()
    // 自动降级：预热后采样渲染耗时，连续 30 帧均值超阈值则降画质（一次性，不回弹）
    if (introDone && mode !== 'flying' && now - introStart > DEGRADE.warmupMs) {
      renderSamples.push(performance.now() - tRender)
      if (renderSamples.length > DEGRADE.sampleFrames) renderSamples.shift()
      if (!degraded && renderSamples.length === DEGRADE.sampleFrames) {
        const avg = renderSamples.reduce((a, b) => a + b, 0) / renderSamples.length
        if (avg > DEGRADE.thresholdMs) degrade()
      }
    }
    // 拖拽期间隔帧更新标签，进一步降低抖动
    if (!(drag.on && frame % 2 !== 0)) updateLabels()
  }
  loop()

  function dispose() {
    cancelAnimationFrame(raf)
    cancelAnimationFrame(pulseRaf)
    cancelAnimationFrame(cutoffTween)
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
