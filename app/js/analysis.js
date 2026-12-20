// Waveform peaks, tempo and key. All work happens in one worker, which keeps a small mono copy of the last song so that
// the three questions share a single pass over the audio.
const Analysis = (() => {
  'use strict'

  function work() {
    const LONGEST = 300                      // seconds of audio used for tempo and key, from the middle of the song
    let song = null

    const actions = {
      begin({length, rate, perSecond}) {
        // Low-pass and decimate to about 12 kHz on the way in
        const factor = Math.max(1, Math.round(rate / 12000)), half = factor * 4, taps = new Float32Array(half * 2 + 1)
        let sum = 0
        for (let i = -half; i <= half; i++) {
          const x = i / factor * .9
          sum += taps[i + half] = (x ? Math.sin(Math.PI * x) / (Math.PI * x) : 1) * (.5 + .5 * Math.cos(Math.PI * i / (half + 1)))
        }
        for (let i = 0; i < taps.length; i++) taps[i] /= sum * 65536
        const bins = Math.ceil(length / rate * perSecond), used = Math.min(length, LONGEST * rate), from = Math.floor((length - used) / 2)
        song = {
          length, rate, perSecond, factor, taps, half, from, low: 0, at: 0, bins,
          min: new Int8Array(bins), max: new Int8Array(bins), bass: new Uint8Array(bins),
          open: {lo: 0, hi: 0, low: 0, all: 0, bin: 0},
          mono: new Float32Array(Math.floor(used / factor)), filled: 0,
          tail: new Float32Array(half * 2)   // end of the previous block, for the filter
        }
      },
      // Blocks arrive in order.
      feed({left, right}) {
        const s = song, n = left.length, {open, half, taps, factor, mono} = s, smooth = 1 - Math.exp(-2 * Math.PI * 180 / s.rate)
        const sum = new Float32Array(half * 2 + n), step = s.rate / s.perSecond
        sum.set(s.tail)
        let edge = Math.round((open.bin + 1) * step)
        for (let i = 0; i < n; i++) {
          const l = left[i], r = right[i], x = l + r
          sum[half * 2 + i] = x
          if (s.at + i >= edge) { closeBin(); edge = Math.round((open.bin + 1) * step) }
          if (l < open.lo) open.lo = l
          if (r < open.lo) open.lo = r
          if (l > open.hi) open.hi = l
          if (r > open.hi) open.hi = r
          s.low += (x - s.low) * smooth
          open.low += s.low * s.low
          open.all += x * x
        }
        // sum[i] is song sample origin + i
        const origin = s.at - half * 2, end = s.at + n - half
        for (; s.filled < mono.length; s.filled++) {
          const centre = s.from + s.filled * factor
          if (centre >= end) break
          let y = 0
          for (let k = 0, j = centre - half - origin; k < taps.length; k++, j++) if (j >= 0) y += sum[j] * taps[k]
          mono[s.filled] = y
        }
        s.tail = sum.slice(n)
        s.at += n
        if (s.at >= s.length) closeBin()
      },
      peaks: () => ({min: song.min, max: song.max, low: song.bass, perSecond: song.perSecond}),
      tempo: () => tempo(song.mono, song.rate / song.factor, song.from / song.rate),
      key: () => key(song.mono, song.rate / song.factor)
    }
    function closeBin() {
      const {open, min, max, bass, bins} = song, i = open.bin
      if (i < bins) {
        min[i] = open.lo >> 8
        max[i] = Math.min(127, Math.ceil(open.hi / 256))
        bass[i] = open.all ? Math.min(255, 255 * open.low / open.all) : 0
      }
      Object.assign(open, {lo: 0, hi: 0, low: 0, all: 0, bin: i + 1})
    }
    onmessage = ({data: {id, type, ...m}}) => {
      try { postMessage({id, result: actions[type](m)}) } catch (error) { postMessage({id, error: String(error)}) }
    }

    function transform(size) {
      const cos = new Float64Array(size / 2), sin = new Float64Array(size / 2), rev = new Uint32Array(size), bits = Math.log2(size)
      for (let i = 0; i < size / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / size); sin[i] = -Math.sin(2 * Math.PI * i / size) }
      for (let i = 0; i < size; i++) for (let b = 0; b < bits; b++) if (i >> b & 1) rev[i] |= 1 << bits - 1 - b
      return (re, im) => {
        for (let i = 0; i < size; i++) {
          const j = rev[i]
          if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t }
        }
        for (let half = 1; half < size; half *= 2) {
          const step = size / half / 2
          for (let j = 0; j < half; j++) {
            const c = cos[j * step], s = sin[j * step]
            for (let a = j; a < size; a += half * 2) {
              const b = a + half, x = re[b] * c - im[b] * s, y = re[b] * s + im[b] * c
              re[b] = re[a] - x; im[b] = im[a] - y
              re[a] += x; im[a] += y
            }
          }
        }
      }
    }
    const hann = size => Float32Array.from({length: size}, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / size))

    // ---- tempo

    function tempo(mono, rate, start) {
      const SIZE = 512, hop = Math.round(rate / 100), fps = rate / hop, count = Math.floor((mono.length - SIZE) / hop)
      const nothing = {bpm: 0, offset: 0, confidence: 0}
      if (count < fps * 4) return nothing
      const {all, low} = onsets(mono, SIZE, hop, count)
      const at = (x, t) => { const i = Math.floor(t), f = t - i; return i < 0 || i + 1 >= x.length ? 0 : x[i] + (x[i + 1] - x[i]) * f }

      // How well the rhythm repeats after each lag
      const longest = Math.min(count - 1, Math.ceil(fps * 4) + 2), repeat = new Float32Array(longest + 1)
      let power = 0
      for (const v of all) power += v * v
      if (power < 1e-6) return nothing
      for (let lag = 0; lag <= longest; lag++) {
        let sum = 0
        for (let i = lag; i < count; i++) sum += all[i] * all[i - lag]
        repeat[lag] = sum / power * count / (count - lag)
      }
      // Take the best value close by: beats are never exactly on a frame, and players drift.
      const near = lag => { let m = 0; for (let d = -.8; d <= .81; d += .4) m = Math.max(m, at(repeat, lag + d)); return m }
      const comb = lag => (near(lag) + near(2 * lag) * .8 + near(3 * lag) * .6 + near(4 * lag) * .6) / 3
      let best = -1, bpm = 0
      for (let b = 60; b <= 200; b *= 1.004) {
        const score = comb(fps * 60 / b) * Math.exp(-.5 * (Math.log2(b / 120) / .9) ** 2)
        if (score > best) { best = score; bpm = b }
      }

      // Sharpen with the spectrum of the onset curve, first in short windows, then over the whole song if it keeps time.
      const wave = (from, to, b) => {
        let total = 0
        for (let h = 1; h <= 2; h++) {
          const w = 2 * Math.PI * b * h / 60 / fps, c = Math.cos(w), s = Math.sin(w)
          let x = Math.cos(w * from), y = Math.sin(w * from), re = 0, im = 0
          for (let i = from; i < to; i++) { re += all[i] * x; im += all[i] * y; const t = x * c - y * s; y = x * s + y * c; x = t }
          total += re * re + im * im
        }
        return total
      }
      const climb = (score, centre, reach, steps) => {
        const values = []
        for (let i = -steps; i <= steps; i++) values.push(score(centre + reach * i / steps))
        const top = Math.max(...values), x = values.indexOf(top), a = values[x - 1] ?? 0, c = values[x + 1] ?? 0, bend = a - 2 * top + c
        return [centre + reach * (x - steps + (bend ? Math.max(-.5, Math.min(.5, (a - c) / 2 / bend)) : 0)) / steps, top]
      }
      // Onsets folded onto one beat. The bass decides between beat and off-beat.
      const strength = (from, period, to) => {
        let sum = 0
        for (let t = from; t < to; t += period) for (let d = -1; d <= 1; d++) sum += (at(all, t + d) + 1.5 * at(low, t + d)) * (d ? .5 : 1)
        return sum
      }
      const fold = (b, to) => {
        const period = fps * 60 / b
        let top = -Infinity, phase = 0
        for (let p = 0; p < period; p += .25) { const sum = strength(p, period, to); if (sum > top) { top = sum; phase = p } }
        return {top, phase}
      }
      const span = Math.min(count, Math.round(fps * 20)), windows = Math.floor(count / span)
      const local = b => { let sum = 0; for (let i = 0; i < windows; i++) sum += wave(i * span, (i + 1) * span, b); return sum }
      let [coarse, spread] = climb(local, bpm, bpm * .025, 16)
      // If the hits in between are as strong as the ones on the beat, they are beats too.
      if (coarse * 2 <= 200) {
        const {top, phase} = fold(coarse, Math.min(count, Math.round(fps * 20)))
        if (strength(phase + fps * 30 / coarse, fps * 60 / coarse, span) > .75 * top) [coarse, spread] = climb(local, coarse * 2, coarse * .02, 16)
      }
      let steady = windows === 1
      bpm = coarse
      if (windows > 1) {
        const [fine, whole] = climb(b => wave(0, windows * span, b), coarse, .8, Math.min(120, 16 * windows))
        // A steady song adds up in phase: up to `windows` times the power of the separate windows.
        if (whole > spread * windows * .35) { bpm = fine; steady = true }
      }
      if (steady && Math.abs(bpm - Math.round(bpm)) < .06) bpm = Math.round(bpm)

      const {phase} = fold(bpm, steady ? count : Math.min(count, Math.round(fps * 30)))
      // A frame reacts as soon as the hit enters its window, a little before its centre.
      const seconds = start + (phase * hop + SIZE * .68) / rate, beat = 60 / bpm
      let offset = seconds % beat
      if (beat - offset < .012) offset = 0
      return {bpm: Math.round(bpm * 100) / 100, offset, confidence: Math.max(0, Math.min(1, comb(fps * 60 / bpm) * 1.15))}
    }
    // Rise of the log spectrum from frame to frame, in full and below 160 Hz, with the slow trend removed
    function onsets(mono, SIZE, hop, count) {
      const fft = transform(SIZE), window = hann(SIZE), re = new Float32Array(SIZE), im = new Float32Array(SIZE), bins = SIZE / 2
      let before = new Float32Array(bins), now = new Float32Array(bins), older = new Float32Array(bins)
      const all = new Float32Array(count), low = new Float32Array(count)
      // Two frames fit in one complex transform.
      for (let f = 0; f < count; f += 2) {
        for (let i = 0; i < SIZE; i++) {
          re[i] = mono[f * hop + i] * window[i]
          im[i] = f + 1 < count ? mono[(f + 1) * hop + i] * window[i] : 0
        }
        fft(re, im)
        for (let part = 0; part < 2 && f + part < count; part++) {
          let a = 0, b = 0
          for (let k = 1; k < bins; k++) {
            const m = SIZE - k
            const x = part ? im[k] + im[m] : re[k] + re[m], y = part ? re[m] - re[k] : im[k] - im[m]
            now[k] = Math.log(1 + 30 * Math.sqrt(x * x + y * y))
            const rise = now[k] - Math.max(before[k], older[k] * .9)
            if (rise > 0) { a += rise; if (k <= 7) b += rise }
          }
          if (f + part > 1) { all[f + part] = a / bins; low[f + part] = b / 14 }
          const t = older; older = before; before = now; now = t
        }
      }
      return {all: flatten(all), low: flatten(low)}
    }
    function flatten(x) {
      const reach = 40, out = new Float32Array(x.length)
      let sum = 0
      for (let i = 0; i < x.length + reach; i++) {
        if (i < x.length) sum += x[i]
        if (i - 2 * reach - 1 >= 0) sum -= x[i - 2 * reach - 1]
        const c = i - reach
        if (c >= 0) out[c] = Math.max(0, x[c] - sum / (2 * reach + 1))
      }
      return out
    }

    // ---- key

    // Note weights measured over large collections of music (Albrecht and Shanahan, 2013)
    const MAJOR = [.238, .006, .111, .006, .137, .094, .016, .214, .009, .08, .008, .081]
    const MINOR = [.22, .006, .104, .123, .019, .103, .012, .214, .062, .022, .061, .052]
    const MAJORS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']
    const MINORS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B']

    function key(mono, rate) {
      const SIZE = 8192, fft = transform(SIZE), window = hann(SIZE), frames = []
      const re = new Float32Array(SIZE), im = new Float32Array(SIZE), size = new Float32Array(SIZE / 2)
      const first = Math.ceil(60 * SIZE / rate), last = Math.floor(2200 * SIZE / rate)
      let cos = 0, sin = 0
      // About 400 windows spread over the song are plenty.
      const hop = Math.max(2048, Math.floor((mono.length - SIZE) / 400))
      for (let at = 0; at + SIZE <= mono.length; at += hop) {
        for (let i = 0; i < SIZE; i++) { re[i] = mono[at + i] * window[i]; im[i] = 0 }
        fft(re, im)
        let top = 0
        for (let k = first - 2; k <= last + 2; k++) { size[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]); top = Math.max(top, size[k]) }
        if (top < .5) continue
        const notes = []
        for (let k = first; k <= last; k++) {
          const b = size[k]
          if (b < top * .02 || b < size[k - 1] || b <= size[k + 1] || b < size[k - 2] || b < size[k + 2]) continue
          const a = size[k - 1], c = size[k + 1], f = (k + (a - c) / 2 / (a - 2 * b + c)) * rate / SIZE
          const pitch = 69 + 12 * Math.log2(f / 440), w = Math.sqrt(b / top) / (1 + (f / 900) ** 2)
          notes.push(pitch, w)
          cos += w * Math.cos(2 * Math.PI * pitch)
          sin += w * Math.sin(2 * Math.PI * pitch)
        }
        frames.push(notes)
      }
      if (!frames.length) return {name: '', root: 0, mode: 'major', camelot: '', confidence: 0}
      const tuning = Math.atan2(sin, cos) / 2 / Math.PI, chroma = new Float64Array(12)
      for (const notes of frames) {
        const local = new Float64Array(12)
        let sum = 0
        for (let i = 0; i < notes.length; i += 2) {
          const pitch = notes[i] - tuning, near = Math.round(pitch), w = notes[i + 1] * Math.max(0, 1 - Math.abs(pitch - near) * 2)
          local[(near % 12 + 12) % 12] += w
          sum += w
        }
        if (sum) for (let i = 0; i < 12; i++) chroma[i] += local[i] / sum
      }
      const scores = []
      for (let root = 0; root < 12; root++) for (const mode of ['major', 'minor'])
        scores.push({root, mode, score: correlate(chroma, mode === 'major' ? MAJOR : MINOR, root)})
      scores.sort((a, b) => b.score - a.score)
      const {root, mode, score} = scores[0], minor = mode === 'minor'
      return {
        name: (minor ? MINORS : MAJORS)[root] + ' ' + mode, root, mode,
        camelot: (((minor ? root + 3 : root) * 7 + 7) % 12 + 1) + (minor ? 'A' : 'B'),
        confidence: Math.max(0, Math.min(1, score * .5 + (score - scores[1].score) * 4))
      }
    }
    function correlate(chroma, profile, root) {
      const mean = x => x.reduce((a, b) => a + b, 0) / 12, a = mean(chroma), b = mean(profile)
      let xy = 0, xx = 0, yy = 0
      for (let i = 0; i < 12; i++) {
        const x = chroma[(i + root) % 12] - a, y = profile[i] - b
        xy += x * y; xx += x * x; yy += y * y
      }
      return xy / Math.sqrt(xx * yy + 1e-12)
    }
  }

  // ---------------------------------------------------------------- main thread side

  let worker = null, nextId = 0, fed = null, fedRate = 0, queue = Promise.resolve()
  const waiting = new Map()
  function ask(type, message = {}, transfer = []) {
    if (!worker) {
      worker = new Worker(URL.createObjectURL(new Blob([`(${work})()`], {type: 'text/javascript'})))
      worker.onmessage = ({data: {id, result, error}}) => {
        const {resolve, reject} = waiting.get(id)
        waiting.delete(id)
        if (error) reject(Error(error)); else resolve(result)
      }
    }
    return new Promise((resolve, reject) => {
      waiting.set(++nextId, {resolve, reject})
      worker.postMessage({id: nextId, type, ...message}, transfer)
    })
  }
  async function feed(buffer, perSecond) {
    const {channels: [left, right], length, sampleRate} = buffer, STEP = 1 << 18
    fed = null
    await ask('begin', {length, rate: sampleRate, perSecond})
    for (let at = 0; at < length; at += STEP) {
      const l = left.slice(at, at + STEP), r = right.slice(at, at + STEP)
      await ask('feed', {left: l, right: r}, [l.buffer, r.buffer])
    }
    fed = new WeakRef(buffer)
    fedRate = perSecond
  }
  // Requests run one after another; a song is fed to the worker once.
  function request(type, buffer, perSecond = 0) {
    const job = queue.then(async () => {
      if (fed?.deref() !== buffer || perSecond && fedRate !== perSecond) await feed(buffer, perSecond || 100)
      return ask(type)
    })
    queue = job.catch(() => { fed = null })
    return job
  }

  return {
    peaks: (buffer, perSecond = 100) => request('peaks', buffer, perSecond),
    tempo: buffer => request('tempo', buffer),
    key: buffer => request('key', buffer)
  }
})()
