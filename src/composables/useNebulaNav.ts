import * as THREE from 'three'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js'
import type { NebulaNode } from '@/config/nebulaNav'

/**
 * 3D 星云导航核心 composable
 * WebGL 层：星点 / 连线 / 功能节点 / 相机动画（视差 + 飞行 + 呼吸漂移）
 * 与 DOM 叠加层解耦：通过 onArrive / onLeave / onBlocked 回调通知业务侧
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

const HOME_POS = new THREE.Vector3(0, 15, 60)
const HOME_LOOK = new THREE.Vector3(0, 0, 0)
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

export function useNebulaNav(opts: NebulaNavOptions) {
  const { host, nodes } = opts
  const isMobile = window.innerWidth < 900 || window.matchMedia('(pointer: coarse)').matches
  const reduced = () => opts.reducedMotion?.() ?? window.matchMedia('(prefers-reduced-motion: reduce)').matches

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  renderer.setSize(host.clientWidth || window.innerWidth, host.clientHeight || window.innerHeight)
  renderer.setClearColor(0x0c0918, 1)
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
  scene.fog = new THREE.FogExp2(0x0c0918, 0.016)

  const camera = new THREE.PerspectiveCamera(75, (host.clientWidth || 1) / (host.clientHeight || 1), 0.1, 300)
  camera.position.copy(HOME_POS)

  const glowTex = makeGlowTexture()

  /* ---------- 装饰星点（呼吸动画） ---------- */
  const starCount = isMobile ? 100 : 200
  const starGeo = new THREE.BufferGeometry()
  {
    const pos = new Float32Array(starCount * 3)
    const size = new Float32Array(starCount)
    const off = new Float32Array(starCount)
    for (let i = 0; i < starCount; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 90
      pos[i * 3 + 1] = (Math.random() - 0.5) * 50
      pos[i * 3 + 2] = -50 + Math.random() * 65
      size[i] = 1.6 + Math.random() * 3.4
      off[i] = Math.random() * Math.PI * 2
    }
    starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1))
    starGeo.setAttribute('aOffset', new THREE.BufferAttribute(off, 1))
  }
  const starMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uTex: { value: glowTex },
      uPixelRatio: { value: Math.min(window.devicePixelRatio, 2) },
    },
    vertexShader: `
      attribute float aSize;
      attribute float aOffset;
      uniform float uTime;
      uniform float uPixelRatio;
      varying float vAlpha;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float breath = 0.75 + 0.25 * sin(uTime * 1.3 + aOffset);
        gl_PointSize = min(aSize * uPixelRatio * breath * (160.0 / -mv.z), 26.0);
        vAlpha = 0.42 + 0.4 * sin(uTime * 1.3 + aOffset * 1.7);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform sampler2D uTex;
      varying float vAlpha;
      void main() {
        vec4 t = texture2D(uTex, gl_PointCoord);
        gl_FragColor = vec4(t.rgb, t.a * vAlpha);
      }
    `,
  })
  const stars = new THREE.Points(starGeo, starMat)
  scene.add(stars)

  /* ---------- 功能节点 ---------- */
  const lineColor = new THREE.Color(0xb18cff)
  const decorPositions: THREE.Vector3[] = []
  {
    const p = starGeo.getAttribute('position') as THREE.BufferAttribute
    for (let i = 0; i < starCount; i++) decorPositions.push(new THREE.Vector3(p.getX(i), p.getY(i), p.getZ(i)))
  }

  interface NodeRig {
    def: NebulaNode
    group: THREE.Group
    hit: THREE.Mesh
    labelEl: HTMLElement
    labelObj: CSS2DObject
    hitRadius: number
  }
  const rigs: NodeRig[] = []
  for (const def of nodes) {
    const group = new THREE.Group()
    group.position.set(def.pos[0], def.pos[1], def.pos[2])

    const core = new THREE.Mesh(
      new THREE.SphereGeometry(0.8, 24, 24),
      new THREE.MeshBasicMaterial({ color: 0xd9c9ff }),
    )
    group.add(core)

    const halo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: glowTex,
        color: 0x8f6bff,
        transparent: true,
        opacity: 1,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    )
    halo.scale.setScalar(5)
    group.add(halo)

    const hitRadius = isMobile ? 4 : 2.5
    const hit = new THREE.Mesh(new THREE.SphereGeometry(hitRadius, 12, 12), new THREE.MeshBasicMaterial({ visible: false }))
    hit.userData.name = def.name
    group.add(hit)

    const labelEl = document.createElement('div')
    labelEl.className = 'nv-label'
    labelEl.textContent = def.label
    const labelObj = new CSS2DObject(labelEl)
    labelObj.position.set(0, 1.8, 0)
    group.add(labelObj)
    labelEl.addEventListener('click', (e) => {
      e.stopPropagation()
      focusNode(def)
    })
    labelObj.position.set(0, 1.6, 0)
    group.add(labelObj)

    scene.add(group)
    rigs.push({ def, group, hit, labelEl, labelObj, hitRadius })
  }

  /* ---------- 连线（距离阈值 + 透明度线性衰减） ---------- */
  {
    const pts: number[] = []
    const cols: number[] = []
    const tmpColor = new THREE.Color()
    const pushLine = (a: THREE.Vector3, b: THREE.Vector3, maxD: number, strength: number) => {
      const d = a.distanceTo(b)
      if (d > maxD || d < 0.0001) return
      const f = (1 - d / maxD) * strength
      if (f < 0.03) return
      pts.push(a.x, a.y, a.z, b.x, b.y, b.z)
      tmpColor.copy(lineColor).multiplyScalar(f)
      cols.push(tmpColor.r, tmpColor.g, tmpColor.b, tmpColor.r, tmpColor.g, tmpColor.b)
    }
    const nodePos = rigs.map((r) => r.group.position)
    for (let i = 0; i < nodePos.length; i++)
      for (let j = i + 1; j < nodePos.length; j++) pushLine(nodePos[i], nodePos[j], 34, 0.95)
    for (const np of nodePos) for (const dp of decorPositions) pushLine(np, dp, 13, 0.55)
    let seg = 0
    for (let i = 0; i < decorPositions.length && seg < 2600; i++)
      for (let j = i + 1; j < decorPositions.length && seg < 2600; j++) {
        const before = pts.length
        pushLine(decorPositions[i], decorPositions[j], 9, 0.4)
        if (pts.length > before) seg++
      }
    const lineGeo = new THREE.BufferGeometry()
    lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
    lineGeo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3))
    const lineMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.6,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
    scene.add(new THREE.LineSegments(lineGeo, lineMat))
  }

  /* ---------- 后处理 ---------- */
  const composer = new EffectComposer(renderer)
  composer.addPass(new RenderPass(scene, camera))
  const bloom = new UnrealBloomPass(
    new THREE.Vector2(host.clientWidth || 1, host.clientHeight || 1),
    0.55,
    0.5,
    0.22,
  )
  composer.addPass(bloom)
  composer.addPass(new OutputPass())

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
    renderer.domElement.style.cursor = rig ? 'pointer' : 'default'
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
    if (!rig) return
    if (rig === focused) return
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

  /* ---------- 指针交互 ---------- */
  const onPointerMove = (e: PointerEvent) => {
    const rect = host.getBoundingClientRect()
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1
    const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1
    mouse.x = nx
    mouse.y = ny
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
  const onClick = () => {
    if (mode === 'overview' && hovered) focusNode(hovered.def)
  }

  host.addEventListener('pointermove', onPointerMove)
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
  }
  const ro = new ResizeObserver(resize)
  ro.observe(host)

  /* ---------- 渲染循环 ---------- */
  const clock = new THREE.Clock()
  let raf = 0
  const loop = () => {
    raf = requestAnimationFrame(loop)
    const dt = clock.getDelta()
    const t = clock.elapsedTime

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

    starMat.uniforms.uTime.value = reduced() ? 0 : t
    stars.rotation.y = Math.sin(t * 0.02) * 0.05

    for (const rig of rigs) {
      if (rig === hovered) rig.group.scale.lerp(new THREE.Vector3(1.12, 1.12, 1.12), 0.15)
      else rig.group.scale.lerp(new THREE.Vector3(1, 1, 1), 0.15)
    }

    composer.render()
    labelRenderer.render(scene, camera)
  }
  loop()

  function dispose() {
    cancelAnimationFrame(raf)
    ro.disconnect()
    host.removeEventListener('pointermove', onPointerMove)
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
    glowTex.dispose()
    bloom.dispose()
    composer.dispose()
    renderer.dispose()
    renderer.domElement.remove()
    labelRenderer.domElement.remove()
  }

  return { focusNode, goOverview, dispose, isMobile }
}
