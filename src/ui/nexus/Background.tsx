import { useEffect, useRef } from 'react'

/**
 * The deep-blue field behind everything: a gradient, a faint grid, three soft
 * glows and a slow drift of linked particles. The particles stop when the
 * window is hidden or the person asked for reduced motion.
 */
export function Background() {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const c = ref.current
    const ctx = c?.getContext('2d')
    if (!c || !ctx) return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const count = window.innerWidth < 760 ? 28 : 60
    let w = 0
    let h = 0
    const resize = () => {
      w = c.width = window.innerWidth
      h = c.height = window.innerHeight
    }
    resize()
    const pts = Array.from({ length: count }, () => ({
      x: Math.random() * w,
      y: Math.random() * h,
      vx: (Math.random() - 0.5) * 0.3,
      vy: (Math.random() - 0.5) * 0.3,
      r: Math.random() * 1.5 + 0.5,
    }))
    let raf = 0
    const draw = () => {
      raf = requestAnimationFrame(draw)
      if (document.hidden) return
      ctx.clearRect(0, 0, w, h)
      for (const p of pts) {
        p.x += p.vx
        p.y += p.vy
        if (p.x < 0 || p.x > w) p.vx *= -1
        if (p.y < 0 || p.y > h) p.vy *= -1
        ctx.beginPath()
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2)
        ctx.fillStyle = 'rgba(0,245,255,0.6)'
        ctx.fill()
      }
      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          const dx = pts[i].x - pts[j].x
          const dy = pts[i].y - pts[j].y
          const d = Math.hypot(dx, dy)
          if (d < 120) {
            ctx.beginPath()
            ctx.moveTo(pts[i].x, pts[i].y)
            ctx.lineTo(pts[j].x, pts[j].y)
            ctx.strokeStyle = `rgba(0,245,255,${0.15 * (1 - d / 120)})`
            ctx.lineWidth = 0.5
            ctx.stroke()
          }
        }
      }
    }
    draw()
    window.addEventListener('resize', resize)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', resize)
    }
  }, [])

  return (
    <div className="nx-bg" aria-hidden>
      <div className="nx-bg-grid" />
      <div className="nx-bg-glow g1" />
      <div className="nx-bg-glow g2" />
      <div className="nx-bg-glow g3" />
      <canvas ref={ref} className="nx-bg-particles" />
    </div>
  )
}
