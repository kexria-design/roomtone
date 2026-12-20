// Waveform views. The detail view keeps the playhead still and moves the song; the overview shows all of it.
const Wave = (() => {
  // song: {peaks, edit, duration, loop, markers, beats:{bpm, offset}|null}, all times on the edited timeline except beats.
  function create(detail, overview, {getSong, getTime, onSeek, onLoop, onMarker}) {
    let seconds = 12, accent = '#fff', dim = '#888', ink = '#eee', last = ''
    const fit = canvas => {
      const r = Math.min(2, devicePixelRatio || 1), W = canvas.clientWidth, H = canvas.clientHeight
      if (canvas.width !== Math.round(W * r)) canvas.width = Math.round(W * r)
      if (canvas.height !== Math.round(H * r)) canvas.height = Math.round(H * r)
      const g = canvas.getContext('2d')
      g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, W, H)
      return [g, W, H]
    }

    function bars(g, song, from, to, W, H, step, split) {
      const {peaks, edit} = song, per = peaks.perSecond, mid = H / 2, width = Math.max(1, step - 1)
      const starts = Edits.joins(edit)
      let k = 0
      for (let x = 0; x < W; x += step) {
        const t = from + (to - from) * x / W
        if (t < 0 || t >= song.duration) continue
        while (k < edit.clips.length - 1 && t >= starts[k + 1]) k++
        while (k > 0 && t < starts[k]) k--
        const c = edit.clips[k], u = t - starts[k], size = c.end - c.start
        const src = c.reverse ? c.end - u : c.start + u
        const first = Math.max(0, Math.floor(src * per)), count = Math.max(1, Math.round((to - from) / W * step * per))
        let hi = 0, low = 0
        for (let i = first; i < Math.min(first + count, peaks.max.length); i++) {
          hi = Math.max(hi, peaks.max[i], -peaks.min[i]); low += peaks.low[i]
        }
        let gain = c.gain
        if (c.fadeIn && u < c.fadeIn) gain *= u / c.fadeIn
        if (c.fadeOut && size - u < c.fadeOut) gain *= (size - u) / c.fadeOut
        const y = Math.max(1, Math.min(1, hi / 127 * gain) * (mid - 3))
        const played = x < split
        g.globalAlpha = played ? 1 : .5
        g.fillStyle = played ? accent : ink
        g.fillRect(x, mid - y, width, y * 2)
        // Bass share, drawn as the darker core.
        g.globalAlpha = .35; g.fillStyle = '#000'
        const core = y * low / count / 255
        g.fillRect(x, mid - core, width, core * 2)
      }
      g.globalAlpha = 1
    }

    function region(g, a, b, H) {
      g.globalAlpha = .2; g.fillStyle = accent; g.fillRect(a, 0, b - a, H); g.globalAlpha = 1
    }

    function draw(force) {
      const song = getSong(), t = getTime()
      const key = [t.toFixed(3), seconds, song?.version, detail.clientWidth, accent].join()
      if (!force && key === last) return
      last = key
      const [g, W, H] = fit(detail), [o, OW, OH] = fit(overview)
      if (!song?.duration) return
      const from = t - seconds / 2, to = t + seconds / 2, px = s => (s - from) / seconds * W
      const loop = song.loop
      if (loop) { region(g, px(loop.start), px(loop.end), H); region(o, loop.start / song.duration * OW, loop.end / song.duration * OW, OH) }
      if (song.beats && seconds < 30) {
        const beat = 60 / song.beats.bpm
        const src = Edits.toSource(song.edit, Math.max(0, from))
        g.fillStyle = dim
        for (let i = Math.ceil((src - song.beats.offset) / beat), n = 0; n < seconds / beat + 2; i++, n++) {
          const at = Edits.fromSource(song.edit, song.beats.offset + i * beat)
          if (at === null || at > to) continue
          const strong = ((i % 4) + 4) % 4 === 0
          g.globalAlpha = strong ? .55 : .25
          g.fillRect(px(at), 0, 1, strong ? H : 8)
        }
        g.globalAlpha = 1
      }
      if (song.peaks) {
        bars(g, song, from, to, W, H, 3, W / 2)
        bars(o, song, 0, song.duration, OW, OH, 2, t / song.duration * OW)
      } else {
        o.globalAlpha = .3; o.fillStyle = ink; o.fillRect(0, OH / 2 - 2, OW, 4); o.globalAlpha = 1
        o.fillStyle = accent; o.fillRect(0, OH / 2 - 2, OW * t / song.duration, 4)
      }
      for (const j of Edits.joins(song.edit).slice(1, -1)) {
        g.fillStyle = ink; g.globalAlpha = .8
        for (let y = 0; y < H; y += 8) g.fillRect(px(j), y, 1, 4)
        g.globalAlpha = 1
      }
      g.font = '600 12px Archivo, sans-serif'; g.textBaseline = 'middle'
      const flag = (s, label, bottom) => {
        const x = px(s)
        if (x < -30 || x > W + 30) return
        g.fillStyle = accent; g.fillRect(x - .75, 0, 1.5, H)
        const wide = g.measureText(label).width + 12
        g.fillRect(x, bottom ? H - 20 : 0, wide, 20)
        g.fillStyle = '#101214'; g.fillText(label, x + 6, bottom ? H - 9.5 : 10.5)
      }
      for (const m of song.markers || []) {
        flag(m.t, m.name, true)
        o.fillStyle = accent; o.fillRect(m.t / song.duration * OW - 1, OH - 7, 2, 7)
      }
      if (song.pendingA != null) flag(song.pendingA, 'A')
      if (loop) { flag(loop.start, 'A'); flag(loop.end, 'B') }
      g.fillStyle = '#fff'; g.fillRect(W / 2 - 1, 0, 2, H)
      o.fillStyle = '#fff'; o.fillRect(t / song.duration * OW - 1, 0, 2, OH)
    }

    // Drag to scrub, drag a flag to move it, pinch or wheel to zoom.
    const fingers = new Map()
    let grab = null, pinch = 0
    const spread = () => { const [a, b] = [...fingers.values()]; return Math.abs(a.x - b.x) + Math.abs(a.y - b.y) }
    const timeAt = x => getTime() + (x / detail.clientWidth - .5) * seconds
    detail.addEventListener('pointerdown', e => {
      const song = getSong()
      if (!song?.duration) return
      detail.setPointerCapture(e.pointerId)
      fingers.set(e.pointerId, {x: e.offsetX, y: e.offsetY})
      if (fingers.size === 2) { pinch = spread(); grab = null; return }
      const near = s => Math.abs((s - timeAt(e.offsetX)) / seconds * detail.clientWidth + 8) < 22
      const hit = song.loop && (near(song.loop.start) ? 'start' : near(song.loop.end) ? 'end' : null)
      const marker = !hit && e.offsetY > detail.clientHeight - 28 && song.markers?.find(m => near(m.t))
      grab = {hit, marker, x: e.offsetX, t: getTime(), base: hit ? song.loop[hit] : 0, moved: false}
    })
    detail.addEventListener('pointermove', e => {
      if (!fingers.has(e.pointerId)) return
      fingers.set(e.pointerId, {x: e.offsetX, y: e.offsetY})
      if (fingers.size === 2) {
        const now = spread()
        if (pinch && now) zoom(pinch / now)
        pinch = now
        return
      }
      if (!grab) return
      const shift = e.offsetX - grab.x
      if (Math.abs(shift) > 4) grab.moved = true
      if (!grab.moved) return
      const delta = shift / detail.clientWidth * seconds
      if (grab.hit) onLoop(grab.hit, grab.base + delta, false)
      else onSeek(grab.t - delta, false)
    })
    const release = e => {
      if (!fingers.delete(e.pointerId)) return
      if (grab?.moved) {
        const delta = (e.offsetX - grab.x) / detail.clientWidth * seconds
        if (grab.hit) onLoop(grab.hit, grab.base + delta, true)
        else onSeek(grab.t - delta, true)
      } else if (grab?.marker) onMarker(grab.marker)
      else if (grab && !grab.hit && e.type === 'pointerup') onSeek(timeAt(grab.x), true)
      grab = null
    }
    detail.addEventListener('pointerup', release)
    detail.addEventListener('pointercancel', release)
    detail.addEventListener('wheel', e => { e.preventDefault(); zoom(e.deltaY > 0 ? 1.2 : 1 / 1.2) }, {passive: false})
    function zoom(factor) { seconds = Math.max(1, Math.min(120, seconds * factor)); draw(true) }

    const jump = (e, done) => { const d = getSong()?.duration; if (d) onSeek(Math.max(0, Math.min(1, e.offsetX / overview.clientWidth)) * d, done) }
    overview.addEventListener('pointerdown', e => { overview.setPointerCapture(e.pointerId); jump(e, false) })
    overview.addEventListener('pointermove', e => { if (overview.hasPointerCapture(e.pointerId)) jump(e, false) })
    overview.addEventListener('pointerup', e => jump(e, true))

    return {draw, zoom, colors(a, i, d) { accent = a; ink = i; dim = d; draw(true) }}
  }
  return {create}
})()
