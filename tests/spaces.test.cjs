// node tests/spaces.test.cjs [--table] [space id ...]
// Renders every space and measures what comes out, without looking at how it was made.
const Spaces = require('../app/js/spaces.js')

const RATE = 48000
const PINK = [30, 18000]
const args = process.argv.slice(2), table = args.includes('--table'), only = args.filter(a => !a.startsWith('-'))
const failures = []
const db = x => 10 * Math.log10(Math.max(x, 1e-30))
const check = (space, ok, message) => { if (!ok) failures.push(`${space.id}: ${message}`) }

// ---------------------------------------------------------------- measuring

function fft(re, im) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]] }
  }
  for (let half = 1; half < n; half *= 2) {
    const cos = Float64Array.from({length: half}, (_, k) => Math.cos(Math.PI * k / half))
    const sin = Float64Array.from({length: half}, (_, k) => -Math.sin(Math.PI * k / half))
    for (let start = 0; start < n; start += 2 * half) for (let k = 0; k < half; k++) {
      const i = start + k, j = i + half
      const tr = re[j] * cos[k] - im[j] * sin[k], ti = re[j] * sin[k] + im[j] * cos[k]
      re[j] = re[i] - tr; im[j] = im[i] - ti
      re[i] += tr; im[i] += ti
    }
  }
}

// Power out of both ears per unit of pink noise in, the two inputs half correlated, split by octave (63 Hz to 16 kHz),
// plain and with the K weighting used for loudness.
function pink(channels) {
  const size = 2 ** Math.ceil(Math.log2(Math.max(4096, channels[0].length)))
  const ears = [0, 1].map(ear => {
    const re = new Float64Array(size), im = new Float64Array(size)
    re.set(channels[ear]); im.set(channels[2 + ear])
    fft(re, im)
    return {re, im}
  })
  const result = {plain: 0, weighted: 0, unit: 0, unitWeighted: 0, octaves: new Float64Array(9), ears: [0, 0]}
  for (let k = 1; k < size / 2; k++) {
    const hz = k * RATE / size
    if (hz < PINK[0] || hz > PINK[1]) continue
    const m = size - k
    let power = 0
    ears.forEach(({re, im}, ear) => {
      const ar = (re[k] + re[m]) / 2, ai = (im[k] - im[m]) / 2, br = (im[k] + im[m]) / 2, bi = (re[m] - re[k]) / 2
      const p = (ar * ar + ai * ai + br * br + bi * bi + ar * br + ai * bi) / k
      power += p
      result.ears[ear] += p
    })
    const weight = (hz * hz / (hz * hz + 38 * 38)) ** 2 * (1 + 1.5 / (1 + (1600 / hz) ** 4))
    result.plain += power; result.weighted += power * weight
    result.unit += 2 / k; result.unitWeighted += 2 * weight / k
    const octave = Math.round(Math.log2(hz / 62.5))
    if (octave >= 0 && octave < 9) result.octaves[octave] += power
  }
  return result
}

function bandpass(signal, hz, q) {
  const w = 2 * Math.PI * hz / RATE, a = Math.sin(w) / (2 * q), norm = 1 + a, c = -2 * Math.cos(w) / norm, d = (1 - a) / norm
  let out = signal
  for (let pass = 0; pass < 2; pass++) {
    const x = out
    out = new Float64Array(x.length)
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0
    for (let i = 0; i < x.length; i++) {
      const y = a / norm * (x[i] - x2) - c * y1 - d * y2
      x2 = x1; x1 = x[i]; y2 = y1; y1 = y
      out[i] = y
    }
  }
  return out
}

