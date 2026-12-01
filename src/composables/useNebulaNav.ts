import * as THREE from 'three'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import type { NebulaNode } from '@/config/nebulaNav'

/**
 * 3D 星云导航核心 composable（深空蓝版）
 * 文字点阵主体 + 拖拽旋转（惯性）+ 鼠标视差 + 点击飞行 + 自定义光标
 * 与 DOM 叠加层解耦：onArrive / onLeave / onBlocked 回调
 */
export interface NebulaNavOptions {
  host: HTMLElement
  nodes: NebulaNode[]
  onArrive: (node: NebulaNode) => void
  onLeave: () => void
  onBlocked?: (node: NebulaNode) => void
  isAuthed?: () => boolean
  reducedMotion?: () => boolean
}

const BG = 0x060b14
const COL_STAR = 0x7fe3ff
const COL_LINE = 0x1e4a66
const COL_TEXT = 0xffffff
const COL_NODE = 0xffc857

const HOME_POS = new THREE.Vector3(0, 25, 110)
const HOME_LOOK = new THREE.Vector3(0, 6, 0)
const FLY_MS = 1000
const easeOutExpo = (t: number) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t))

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

/**
 * 离屏 Canvas 采样文字空心轮廓点：180px bold、step 6、缩放 0.35、z 抖动 ±1.5
 * 行/列双向游程扫描取笔画两端边缘点，形成空心字轮廓
 */
function sampleTextPoints(text: string): Float32Array {
  const FONT = 'bold 180px "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif'
  const STEP = 6
  const SCALE = 0.35
  const meas = document.createElement('canvas').getContext('2d')!
  meas.font = FONT
  const w = Math.ceil(meas.measureText(text).width) + 60
  const h = 240
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const g = c.getContext('2d')!
  g.font = FONT
  g.fillStyle = '#fff'
  g.textBaseline = 'middle'
  g.fillText(text, 30, h / 2)
  const data = g.getImageData(0, 0, w, h).data
  const alpha = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : data[(y * w + x) * 4 + 3])
  const solid = (x: number, y: number) => alpha(x, y) > 100
  const arr: number[] = []
  const push = (px: number, py: number) => {
    const gx = Math.round(px / STEP) * STEP
    const gy = Math.round(py / STEP) * STEP
    arr.push((gx - w / 2) * SCALE, -(gy - h / 2) * SCALE, (Math.random() - 0.5) * 3)
  }
  for (let y = 0; y < h; y += STEP) {
    let x = 0
    while (x < w) {
      if (solid(x, y)) {
        const start = x
        while (x < w && solid(x, y)) x++
        const end = x - 1
        push(start + 1, y)
        if (end - start > STEP) push(end - 1, y)
      } else x++
    }
  }
  for (let x = 0; x < w; x += STEP) {
    let y = 0
    while (y < h) {
      if (solid(x, y)) {
        const start = y
        while (y < h && solid(x, y)) y++
        const end = y - 1
        push(x, start + 1)
        if (end - start > STEP) push(x, end - 1)
      } else y++
    }
  }
  return new Float32Array(arr)
}

