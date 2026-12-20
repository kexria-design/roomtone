'use strict'
// Run by engine.test.cjs inside the page, in this order. A case returns a few numbers for the log and throws on failure.
const RATE = 48000
const tau = 2 * Math.PI
const check = (ok, text) => { if (!ok) throw Error(text) }
const near = (a, b, by, text) => check(Math.abs(a - b) <= by, `${text}: ${a}, expected ${b} +- ${by}`)
const sleep = ms => new Promise(r => setTimeout(r, ms))
async function until(test, text, ms = 15000) {
  const start = performance.now()
  while (!test()) { if (performance.now() - start > ms) throw Error('Timed out: ' + text); await sleep(10) }
}

// ---- signals
const make = (seconds, left, right = left) => [left, right].map(f => Float32Array.from({length: Math.round(seconds * RATE)}, (_, i) => f(i / RATE, i)))
const sine = (f, level = .5) => t => level * Math.sin(tau * f * t)
// Pitch rises with time, so the pitch heard tells the position: f = 400 + 200 t
const ramp = t => .4 * Math.sin(tau * (400 * t + 100 * t * t))
const whereRamp = f => (f - 400) / 200
function noise(seed = 1, level = .3) {
  let s = seed, y = 0
  return () => { s = Math.imul(s, 1103515245) + 12345 | 0; y += .3 * (s / 2 ** 31 * level - y); return y * 1.6 }
}
function wav([l, r]) {
  const view = new DataView(new ArrayBuffer(44 + l.length * 4)), text = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)))
  text(0, 'RIFF'); view.setUint32(4, 36 + l.length * 4, true); text(8, 'WAVEfmt '); view.setUint32(16, 16, true)
  view.setUint16(20, 1, true); view.setUint16(22, 2, true); view.setUint32(24, RATE, true); view.setUint32(28, RATE * 4, true)
  view.setUint16(32, 4, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, l.length * 4, true)
  const data = new Int16Array(view.buffer, 44)
  for (let i = 0; i < l.length; i++) { data[i * 2] = Math.round(l[i] * 32767); data[i * 2 + 1] = Math.round(r[i] * 32767) }
  return URL.createObjectURL(new Blob([view], {type: 'audio/wav'}))
}
const song = ([l, r]) => ({channels: [l, r].map(c => Int16Array.from(c, x => Math.round(x * 32767))), sampleRate: RATE, length: l.length})
const p = changes => ({...Engine.defaults, ...changes})

// ---- measurements
function pitch(x, from = 0, n = x.length - from) {   // by counting rising zero crossings
  let first = -1, last = -1, count = 0
  for (let i = from + 1; i < from + n; i++) if (x[i - 1] < 0 && x[i] >= 0) {
    const at = i - x[i] / (x[i] - x[i - 1])
    if (first < 0) first = at; else count++
    last = at
  }
  return count * RATE / (last - first)
}
const rms = (x, from = 0, to = x.length) => { let s = 0; for (let i = from; i < to; i++) s += x[i] * x[i]; return Math.sqrt(s / (to - from)) }
const peakOf = x => { let m = 0; for (const v of x) m = Math.max(m, Math.abs(v)); return m }
const dB = x => 20 * Math.log10(x + 1e-12)
const tone = (x, f, from = 0, n = x.length - from) => {
  let re = 0, im = 0
  for (let i = 0; i < n; i++) { const w = .5 - .5 * Math.cos(tau * i / n); re += x[from + i] * w * Math.cos(tau * f * i / RATE); im += x[from + i] * w * Math.sin(tau * f * i / RATE) }
  return Math.hypot(re, im) * 4 / n
}
// Largest second difference: a click detector for smooth signals
function rough(x, from = 0, to = x.length) { let m = 0; for (let i = from + 2; i < to; i++) m = Math.max(m, Math.abs(x[i] - 2 * x[i - 1] + x[i - 2])); return m }
// Where in `source` does x[at..at+n] come from?
function locate(x, at, n, source, centre, reach) {
  let best = -2, where = 0
  for (let o = Math.max(0, centre - reach); o < Math.min(source.length - n, centre + reach); o++) {
    let dot = 0, a = 1e-12, b = 1e-12
    for (let i = 0; i < n; i += 3) { const u = x[at + i], v = source[o + i]; dot += u * v; a += u * u; b += v * v }
    const c = dot / Math.sqrt(a * b)
    if (c > best) { best = c; where = o }
  }
  return {where, match: best}
}
async function record(during) {
  const done = new Promise(r => { const f = audio => { Engine.off('recorded', f); r(audio) }; Engine.on('recorded', f) })
  Engine.startRecording()
  try { await during() } finally { Engine.stopRecording() }
  return (await done).channels
}
async function quietly(params = {}) { Engine.pause(); Engine.loop = null; Engine.set({...Engine.defaults, ...params}) }
const loadDeck = async (audio, options = {}) => { await Engine.load({id: 'x', url: wav(audio)}, options); await until(() => Engine.state.mode === 'deck', 'deck') }

