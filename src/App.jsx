import { useEffect, useRef, useState } from 'react'

const BG = '#efefee'
const FRAME_COUNT = 64
const ANGLE_START = -180
const ANGLE_STEP = 360 / FRAME_COUNT // 5.625
// Face anchor in source frame coordinates (1280x720). Used to compute cursor angle.
const FACE_ANCHOR_SRC = { x: 632, y: 265 }
const SRC_W = 1280
const SRC_H = 720
// Dead zone: within 12% of screen radius -> show center frame
const DEAD_ZONE_RATIO = 0.12
// Angular lerp factor (~0.26 at 60fps) for ~35ms-feel tracking
const LERP_FACTOR = 0.26

function normalizeAngle(a) {
  return ((((a + 180) % 360) + 360) % 360) - 180
}

function shortestAngleDiff(from, to) {
  return normalizeAngle(to - from)
}

function lerpAngle(current, target, t) {
  return current + shortestAngleDiff(current, target) * t
}

function angleToFrameIndex(angleDeg) {
  const normalized = normalizeAngle(angleDeg)
  let idx = Math.round((normalized - ANGLE_START) / ANGLE_STEP)
  idx = ((idx % FRAME_COUNT) + FRAME_COUNT) % FRAME_COUNT
  return idx
}

function coverRect(imgW, imgH, canvasW, canvasH) {
  const scale = Math.max(canvasW / imgW, canvasH / imgH)
  const drawW = imgW * scale
  const drawH = imgH * scale
  const dx = (canvasW - drawW) / 2
  const dy = (canvasH - drawH) / 2
  return { dx, dy, drawW, drawH, scale }
}

