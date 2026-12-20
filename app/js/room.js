// Draws a space to scale. You stand behind the listener, a person 1.7 m tall, so the figure shows how big the place is.
const Room = (() => {
  const color = (hue, light, chroma, alpha = 1) => `oklch(${light} ${chroma} ${hue} / ${alpha})`

  function draw(canvas, space, {level = 0, amount = 1, small = false} = {}) {
    const ratio = Math.min(2, window.devicePixelRatio || 1)
    const W = canvas.clientWidth, H = canvas.clientHeight
    if (!W || !H) return
    if (canvas.width !== Math.round(W * ratio)) canvas.width = Math.round(W * ratio)
    if (canvas.height !== Math.round(H * ratio)) canvas.height = Math.round(H * ratio)
    const g = canvas.getContext('2d')
    g.setTransform(ratio, 0, 0, ratio, 0, 0)
    g.clearRect(0, 0, W, H)

    const [w, h, l] = space.dims, hue = space.hue
    const open = space.kind === 'open'
    const eye = open ? Math.min(h * .5, 3) : h * .46
    const back = Math.max(w, h) * .8
    // The near opening of the room overfills the canvas slightly. Open ground spreads past the edges.
    const fit = open ? W * 1.1 / w : Math.max(W / w, H / h) * 1.02
    const horizon = open ? H * .5 : H * .48
    const at = (x, y, z) => {
      const s = fit * back / (back + l - z)
      return [W / 2 + (x - w / 2) * s, horizon - (y - eye) * s, s]
    }
    const shape = (points, fill) => {
      g.beginPath()
      points.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](p[0], p[1]))
      g.closePath()
      g.fillStyle = fill
      g.fill()
    }
    const line = (a, b, style, width = 1) => {
      g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1])
      g.strokeStyle = style; g.lineWidth = width; g.stroke()
    }
    const glow = amount * (.55 + level * .75)

    const [sx, sy, sz] = space.source
    const lamp = at(sx, sy, Math.min(sz, l))
    if (open) {
      const sky = g.createLinearGradient(0, 0, 0, horizon)
      sky.addColorStop(0, color(hue, .17, .025))
      sky.addColorStop(1, color(hue, .34, .07))
      g.fillStyle = sky; g.fillRect(0, 0, W, horizon)
      const ground = g.createLinearGradient(0, horizon, 0, H)
      ground.addColorStop(0, color(hue, .3, .05))
      ground.addColorStop(1, color(hue, .15, .02))
      g.fillStyle = ground; g.fillRect(0, horizon, W, H - horizon)
      for (let i = 0; i <= 8; i++) {
        const z = l * (1 - (i / 8) ** 2)
        line([0, at(0, 0, z)[1]], [W, at(0, 0, z)[1]], color(hue, .8, .08, .1))
      }
    } else {
      const n = [at(0, 0, l), at(w, 0, l), at(w, h, l), at(0, h, l)]
      const f = [at(0, 0, 0), at(w, 0, 0), at(w, h, 0), at(0, h, 0)]
      shape([n[3], n[2], f[2], f[3]], color(hue, .2, .03))
      shape([n[0], n[3], f[3], f[0]], color(hue, .27, .045))
      shape([n[1], n[2], f[2], f[1]], color(hue, .24, .04))
      shape([n[0], n[1], f[1], f[0]], color(hue, .31, .05))
      shape(f, color(hue, .36, .06))
      for (let i = 0; i < 4; i++) line(n[i], f[i], color(hue, .85, .08, .22))
      for (let i = 0; i < 4; i++) line(f[i], f[(i + 1) % 4], color(hue, .85, .08, .28))
      if (!small) for (let i = 1; i < 6; i++) {
        const z = l * i / 6
        line(at(0, 0, z), at(w, 0, z), color(hue, .85, .06, .07))
      }
    }

    // Light spills from where the music is. Behind a wall it only leaks out around a door.
    const beyond = space.kind === 'beyond'
    const reach = Math.max(W, H) * (beyond ? .35 : .62) * (.8 + level * .4)
    const cx = Math.max(W * .12, Math.min(W * .88, lamp[0])), cy = Math.max(H * .15, Math.min(H * .75, lamp[1]))
    const light = g.createRadialGradient(cx, cy, 0, cx, cy, reach)
    light.addColorStop(0, color(hue, .9, .13, (beyond ? .4 : .75) * glow))
    light.addColorStop(.35, color(hue, .75, .14, .26 * glow))
    light.addColorStop(1, color(hue, .6, .12, 0))
    g.fillStyle = light; g.fillRect(0, 0, W, H)

    if (beyond) {
      const dh = Math.min(h * .9, 2.1), dw = Math.min(.9, w * .4)
      const x = Math.max(.1, Math.min(w - dw - .1, sx - dw / 2))
      const a = at(x, 0, 0), b = at(x + dw, dh, 0)
      g.fillStyle = color(hue, .13, .02); g.fillRect(a[0], b[1], b[0] - a[0], a[1] - b[1])
      g.strokeStyle = color(hue, .93, .1, .35 + glow * .5); g.lineWidth = small ? 1 : 2
      g.strokeRect(a[0], b[1], b[0] - a[0], a[1] - b[1])
    } else {
      const spread = Math.min(space.kind === 'device' ? .15 : 1.3, w * .24), size = Math.max(small ? 2 : 4, Math.min(W * .05, lamp[2] * .34))
      for (const side of space.kind === 'device' ? [0] : [-1, 1]) {
        const p = at(Math.max(0, Math.min(w, sx + side * spread)), sy, Math.min(sz, l))
        g.fillStyle = color(hue, .12, .02); g.fillRect(p[0] - size / 2, p[1] - size * .8, size, size * 1.6)
        g.beginPath(); g.arc(p[0], p[1] + size * .2, size * (.26 + level * .1), 0, 7)
        g.fillStyle = color(hue, .94, .1); g.fill()
      }
    }

    // The listener, kept inside the frame.
    const [lx, , lz] = space.listener
    const foot = at(lx, 0, Math.min(lz, l * .97)), s = foot[2]
    const tall = Math.max(small ? 5 : 9, 1.7 * s)
    const fx = Math.max(W * .08, Math.min(W * .92, foot[0])), fy = Math.min(H + tall * .35, foot[1])
    g.fillStyle = color(hue, .09, .015)
    g.beginPath(); g.arc(fx, fy - tall * .91, tall * .075, 0, 7); g.fill()
    g.beginPath()
    g.roundRect(fx - tall * .125, fy - tall * .81, tall * .25, tall * .42, tall * .07)
    g.roundRect(fx - tall * .1, fy - tall * .46, tall * .088, tall * .46, tall * .03)
    g.roundRect(fx + tall * .012, fy - tall * .46, tall * .088, tall * .46, tall * .03)
    g.fill()
  }
  return {draw}
})()
