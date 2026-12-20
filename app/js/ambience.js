'use strict'
// Background sounds layered under the music. Loops keep going on their own; hits play once per tap.
// Three sources: made here from noise, recorded files listed in ambience/index.js, and files the user adds.
const Ambience = (() => {
  const FADE = .6
  const saved = store.get('ambience', {})
  const levels = {...saved.levels}                  // id -> 0-100, kept when a sound is off
  const wanted = new Set(saved.on || [])            // loops that are switched on
  const live = new Map()                            // id -> {source, gain}
  const buffers = new Map()                         // id -> Promise<AudioBuffer>
  let own = [], paused = true, master = saved.master ?? 100, onChange = () => {}

  // ---------- Sounds made from noise ----------
  function random(seed) { return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2147483648 - 1 }
  const lowpass = (hz, rate) => { const k = 1 - Math.exp(-2 * Math.PI * hz / rate); let y = 0; return x => y += k * (x - y) }
  // Short decaying clicks at random moments, each in its own place between the ears.
  function clicks(out, rate, rnd, perSecond, size, seconds, tone) {
    const n = out[0].length, count = Math.round(n / rate * perSecond)
    for (let k = 0; k < count; k++) {
      const at = Math.floor((rnd() + 1) / 2 * n), level = size * ((rnd() + 1) / 2) ** 3, pan = (rnd() + 1) / 2
      const length = Math.floor(rate * seconds * (1 + rnd() * .6)), soft = lowpass(tone * (1.3 + rnd()), rate)
      for (let i = 0; i < length && at + i < n; i++) {
        const x = soft(rnd()) * level * Math.exp(-5 * i / length)
        out[0][at + i] += x * Math.sqrt(1 - pan)
        out[1][at + i] += x * Math.sqrt(pan)
      }
    }
  }
  const bed = (out, fn) => out.forEach((d, c) => { const f = fn(c); for (let i = 0; i < d.length; i++) d[i] += f(i) })
  const MADE = {
    rain(out, rate) {
      bed(out, c => { const r = random(11 + c), a = lowpass(7000, rate), b = lowpass(700, rate); return () => { const x = a(r()); return (x - b(x)) * .16 } })
      clicks(out, rate, random(5), 90, .5, .012, 3500)
    },
    vinyl(out, rate) {
      bed(out, c => { const r = random(21 + c), a = lowpass(5000, rate), low = lowpass(45, rate); return () => a(r()) * .012 + low(r()) * .5 })
      clicks(out, rate, random(8), 14, .5, .0016, 9000)
      clicks(out, rate, random(9), .8, 1.4, .004, 5000)
    },
    fire(out, rate) {
      bed(out, c => { const r = random(31 + c), a = lowpass(260, rate), s = lowpass(1.5, rate); return () => a(r()) * (.55 + 22 * s(r())) })
      clicks(out, rate, random(12), 9, 1.1, .009, 4200)
      clicks(out, rate, random(13), 1.2, 2, .03, 1500)
    },
    wind(out, rate) {
      const slow = [random(3), random(4)]
      bed(out, c => {
        const r = random(41 + c), move = lowpass(.35, rate), one = lowpass(380, rate), two = lowpass(380, rate), low = lowpass(90, rate)
        return () => { const gust = Math.max(.12, .5 + 130 * move(slow[c]())); const x = two(one(r())); return (x - low(x)) * gust * 1.1 }
      })
    },
    waves(out, rate) {
      bed(out, c => {
        const r = random(51 + c), soft = lowpass(900, rate), deep = lowpass(160, rate), period = out[0].length / rate / 3
        return i => {
          const p = (i / rate / period + c * .02) % 1, swell = p < .35 ? (p / .35) ** 2 : Math.exp(-(p - .35) * 4.5)
          const x = r()
          return deep(x) * .35 + soft(x) * swell * .55 + x * swell ** 3 * .05
        }
      })
    },
    crickets(out, rate) {
      bed(out, c => { const r = random(61 + c), a = lowpass(400, rate); return () => a(r()) * .09 })
      const insects = [[4150, .47, 0, .2], [4480, .61, .2, .8], [3890, .83, .4, .5], [4700, 1.13, .1, .05]]
      for (const [hz, every, start, pan] of insects) bed(out, c => i => {
        const t = i / rate + start, p = t % every
        if (p > .14) return 0
        const pulse = Math.max(0, Math.sin(2 * Math.PI * 30 * p)) ** 2 * Math.sin(Math.PI * p / .14)
        return .03 * pulse * Math.sqrt(c ? pan : 1 - pan) * Math.sin(2 * Math.PI * hz * t)
      })
    }
  }
  const BUILT_IN = [
    ['rain', 'Rain', 'Steady, on a window'], ['vinyl', 'Vinyl crackle', 'Dust and turntable rumble'], ['fire', 'Fireplace', 'Low burn with pops'],
    ['wind', 'Wind', 'Slow gusts'], ['waves', 'Waves', 'Rolling onto a beach'], ['crickets', 'Crickets', 'A warm night outside']
  ].map(([id, name, text]) => ({id, name, note: text, kind: 'loop', group: 'Weather and texture', make: MADE[id]}))
  const recorded = (window.AMBIENCE_FILES || []).map(s => ({...s, url: 'ambience/' + s.file}))

  // ---------- Sounds the user adds ----------
  let opened
  const disk = () => opened ||= new Promise((resolve, reject) => {
    const r = indexedDB.open('roomtone-ambience', 1)
    r.onupgradeneeded = () => r.result.createObjectStore('sounds', {keyPath: 'id'})
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
  async function onDisk(mode, job) {
    const db = await disk()
    return new Promise((resolve, reject) => {
      const t = db.transaction('sounds', mode), r = job(t.objectStore('sounds'))
      t.oncomplete = () => resolve(r.result)
      t.onerror = t.onabort = () => reject(t.error)
    })
  }
  const entry = ({id, name, kind, blob}) => ({id, name, kind, blob, group: 'Your sounds', note: kind === 'hit' ? 'Plays once' : 'Loops', own: true})
  async function init() {
    try { own = (await onDisk('readonly', s => s.getAll())).map(entry) } catch { own = [] }
    for (const id of [...wanted]) if (!byId(id)) wanted.delete(id)
    onChange()
  }
  async function add(file, name, kind) {
    await Engine.init()
    const sound = entry({id: 'own-' + crypto.randomUUID(), name, kind, blob: new Blob([await file.arrayBuffer()], {type: file.type})})
    await decode(sound)      // refuse anything that is not playable before storing it
    if (buffers.size > 12) buffers.clear()
    await onDisk('readwrite', s => s.put({id: sound.id, name, kind, blob: sound.blob}))
    own.push(sound)
    onChange()
    return sound
  }
  async function remove(id) {
    turn(id, false)
    buffers.delete(id)
    own = own.filter(s => s.id !== id)
    delete levels[id]
    await onDisk('readwrite', s => s.delete(id))
    keep()
  }

  // ---------- Buffers ----------
  // Blend the end into the start so any recording loops without a gap or click.
  function seamless(input) {
    const rate = input.sampleRate, over = Math.floor(Math.min(1.2 * rate, input.length / 4)), n = input.length - over
    const out = Engine.context.createBuffer(input.numberOfChannels, n, rate)
    for (let c = 0; c < input.numberOfChannels; c++) {
      const from = input.getChannelData(c), to = out.getChannelData(c)
      to.set(from.subarray(0, n))
      for (let i = 0; i < over; i++) {
        const x = i / over * Math.PI / 2
        to[i] = from[i] * Math.sin(x) + from[n + i] * Math.cos(x)
      }
    }
    return out
  }
  // Recordings arrive at very different levels. Bring each to the same loudness so every fader starts out fair.
  function even(audio, target) {
    const channels = Array.from({length: audio.numberOfChannels}, (_, c) => audio.getChannelData(c))
    let sum = 0, peak = 0
    for (const d of channels) for (let i = 0; i < d.length; i++) { sum += d[i] * d[i]; peak = Math.max(peak, Math.abs(d[i])) }
    const rms = Math.sqrt(sum / channels.length / audio.length)
    const gain = rms > 1e-5 ? Math.min(target / rms, 40, 1.4 / peak) : 1
    for (const d of channels) for (let i = 0; i < d.length; i++) d[i] *= gain
    return audio
  }
  async function decode(sound) {
    const ctx = Engine.context
    if (sound.make) {
      const raw = ctx.createBuffer(2, Math.round(ctx.sampleRate * 19.2), ctx.sampleRate)
      sound.make([raw.getChannelData(0), raw.getChannelData(1)], ctx.sampleRate)
      return even(seamless(raw), .08)
    }
    let bytes
    if (sound.blob) bytes = await sound.blob.arrayBuffer()
    else {
      const reply = await fetch(sound.url)
      if (!reply.ok) throw Error('Missing sound ' + sound.url)
      bytes = await reply.arrayBuffer()
    }
    const audio = await ctx.decodeAudioData(bytes)
    if (audio.duration > 180) throw Error('Too long')
    return sound.kind === 'loop' ? even(seamless(audio), .08) : even(audio, .16)
  }
  function buffer(sound) {
    if (!buffers.has(sound.id)) {
      const job = decode(sound)
      job.catch(() => buffers.delete(sound.id))
      buffers.set(sound.id, job)
    }
    return buffers.get(sound.id)
  }

  // ---------- Playing ----------
  const all = () => [...recorded, ...own, ...BUILT_IN]
  const byId = id => all().find(s => s.id === id)
  const level = id => levels[id] ?? 60
  const gainOf = id => (level(id) / 100) ** 2 * (master / 100) ** 2 * 1.6
  function keep() {
    store.set('ambience', {levels, on: [...wanted], master})
    onChange()
  }
  async function start(sound) {
    await Engine.init()
    const audio = await buffer(sound), ctx = Engine.context
    if (sound.kind === 'loop' && (paused || !wanted.has(sound.id) || live.has(sound.id))) return
    const source = ctx.createBufferSource(), gain = ctx.createGain()
    source.buffer = audio
    source.connect(gain).connect(Engine.aux)
    if (sound.kind === 'loop') {
      source.loop = true
      gain.gain.setValueAtTime(0, ctx.currentTime)
      gain.gain.linearRampToValueAtTime(gainOf(sound.id), ctx.currentTime + FADE)
      live.set(sound.id, {source, gain})
      source.start(0, Math.random() * audio.duration)
    } else {
      gain.gain.value = gainOf(sound.id)
      source.onended = () => gain.disconnect()
      source.start()
    }
  }
  function stop(id) {
    const node = live.get(id)
    if (!node) return
    live.delete(id)
    const now = Engine.context.currentTime, g = node.gain.gain
    g.cancelScheduledValues(now)
    g.setTargetAtTime(0, now, FADE / 5)
    node.source.stop(now + FADE)
    node.source.onended = () => node.gain.disconnect()
  }
  async function attempt(sound) {
    try { await start(sound) } catch (error) {
      console.warn(error)
      wanted.delete(sound.id)
      keep()
      toast(sound.name + ' could not be loaded')
    }
  }
  function sync() {
    Engine.auxActive = !paused && wanted.size > 0
    for (const id of [...live.keys()]) if (paused || !wanted.has(id)) stop(id)
    if (!paused) for (const id of wanted) if (!live.has(id)) attempt(byId(id))
    keep()
  }
  function turn(id, on) {
    if (on) {
      // Starting one sound after a pause should not bring back the rest.
      if (paused) wanted.clear()
      wanted.add(id)
      paused = false
    } else wanted.delete(id)
    sync()
  }
  function setLevel(id, value) {
    levels[id] = value
    const node = live.get(id)
    if (node) node.gain.gain.setTargetAtTime(gainOf(id), Engine.context.currentTime, .03)
    store.set('ambience', {levels, on: [...wanted], master})
  }
  function setMaster(value) {
    master = value
    for (const [id, node] of live) node.gain.gain.setTargetAtTime(gainOf(id), Engine.context.currentTime, .03)
    store.set('ambience', {levels, on: [...wanted], master})
  }

  return {
    init, add, remove, all, turn, level, setLevel, setMaster,
    hit: id => attempt(byId(id)),
    get master() { return master },
    get playing() { return !paused && wanted.size > 0 },
    get names() { return [...wanted].map(id => byId(id)?.name).filter(Boolean) },
    isOn: id => !paused && wanted.has(id),
    hasSelection: () => wanted.size > 0,
    pause() { paused = true; sync() },
    resume() { paused = false; sync() },
    // For export: the loops playing now, at their current levels.
    async layers() { return this.playing ? Promise.all([...wanted].map(async id => ({buffer: await buffer(byId(id)), gain: gainOf(id)}))) : [] },
    set onChange(fn) { onChange = fn }
  }
})()
