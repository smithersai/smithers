// Native scrolling drives the story even when motion is reduced.
{
  const one = selector => document.querySelector(selector)
  const cover = one(".cover")
  const panorama = one(".panorama")
  const forest = one(".canopy")
  const explore = one(".explore")
  const reduced = matchMedia("(prefers-reduced-motion: reduce)")
  const portrait = matchMedia("(max-aspect-ratio: 4/5)")
  const wind = one(".wind").getContext("2d")
  const growth = one(".growth").getContext("2d")
  const clamp = value => Math.min(1, Math.max(0, value))
  const ramp = (x, start, end) => {
    const p = clamp((x - start) / (end - start))
    return p * p * (3 - 2 * p)
  }
  const { sin, cos, PI } = Math
  const duration = 3.8
  let width, height, frame, lastTime
  let visible = true, paused = reduced.matches, elapsed = paused ? duration : 0
  let x = 0, y = 0, targetX = 0, targetY = 0, gust = 0

  // Each stem forks into smaller, later shoots. The painting supplies pigment
  // through this growing silhouette, so foliage appears where the tips reach.
  function limb(px, py, length, angle, radius, progress, level, phase) {
    if (progress <= 0) return
    const extent = length * ramp(progress, 0, .58)
    const endX = px + extent * sin(angle)
    const endY = py - extent * cos(angle)
    const bend = .13 * extent * sin(phase)
    const girth = radius * (.12 + .88 * ramp(progress, 0, .82))
    growth.beginPath()
    growth.moveTo(px - girth, py)
    growth.quadraticCurveTo(px + bend - girth * .55, py - extent * .45, endX, endY)
    growth.quadraticCurveTo(px + bend + girth * .65, py - extent * .45, px + girth, py)
    growth.fill()
    // Unfurl leaves at the leader while the side branches are still short.
    if (level > 0) {
      const r = Math.min(length * .18, girth * 2.2) * ramp(progress, .04, .33)
      for (let i = 0; i < 8; i++) {
        const a = i * 2.4 + phase
        growth.beginPath()
        growth.ellipse(endX + cos(a) * r * .57, endY + sin(a) * r * .4,
          r * (.55 + .15 * sin(i)), r * .36, a, 0, PI * 2)
        growth.fill()
      }
    }
    if (level === 0) {
      const spread = length * ramp(progress, .12, .72)
      for (let i = 0; i < 9; i++) {
        const a = 2.4 * i + phase
        growth.beginPath()
        growth.ellipse(endX + cos(a) * spread * .46, endY + sin(a) * spread * .28,
          spread * (.33 + .11 * sin(i + phase)), spread * .24, a, 0, PI * 2)
        growth.fill()
      }
      return
    }
    for (let i = 0; i < 3; i++) {
      const t = .49 + i * .23
      const dx = (endX - px) * t * t + 2 * (1 - t) * t * bend
      const dy = (endY - py) * t * t - .9 * extent * (1 - t) * t
      const turn = (i === 0 ? -.77 : i === 1 ? .81 : .08) + sin(phase + i) * .21
      limb(px + dx, py + dy, length * (.48 + .08 * cos(phase + i)), angle * .62 + turn,
        radius * .48, (progress - .17 * t) * 1.04, level - 1, phase * 2 + i)
    }
  }

  // Align the painterly mask to the same crop as the responsive <picture>.
  function grow(time) {
    const w = growth.canvas.width, h = growth.canvas.height
    growth.clearRect(0, 0, w, h)
    if (time < .82 || !forest.naturalWidth) return
    const k = Math.max(w / forest.naturalWidth, h / forest.naturalHeight)
    const sw = portrait.matches ? w : forest.naturalWidth * k
    const sh = portrait.matches ? h : forest.naturalHeight * k
    const left = (w - sw) * .5, top = (h - sh) * .56
    for (let i = 0; i < 15; i++) {
      const u = (i + .5) / 15
      const edge = Math.abs(u - .5) * 2
      const start = .84 + .26 * (1 + cos(i * 3.6)) + .23 * edge
      const size = .2 + .36 * edge + .1 * sin(9 * i)
      limb(w * u, h * (.724 + edge ** 3 * .1), h * size, .085 * cos(i * 2),
        w * (.016 + edge * .022), (time - start) / 1.64, 3, i + 1)
    }
    for (const side of [-1, 1]) {
      const root = left + sw * (.5 + side * .404)
      limb(root, top + sh * .84, sh * .99, side * .045, sw * .093,
        (time - 1.34 - side * .08) / 1.85, 3, side * 4)
    }
    // Let the near bank develop as one piece around the pond and birds.
    growth.save()
    const bank = growth.createLinearGradient(0, h * .53, 0, h * .68)
    bank.addColorStop(0, "transparent")
    bank.addColorStop(1, "black")
    growth.fillStyle = bank
    growth.globalAlpha = ramp(time, 1.4, 2.08)
    growth.fillRect(0, 0, w, h)
    growth.fillStyle = "black"
    growth.globalAlpha = ramp(time, 2.06, duration)
    growth.fillRect(0, 0, w, h)
    growth.globalAlpha = 1
    growth.globalCompositeOperation = "source-in"
    growth.drawImage(forest, left, top, sw, sh)
    growth.restore()
  }

  // A seed hangs under its parachute. Its fine hairs open and flex separately.
  function seed(px, py, scale, angle, phase, opacity, ctx = wind) {
    if (opacity < .01) return
    ctx.save()
    ctx.translate(px, py)
    ctx.rotate(angle)
    ctx.scale(scale, scale)
    ctx.globalAlpha = opacity
    ctx.strokeStyle = "#fff8cf"
    ctx.lineWidth = 1.2
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.quadraticCurveTo(-2, 13, 2.5, 27)
    ctx.stroke()
    ctx.fillStyle = "#df9c40"
    ctx.beginPath()
    ctx.ellipse(3, 31, 2.5, 7, -.22, 0, PI * 2)
    ctx.fill()
    ctx.stroke()
    ctx.strokeStyle = "#fffce8"
    for (let j = 0; j < 44; j++) {
      const a = j * 2.4, spread = 25 + 4 * cos(j * 19)
      const u = cos(a) * spread, v = sin(a) * 8 - 15 - 3 * sin(j * 7)
      ctx.globalAlpha = opacity * (.49 + .4 * cos(j * 13))
      ctx.lineWidth = .85
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.quadraticCurveTo(u * .44, v + 5, u + 2 * sin(a + phase), v)
      ctx.stroke()
      ctx.fillStyle = "#fffcec"
      ctx.beginPath()
      ctx.ellipse(u + 2 * sin(a + phase), v, 2.3, .85, Math.atan2(v * .37, u), 0, PI * 2)
      ctx.fill()
    }
    ctx.restore()
  }

  const trail = []
  const flecks = Array.from({ length: 105 }, (_, i) => ({
    u: (i * .618) % 1, v: (i * .317) % 1, depth: .4 + .6 * sin(i) ** 2
  }))
  function breeze(time) {
    wind.clearRect(0, 0, width, height)
    const scale = Math.min(1.45, Math.max(.62, width / 1340))
    const bloom = ramp(time, 1, 2.85)
    for (const [i, { u, v, depth }] of flecks.entries()) {
      const light = .5 + .5 * sin(i * 19 + time * 1.43)
      const px = ((u + time * .009 * depth) % 1) * width + 14 * sin(v * 21 + time) - x * depth * 26
      const py = height * (v * .8 + .74 * (1 - bloom) * (1 - v)) - y * 30 * depth + 9 * cos(time + i)
      wind.fillStyle = "rgba(255,233,145," + (light * .85) + ")"
      wind.beginPath()
      wind.arc(px, py, (.55 + light * 1.45) * scale * depth, 0, 2 * PI)
      wind.fill()
    }
    for (let i = 0; i < 15; i++) {
      const u = (i + .5) / 15, edge = Math.abs(u - .5) * 2
      const land = .84 + .26 * (1 + cos(i * 3.6)) + .23 * edge
      if (time > land + .16) continue
      const f = ramp(time, 0, land)
      const px = u - (1 - f) * (.19 + .16 * sin(i)) + sin(f * PI) * .098
      const py = (.22 + .2 * cos(i * 4)) * (1 - f) + (.724 + edge ** 3 * .1) * f - sin(f * PI) * .12
      const center = ramp(px, .13, .31) * (1 - ramp(px, .69, .87)) * ramp(py, .24, .35) * (1 - ramp(py, .57, .67))
      const alpha = (1 - ramp(time, land - .14, land + .16)) * (1 - .86 * center)
      seed(px * width, py * height, (.67 + .39 * cos(i * 3)) * scale, .65 + sin(i + f * 6), i + time, alpha)
    }
    for (let i = 0; i < 12; i++) {
      const depth = .35 + (i * .3819) % 1
      const phase = time * (.61 + .21 * depth) + i * 7
      const u = (i * .618 + time * .032 * depth) % 1.16 - .08
      const v = .16 + (i * .313) % .59 + sin(phase) * .064
      const dx = u - .5 - targetX / 2, dy = v - .5 - targetY / 2
      const push = gust * Math.exp(-10 * (dx * dx + dy * dy))
      const px = width * u + (dx * 110 * push - 52 * x + sin(phase) * 13) * depth
      const py = height * v + (dy * 100 * push - 32 * y - 13 * push) * depth
      const clear = Math.max(Math.abs(px / width - .5) * (portrait.matches ? 1.4 : 1.9), Math.abs(py / height - .46) * 2.4)
      const alpha = .92 * ramp(clear, .37, .69)
      seed(px, py, depth * scale, .42 + sin(phase) * .72 + .4 * push, phase, alpha)
    }
    for (const mote of trail) {
      const age = (time - mote.start) / 1.2
      if (age < 0 || age >= 1) continue
      const size = 2.4 * (1 - age) * scale
      wind.fillStyle = "rgba(255,242,165," + (1 - age) + ")"
      wind.beginPath()
      wind.arc(mote.x + 62 * age + 9 * sin(mote.a + age * 5), mote.y - age * 35 + age * 21 * cos(mote.a), size, 0, PI * 2)
      wind.fill()
    }
    // Small expanding rings on the open water, between the two banks.
    wind.lineWidth = .9
    for (let i = 0; i < 6; i++) {
      const t = (time * .36 + i * .37) % 1
      wind.strokeStyle = "rgba(240,245,188," + (.42 * sin(t * PI) * bloom) + ")"
      wind.beginPath()
      wind.ellipse(width * (.49 + .094 * cos(i * 5)) - x * 10, height * (.79 + .035 * sin(i * 7)) - y * 8,
        (2 + 47 * t) * scale, (1 + 5 * t) * scale, 0, 0, 2 * PI)
      wind.stroke()
    }
  }

  const chapters = [...document.querySelectorAll(".chapter")]
  const plates = [...document.querySelectorAll(".plates img")]
  const links = [...document.querySelectorAll(".rail nav a")]
  const story = one(".story")
  const backdrop = one(".plates")
  const water = one(".shoal")
  const swim = one("[data-swim]")
  const lessons = new IntersectionObserver(entries => {
    for (const entry of entries) entry.target.classList.toggle("in-view", entry.intersectionRatio >= .3)
  }, { threshold: .3 })
  document.querySelectorAll(".lesson").forEach(node => lessons.observe(node))
  const edit = one(".edit-file")
  edit.onclick = () => {
    const edited = one("#bank").classList.toggle("edited")
    edit.setAttribute("aria-pressed", edited)
  }
  const startSwimming = shoal(water, one("#water"), () => paused)
  story.addEventListener("pointermove", event => {
    if (paused || event.pointerType === "touch") return
    backdrop.style.setProperty("--depth-x", (1 - 2 * event.clientX / innerWidth) * 1.2 + "%")
    backdrop.style.setProperty("--depth-y", (1 - 2 * event.clientY / innerHeight) * .9 + "%")
  })
  // Paint each seed once. A tap sends them up in a fan before the breeze
  // catches them. Keep the flight anchored to the painting as it scrolls.
  function scatter(event) {
    if (paused || event.target.closest("a, button, code, [popover]")) return
    const scene = event.currentTarget
    const rect = scene.getBoundingClientRect()
    const px = event.clientX - rect.left, py = event.clientY - rect.top
    const size = Math.min(1.1, Math.max(.78, rect.width / 1100))
    const direction = py < 128 * size ? 1 : -1
    const phase = Math.random() * 2 * PI
    const flurry = document.createElement("span")
    flurry.className = "flurry"
    flurry.setAttribute("aria-hidden", "true")
    const previous = scene.querySelectorAll(".flurry")
    if (previous.length >= 3) previous[0].remove()
    scene.append(flurry)
    const flight = (dx, dy, turn, scale) =>
      "translate(" + dx * size + "px," + dy * size + "px) rotate(" + turn + "rad) scale(" + scale + ")"
    for (let i = 0; i < 8; i++) {
      const canvas = document.createElement("canvas")
      canvas.width = canvas.height = 144
      seed(72, 72, size * (1.24 + .42 * cos(i * 5 + phase)), 0, phase + i, 1, canvas.getContext("2d"))
      canvas.style.left = px + "px"
      canvas.style.top = py + "px"
      flurry.append(canvas)
      const side = (i - 3.5) / 3.5
      const rise = direction * (100 + 75 * sin(i * 4 + phase) ** 2 - 44 * side ** 2)
      const animation = canvas.animate([
        { transform: flight(0, 0, 0, .2), easing: "cubic-bezier(.18,.68,.32,1)" },
        { transform: flight(side * 134, rise, side * 1.3, 1), offset: .38, opacity: 1 },
        { transform: flight(side * 165 + 80, 48 + rise, .4 + sin(i), .8), opacity: 0 }
      ], { duration: 1450 + i * 80, fill: "forwards" })
      if (i === 7) animation.onfinish = () => flurry.remove()
    }
  }
  for (const scene of document.querySelectorAll(".cover, .chapter:not(#water)")) scene.addEventListener("click", scatter)

  let current = -1
  function scrollStory() {
    const box = story.getBoundingClientRect()
    // The paintings meet at both ends of the scroll. In between, lift the
    // underwater scene by at most a quarter of a screen, never past the top.
    const entering = box.top > 0 && box.top < height
    backdrop.classList.toggle("diving", entering)
    const progress = clamp(1 - box.top / height)
    if (entering) backdrop.style.setProperty("--overlap", (paused ? .48 : .96) * box.top * progress + "px")
    explore.style.setProperty("--cue", 1 - ramp(progress, 0, .15))
    explore.classList.toggle("submerged", progress >= .15)
    if (box.top > innerHeight || box.bottom < 0) return
    // Chapter heights vary with the benchmark and with large text settings.
    const centers = chapters.map(node => node.offsetTop + node.offsetHeight / 2)
    const cursor = innerHeight / 2 - box.top
    const before = Math.max(0, centers.findLastIndex(center => center <= cursor))
    const gap = centers[before + 1] - centers[before]
    const pos = before + (gap ? clamp((cursor - centers[before]) / gap) : 0)
    const index = Math.round(pos)
    plates.forEach((plate, i) => {
      const delta = pos - i
      const opacity = paused ? Number(i === index) : ramp(delta, -.72, -.28) * (1 - ramp(delta, .72, 1))
      plate.style.opacity = opacity
      plate.style.transform = paused ? "none" : "scale(" + (1.08 + .05 * Math.max(-1, Math.min(delta, 1))) + ")"
    })
    water.style.opacity = 1 - ramp(pos, .06, .64)
    if (index !== current) {
      links[current]?.removeAttribute("aria-current")
      links[index].setAttribute("aria-current", "step")
      current = index
    }
  }
  function paint() {
    const opening = elapsed < duration
    panorama.classList.toggle("growing", opening)
    if (opening) grow(elapsed)
    else if (growth.canvas.width) growth.canvas.width = 0
    panorama.style.transform = "translate3d(" + (-x * 1.6) + "%," + (-y * 1.5) + "%,0)"
    breeze(elapsed)
  }
  function animate(now) {
    frame = null
    if (paused || !visible || document.hidden) return
    const dt = Math.min(.1, (now - (lastTime ?? now)) / 1000)
    lastTime = now
    elapsed += dt
    const inertia = 1 - Math.exp(-7 * dt)
    x += (targetX - x) * inertia
    y += (targetY - y) * inertia
    gust *= Math.exp(-1.4 * dt)
    paint()
    frame = requestAnimationFrame(animate)
  }
  function schedule() {
    lastTime = null
    if (!frame && visible && !paused && !document.hidden) frame = requestAnimationFrame(animate)
  }
  function resize() {
    width = cover.clientWidth
    height = cover.clientHeight
    const ratio = Math.min(devicePixelRatio, 2)
    wind.canvas.width = width * ratio
    wind.canvas.height = height * ratio
    wind.setTransform(ratio, 0, 0, ratio, 0, 0)
    if (elapsed < duration) {
      growth.canvas.width = Math.min(width * ratio, 1680)
      growth.canvas.height = growth.canvas.width * height / width
    }
    paint()
    scrollStory()
  }
  function setPaused(value) {
    paused = value
    if (paused) document.querySelectorAll(".flurry").forEach(node => node.remove())
    backdrop.classList.toggle("still", paused)
    story.classList.toggle("paused", paused)
    swim.setAttribute("aria-pressed", paused)
    swim.title = paused ? "Play animation" : "Pause animation"
    swim.setAttribute("aria-label", swim.title)
    startSwimming()
    schedule()
    scrollStory()
  }
  swim.onclick = () => setPaused(!paused)
  reduced.addEventListener("change", () => {
    if (reduced.matches) {
      elapsed = duration
      x = y = 0
      paint()
    }
    setPaused(reduced.matches)
  })
  cover.addEventListener("pointermove", event => {
    if (paused) return
    targetX = 2 * event.clientX / width - 1
    targetY = 2 * (event.clientY - cover.getBoundingClientRect().top) / height - 1
    const speed = Math.hypot(event.movementX, event.movementY)
    gust = Math.min(1.6, gust + speed / 90)
    if (speed > 2) {
      trail.push({ x: event.clientX, y: (targetY + 1) * height / 2, a: elapsed * 53, start: elapsed })
      if (trail.length > 32) trail.shift()
    }
  })
  cover.addEventListener("pointerleave", () => { targetX = targetY = 0 })
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    schedule()
  }).observe(cover)
  new ResizeObserver(resize).observe(cover)
  document.addEventListener("visibilitychange", schedule)
  window.addEventListener("scroll", scrollStory, { passive: true })
  window.addEventListener("resize", scrollStory)
  forest.addEventListener("load", resize)
  resize()
  setPaused(paused)
}