// Schroeder integration of all four paths, fitted over 20 dB once the early reflections have passed.
function decayTime(channels, hz, guess) {
  const filtered = channels.map(c => bandpass(c, hz, 1.2)), from = Math.round(Math.max(.03, guess * .12) * RATE)
  const length = filtered[0].length, left = new Float64Array(length)
  let sum = 0
  for (let i = length - 1; i >= from; i--) {
    for (const c of filtered) sum += c[i] * c[i]
    left[i] = sum
  }
  const at = level => { let i = from; while (i < length && db(left[i] / sum) > level) i++; return i }
  const a = at(-2), b = at(-22)
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0
  for (let i = a; i < b; i += 16) {
    const x = i / RATE, y = db(left[i] / sum)
    n++; sx += x; sy += y; sxx += x * x; sxy += x * y
  }
  return -60 / ((n * sxy - sx * sy) / (n * sxx - sx * sx))
}

const energy = (c, from = 0, to = c.length) => { let e = 0; for (let i = from; i < to; i++) e += c[i] * c[i]; return e }
function correlation(a, b, from, to, lag = 0) {
  let ab = 0, aa = 0, bb = 0
  for (let i = from; i < to - lag; i++) { ab += a[i] * b[i + lag]; aa += a[i] * a[i]; bb += b[i + lag] * b[i + lag] }
  return ab / Math.sqrt(aa * bb || 1)
}
// Energy-weighted mean arrival time of the mids, the usual single number for how reverberant something sounds.
function centreTime(channels) {
  let sum = 0, total = 0
  for (const c of channels.map(c => bandpass(c, 800, .5))) for (let i = 0; i < c.length; i++) { const e = c[i] * c[i]; sum += e * i; total += e }
  return sum / total / RATE * 1000
}
const brightness = ({octaves}) => db((octaves[5] + octaves[6] + octaves[7]) / (octaves[0] + octaves[1] + octaves[2]))

// ---------------------------------------------------------------- the catalogue

const spaces = Spaces.groups.flatMap(g => g.items).filter(s => !only.length || only.includes(s.id))
if (!only.length) {
  const old = ['Studio', 'Nightclub', 'Club bathroom', 'House party', 'Outside the club', 'Upstairs bedroom', 'Warehouse rave',
    'VIP booth', 'Smoking area', 'Festival stage', 'Small room', 'Medium room', 'Big room', 'Small echo', 'Medium echo', 'Big echo',
    'Car stereo', 'Next door', 'Empty pool', 'Train tunnel', 'Parking garage', 'Cathedral', 'Concert hall', 'Stairwell', 'Rooftop',
    'Underwater', 'Dreamscape', 'Pocket radio', 'Walk-in closet', 'Furnished den', 'Kitchen tiles', 'Shower stall', 'Bare apartment',
    'Wooden loft', 'Basement gym', 'Behind the door', 'Across the yard', 'Vocal booth', 'Drum room', 'Jazz cellar', 'Listening bar',
    'Black box stage', 'Recital room', 'Opera balcony', 'Chamber hall', 'Stone chapel', 'School corridor', 'Library stacks',
    'Lecture theatre', 'Museum atrium', 'Station concourse', 'Indoor court', 'Ice rink', 'Aircraft hangar', 'Empty cistern',
    'Garden patio', 'Brick courtyard', 'Back alley', 'Under a bridge', 'Amphitheatre', 'Stadium seats', 'Forest clearing',
    'Across the lake', 'Canyon rim']
  for (const name of old) if (!spaces.some(s => s.name === name)) failures.push(`missing: ${name}`)
  if (new Set(spaces.map(s => s.id)).size !== spaces.length) failures.push('duplicate ids')
  if (Spaces.byId('studio')?.name !== 'Studio' || Spaces.render(Spaces.byId('studio')) !== null) failures.push('studio is not a bypass')
}

if (table) console.log('space'.padEnd(20), 'ms'.padStart(5), 'secs'.padStart(5), 'loud'.padStart(5), 'flat'.padStart(5), 'L-R'.padStart(5),
  'bright'.padStart(6), 'iacc'.padStart(5), 'ring'.padStart(5), ' centre near/far small/large', ' decay at 125 500 2k 4k, measured/stated')