export default function App() {
  const canvasRef = useRef(null)
  const framesRef = useRef([])
  const centerRef = useRef(null)
  const mouseRef = useRef({ x: null, y: null, active: false })
  const smoothAngleRef = useRef(0)
  const hasAngleRef = useRef(false)
  const rafRef = useRef(0)
  const lastTimeRef = useRef(0)
  const sizeRef = useRef({ w: 0, h: 0, dpr: 1 })
  const loadedRef = useRef(false)
  const lastDrawnKeyRef = useRef('')
  const [, setReady] = useState(false)

  // Custom cursor
  const cursorDotRef = useRef(null)
  const cursorRingRef = useRef(null)
  const cursorPos = useRef({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
  const ringPos = useRef({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
  const cursorVisible = useRef(false)
  const cursorHover = useRef(false)
  const cursorRafRef = useRef(0)

  // Preload frames in React in an array of images
  useEffect(() => {
    let cancelled = false
    const frameImages = new Array(FRAME_COUNT)
    let loadedCount = 0
    const totalToLoad = FRAME_COUNT + 1

    const onOneLoaded = () => {
      loadedCount += 1
      if (loadedCount >= totalToLoad && !cancelled) {
        loadedRef.current = true
        setReady(true)
      }
    }

    const primaryBase = window.__FRAME_BASE__ || './frames/'
    const fallbackBase = primaryBase === './frames/' ? './public/frames/' : './frames/'

    const loadImage = (fileName) => {
      const img = new Image()
      img.decoding = 'async'
      img.onload = onOneLoaded
      img.onerror = () => {
        if (!img.dataset.fallbackTried) {
          img.dataset.fallbackTried = '1'
          img.src = `${fallbackBase}${fileName}`
          return
        }
        onOneLoaded()
      }
      img.src = `${primaryBase}${fileName}`
      return img
    }

    for (let i = 0; i < FRAME_COUNT; i += 1) {
      frameImages[i] = loadImage(`frame_${String(i).padStart(2, '0')}.webp`)
    }

    const centerImg = loadImage('center.webp')

    framesRef.current = frameImages
    centerRef.current = centerImg

    return () => {
      cancelled = true
    }
  }, [])

  // Canvas sizing
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return undefined

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const w = window.innerWidth
      const h = window.innerHeight
      canvas.width = Math.floor(w * dpr)
      canvas.height = Math.floor(h * dpr)
      canvas.style.width = w + 'px'
      canvas.style.height = h + 'px'
      const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true })
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      sizeRef.current = { w, h, dpr }
      lastDrawnKeyRef.current = ''
    }

    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])

  // Mouse tracking
  useEffect(() => {
    const onMove = (e) => {
      mouseRef.current.x = e.clientX
      mouseRef.current.y = e.clientY
      mouseRef.current.active = true
      cursorPos.current.x = e.clientX
      cursorPos.current.y = e.clientY
      cursorVisible.current = true
    }
    const onLeave = () => {
      mouseRef.current.active = false
      cursorVisible.current = false
    }
    const onEnter = () => {
      cursorVisible.current = true
    }
    window.addEventListener('pointermove', onMove, { passive: true })
    window.addEventListener('mouseleave', onLeave)
    window.addEventListener('mouseenter', onEnter)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('mouseleave', onLeave)
      window.removeEventListener('mouseenter', onEnter)
    }
  }, [])

  // Hover detection for interactive elements
  useEffect(() => {
    const onOver = (e) => {
      const t = e.target
      if (!(t instanceof Element)) return
      const interactive = t.closest('a, button, [data-interactive]')
      cursorHover.current = Boolean(interactive)
    }
    const onOut = (e) => {
      const t = e.target
      if (!(t instanceof Element)) return
      const interactive = t.closest('a, button, [data-interactive]')
      if (interactive) cursorHover.current = false
    }
    document.addEventListener('mouseover', onOver)
    document.addEventListener('mouseout', onOut)
    return () => {
      document.removeEventListener('mouseover', onOver)
      document.removeEventListener('mouseout', onOut)
    }
  }, [])

  // Custom cursor animation (dot + trailing aura ring)
  useEffect(() => {
    const tick = () => {
      const dot = cursorDotRef.current
      const ring = cursorRingRef.current
      if (dot && ring) {
        const tx = cursorPos.current.x
        const ty = cursorPos.current.y
        // Aura ring follows with a soft lag
        ringPos.current.x += (tx - ringPos.current.x) * 0.18
        ringPos.current.y += (ty - ringPos.current.y) * 0.18

        const visible = cursorVisible.current ? 1 : 0
        const hover = cursorHover.current
        const ringScale = hover ? 1.75 : 1
        const dotScale = hover ? 0.4 : 1
        const ringOpacity = hover ? 0.55 : 0.28

        dot.style.transform = `translate(${tx}px, ${ty}px) translate(-50%, -50%) scale(${dotScale})`
        dot.style.opacity = String(visible)
        ring.style.transform = `translate(${ringPos.current.x}px, ${ringPos.current.y}px) translate(-50%, -50%) scale(${ringScale})`
        ring.style.opacity = String(visible * ringOpacity)
      }
      cursorRafRef.current = requestAnimationFrame(tick)
    }
    cursorRafRef.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(cursorRafRef.current)
  }, [])

  // Main 60fps render loop
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return undefined
    const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true })

    const render = (time) => {
      const { w, h, dpr } = sizeRef.current
      if (w === 0 || h === 0) {
        rafRef.current = requestAnimationFrame(render)
        return
      }

      const last = lastTimeRef.current || time
      const dt = Math.min(time - last, 50) // clamp big jumps
      lastTimeRef.current = time
      // Frame-rate independent lerp factor matching ~0.26 at 60fps
      const factor = 1 - Math.pow(1 - LERP_FACTOR, dt / 16.6667)

      const centerImg = centerRef.current
      const frames = framesRef.current
      const centerReady = centerImg && centerImg.complete && centerImg.naturalWidth > 0

      if (!centerReady) {
        rafRef.current = requestAnimationFrame(render)
        return
      }

      let imgToDraw = centerImg
      let frameKey = 'center'
      const mx = mouseRef.current.x
      const my = mouseRef.current.y
      const active = mouseRef.current.active

      // Compute face center in screen coords based on cover transform
      const rect = coverRect(SRC_W, SRC_H, w, h)
      const faceScreenX = rect.dx + FACE_ANCHOR_SRC.x * rect.scale
      const faceScreenY = rect.dy + FACE_ANCHOR_SRC.y * rect.scale

      if (active && mx !== null && my !== null) {
        const dx = mx - faceScreenX
        const dy = my - faceScreenY
        const dist = Math.hypot(dx, dy)
        const screenRadius = Math.min(w, h) * 0.5
        const deadZone = screenRadius * DEAD_ZONE_RATIO
        const targetAngle = Math.atan2(dy, dx) * (180 / Math.PI)

        if (!hasAngleRef.current) {
          smoothAngleRef.current = targetAngle
          hasAngleRef.current = true
        } else {
          smoothAngleRef.current = lerpAngle(smoothAngleRef.current, targetAngle, factor)
          smoothAngleRef.current = normalizeAngle(smoothAngleRef.current)
        }

        if (dist < deadZone) {
          // Dead zone: eye contact with the user
          imgToDraw = centerImg
          frameKey = 'center'
        } else {
          const idx = angleToFrameIndex(smoothAngleRef.current)
          const frameImg = frames[idx]
          if (frameImg && frameImg.complete && frameImg.naturalWidth > 0) {
            imgToDraw = frameImg
            frameKey = `f-${idx}`
          } else {
            imgToDraw = centerImg
            frameKey = 'center'
          }
        }
      } else {
        imgToDraw = centerImg
        frameKey = 'center'
      }

      // Draw only when frame/size changes (avoids unnecessary canvas work)
      const drawKey = `${frameKey}-${w}x${h}-${dpr}`
      if (drawKey !== lastDrawnKeyRef.current) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = 'high'
        ctx.fillStyle = BG
        ctx.fillRect(0, 0, w, h)
        // Draw EXACTLY ONE sharp frame at 100% opacity. No alpha blending.
        ctx.globalAlpha = 1
        ctx.drawImage(imgToDraw, rect.dx, rect.dy, rect.drawW, rect.drawH)
        lastDrawnKeyRef.current = drawKey
      }

      rafRef.current = requestAnimationFrame(render)
    }

    rafRef.current = requestAnimationFrame(render)
    return () => cancelAnimationFrame(rafRef.current)
  }, [])

  return (
    <div className="app">
      <canvas ref={canvasRef} className="hero-canvas" aria-hidden="true" />

      {/* Subtle vignette for text legibility */}
      <div className="vignette" aria-hidden="true" />

      {/* Header */}
      <header className="site-header">
        <nav className="nav-pill" aria-label="Primary">
          <a className="nav-link" href="#work" data-interactive>
            <span className="nav-bracket">[</span>WORK<span className="nav-bracket">]</span>
          </a>
          <a className="nav-link" href="#about" data-interactive>
            <span className="nav-bracket">[</span>ABOUT<span className="nav-bracket">]</span>
          </a>
          <a className="nav-link" href="#contact" data-interactive>
            <span className="nav-bracket">[</span>CONTACT<span className="nav-bracket">]</span>
          </a>
        </nav>
      </header>

      {/* Hero content */}
      <main className="hero-content">
        <p className="eyebrow">
          <span className="eyebrow-line" aria-hidden="true" />
          <span className="eyebrow-text">Hi, I&apos;m</span>
        </p>
        <h1 className="hero-name">
          <span className="hero-name-script">Lohitha</span>
        </h1>
        <p className="hero-bio">
          Full stack developer crafting
          <br />
          thoughtful products where clean
          <br />
          code meets considered design.
        </p>
        <div className="hero-actions">
          <a className="btn btn-primary" href="#work" data-interactive>
            <span>Resume</span>
            <svg className="btn-arrow" width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M5 12h14m-6-5 5 5-5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </a>
          <a className="btn btn-secondary" href="#contact" data-interactive>
            <span>Let&apos;s Talk</span>
          </a>
        </div>
      </main>

      <div className="corner-tag" aria-hidden="true">
        <span className="corner-tag-dot" />
        <span>Available for work</span>
      </div>

      {/* Custom cursor */}
      <div ref={cursorRingRef} className="cursor-ring" aria-hidden="true" />
      <div ref={cursorDotRef} className="cursor-dot" aria-hidden="true" />
    </div>
  )
}