export function useNebulaNav(opts: NebulaNavOptions) {
  const { host, nodes } = opts
  const isMobile = window.innerWidth < 900 || window.matchMedia('(pointer: coarse)').matches
  const reduced = () => opts.reducedMotion?.() ?? window.matchMedia('(prefers-reduced-motion: reduce)').matches

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  renderer.setSize(host.clientWidth || window.innerWidth, host.clientHeight || window.innerHeight)
  renderer.setClearColor(BG, 1)
  host.appendChild(renderer.domElement)
  renderer.domElement.style.display = 'block'

  const labelRenderer = new CSS2DRenderer()
  labelRenderer.setSize(host.clientWidth || window.innerWidth, host.clientHeight || window.innerHeight)
  labelRenderer.domElement.style.position = 'absolute'
  labelRenderer.domElement.style.top = '0'
  labelRenderer.domElement.style.left = '0'
  labelRenderer.domElement.style.pointerEvents = 'none'
  host.appendChild(labelRenderer.domElement)

  const scene = new THREE.Scene()
  scene.fog = new THREE.FogExp2(BG, 0.006)

  const camera = new THREE.PerspectiveCamera(75, (host.clientWidth || 1) / (host.clientHeight || 1), 0.1, 600)
  camera.position.copy(HOME_POS)

  const glowTex = makeGlowTexture()
  const nebulaGroup = new THREE.Group()
  scene.add(nebulaGroup)

  /* ---------- 星点着色器（呼吸动画，径向渐变贴图） ---------- */
  const starVertex = `
      attribute float aSize;
      attribute float aOffset;
      uniform float uTime;
      uniform float uPixelRatio;
      uniform float uScale;
      varying float vAlpha;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float breath = 0.75 + 0.25 * sin(uTime * 1.3 + aOffset);
        gl_PointSize = min(aSize * uPixelRatio * breath * (uScale / -mv.z), 26.0);
        vAlpha = 0.42 + 0.4 * sin(uTime * 1.3 + aOffset * 1.7);
        gl_Position = projectionMatrix * mv;
      }
    `
  const starFragment = `
      uniform sampler2D uTex;
      uniform vec3 uColor;
      uniform float uBright;
      varying float vAlpha;
      void main() {
        vec4 t = texture2D(uTex, gl_PointCoord);
        gl_FragColor = vec4(t.rgb * uColor, t.a * vAlpha * uBright);
      }
    `
  const dpr = Math.min(window.devicePixelRatio, 2)
  function makeStarMaterial(color: number, bright: number, sizeScale = 160) {
    return new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uTex: { value: glowTex },
        uPixelRatio: { value: dpr },
        uColor: { value: new THREE.Color(color) },
        uBright: { value: bright },
        uScale: { value: sizeScale },
      },
      vertexShader: starVertex,
      fragmentShader: starFragment,
    })
  }

  /* ---------- 装饰星点：围绕节点成簇 + 全局填充 ---------- */
  const perCluster = isMobile ? 18 : 40
  const globalCount = isMobile ? 46 : 120
  const starCount = perCluster * nodes.length + globalCount
  const starGeo = new THREE.BufferGeometry()
  const decorPositions: THREE.Vector3[] = []
  {
    const pos = new Float32Array(starCount * 3)
    const size = new Float32Array(starCount)
    const off = new Float32Array(starCount)
    let i = 0
    const put = (x: number, y: number, z: number) => {
      pos[i * 3] = x
      pos[i * 3 + 1] = y
      pos[i * 3 + 2] = z
      size[i] = 1.6 + Math.random() * 3.2
      off[i] = Math.random() * Math.PI * 2
      decorPositions.push(new THREE.Vector3(x, y, z))
      i++
    }
    for (const n of nodes)
      for (let k = 0; k < perCluster; k++)
        put(
          n.pos[0] + (Math.random() - 0.5) * 44,
          n.pos[1] + (Math.random() - 0.5) * 30,
          n.pos[2] + (Math.random() - 0.5) * 34,
        )
    for (let k = 0; k < globalCount; k++)
      put((Math.random() - 0.5) * 240, (Math.random() - 0.5) * 120, (Math.random() - 0.5) * 160 - 15)
    starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1))
    starGeo.setAttribute('aOffset', new THREE.BufferAttribute(off, 1))
  }
  const starMat = makeStarMaterial(COL_STAR, 1)
  const stars = new THREE.Points(starGeo, starMat)
  nebulaGroup.add(stars)

  /* ---------- 「智学纪要」文字点阵（视觉主体） ---------- */
  const textPtsArr = sampleTextPoints('智学纪要')
  const textGeo = new THREE.BufferGeometry()
  const textPositions: THREE.Vector3[] = []
  {
    const size = new Float32Array(textPtsArr.length / 3)
    const off = new Float32Array(textPtsArr.length / 3)
    for (let i = 0; i < textPtsArr.length / 3; i++) {
      size[i] = 2 + (Math.random() - 0.5) * 0.6
      off[i] = Math.random() * Math.PI * 2
      textPositions.push(new THREE.Vector3(textPtsArr[i * 3], textPtsArr[i * 3 + 1], textPtsArr[i * 3 + 2]))
    }
    textGeo.setAttribute('position', new THREE.BufferAttribute(textPtsArr, 3))
    textGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1))
    textGeo.setAttribute('aOffset', new THREE.BufferAttribute(off, 1))
  }
  const textMat = makeStarMaterial(COL_TEXT, 1.6, 380)
  const textPoints = new THREE.Points(textGeo, textMat)
  textPoints.position.set(0, 45, -24)
  nebulaGroup.add(textPoints)

  /* ---------- 功能节点（橙色） ---------- */
  interface NodeRig {
    def: NebulaNode
    group: THREE.Group
    hit: THREE.Mesh
    labelEl: HTMLElement
    hitRadius: number
    ring: THREE.Mesh
  }
  const rigs: NodeRig[] = []
  for (const def of nodes) {
    const group = new THREE.Group()
    group.position.set(def.pos[0], def.pos[1], def.pos[2])

    const core = new THREE.Mesh(
      new THREE.SphereGeometry(1.1, 24, 24),
      new THREE.MeshBasicMaterial({ color: 0xffc857 }),
    )
    group.add(core)

    const halo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: glowTex,
        color: COL_NODE,
        transparent: true,
        opacity: 0.7,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    )
    halo.scale.setScalar(3.2)
    group.add(halo)

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(2.8, 3.2, 32),
      new THREE.MeshBasicMaterial({
        color: COL_NODE,
        transparent: true,
        opacity: 0.5,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    )
    group.add(ring)

    const hitRadius = isMobile ? 5 : 3.5
    const hit = new THREE.Mesh(new THREE.SphereGeometry(hitRadius, 12, 12), new THREE.MeshBasicMaterial({ visible: false }))
    hit.userData.name = def.name
    group.add(hit)

    const labelEl = document.createElement('div')
    labelEl.className = 'nv-label'
    labelEl.textContent = def.label
    const labelObj = new CSS2DObject(labelEl)
    labelObj.position.set(0, 2.2, 0)
    group.add(labelObj)
    labelEl.addEventListener('click', (e) => {
      e.stopPropagation()
      focusNode(def)
    })

    scene.add(group)
    rigs.push({ def, group, hit, labelEl, hitRadius, ring })
  }

  /* ---------- 连线：LineSegments2（真实线宽 1.5，透明度随距离衰减） ---------- */
  const lineMat = new LineMaterial({
    vertexColors: true,
    linewidth: 2,
    transparent: true,
    opacity: 0.6,
    worldUnits: false,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  })
  lineMat.resolution.set(host.clientWidth || 1, host.clientHeight || 1)
  {
    const base = new THREE.Color(COL_LINE)
    const tint = new THREE.Color(COL_TEXT)
    const mixed = new THREE.Color()
    const pts: number[] = []
    const cols: number[] = []
    const MAX_SEG = 7000
    let seg = 0
    const push = (a: THREE.Vector3, b: THREE.Vector3, maxD: number, strength: number, towardText = false) => {
      const d = a.distanceTo(b)
      if (d > maxD || d < 0.0001) return
      const f = (maxD > 1e8 ? 1 : 1 - d / maxD) * strength
      if (f < 0.04) return
      mixed.copy(base)
      if (towardText) mixed.lerp(tint, 0.55)
      mixed.multiplyScalar(f)
      pts.push(a.x, a.y, a.z, b.x, b.y, b.z)
      cols.push(mixed.r, mixed.g, mixed.b, mixed.r, mixed.g, mixed.b)
      seg++
    }
    const nodePos = rigs.map((r) => r.group.position)
    for (let i = 0; i < nodePos.length; i++)
      for (let j = i + 1; j < nodePos.length; j++) push(nodePos[i], nodePos[j], 1e9, 0.25)
    const TEXT_OFF = new THREE.Vector3(0, 45, -24)
    const textLinePos = textPositions.map((v) => v.clone().add(TEXT_OFF))
    for (let i = 0; i < textLinePos.length && seg < MAX_SEG; i++)
      for (let j = i + 1; j < textLinePos.length && seg < MAX_SEG; j++)
        push(textLinePos[i], textLinePos[j], 3.3, 0.45, true)
    for (const np of nodePos) for (const dp of decorPositions) push(np, dp, 30, 0.6)
    for (let i = 0; i < decorPositions.length && seg < MAX_SEG; i++)
      for (let j = i + 1; j < decorPositions.length && seg < MAX_SEG; j++)
        push(decorPositions[i], decorPositions[j], 30, 0.45)
    const geo = new LineSegmentsGeometry()
    geo.setPositions(pts)
    geo.setColors(cols)
    const lines = new LineSegments2(geo, lineMat)
    nebulaGroup.add(lines)
  }

  /* ---------- 后处理 ---------- */
  const composer = new EffectComposer(renderer)
  composer.addPass(new RenderPass(scene, camera))
  const bloom = new UnrealBloomPass(
    new THREE.Vector2(host.clientWidth || 1, host.clientHeight || 1),
    2.2,
    0.6,
    0.2,
  )
  composer.addPass(bloom)
  composer.addPass(new OutputPass())

  /* ---------- 自定义光标（桌面端） ---------- */
  const disposeCursors: Array<() => void> = []
  let cursorEl: HTMLElement | null = null
  let curX = 0, curY = 0, curTX = 0, curTY = 0
  if (!isMobile) {
    cursorEl = document.createElement('div')
    cursorEl.className = 'nv-cursor'
    document.body.appendChild(cursorEl)
    curX = curTX = window.innerWidth / 2
    curY = curTY = window.innerHeight / 2
    const onOver = (e: PointerEvent) => {
      const t = e.target as Element | null
      cursorEl?.classList.toggle('big', !!t?.closest?.('button, a, .nv-label'))
    }
    document.addEventListener('pointerover', onOver)
    disposeCursors.push(() => document.removeEventListener('pointerover', onOver))
  }

  /* ---------- 状态机 ---------- */
  type Mode = 'overview' | 'flying' | 'focused'
  let mode: Mode = 'overview'
  let hovered: NodeRig | null = null
  let focused: NodeRig | null = null
  let flight: {
    t0: number
    from: THREE.Vector3
    to: THREE.Vector3
    fromLook: THREE.Vector3
    toLook: THREE.Vector3
    rig: NodeRig | null
  } | null = null

  const mouse = { x: 0, y: 0 }
  const lookCur = HOME_LOOK.clone()
  const basePos = HOME_POS.clone()
  const raycaster = new THREE.Raycaster()
  const ndc = new THREE.Vector2()

  function setBigCursor(v: boolean) {
    cursorEl?.classList.toggle('big', v || !!hovered)
  }

  function setHover(rig: NodeRig | null) {
    if (hovered === rig) return
    if (hovered) {
      hovered.labelEl.classList.remove('on')
      hovered.group.scale.setScalar(1)
    }
    hovered = rig
    if (rig) {
      rig.labelEl.classList.add('on')
      rig.group.scale.setScalar(1.12)
    }
    renderer.domElement.style.cursor = 'none'
    setBigCursor(!!rig)
  }

  function startFlight(rig: NodeRig | null, instant: boolean) {
    const to = rig ? rig.group.position.clone().add(new THREE.Vector3(0, 0, 12)) : HOME_POS.clone()
    const toLook = rig ? rig.group.position.clone() : HOME_LOOK.clone()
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
      from: camera.position.clone(),
      to,
      fromLook: lookCur.clone(),
      toLook,
      rig,
    }
  }

  function focusNode(def: NebulaNode, instant = false) {
    if (mode === 'flying') return
    const rig = rigs.find((r) => r.def.name === def.name)
    if (!rig || rig === focused) return
    if (rig.def.auth && !opts.isAuthed?.()) {
      opts.onBlocked?.(rig.def)
      return
    }
    setHover(null)
    startFlight(rig, instant)
  }

  function goOverview(instant = false) {
    if (mode === 'flying') return
    if (mode === 'overview' && !focused) return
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
    cursorEl?.classList.add('drag')
  }
  const onPointerMove = (e: PointerEvent) => {
    const rect = host.getBoundingClientRect()
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1
    const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1
    mouse.x = nx
    mouse.y = ny
    curTX = e.clientX
    curTY = e.clientY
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
      raycaster.setFromCamera(ndc, camera)
      const hits = raycaster.intersectObjects(rigs.map((r) => r.hit), false)
      setHover(hits.length ? rigs.find((r) => r.hit === hits[0].object) ?? null : null)
    } else setHover(null)
  }
  const onTouchMove = (e: TouchEvent) => {
    if (!e.touches.length) return
    const rect = host.getBoundingClientRect()
    mouse.x = ((e.touches[0].clientX - rect.left) / rect.width) * 2 - 1
    mouse.y = ((e.touches[0].clientY - rect.top) / rect.height) * 2 - 1
  }
  const onPointerUp = () => {
    drag.on = false
    cursorEl?.classList.remove('drag')
  }
  const onClick = () => {
    if (drag.moved) return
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
    labelRenderer.setSize(w, h)
    lineMat.resolution.set(w, h)
  }
  const ro = new ResizeObserver(resize)
  ro.observe(host)

  /* ---------- 渲染循环 ---------- */
  const clock = new THREE.Clock()
  let raf = 0
  const loop = () => {
    raf = requestAnimationFrame(loop)
    const t = clock.getElapsedTime()

    if (!drag.on && (Math.abs(drag.vx) > 0.0001 || Math.abs(drag.vy) > 0.0001)) {
      nebulaGroup.rotation.y += drag.vx
      nebulaGroup.rotation.x = THREE.MathUtils.clamp(nebulaGroup.rotation.x + drag.vy, -1.1, 1.1)
      drag.vx *= 0.95
      drag.vy *= 0.95
    }

    if (flight) {
      const p = Math.min((performance.now() - flight.t0) / FLY_MS, 1)
      const e = easeOutExpo(p)
      camera.position.lerpVectors(flight.from, flight.to, e)
      lookCur.lerpVectors(flight.fromLook, flight.toLook, e)
      camera.fov = 75 + 15 * Math.sin(p * Math.PI)
      camera.updateProjectionMatrix()
      camera.lookAt(lookCur)
      if (p >= 1) {
        const rig = flight.rig
        flight = null
        camera.fov = 75
        camera.updateProjectionMatrix()
        if (rig) {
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
      const anchor = focused.group.position
      basePos.set(
        anchor.x + Math.sin(t * 0.4) * 0.6 + mouse.x * 8 * 0.4,
        anchor.y + 1.2 + Math.cos(t * 0.32) * 0.45 + mouse.y * 5 * 0.4,
        anchor.z + 12,
      )
      camera.position.lerp(basePos, 0.05)
      lookCur.lerp(anchor, 0.05)
      camera.lookAt(lookCur)
    } else if (mode === 'overview') {
      basePos.set(HOME_POS.x + mouse.x * 8, HOME_POS.y + mouse.y * 5, HOME_POS.z)
      camera.position.lerp(basePos, 0.05)
      lookCur.lerp(HOME_LOOK, 0.05)
      camera.lookAt(lookCur)
    }

    const frozen = reduced() ? 0 : t
    starMat.uniforms.uTime.value = frozen
    textMat.uniforms.uTime.value = frozen

    for (const rig of rigs) {
      const target = rig === hovered ? 1.12 : 1
      const s = rig.group.scale.x + (target - rig.group.scale.x) * 0.15
      rig.group.scale.setScalar(s)
      rig.ring.scale.setScalar(1 + Math.sin(frozen * 2) * 0.15)
    }

    if (cursorEl) {
      curX += (curTX - curX) * 0.25
      curY += (curTY - curY) * 0.25
      cursorEl.style.transform = `translate3d(${curX}px, ${curY}px, 0) translate(-50%, -50%)`
    }

    composer.render()
    labelRenderer.render(scene, camera)
  }
  loop()

  function dispose() {
    cancelAnimationFrame(raf)
    ro.disconnect()
    host.removeEventListener('pointerdown', onPointerDown)
    host.removeEventListener('pointermove', onPointerMove)
    host.removeEventListener('pointerup', onPointerUp)
    host.removeEventListener('pointerleave', onPointerUp)
    host.removeEventListener('touchmove', onTouchMove)
    host.removeEventListener('click', onClick)
    disposeCursors.forEach((fn) => fn())
    cursorEl?.remove()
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
    textGeo.dispose()
    textMat.dispose()
    lineMat.dispose()
    glowTex.dispose()
    bloom.dispose()
    composer.dispose()
    renderer.dispose()
    renderer.domElement.remove()
    labelRenderer.domElement.remove()
  }

  return { focusNode, goOverview, dispose, isMobile }
}