const cases = {
  async 'before init'() {
    Engine.pause()
    Engine.set({volume: 80, bass: 3})
    Engine.loop = null
    check(!Engine.state.playing && Engine.state.time === 0 && Engine.state.mode === 'none' && !Engine.state.loading, 'state')
    check(Engine.buffer === null && Engine.level() === 0 && Engine.context === null && !Engine.aux, 'nothing yet')
    Engine.play(); Engine.seek(3); Engine.meter(new Uint8Array(16)); Engine.fx.filter(null); Engine.fx.brake(false)
    check(!Engine.state.playing, 'play without a song')
    await Engine.init()
    check(Engine.params.volume === 80 && Engine.params.bass === 3 && Engine.context.sampleRate === RATE, 'kept, rate ' + Engine.context.sampleRate)
    Engine.set({...Engine.defaults})
    return {state: Engine.context.state, latency: Engine.context.baseLatency}
  },

  async 'transparent when neutral'() {
    const audio = make(3, noise(1), noise(2)), buffer = song(audio), out = await Exporter.render({buffer, params: p({})})
    check(out.channels[0].length === buffer.length, 'length ' + out.channels[0].length)
    let worst = 0
    for (const c of [0, 1]) for (let i = 0; i < buffer.length; i++) worst = Math.max(worst, Math.abs(out.channels[c][i] - buffer.channels[c][i] / 32768))
    check(worst === 0, 'error ' + worst)
    return {worst}
  },

  async 'pitch accuracy'() {
    const buffer = song(make(3, sine(440))), result = {}
    for (const st of [-12, -5, -.5, .5, 5, 12]) {
      const {channels: [x]} = await Exporter.render({buffer, params: p({pitch: st})}), f = pitch(x, RATE, RATE)
      const cents = 1200 * Math.log2(f / 440) - st * 100
      near(cents, 0, 1, st + ' semitones, error in cents')
      near(dB(rms(x, RATE, 2 * RATE) / rms(buffer.channels[0], RATE, 2 * RATE) * 32768), 0, .5, 'level')
      // Everything that is not the tone itself
      const a = tone(x, f, RATE, RATE), rest = Math.sqrt(Math.max(0, rms(x, RATE, 2 * RATE) ** 2 * 2 - a * a)) / a
      check(rest < .03, st + ' semitones, impurity ' + rest)
      result[st] = [+cents.toFixed(3), +dB(rest).toFixed(0)]
      near(x.length, buffer.length, 2, 'length')
    }
    const {channels: [x]} = await Exporter.render({buffer, params: p({vinyl: true, speed: 1.5})})
    near(pitch(x, 5000, 60000), 660, .1, 'vinyl')
    near(x.length, buffer.length / 1.5, 2, 'vinyl length')
    return {centsAndResidueDb: result}
  },

  async 'speed'() {
    // Clicks on a quiet tone show that events land where they should.
    const audio = make(6, t => .2 * Math.sin(tau * 330 * t) + (t % 1 < .004 && t > .5 ? .5 * Math.sin(tau * 3000 * t) : 0)), buffer = song(audio), result = {}
    for (const speed of [.25, .5, .75, 1.5, 3]) {
      const {channels: [x]} = await Exporter.render({buffer, params: p({speed}), tail: false})
      near(x.length, 6 * RATE / speed, 2, 'length at ' + speed)
      near(1200 * Math.log2(pitch(x, Math.round(1.3 * RATE / speed), Math.round(.5 * RATE / speed)) / 330), 0, 5, 'pitch in cents at ' + speed)
      const late = []
      for (let k = 1; k < 6; k++) {
        const c = Math.round(k * RATE / speed)
        let top = 0, at = 0
        for (let i = c - 4800; i < c + 4800 && i < x.length; i++) { const v = Math.abs(x[i] - 2 * x[i - 1] + x[i - 2]); if (v > top) { top = v; at = i } }
        late.push(Math.round((at - c) / 48))
      }
      check(Math.max(...late.map(Math.abs)) < 45, `clicks at ${speed} off by ${late} ms`)
      check(Math.max(...late) - Math.min(...late) < (speed > 2 ? 40 : 12), `uneven clicks at ${speed}: ${late} ms`)
      result[speed] = late
    }
    return {clickOffsetMs: result}
  },

  async 'edits'() {
    const audio = make(4, noise(5), noise(6)), buffer = song(audio), S = buffer.channels[0]
    const edit = {clips: [{start: 1, end: 2}, {start: 3, end: 3.5, gain: .5}, {start: 0, end: 1, reverse: true}, {start: 2, end: 2.2, fadeOut: .2}, {start: 2.2, end: 2.5}]}
    const {channels: [x]} = await Exporter.render({buffer, params: p({}), edit})
    near(x.length, 3 * RATE, 1, 'length')
    const same = (from, n, get, text) => { from = Math.round(from); for (let i = from; i < from + n; i++) check(Math.abs(x[i] - get(i) / 32768) < 2e-6, `${text} differs at ${i}`) }
    same(300, 47400, i => S[RATE + i], 'first clip')
    same(RATE, 23700, i => S[2 * RATE + i] / 2, 'second clip')
    same(1.5 * RATE, 47700, i => S[RATE - 1 - (i - 1.5 * RATE)], 'reversed clip')
    same(2.7 * RATE + 1, 14000, i => S[Math.round(2.2 * RATE + i - 2.7 * RATE)], 'last clip')
    near(x[Math.round(2.6 * RATE)] / (S[Math.round(2.1 * RATE)] / 32768), .5, .01, 'fade')
    // A split without a change must be inaudible, and a cut between unlike tones must not click.
    const split = await Exporter.render({buffer, params: p({}), edit: {clips: [{start: 0, end: 1.3}, {start: 1.3, end: 4}]}})
    let worst = 0
    for (let i = 0; i < buffer.length; i++) worst = Math.max(worst, Math.abs(split.channels[0][i] - S[i] / 32768))
    check(worst < 1e-6, 'split ' + worst)
    const tones = song(make(2, t => t < 1 ? .5 * Math.sin(tau * 200 * t) : .5 * Math.cos(tau * 310 * t)))
    const cut = await Exporter.render({buffer: tones, params: p({}), edit: {clips: [{start: .1, end: .60123}, {start: 1.2, end: 1.7}]}, tail: false})
    check(rough(cut.channels[0]) < .005, 'click ' + rough(cut.channels[0]))
    const part = await Exporter.render({buffer, params: p({}), edit, range: {start: 1.2, end: 1.4}, tail: false})
    near(part.channels[0].length, .2 * RATE, 1, 'range length')
    near(part.channels[0][4000], S[Math.round(3.2 * RATE) + 4000] / 65536, 1e-5, 'range')
    return {split: worst, cut: rough(cut.channels[0])}
  },

  async 'load, seek, play'() {
    await quietly()
    const states = []
    const note = () => states.push(Engine.state.mode)
    Engine.on('state', note)
    Engine.loop = {start: 1, end: 2}
    await Engine.load({id: 'a', url: wav(make(8, ramp))}, {edit: null, autoplay: false})
    check(!Engine.state.playing, 'must wait')
    Engine.loop = null
    let begun = 0
    const [x] = await record(async () => {
      Engine.seek(3)
      near(Engine.state.time, 3, .01, 'time after seek')
      Engine.play()
      await until(() => Engine.state.time > 3.6, 'playing')
      begun = Engine.state.time
    })
    check(begun < 4, 'time ' + begun)
    const start = x.findIndex(v => Math.abs(v) > .1)
    near(whereRamp(pitch(x, start + 500, 4800)), 3.06, .06, 'starts at')
    await until(() => Engine.state.mode === 'deck', 'deck')
    check(states.includes('stream') && states.at(-1) === 'deck', 'modes ' + states)
    Engine.pause()
    const held = Engine.state.time
    await sleep(120)
    near(Engine.state.time, held, .06, 'stays put')
    Engine.toggle()
    await until(() => Engine.state.time > held + .2, 'resumes')
    Engine.pause()
    Engine.off('state', note)
    return {states: states.join(' ')}
  },

  async 'handover'() {
    const result = {}
    for (const params of [{}, {vinyl: true, speed: 1.2}, {speed: .8}, {speed: 1.3}, {pitch: 3}]) {
      await quietly(params)
      const name = JSON.stringify(params)
      if (params.speed || params.pitch) {
        // Position from a pitch ramp, before and after. The pitch factor is known.
        const factor = 2 ** ((params.pitch || 0) / 12) * (params.vinyl ? params.speed : 1), speed = params.speed || 1
        const beat = noise(3, .9), audio = make(10, t => ramp(t) + (t * 3.1 % 1 < .02 ? beat() * .5 : 0))
        let seen = 0
        const [x] = await record(async () => {
          await Engine.load({id: 'h', url: wav(audio)}, {autoplay: true})
          await until(() => Engine.state.mode === 'deck', 'deck')
          const t = Engine.state.time
          await until(() => Engine.state.time > t + .5 * speed, 'going on')
          seen = Engine.state.time
        })
        Engine.pause()
        const n = 2400, begin = x.findIndex(v => Math.abs(v) > .1) + 12000, path = []
        // A low-passed copy hides the noise bursts from the zero crossing counter.
        let y = 0
        const soft = x.map(v => y += .15 * (v - y))
        for (let i = begin; i + n < x.length; i += n) path.push(whereRamp(pitch(soft, i, n) / factor) - (i - begin) / RATE * speed)
        const middle = part => part.sort((a, b) => a - b)[part.length >> 1], jump = Math.abs(middle(path.slice(0, 5)) - middle(path.slice(-5)))
        check(jump < .06, `${name} drifts by ${jump} s: ${path.map(v => v.toFixed(3))}`)
        near(seen, whereRamp(pitch(soft, x.length - n, n) / factor), .25, 'shown time')
        result[name] = Math.round(jump * 1000) + ' ms'
      } else {
        const audio = make(8, noise(9, .6), noise(10, .6))
        const [x] = await record(async () => {
          await Engine.load({id: 'h', url: wav(audio)}, {autoplay: true})
          await until(() => Engine.state.mode === 'deck', 'deck')
          const t = Engine.state.time
          await until(() => Engine.state.time > t + .5, 'going on')
        })
        Engine.pause()
        const begin = x.findIndex(v => Math.abs(v) > .03) + 2000
        const a = locate(x, begin, 1500, audio[0], 2000, 12000), b = locate(x, x.length - 4000, 1500, audio[0], a.where + x.length - 4000 - begin, 4000)
        check(a.match > .98 && b.match > .98, `match ${a.match} ${b.match}`)
        const slip = b.where - a.where - (x.length - 4000 - begin)
        near(slip, 0, 2, 'samples lost')
        // No dip while crossing over
        let low = 1
        for (let i = begin; i + 1200 < x.length - 4000; i += 600) low = Math.min(low, rms(x, i, i + 1200))
        check(low > .6 * rms(audio[0]), 'dip ' + low / rms(audio[0]))
        result[name] = slip + ' samples'
      }
    }
    // The element and decodeAudioData may disagree about the silence an mp3 starts with.
    await quietly()
    const mp3 = await Exporter.encode({channels: make(8, noise(9, .6), noise(10, .6)), sampleRate: RATE}, {format: 'mp3'})
    const [x] = await record(async () => {
      await Engine.load({id: 'm', url: URL.createObjectURL(mp3)}, {autoplay: true})
      await until(() => Engine.state.mode === 'deck', 'deck')
      const t = Engine.state.time
      await until(() => Engine.state.time > t + .5, 'going on')
    })
    Engine.pause()
    const source = Float32Array.from(Engine.buffer.channels[0]), begin = x.findIndex(v => Math.abs(v) > .03) + 2000, far = x.length - 4000 - begin
    const a = locate(x, begin, 1500, source, 4000, 14000), b = locate(x, x.length - 4000, 1500, source, a.where + far, 8000)
    check(a.match > .98 && b.match > .98, `mp3 match ${a.match} ${b.match}`)
    near(b.where - a.where - far, 0, 2, 'mp3 samples lost')
    result.mp3 = b.where - a.where - far + ' samples'
    return result
  },

  async 'loop seam'() {
    const result = {}
    for (const params of [{}, {speed: .8}, {pitch: 4}]) {
      await quietly(params)
      const factor = 2 ** ((params.pitch || 0) / 12), f = 400       // 400 Hz fits the loop exactly
      await loadDeck(make(6, sine(f, .4)))
      Engine.loop = {start: 1, end: 1.5}
      Engine.seek(1.2)
      Engine.play()
      await until(() => Engine.state.time > 1.25, 'start')
      let wraps = 0, last = 0, outside = 0
      const [x] = await record(async () => {
        while (wraps < 4) { const t = Engine.state.time; if (t < last - .2) wraps++; if (t < .99 || t > 1.51) outside++; last = t; await sleep(8) }
      })
      Engine.pause()
      check(!outside, 'left the loop')
      const limit = .4 * (tau * f * factor / RATE) ** 2, r = rough(x, 4800, x.length - 4800) / limit
      check(r < 1.25, `${JSON.stringify(params)} clicks: ${r}`)
      near(pitch(x, 4800, x.length - 9600), f * factor, .2, 'pitch')
      result[JSON.stringify(params)] = +r.toFixed(3)
    }
    Engine.loop = null
    return result
  },

  async 'changes while playing do not click'() {
    await quietly()
    await loadDeck(make(20, sine(250, .4)), {autoplay: true})
    const limit = .4 * (tau * 250 / RATE) ** 2
    const [x] = await record(async () => {
      await sleep(200); Engine.set({speed: .9})
      await sleep(250); Engine.set({speed: 1})
      await sleep(600); Engine.seek(9.0007)
      await sleep(200); Engine.loop = {start: 9, end: 12}
      await sleep(200); Engine.loop = null
      await sleep(200); Engine.setEdit({clips: [{start: 0, end: 5.5003}, {start: 8, end: 20}]}); Engine.seek(6)
      await sleep(250); Engine.pause()
      await sleep(150); Engine.play()
      await sleep(200); Engine.pause()
      await sleep(80)
    })
    const r = rough(x)
    check(r < limit * 8, 'roughness ' + r / limit)
    return {roughness: +(r / limit).toFixed(2)}
  },

  async 'setEdit then seek'() {
    await quietly()
    await loadDeck(make(10, ramp), {autoplay: true})
    Engine.setEdit({clips: [{start: 5, end: 7}, {start: 1, end: 3}]})
    Engine.seek(2.2)
    near(Engine.state.duration, 4, .001, 'duration')
    near(Engine.state.time, 2.2, .02, 'time')
    let t = 0
    const [x] = await record(async () => { await sleep(350); t = Engine.state.time })
    near(whereRamp(pitch(x, x.length - 4800, 4800)), 1 + t - 2, .12, 'heard')
    // Without a seek the same music goes on: source 1.x sits at 0.x now.
    const began = performance.now()
    Engine.setEdit({clips: [{start: 1, end: 9}]})
    await sleep(200)
    near(Engine.state.time, t + (performance.now() - began) / 1000 - 2, .15, 'followed the music')
    let ended = 0
    const f = () => ended++
    Engine.on('ended', f)
    Engine.seek(7.8)
    await until(() => ended, 'end')
    Engine.off('ended', f)
    check(!Engine.state.playing && Engine.state.time === Engine.state.duration, 'stops at the end')
    Engine.play()
    await until(() => Engine.state.time > .1 && Engine.state.time < 2, 'starts over')
    // A song with an edit never plays uncut
    let early = false
    const g = () => { if (Engine.state.mode === 'stream') early = true }
    Engine.on('state', g)
    await Engine.load({id: 'e', url: wav(make(5, ramp))}, {edit: {clips: [{start: 3, end: 4.5}]}, autoplay: true})
    Engine.off('state', g)
    check(!early && Engine.state.mode === 'deck', 'uncut audio played')
    near(Engine.state.duration, 1.5, .001, 'duration')
    Engine.pause()
  },

  async 'roll, reverse, brake'() {
    await quietly()
    await loadDeck(make(20, ramp), {autoplay: true})
    Engine.seek(4)
    await until(() => Engine.state.time > 4.3, 'start')
    const began = Engine.context.currentTime, from = Engine.state.time
    const follow = () => from + Engine.context.currentTime - began
    let [x] = await record(async () => { Engine.fx.roll(.125); await sleep(500); Engine.fx.roll(0); await sleep(250) })
    near(Engine.state.time, follow(), .12, 'slip after roll')
    const spots = []
    for (let i = 7200; i < 21600; i += 1200) spots.push(whereRamp(pitch(x, i, 1200)))
    check(Math.max(...spots) - Math.min(...spots) < .2, 'roll wanders ' + spots.map(v => v.toFixed(2)))
    ;[x] = await record(async () => { Engine.fx.reverse(true); await sleep(500); Engine.fx.reverse(false); await sleep(250) })
    near(Engine.state.time, follow(), .12, 'slip after reverse')
    const a = whereRamp(pitch(x, 9600, 2400)), b = whereRamp(pitch(x, 16800, 2400))
    near(b - a, -.15, .03, 'backwards')
    Engine.fx.brake(true)
    await until(() => Engine.level() < .02, 'stopped', 3000)
    const held = Engine.state.time
    Engine.fx.brake(false)
    ;[x] = await record(() => sleep(700))
    near(pitch(x, x.length - 4800, 4800), 400 + 200 * Engine.state.time, 45, 'full speed again')
    check(Engine.state.time > held + .3, 'spins up')
    Engine.pause()
  },

  async 'filter and echo out'() {
    await quietly()
    await loadDeck(make(20, t => .2 * Math.sin(tau * 200 * t) + .2 * Math.sin(tau * 6000 * t)), {autoplay: true})
    const last = async () => { const [x] = await record(() => sleep(500)); return [200, 6000].map(f => tone(x, f, x.length - 9600, 9600)) }
    Engine.fx.filter(-.7)
    let [low, high] = await last()
    check(low > .15 && high < .01, `low pass ${low} ${high}`)
    Engine.fx.filter(.8)
    ;[low, high] = await last()
    check(low < .02 && high > .15, `high pass ${low} ${high}`)
    Engine.fx.filter(null)
    await sleep(450)
    ;[low, high] = await last()
    near(low, .2, .002, 'open again'); near(high, .2, .002, 'open again')
    Engine.fx.echoOut(true)
    await sleep(800)
    Engine.pause()                           // only the frozen echo is left
    ;[low] = await last()
    check(low > .05, 'echo rings on ' + low)
    Engine.fx.echoOut(false)
    Engine.play()
    await sleep(600)
    ;[low, high] = await last()
    near(high, .2, .01, 'dry again')
    Engine.pause()
  },

  async 'rapid loads'() {
    await quietly()
    const urls = [300, 400, 500, 600, 700].map(f => wav(make(30, sine(f, .4))))
    let failures = 0
    const [x] = await record(async () => {
      for (const url of urls.slice(0, 4)) { Engine.load({id: url, url}, {autoplay: true}).catch(e => { if (e.name === 'AbortError') failures++ }); await sleep(30) }
      await Engine.load({id: 'last', url: urls[4]}, {autoplay: true})
      await until(() => Engine.state.mode === 'deck', 'deck')
      await sleep(300)
    })
    // A load that became playable within its 30 ms resolves, the others are told they were replaced.
    check(Engine.buffer.length === 30 * RATE, 'buffer')
    near(pitch(x, x.length - 9600, 9600), 700, 1, 'the last song')
    // Once the last song sounds, nothing else may
    let start = x.length
    while (start > 2400 && Math.abs(pitch(x, start - 2400, 2400) - 700) < 5) start -= 2400
    check(x.length - start > 24000, 'steady for ' + (x.length - start))
    Engine.pause()
    // Without any pause in between every earlier load must be told that it was replaced.
    failures = 0
    for (const url of urls.slice(0, 4)) Engine.load({id: url, url}, {autoplay: true}).catch(e => { if (e.name === 'AbortError') failures++ })
    await Engine.load({id: 'last', url: urls[0]}, {autoplay: false})
    await until(() => Engine.state.mode === 'deck', 'deck')
    check(failures === 4 && !Engine.state.playing && Engine.state.time === 0, 'replaced ' + failures)
  },

  async 'stream mode and interruptions'() {
    await quietly()
    // Thirteen minutes at a low rate: too long for the deck
    const rate = 8000, n = 780 * rate, view = new DataView(new ArrayBuffer(44 + n)), text = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)))
    text(0, 'RIFF'); view.setUint32(4, 36 + n, true); text(8, 'WAVEfmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
    view.setUint32(24, rate, true); view.setUint32(28, rate, true); view.setUint16(32, 1, true); view.setUint16(34, 8, true); text(36, 'data'); view.setUint32(40, n, true)
    for (let i = 0; i < n; i++) view.setUint8(44 + i, 128 + 60 * Math.sin(tau * 500 * i / rate))
    const url = URL.createObjectURL(new Blob([view], {type: 'audio/wav'}))
    await Engine.load({id: 'long', url}, {autoplay: true})
    const element = elements[0], {state} = Engine
    check(state.mode === 'stream' && !state.loading && !Engine.buffer, 'streams')
    await until(() => state.time > .3, 'stream plays')
    Engine.set({pitch: 7})
    const [x] = await record(() => sleep(900))
    near(1200 * Math.log2(pitch(x, x.length - 9600, 9600) / 500), 700, 4, 'live pitch in cents')
    Engine.seek(700)
    await until(() => state.time > 700.2 && state.time < 703, 'stream seek')
    Engine.loop = {start: 100, end: 100.6}
    Engine.seek(100.2)
    await sleep(900)
    check(state.time >= 99.7 && state.time < 100.8, 'stream loop ' + state.time)
    Engine.loop = null
    let events = 0
    const f = () => events++
    Engine.on('state', f)
    element.pause()
    await until(() => !state.playing && events === 1, 'system pause')
    element.play()
    await until(() => state.playing && events === 2, 'system resume')
    Engine.pause()
    await until(() => element.paused, 'own pause')
    await sleep(60)
    check(!state.playing && events === 3, 'own pause counted once, ' + events)
    Engine.play()
    Engine.pause()
    Engine.play()
    await sleep(150)
    check(!element.paused && state.playing, 'quick toggling')
    Engine.off('state', f)
    // Interrupted before the deck takes over: the system's resume must still work.
    Engine.set({pitch: 0})
    await Engine.load({id: 's', url: wav(make(12, ramp))}, {autoplay: true})
    await until(() => !element.paused, 'element plays')
    const caught = state.mode === 'stream'
    if (caught) {
      element.pause()
      await until(() => Engine.buffer, 'decoded')
      await sleep(80)
      check(!state.playing && state.mode === 'stream', 'waits for the system')
      element.play()
    }
    await until(() => state.mode === 'deck' && state.playing, 'deck after resume')
    // The old element must not matter now.
    element.dispatchEvent(new Event('pause'))
    element.dispatchEvent(new Event('ended'))
    await sleep(120)
    check(state.playing && state.mode === 'deck', 'old element ignored')
    Engine.pause()
    element.dispatchEvent(new Event('play'))
    check(!state.playing, 'old element play ignored')
    return {interruptedInTime: caught}
  },

  async 'broken files'() {
    await quietly()
    let error = 0, rejected = false
    const f = () => error++
    Engine.on('error', f)
    const url = URL.createObjectURL(new Blob(['this is not music'], {type: 'audio/mpeg'}))
    await Engine.load({id: 'bad', url}, {autoplay: true}).catch(() => { rejected = true })
    Engine.off('error', f)
    check(error === 1 && rejected && !Engine.state.playing && Engine.state.mode === 'none' && !Engine.state.loading, 'reported')
    await loadDeck(make(2, sine(300)))
    check(Engine.state.mode === 'deck', 'recovers')
  },

  async 'recording and ambience'() {
    await quietly({volume: 30, highcut: 500})
    await loadDeck(make(4, sine(300, .5)))
    const hum = new OscillatorNode(Engine.context, {frequency: 2000}), level = new GainNode(Engine.context, {gain: .2})
    hum.connect(level).connect(Engine.aux)
    hum.start()
    Engine.auxActive = true
    let frames = 0
    const [x] = await record(async () => { const t = Engine.context.currentTime; await until(() => Engine.context.currentTime > t + 1, 'time'); frames = (Engine.context.currentTime - t) * RATE })
    near(x.length, frames, RATE * .12, 'length')
    near(tone(x, 2000, 9600, 19200), .2, .003, 'ambience untouched by the song settings')
    check(Engine.level() > .1, 'metered')
    hum.stop()
    Engine.auxActive = false
    const loop = new AudioBuffer({length: RATE, numberOfChannels: 2, sampleRate: RATE}), hummed = make(1, sine(2000, .1))
    for (const c of [0, 1]) loop.copyToChannel(hummed[c], c)
    const buffer = song(make(5, sine(300, .3)))
    const plain = await Exporter.render({buffer, params: p({})}), none = await Exporter.render({buffer, params: p({}), ambience: []})
    check(plain.channels[0].every((v, i) => v === none.channels[0][i]), 'empty list')
    const {channels: [y]} = await Exporter.render({buffer, params: p({highcut: 500, volume: 10}), ambience: [{buffer: loop, gain: 2}]})
    near(y.length, 5 * RATE, 1, 'length')
    near(tone(y, 2000, 2 * RATE, 9600), .2, .002, 'ambience level')
    near(tone(y, 2000, 4.5 * RATE - 2400, 4800), .1, .01, 'fading')
    check(tone(y, 2000, 5 * RATE - 960, 960) < .01, 'faded')
    near(tone(y, 300, 2 * RATE, 9600), .3, .015, 'song level')
    check(rough(y, .9 * RATE, 3.2 * RATE) < (.2 * (tau * 2000 / RATE) ** 2 + .3 * (tau * 300 / RATE) ** 2) * 1.02, 'loop seam')
  },

  async 'sleep'() {
    await quietly()
    await loadDeck(make(5, sine(300)))
    Engine.auxActive = true
    await sleep(16000)
    check(Engine.context.state === 'running', 'ambience keeps the context awake')
    Engine.auxActive = false
    await until(() => Engine.context.state === 'suspended', 'goes to sleep', 17000)
    Engine.play()
    await until(() => Engine.state.time > .3, 'wakes up')
    Engine.pause()
  },

  async 'tempo'() {
    const result = {}
    for (const bpm of [66, 90, 100.5, 128, 174]) {
      const n = noise(3, .9), first = .23, beat = 60 / bpm
      const audio = make(40, t => { const x = (t - first) % beat; return t >= first && x < .03 ? Math.exp(-x * 150) * (n() + .4 * Math.sin(tau * 1000 * x)) : 0 })
      const r = await Analysis.tempo(song(audio))
      near(r.bpm, bpm, .1, 'bpm')
      const off = ((r.offset - first) % beat + beat * 1.5) % beat - beat / 2
      near(off, 0, .012, bpm + ' offset')
      check(r.confidence > .5, 'confidence ' + r.confidence)
      result[bpm] = [r.bpm, Math.round(off * 1000) + ' ms', +r.confidence.toFixed(2)]
    }
    // Drums with off-beat hats and a backbeat
    for (const bpm of [85, 120, 140]) {
      const n = noise(4, .9), beat = 60 / bpm
      const r = await Analysis.tempo(song(make(40, t => {
        const b = t / beat, x = (b % 1) * beat, h = (b * 2 % 1) * beat / 2, on = Math.floor(b) % 2
        return (on ? .35 * Math.exp(-x * 30) * n() : .5 * Math.exp(-x * 14) * Math.sin(tau * 55 * x)) + .12 * Math.exp(-h * 90) * n()
      })))
      near(r.bpm, bpm, .1, 'drums bpm')
      near(Math.min(r.offset, beat - r.offset), 0, .03, 'drums offset')
      result['drums ' + bpm] = [r.bpm, +r.offset.toFixed(3), +r.confidence.toFixed(2)]
    }
    const quiet = await Analysis.tempo(song(make(8, () => 0)))
    check(quiet.bpm === 0 && quiet.confidence === 0, 'silence')
    return result
  },

  async 'key and peaks'() {
    const chords = (list, shift) => make(list.length * 2, t => {
      const chord = list[Math.floor(t) % list.length], x = t % 1
      let y = 0
      for (const note of chord) for (let h = 1; h < 5; h++) y += .06 / h * Math.sin(tau * 440 * 2 ** ((note + shift - 69) / 12) * h * t)
      return y * Math.min(1, x * 50) * Math.exp(-x)
    })
    const minor = [[45, 57, 60, 64], [50, 57, 62, 65], [52, 59, 64, 67], [45, 57, 60, 64]], major = [[48, 60, 64, 67], [53, 60, 65, 69], [55, 59, 62, 67], [48, 60, 64, 67]], result = {}
    for (const [name, camelot, list, shift] of [['A minor', '8A', minor, 0], ['C major', '8B', major, 0], ['F# minor', '11A', minor, -3 + .3], ['Eb major', '5B', major, 3 - .2]]) {
      const r = await Analysis.key(song(chords([...list, ...list], shift)))
      check(r.name === name && r.camelot === camelot, `${JSON.stringify(r)}, expected ${name}`)
      result[name] = +r.confidence.toFixed(2)
    }
    const buffer = song(make(4, t => t < 2 ? .5 * Math.sin(tau * 60 * t) : .25 * Math.sin(tau * 5000 * t))), peaks = await Analysis.peaks(buffer, 25)
    check(peaks.max.length === 100 && peaks.perSecond === 25, 'size')
    near(peaks.max[25], 64, 1, 'peak'); near(peaks.min[75], -32, 1, 'low peak')
    check(peaks.low[25] > 180 && peaks.low[75] < 5, `bass share ${peaks.low[25]} ${peaks.low[75]}`)
    check(buffer.channels[0].length === buffer.length, 'buffer kept')
    const long = song(make(240, noise(2))), start = performance.now()
    await Analysis.peaks(long)
    const one = performance.now()
    await Analysis.tempo(long)
    const two = performance.now()
    await Analysis.key(long)
    result.fourMinuteSongMs = [one - start, two - one, performance.now() - two].map(Math.round)
    return result
  },

  async 'effects'() {
    const n = [noise(1, .8), noise(2, .8)]
    let m = 0
    const audio = make(4, t => .6 * n[0]() + .15 * Math.sin(tau * 80 * t), t => .6 * n[1]() + .15 * Math.sin(tau * 80 * t)), buffer = song(audio), before = rms(audio[0]), result = {}
    for (const changes of [{bass: 8}, {treble: 8}, {eq: [6, 4, 2, 0, 0, 0, 2, 4, 6, 6]}, {lowcut: 120}, {highcut: 6000}, {width: 200}, {width: 0}, {drive: 30}, {drive: 100}, {compress: 50},
      {compress: 100}, {chorus: 100}, {flanger: 100}, {phaser: 100}, {tremolo: 100}, {orbit: 100}, {echo: 50}, {balance: -100}, {echo: 60, echoPingpong: false}]) {
      const name = JSON.stringify(changes), {channels} = await Exporter.render({buffer, params: p(changes)})
      check(channels.every(c => c.every(Number.isFinite)), name + ' broke')
      const level = dB(Math.hypot(rms(channels[0], 0, 4 * RATE), rms(channels[1], 0, 4 * RATE)) / before / Math.SQRT2)
      check(Math.abs(level) < 6, `${name} changes the level by ${level} dB`)
      check(Math.max(...channels.map(peakOf)) <= 10 ** (-1 / 20), name + ' peak')
      result[name] = +level.toFixed(1)
    }
    return result
  },

  async 'centre channel'() {
    // Voice in the middle, one instrument at each side, bass in the middle
    const middle = t => .2 * Math.sin(tau * 900 * t) + .2 * Math.sin(tau * 60 * t)
    const buffer = song(make(4, t => middle(t) + .2 * Math.sin(tau * 500 * t), t => middle(t) + .2 * Math.sin(tau * 1500 * t)))
    const level = async vocals => { const {channels: [x]} = await Exporter.render({buffer, params: p({vocals})}); return [900, 60, 500].map(f => +dB(tone(x, f, RATE, 2 * RATE) / .2).toFixed(1)) }
    const less = await level(-100), only = await level(100)
    check(less[0] < -30 && Math.abs(less[1]) < .5 && Math.abs(less[2]) < .5, 'removal ' + less)
    check(Math.abs(only[0]) < .5 && only[1] < -20 && only[2] < -30, 'isolation ' + only)
    // Timing is compensated
    const clicks = song(make(2, (t, i) => i === RATE ? .5 : 0, () => 0)), {channels: [x]} = await Exporter.render({buffer: clicks, params: p({vocals: -100})})
    near(x.indexOf(Math.max(...x)), RATE, 2, 'latency')
    return {voiceBassSideDb: {less, only}}
  },

  async 'spaces'() {
    const n = [noise(1, .8), noise(2, .8)], buffer = song(make(3, () => n[0](), () => n[1]())), before = rms(buffer.channels[0]) / 32768, result = {}
    const all = Spaces.groups.flatMap(g => g.items).filter(s => s.id !== 'studio'), picks = [0, .25, .5, .75, .99].map(x => all[Math.floor(x * all.length)].id)
    for (const space of picks) {
      const {channels} = await Exporter.render({buffer, params: p({space})})
      const level = dB(rms(channels[0], RATE, 2 * RATE) / before)
      check(channels[0].every(Number.isFinite) && level > -14 && level < 6, `${space}: ${level} dB`)
      result[space] = [+level.toFixed(1), +(channels[0].length / RATE - 3).toFixed(1) + ' s']
    }
    const studio = await Exporter.render({buffer, params: p({space: 'studio', spaceAmount: 70})}), bare = await Exporter.render({buffer, params: p({})})
    check(studio.channels[0].every((v, i) => v === bare.channels[0][i]), 'studio is a bypass')
    // Live changes must neither drop out nor pile up.
    await quietly()
    await loadDeck(make(20, sine(300, .3)), {autoplay: true})
    const [x] = await record(async () => {
      for (const space of picks.slice(0, 3)) { Engine.set({space}); await sleep(700) }
      for (let i = 0; i < 10; i++) { Engine.set({spaceSize: 60 + i * 10}); await sleep(20) }
      await sleep(600)
      Engine.set({space: 'studio'})
      await sleep(700)
    })
    Engine.pause()
    let low = 9
    for (let i = 4800; i + 4800 < x.length - 4800; i += 2400) low = Math.min(low, rms(x, i, i + 4800))
    check(low > .02, 'dropped out, ' + low)
    near(tone(x, 300, x.length - 9600, 9600), .3, .01, 'back to dry')
    return result
  },

  async 'loud exports stay below -1 dBFS'() {
    const n = noise(7, 1), buffer = song(make(6, t => Math.max(-1, Math.min(1, .8 * Math.sin(tau * 70 * t) + .7 * Math.sign(Math.sin(tau * 220 * t)) + n()))))
    const {channels} = await Exporter.render({buffer, params: p({bass: 12, drive: 40, speed: 1.1, pitch: 2})}), top = dB(Math.max(...channels.map(peakOf)))
    check(top <= -1 && top > -6, 'peak ' + top)
    const hot = await Exporter.render({buffer, params: p({})}), edge = dB(peakOf(hot.channels[0]))
    check(edge <= -1 && edge > -1.1, 'limiter at ' + edge)
    near(channels[0].length / RATE, 6 / 1.1, .002, 'length')
    // Steady level in, steady level out: no pumping
    const levels = []
    for (let i = RATE; i < 5 * RATE; i += 4800) levels.push(dB(rms(channels[0], i, i + 4800)))
    check(Math.max(...levels) - Math.min(...levels) < 1.5, 'pumping')
    const beep = song(make(1, sine(400, .4))), params = p({echo: 60, echoTime: 250})
    const echo = await Exporter.render({buffer: beep, params}), short = await Exporter.render({buffer: beep, params, tail: false})
    check(echo.channels[0].length > 1.5 * RATE, 'tail')
    near(short.channels[0].length, RATE, 1, 'no tail')
    return {peak: +top.toFixed(2), limited: +edge.toFixed(2)}
  },

  async 'encoding'() {
    const audio = {channels: make(5, sine(440, .4), sine(660, .4)), sampleRate: RATE}, result = {}
    let told = 0
    const file = await Exporter.encode(audio, {format: 'wav', onProgress: x => { told = x }})
    check(told === 1 && file.type === 'audio/wav' && file.size === 44 + 5 * RATE * 4, 'wav size')
    const back = await Engine.context.decodeAudioData(await file.arrayBuffer())
    let worst = 0
    for (const c of [0, 1]) back.getChannelData(c).forEach((v, i) => { worst = Math.max(worst, Math.abs(v - audio.channels[c][i])) })
    check(back.length === 5 * RATE && worst < 2.1 / 32768, 'wav error ' + worst * 32768)
    const start = performance.now(), mp3 = await Exporter.encode(audio, {format: 'mp3', kbps: 320})
    result.mp3TimesRealTime = Math.round(5000 / (performance.now() - start))
    const music = await Engine.context.decodeAudioData(await mp3.arrayBuffer())
    near(music.duration, 5, .08, 'mp3 length')
    near(pitch(music.getChannelData(0), RATE, RATE), 440, .1, 'mp3 left')
    near(pitch(music.getChannelData(1), RATE, RATE), 660, .1, 'mp3 right')
    near(mp3.size, 5 * 40000, 8000, 'mp3 size')
    const probe = roomtoneWorker('lamejs.js', '() => postMessage(typeof lamejs)')
    result.workerImports = await new Promise(r => { probe.onmessage = e => r(e.data === 'object'); probe.onerror = e => { e.preventDefault(); r(false) } })
    return result
  },

  async 'cost'() {
    const n = [noise(1), noise(2)], buffer = song(make(40, t => n[0]() + .2 * Math.sin(tau * 220 * t), () => n[1]())), result = {}
    const space = Spaces.groups.flatMap(g => g.items).find(s => s.id !== 'studio').id
    await Exporter.render({buffer, params: p({space})})          // warm the impulse response cache
    for (const [name, params] of Object.entries({
      neutral: {}, speed: {speed: .8}, 'speed and pitch': {speed: .9, pitch: -3}, 'octave up': {pitch: 12}, vinyl: {speed: .85, vinyl: true},
      space: {space}, 'slowed and reverb': {speed: .85, vinyl: true, space, bass: 4}, vocals: {vocals: -100},
      everything: {speed: .9, pitch: -2, space, bass: 4, eq: [1, 2, 3, 2, 1, 0, 1, 2, 3, 2], vocals: -50, drive: 20, compress: 30, chorus: 30, orbit: 50, echo: 30, width: 130}
    })) {
      const start = performance.now(), out = await Exporter.render({buffer, params: p(params), tail: false})
      result[name] = Math.round(out.channels[0].length / RATE * 1000 / (performance.now() - start))
    }
    check(result['speed and pitch'] > 6, 'too slow for a phone: ' + JSON.stringify(result))
    return {timesRealTime: result}
  }
}