const timings = []
for (const space of spaces) {
  check(space, /^(room|open|beyond|device)$/.test(space.kind), 'kind')
  check(space, /^[A-Z].*\.$/.test(space.note) && space.note.length < 80, 'note')
  check(space, space.hue >= 0 && space.hue <= 360, 'hue')
  for (const size of [50, 100, 200]) for (const distance of [50, 100, 200]) {
    const at = Spaces.layout(space, {size, distance})
    for (const point of [at.source, at.listener]) check(space, point.every((x, i) => x >= 0 && x <= at.dims[i]), `outside its walls at ${size}/${distance}`)
  }
  if (space.bypass) continue

  const began = performance.now(), result = Spaces.render(space, Spaces.defaults, RATE), took = performance.now() - began
  timings.push(took)
  const {channels, seconds} = result, length = channels[0].length
  check(space, channels.length === 4 && channels.every(c => c instanceof Float32Array && c.length === length), 'shape')
  check(space, new Set(channels.map(c => c.buffer)).size === 4, 'channels share memory')
  check(space, channels.every(c => c.every(Number.isFinite)), 'not finite')
  check(space, seconds <= 9 && Math.abs(seconds - length / RATE) < 1e-9, 'length')

  const peak = Math.max(...channels.map(c => c.reduce((m, x) => Math.max(m, Math.abs(x)), 0)))
  const onset = Math.min(...channels.map(c => c.findIndex(x => Math.abs(x) > peak * .1)).filter(i => i >= 0))
  check(space, onset < (space.kind === 'beyond' ? .0025 : .0015) * RATE, `starts ${(onset / RATE * 1000).toFixed(1)} ms late`)
  check(space, channels.every(c => Math.abs(c[length - 1]) < peak * 1e-5 && Math.abs(c[length - 2] - c[length - 1]) < peak * 1e-4), 'click at the end')

  const level = pink(channels), loud = db(level.weighted / level.unitWeighted), flat = db(level.plain / level.unit)
  const floor = space.kind === 'beyond' ? -6 : -3
  check(space, loud > floor && loud < 1.5 && flat > -1.5 && flat < 2.3, `level ${flat.toFixed(1)} dB, weighted ${loud.toFixed(1)} dB`)
  const balance = db(level.ears[0] / level.ears[1])
  check(space, Math.abs(balance) < 3, `leans ${balance.toFixed(1)} dB`)

  let iacc = '', ring = '', decays = ''
  if (result.bands) {
    const high = channels.slice(0, 2).map(c => bandpass(bandpass(c, 2500, .5), 2500, .5))
    const from = Math.round(Math.min(length * .3, .12 * RATE + result.rt60 * .1 * RATE)), to = Math.min(length, from + 6000)
    if (space.kind !== 'beyond') {
      iacc = Math.abs(correlation(...high, from, to))
      check(space, iacc < .3, `tails alike in both ears (${iacc.toFixed(2)})`)
      // Metallic ringing shows up as a tail that repeats itself.
      ring = 0
      for (let lag = 60; lag < 1500; lag++) ring = Math.max(ring, Math.abs(correlation(high[0], high[0], from, to, lag)))
      if (result.rt60 > .25 && !space.echoes) check(space, ring < .35, `rings (${ring.toFixed(2)})`)
      const tolerance = result.rt60 < .25 ? .6 : space.echoes ? .3 : .25
      // Slow echoes outlast the top of the tail in the one place that is not meant to be real.
      decays = (space.vacuum ? [1, 3, 5] : [1, 3, 5, 6]).map(band => {
        const stated = result.bands[band], measured = decayTime(channels, 62.5 * 2 ** band, stated)
        check(space, Math.abs(measured / stated - 1) < tolerance, `${62.5 * 2 ** band} Hz decays in ${measured.toFixed(2)} s, should be ${stated.toFixed(2)}`)
        return `${measured.toFixed(2)}/${stated.toFixed(2)}`
      }).join(' ')
    }
  }
  if (space.kind === 'beyond') {
    const slope = brightness(level), top = db((level.octaves[5] + level.octaves[6] + level.octaves[7] + level.octaves[8]) / level.plain)
    check(space, slope < -18 && top < -18, `too bright: ${slope.toFixed(0)} dB, ${top.toFixed(0)} dB above 1.5 kHz`)
  }
  if (space.kind === 'open') {
    // Echoes with air between them, not a wash: many quiet gaps, and little left after a third of a second without one.
    const block = 480, levels = Array.from({length: Math.floor(length / block)}, (_, i) => channels.reduce((s, c) => s + energy(c, i * block, (i + 1) * block), 0))
    const total = levels.reduce((a, b) => a + b, 0), late = db(levels.slice(33).reduce((a, b) => a + b, 0) / total)
    const gaps = levels.filter(x => db(x / Math.max(...levels)) < -30).length / levels.length
    check(space, late < -15 || gaps > .4, `washes out: ${late.toFixed(0)} dB after 330 ms, ${(gaps * 100).toFixed(0)} % gaps`)
  }

  // Each control pushes its own quantity one way.
  const series = (key, values, measure) => values.map(v => v === Spaces.defaults[key] ? measure(channels, level) : measure(Spaces.render(space, {[key]: v}, RATE).channels))
  const rising = (values, slack) => values[1] > values[0] * (1 - slack) && values[2] > values[1] * (1 - slack) && values[2] > values[0] * 1.01
  // Further off means more of the place against the direct sound or, outdoors and behind walls, duller.
  const far = series('distance', [50, 100, 200], centreTime), large = series('size', [50, 100, 200], centreTime)
  const bright = series('tone', [-100, 0, 100], (c, known) => brightness(known || pink(c)))
  // Interference with the ground shifts the balance a little on the way.
  const dull = /open|beyond/.test(space.kind) && !rising(far, .05) ? series('distance', [50, 100, 200], (c, known) => 100 - brightness(known || pink(c))) : null
  check(space, dull ? dull[1] > dull[0] - 2.5 && dull[2] > dull[1] + .3 && dull[2] > dull[0] - .3 : rising(far, .08), `distance: ${(dull || far).map(x => x.toFixed(1))}`)
  check(space, rising(large, .05), `size: centre time ${large.map(x => x.toFixed(1))} ms`)
  check(space, bright[0] < bright[1] - 1 && bright[1] < bright[2] - 1, `tone: ${bright.map(x => x.toFixed(1))} dB`)

  if (table) console.log(space.id.padEnd(20), took.toFixed(0).padStart(5), seconds.toFixed(2).padStart(5), loud.toFixed(1).padStart(5), flat.toFixed(1).padStart(5),
    balance.toFixed(1).padStart(5), brightness(level).toFixed(0).padStart(6), (iacc === '' ? '-' : iacc.toFixed(2)).padStart(5), (ring === '' ? '-' : ring.toFixed(2)).padStart(5),
    `  ${far[0].toFixed(0)}/${far[2].toFixed(0)} ${large[0].toFixed(0)}/${large[2].toFixed(0)}`.padEnd(22), decays)
}

// Same input, same output, at any rate.
for (const id of ['jazz-cellar', 'next-door', 'back-alley']) {
  const space = Spaces.byId(id), a = Spaces.render(space, {size: 120}, 44100), b = Spaces.render(space, {size: 120}, 44100)
  check(space, a.channels.every((c, i) => c.every((x, n) => x === b.channels[i][n])), 'not repeatable')
  const c = Spaces.render(space, {size: 120}, 96000)
  check(space, Math.abs(c.seconds / a.seconds - 1) < .15, `lasts ${a.seconds.toFixed(2)} s at 44.1 kHz and ${c.seconds.toFixed(2)} s at 96 kHz`)
}

timings.sort((a, b) => a - b)
console.log(`${spaces.length} spaces, render time median ${timings[timings.length >> 1].toFixed(0)} ms, longest ${timings.at(-1).toFixed(0)} ms`)
if (failures.length) {
  console.log(`${failures.length} problems\n  ${failures.join('\n  ')}`)
  process.exitCode = 1
} else console.log('all good')
