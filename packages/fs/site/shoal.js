// The water moves independently of scroll. Time stops when the scene leaves view.
function shoal(canvas, chapter, isPaused) {
  const ctx = canvas.getContext("2d")
  const { sin, cos, PI } = Math
  const tau = PI * 2
  let w, h, unit, time = 0, previous, frame, inView = false
  let pointer = null
  const bubbles = [], waves = []
  const fish = Array.from({ length: 29 }, (_, i) => ({
    // Two schools move in opposite directions, at different depths.
    school: i < 12 ? 0 : 1,
    offset: (i * .618 % 1) - .5, row: (i * .381 + i * i * .077) % 1 - .5,
    size: .55 + .42 * sin(i * 3.1 + 1) ** 2, phase: i * 2.4,
    dx: 0, dy: 0, vx: 0, vy: 0
  }))

  function resize() {
    const scale = Math.min(devicePixelRatio, 1.5)
    w = canvas.clientWidth
    h = canvas.clientHeight
    unit = Math.max(.58, Math.min(w / 1250, h / 760, 1.45))
    canvas.width = w * scale
    canvas.height = h * scale
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    if (inView) draw(0)
  }

  function light() {
    ctx.save()
    ctx.globalCompositeOperation = "screen"
    for (let i = 0; i < 9; i++) {
      const x = w * (.29 + i * .085 + .033 * sin(i + time * .42))
      const radius = w * (.022 + .044 * cos(i * 9) ** 2)
      const slope = -.44 + .085 * sin(i + time * .35)
      // Stretch the light under each wave into a soft, sloping beam.
      ctx.save()
      ctx.transform(radius, 0, slope * h, h, x, 0)
      const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
      glow.addColorStop(0, "rgba(125,238,255," + (.22 + .11 * sin(i + time)) + ")")
      glow.addColorStop(.42, "rgba(101,223,255,.08)")
      glow.addColorStop(1, "rgba(72,194,246,0)")
      ctx.fillStyle = glow
      ctx.fillRect(-1, 0, 2, 1)
      ctx.restore()
    }
    ctx.restore()
  }

  function bubble(x, y, r, opacity) {
    ctx.globalAlpha = opacity
    ctx.lineWidth = .85
    ctx.strokeStyle = "#8ddedd"
    ctx.beginPath()
    ctx.arc(x, y, r, 0, tau)
    ctx.stroke()
    ctx.strokeStyle = "#eefffb"
    ctx.beginPath()
    ctx.arc(x, y, r * .72, 3.7, 4.9)
    ctx.stroke()
  }

  function swim(f, dt) {
    const direction = f.school ? -1 : 1
    const size = unit * f.size * (f.school ? .61 : 1)
    const speed = f.school ? .045 : .059
    const phase = time * speed + (f.school ? .38 : .39)
    const u = ((phase + f.offset * .34) % 1.32) - .16
    const depth = (f.school ? .79 : .195) + .042 * sin(time * .58 + f.offset * 4)
    const x = w * (direction === 1 ? u : 1 - u)
    const y = h * (depth + f.row * .16 + .014 * sin(f.phase + time)) + 6 * unit * sin(time * 2 + f.phase)
    // Repel the shoal locally, then let each fish spring back to its lane.
    let ax = 0, ay = 0
    if (pointer) {
      const dx = x + f.dx - pointer.x, dy = y + f.dy - pointer.y
      const dist = Math.max(1, Math.hypot(dx, dy))
      const force = Math.max(0, 1 - dist / (220 * unit)) ** 2
      ax = dx / dist * force * 1700
      ay = dy / dist * force * 4900
    }
    // The pressure front reaches more distant fish a little later.
    for (const wave of waves) {
      const dx = x + f.dx - wave.x, dy = y + f.dy - wave.y
      const dist = Math.max(1, Math.hypot(dx, dy))
      const radius = (time - wave.start) * 540 * unit
      const force = Math.max(0, 1 - Math.abs(dist - radius) / (45 * unit)) * Math.max(0, 1 - dist / (300 * unit))
      ax += dx / dist * force * 5200 * unit
      ay += dy / dist * force * 5200 * unit
    }
    f.vx += (ax - 8 * f.dx - 5 * f.vx) * dt
    f.vy += (ay - 8 * f.dy - 5 * f.vy) * dt
    f.dx += f.vx * dt
    f.dy += f.vy * dt
    const py = y + f.dy
    const beat = time * (8 + 3 * f.size) + f.phase
    const tail = 5 * sin(beat), flex = 3 * sin(beat - 1.1)
    ctx.save()
    ctx.translate(x + f.dx, py)
    ctx.scale(size * direction, size)
    ctx.rotate(.12 * cos(time * .58 + f.offset * 4) + Math.atan2(f.vy, w * speed) * .48)
    const fade = Math.min(1, Math.abs(py / h - .48) * 4)
    ctx.globalAlpha = (f.school ? .68 : .94) * fade
    // Forked caudal fin, curved back, belly, translucent fins and scales.
    ctx.fillStyle = f.school ? "#76cdcf" : "#ff9942"
    ctx.beginPath()
    ctx.moveTo(-12, flex)
    ctx.quadraticCurveTo(-22, tail - 5, -28, tail - 9)
    ctx.lineTo(-24, tail)
    ctx.lineTo(-28, tail + 9)
    ctx.quadraticCurveTo(-22, tail + 5, -12, flex)
    ctx.fill()
    ctx.beginPath()
    ctx.moveTo(-12, -3)
    ctx.lineTo(-7, -12)
    ctx.lineTo(5, -5)
    ctx.lineTo(1, 12)
    ctx.lineTo(-8, 4)
    ctx.fill()
    const sheen = ctx.createLinearGradient(0, -8, 0, 8)
    sheen.addColorStop(0, f.school ? "#499aa9" : "#e68328")
    sheen.addColorStop(.48, f.school ? "#93e7d9" : "#ffcc55")
    sheen.addColorStop(.83, "#fffacf")
    sheen.addColorStop(1, "#b9e6cd")
    ctx.fillStyle = sheen
    ctx.beginPath()
    ctx.moveTo(20, 0)
    ctx.bezierCurveTo(8, -14, -4, -8, -17, flex - 1.2)
    ctx.lineTo(-17, flex + 1.2)
    ctx.bezierCurveTo(-4, 7, 9, 13, 20, 0)
    ctx.fill()
    ctx.fillStyle = f.school ? "#2e909e" : "#b95c20"
    for (let i = -1; i <= 1; i++) {
      ctx.beginPath()
      ctx.ellipse(i * 5, -2, 1.3, 4.2 - i * i * .65, -.35, 0, tau)
      ctx.fill()
    }
    ctx.fillStyle = "#13323d"
    ctx.beginPath()
    ctx.arc(12.5, -1.6, 1.8, 0, tau)
    ctx.fill()
    ctx.fillStyle = "#fff9d5"
    ctx.fillRect(12, -2.6, 1, 1)
    ctx.restore()
  }

  function draw(dt) {
    ctx.clearRect(0, 0, w, h)
    light()
    while (waves.length && time - waves[0].start > 1.1) waves.shift()
    for (const f of fish) swim(f, dt)
    for (const wave of waves) {
      for (let i = 0; i < 3; i++) {
        const t = time - wave.start - i * .12
        if (t < 0 || t > .85) continue
        ctx.globalAlpha = .87 * (1 - t / .85) ** 2
        ctx.lineWidth = 2.5 - 2 * t
        ctx.strokeStyle = "#c4fff5"
        ctx.beginPath()
        ctx.arc(wave.x, wave.y, (6 + 158 * (1 - Math.exp(-3.5 * t))) * unit, 0, tau)
        ctx.stroke()
      }
    }
    for (let i = 1; i <= 54; i++) {
      const side = i % 2 ? .14 : .85
      const x = w * (side + .122 * sin(i * 18)) + unit * 16 * sin(i + time * .96)
      const y = h * (1 - ((i * .618 + time * (.04 + .034 * sin(i) ** 2)) % 1))
      bubble(x, y, unit * (1 + 4 * cos(i * 3.9) ** 6), .28 + .3 * sin(i + time) ** 2)
    }
    for (const b of bubbles) {
      const age = time - b.start
      if (age < 1.8) bubble(b.x + 14 * sin(age * 4 + b.phase) + b.drift * (1 - Math.exp(-6 * age)),
        b.y - age * b.speed, (2 + b.speed / 26) * unit, .9 * (1 - age / 1.8))
    }
    ctx.globalAlpha = 1
  }

  function tick(now) {
    frame = null
    if (!inView || document.hidden || isPaused()) return
    const dt = Math.min(.05, (now - (previous ?? now)) / 1000)
    previous = now
    time += dt
    draw(dt)
    frame = requestAnimationFrame(tick)
  }
  function start() {
    previous = null
    if (!frame && inView && !isPaused() && !document.hidden) frame = requestAnimationFrame(tick)
  }
  function disturb(event) {
    if (isPaused() || event.target.closest("a, button")) return
    const click = event.type === "click"
    if (!click && event.pointerType === "touch") return
    const rect = canvas.getBoundingClientRect()
    const point = { x: event.clientX - rect.left, y: event.clientY - rect.top }
    if (click) {
      waves.push({ ...point, start: time })
      if (waves.length > 4) waves.shift()
    } else {
      pointer = point
      if (bubbles.length && time - bubbles.at(-1).start < .075) return
    }
    const count = click ? 16 : 1
    for (let i = 0; i < count; i++) {
      const drift = click ? 64 * unit * cos(i * 2.4) : 0
      const speed = 32 + (click ? 126 : 43) * sin(i + time * 15) ** 2
      bubbles.push({ ...point, phase: time * 13 + i, start: time, speed, drift })
      if (bubbles.length > 36) bubbles.shift()
    }
  }
  chapter.addEventListener("pointermove", disturb)
  chapter.addEventListener("click", disturb)
  chapter.addEventListener("pointerleave", () => { pointer = null })
  new ResizeObserver(resize).observe(canvas)
  new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting
    if (inView) {
      resize()
      start()
    }
  }).observe(chapter)
  document.addEventListener("visibilitychange", start)
  return start
}
