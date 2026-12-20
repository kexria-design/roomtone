// Roomtone audio engine. See docs/architecture.md for the interface.
// The first function is the AudioWorklet module: it is never called here, its source text is loaded through a Blob URL.
function roomtoneWorklet() {
  'use strict'
  const N = 4096, HALF = N / 2, HOP = N / 4, BLOCK = 128
  const JOIN = Math.round(sampleRate * .005)        // crossfade at cuts and loop seams
  const RING = 16384, RMASK = RING - 1

  // ---------------------------------------------------------------- shared maths

  const hann = new Float32Array(N)
  for (let i = 0; i < N; i++) hann[i] = .5 - .5 * Math.cos(2 * Math.PI * i / N)

  // In-place radix-4 FFT, N = 4^6. Swap the arguments for an (unscaled) inverse.
  const twc = new Float64Array(N), tws = new Float64Array(N), rev = new Uint16Array(N)
  for (let i = 0; i < N; i++) {
    twc[i] = Math.cos(2 * Math.PI * i / N)
    tws[i] = -Math.sin(2 * Math.PI * i / N)
    for (let d = 0, x = i; d < 6; d++, x >>= 2) rev[i] = rev[i] << 2 | x & 3
  }
  function fft(re, im) {
    for (let i = 0; i < N; i++) {
      const j = rev[i]
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t
        t = im[i]; im[i] = im[j]; im[j] = t
      }
    }
    for (let i = 0; i < N; i += 4) {
      const ar = re[i] + re[i + 2], ai = im[i] + im[i + 2], br = re[i] - re[i + 2], bi = im[i] - im[i + 2]
      const cr = re[i + 1] + re[i + 3], ci = im[i + 1] + im[i + 3], dr = re[i + 1] - re[i + 3], di = im[i + 1] - im[i + 3]
      re[i] = ar + cr; im[i] = ai + ci
      re[i + 1] = br + di; im[i + 1] = bi - dr
      re[i + 2] = ar - cr; im[i + 2] = ai - ci
      re[i + 3] = br - di; im[i + 3] = bi + dr
    }
    for (let q = 4; q < N; q *= 4) {
      const step = N / (q * 4)
      for (let j = 0; j < q; j++) {
        const a = j * step, c1 = twc[a], s1 = tws[a], c2 = twc[2 * a], s2 = tws[2 * a], c3 = twc[3 * a], s3 = tws[3 * a]
        for (let i = j; i < N; i += q * 4) {
          const i1 = i + q, i2 = i1 + q, i3 = i2 + q, x1 = re[i1], y1 = im[i1], x2 = re[i2], y2 = im[i2], x3 = re[i3], y3 = im[i3]
          const r1 = x1 * c1 - y1 * s1, m1 = x1 * s1 + y1 * c1
          const r2 = x2 * c2 - y2 * s2, m2 = x2 * s2 + y2 * c2
          const r3 = x3 * c3 - y3 * s3, m3 = x3 * s3 + y3 * c3
          const ar = re[i] + r2, ai = im[i] + m2, br = re[i] - r2, bi = im[i] - m2
          const cr = r1 + r3, ci = m1 + m3, dr = r1 - r3, di = m1 - m3
          re[i] = ar + cr; im[i] = ai + ci
          re[i1] = br + di; im[i1] = bi - dr
          re[i2] = ar - cr; im[i2] = ai - ci
          re[i3] = br - di; im[i3] = bi + dr
        }
      }
    }
  }

  // Windowed-sinc interpolation: 32 taps, 512 phases with linear interpolation between them.
  const TAPS = 32, PHASES = 512
  const kernel = new Float32Array((PHASES + 2) * TAPS)
  const bessel = x => { let s = 1, t = 1; for (let k = 1; k < 30; k++) { t *= (x / 2 / k) ** 2; s += t } return s }
  const sincAt = x => Math.abs(x) >= TAPS / 2 ? 0
    : (Math.abs(x) < 1e-9 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * bessel(8 * Math.sqrt(1 - (x / (TAPS / 2)) ** 2)) / bessel(8)
  for (let p = 0; p <= PHASES; p++) {
    let sum = 0
    for (let k = 0; k < TAPS; k++) sum += kernel[p * TAPS + k] = sincAt(k - TAPS / 2 + 1 - p / PHASES)
    for (let k = 0; k < TAPS; k++) kernel[p * TAPS + k] /= sum
  }
  // The same curve finely sampled, stretched to lower the cutoff when a rate above 1 would alias.
  const FINE = 256, fine = new Float32Array(TAPS / 2 * FINE + 2)
  for (let i = 0; i < fine.length; i++) fine[i] = sincAt(i / FINE)

  let sumL = 0, sumR = 0
  function interpolate(L, R, mask, pos, cutoff) {
    const base = Math.floor(pos), frac = pos - base
    let l = 0, r = 0
    if (cutoff >= 1) {
      const p = frac * PHASES, row = p | 0, t = p - row
      let a = row * TAPS, b = a + TAPS, i = base - TAPS / 2 + 1
      for (let k = 0; k < TAPS; k++, a++, b++, i++) {
        const w = kernel[a] + t * (kernel[b] - kernel[a]), j = i & mask
        l += L[j] * w
        r += R[j] * w
      }
    } else {
      const half = Math.ceil(TAPS / 2 / cutoff), scale = cutoff * FINE, end = fine.length - 1
      for (let k = 1 - half; k <= half; k++) {
        const x = Math.abs(k - frac) * scale, i = x | 0
        if (i >= end) continue
        const w = fine[i] + (x - i) * (fine[i + 1] - fine[i]), j = base + k & mask
        l += L[j] * w
        r += R[j] * w
      }
      l *= cutoff
      r *= cutoff
    }
    sumL = l
    sumR = r
  }

  // ---------------------------------------------------------------- what is being played

  // A song seen through its edit list and loop. Positions are integer samples. With a loop they are "unwrapped": they
  // keep growing past the loop end, so readers (the stretcher looks ahead and behind) see one continuous stream.
  class Timeline {
    constructor(song, clips, loop) {
      this.song = song
      this.clips = clips
      this.end = Infinity
      this.total = clips.length ? clips[clips.length - 1].at + clips[clips.length - 1].length : 0
      this.loop = loop && loop.end - loop.start >= 64 ? loop : null
    }
    map(u) {
      const l = this.loop
      return l && u >= l.end ? l.start + (u - l.end) % (l.end - l.start) : u
    }
    read(u, n, L, R) {
      L.fill(0, 0, n)
      R.fill(0, 0, n)
      const loop = this.loop
      if (!loop) return this.mix(u, n, L, R, 0, 1, 0)
      const length = loop.end - loop.start, seam = Math.min(JOIN, length >> 2)
      for (let o = 0; o < n;) {
        const t = this.map(u + o)
        let run = Math.min(n - o, loop.end - t)
        if (t < loop.end - seam) {
          run = Math.min(run, loop.end - seam - t)
          this.mix(t, run, L, R, o, 1, 0)
        } else {
          // Blend in the lead-in of the loop start, so its first beat keeps a full attack.
          const w = (t - loop.end + seam) / seam
          this.mix(t, run, L, R, o, 1 - w, -1 / seam)
          this.mix(t - length, run, L, R, o, w, 1 / seam)
        }
        o += run
      }
    }
    mix(t, n, L, R, o, w, dw) {
      const clips = this.clips
      let lo = 0, hi = clips.length - 1
      while (lo < hi) {
        const mid = lo + hi + 1 >> 1
        if (clips[mid].at <= t) lo = mid; else hi = mid - 1
      }
      for (let c = lo; c < clips.length && clips[c].at < t + n; c++) {
        const clip = clips[c], next = clips[c + 1]
        const from = Math.max(t, clip.at), to = Math.min(t + n, clip.at + clip.length)
        if (to <= from) continue
        const seamAt = clip.at + clip.length - clip.seam
        this.add(clip, from - clip.at, Math.min(to, seamAt) - from, L, R, o + from - t, w + dw * (from - t), dw)
        if (to > seamAt) {
          const a = Math.max(from, seamAt)
          for (let k = a; k < to; k++) {
            const x = (k - seamAt) / clip.seam, g = w + dw * (k - t)
            this.add(clip, k - clip.at, 1, L, R, o + k - t, g * (1 - x), 0)
            if (next) this.add(next, k - next.at, 1, L, R, o + k - t, g * x, 0)
          }
        }
      }
    }
    add(clip, i, n, L, R, o, w, dw) {
      if (n <= 0) return
      const {left, right, length, scale} = this.song, gain = clip.gain * scale
      const plain = i >= clip.fadeIn && i + n <= clip.length - clip.fadeOut
      const s = clip.reverse ? clip.end - 1 - i : clip.start + i, d = clip.reverse ? -1 : 1
      if (plain && !dw && s >= 0 && s < length && s + d * (n - 1) >= 0 && s + d * (n - 1) < length) {
        const g = gain * w
        for (let k = 0, j = s; k < n; k++, j += d) {
          L[o + k] += left[j] * g
          R[o + k] += right[j] * g
        }
        return
      }
      for (let k = 0, j = s; k < n; k++, j += d) {
        if (j < 0 || j >= length) continue
        const x = i + k
        let g = gain * (w + dw * k)
        if (clip.fadeIn && x < clip.fadeIn) g *= curve(x / clip.fadeIn)
        if (x > clip.length - clip.fadeOut) g *= curve((clip.length - x) / clip.fadeOut)
        L[o + k] += left[j] * g
        R[o + k] += right[j] * g
      }
    }
  }
  const curve = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x)

  // The last moments of a live input, for pitch shifting a media element.
  class Live {
    constructor() {
      this.left = new Float32Array(RING * 2)
      this.right = new Float32Array(RING * 2)
      this.end = 0
      this.loop = null
      this.total = Infinity
    }
    write(l, r, n) {
      const mask = RING * 2 - 1
      for (let i = 0; i < n; i++) {
        this.left[this.end + i & mask] = l[i]
        this.right[this.end + i & mask] = r[i]
      }
      this.end += n
    }
    map(u) { return u }
    read(u, n, L, R) {
      const mask = RING * 2 - 1
      for (let i = 0; i < n; i++) {
        const j = u + i, ok = j >= 0 && j < this.end && j > this.end - RING * 2
        L[i] = ok ? this.left[j & mask] : 0
        R[i] = ok ? this.right[j & mask] : 0
      }
    }
  }

  // ---------------------------------------------------------------- playback voice

  const tempL = new Float32Array(N), tempR = new Float32Array(N)
  const workR = new Float32Array(N), workI = new Float32Array(N)
  const energy = new Float32Array(HALF + 3), envelope = new Float32Array(N / 64)

  const LEAD = HOP * 1.5, PASS = 3

  // Plays a source from a position at any speed and pitch. Two ways of running:
  //  direct    speed and pitch move together (or not at all): straight copy or sinc resampling.
  //  stretched phase-locked vocoder making a time-stretched stream, which is then resampled to set the pitch.
  // Vocoder frames are computed in four steps spread over several render quanta to keep the load flat.
  class Voice {
    constructor() {
      const f = n => new Float32Array(n)
      this.xr = f(N); this.xi = f(N)      // spectrum at the head. Left + i*right packed in one complex FFT
      this.pr = f(N); this.pi = f(N)      // spectrum exactly one hop before the head
      this.yr = f(N); this.yi = f(N)      // last output spectrum
      this.outL = f(RING); this.outR = f(RING)
      this.heads = new Float64Array(16)   // source position at the centre of each recent frame
      this.source = null
    }
    start(source, position, dir, stretched, alpha, step) {
      this.source = source
      this.dir = dir
      this.stretched = stretched
      this.alpha = alpha                  // source samples per stretched sample
      this.step = step                    // stretched (or source) samples per output sample
      this.pos = stretched ? 0 : Math.round(position)
      this.cutBins = HALF
      this.frame = -1
      this.stage = 0
      this.ready = !stretched
      this.ideal = position - dir * HOP
      this.head = NaN
      this.hit = NaN                      // a drum hit coming up
      this.lastHit = -Infinity
      this.lock = 0
      this.outL.fill(0)
      this.outR.fill(0)
    }
    get position() {
      if (!this.stretched) return this.pos
      const m = Math.floor(this.pos / HOP), t = this.pos / HOP - m
      const a = this.heads[m + 16 & 15], b = this.heads[m + 17 & 15]
      return a + (b - a) * t
    }
    // Stretched samples finished so far. Frame centres lie HOP apart, the next one still touches from centre - HOP.
    get filled() { return (this.frame - 2) * HOP }
    load(at, re, im) {
      this.source.read(this.dir > 0 ? at - HALF : at - HALF + 1, N, tempL, tempR)
      if (this.dir < 0) { tempL.reverse(); tempR.reverse() }
      for (let i = 0; i < N; i++) {
        re[i] = tempL[i] * hann[i]
        im[i] = tempR[i] * hann[i]
      }
    }
    prepare() {
      if (this.stage === 1 && this.head + HALF > this.source.end) return
      switch (this.stage) {
        case 0: this.advance(); break
        case 1:
          this.load(this.head, this.xr, this.xi)
          this.findAttack()
          fft(this.xr, this.xi)
          break
        case 2: this.rotate(); break
        case 3: this.overlap(); break
      }
      this.stage = this.stage + 1 & 3
    }
    // Choose the next head position and get the spectrum one hop behind it.
    advance() {
      const previous = this.head, dir = this.dir
      let hop = this.frame < 0 ? HOP : this.alpha * HOP
      this.ideal += dir * (this.frame < 0 ? 0 : hop)
      if (this.frame === 0) this.ideal = previous + dir * HOP
      let head = Math.round(this.ideal)
      if (this.frame > 0) {
        if (this.lock > 0) {
          head = previous + dir * HOP
          this.lock--
        } else {
          // Away from drum hits, catch up with the ideal position.
          head = Math.round(previous + dir * hop + (this.ideal - dir * hop - previous) * .5)
          if (!isNaN(this.hit)) {
            // Wait in front of the hit until it is due, then pass over it at its original rate. Starting `lead` samples
            // ahead makes it sound exactly on time.
            const lead = Math.round((this.hit - this.ideal) * dir / this.alpha), brink = this.hit - dir * LEAD
            if ((head - brink) * dir > 0) head = brink
            if (lead <= LEAD + HOP / 2) {
              // Sped up, the hit may be due before a window can be centred in front of it.
              const fast = this.alpha > 1, early = Math.max(fast ? -700 : HOP, lead)
              head = this.hit - dir * early
              this.lock = fast ? Math.max(0, Math.round((early + 700) / HOP)) : PASS
              this.hit = NaN
            }
          }
        }
      }
      this.head = head
      this.heads[this.frame + 16 & 15] = head
      this.resetNow = this.frame < 0
      if (head === previous + dir * HOP) {
        let t = this.pr; this.pr = this.xr; this.xr = t
        t = this.pi; this.pi = this.xi; this.xi = t
      } else if (!this.resetNow) {
        this.load(head - dir * HOP, this.pr, this.pi)
        fft(this.pr, this.pi)
      }
    }
    // Look for a sudden onset coming up in the window. Passing it at the original rate keeps it crisp and single.
    findAttack() {
      if (this.lock > 0 || !isNaN(this.hit) || Math.abs(this.alpha - 1) < .02 || Math.abs(this.ideal - this.head) > 1.5 * HOP) return
      const size = 64, blocks = N / size
      let total = 0
      for (let b = 0; b < blocks; b++) {
        let e = 0
        for (let i = b * size + 1, end = i + size - 1; i < end; i++) {
          const l = tempL[i] - tempL[i - 1], r = tempR[i] - tempR[i - 1]
          e += l * l + r * r
        }
        envelope[b] = e
        total += e
      }
      const floor = total / blocks + 1e-7
      let best = 8, at = -1
      for (let b = blocks / 2 - (this.alpha > 1 ? 2 : 0); b < blocks; b++) {
        if (envelope[b] < floor) continue
        const before = (envelope[b - 2] + envelope[b - 3] + envelope[b - 4] + envelope[b - 5] + envelope[b - 6] + envelope[b - 7]) / 6
        const rise = envelope[b] / (before + 1e-9)
        if (rise > best) { best = rise; at = b }
      }
      if (at < 0) return
      const hit = this.head + this.dir * ((at + .5) * size - HALF)
      if (Math.abs(hit - this.lastHit) < HOP) return
      this.lastHit = hit
      this.hit = hit
    }
    // Give each spectral peak the phase that continues the previous output, and carry its whole neighbourhood along.
    // Multiplying the packed spectrum rotates both channels alike, which keeps the stereo image.
    rotate() {
      const {xr, xi, pr, pi, yr, yi} = this
      const top = Math.min(HALF, Math.floor(this.cutBins))
      if (this.resetNow) {
        yr.set(xr)
        yi.set(xi)
      } else {
        for (let k = 0; k <= top; k++) {
          const m = N - k & N - 1
          energy[k] = xr[k] * xr[k] + xi[k] * xi[k] + xr[m] * xr[m] + xi[m] * xi[m]
        }
        energy[top + 1] = energy[top + 2] = 0
        let from = 0, peak = nextPeak(0, top)
        while (from <= top) {
          const next = nextPeak(peak + 1, top)
          let to = top
          if (next <= top) {
            to = peak
            for (let k = peak + 1, low = energy[peak]; k < next; k++) if (energy[k] < low) { low = energy[k]; to = k }
          }
          let c = 0, s = 0
          for (let k = Math.max(0, peak - 1), end = Math.min(top, peak + 1); k <= end; k++) {
            const m = N - k & N - 1
            c += yr[k] * pr[k] + yi[k] * pi[k] + yr[m] * pr[m] + yi[m] * pi[m]
            s += yi[k] * pr[k] - yr[k] * pi[k] - yi[m] * pr[m] + yr[m] * pi[m]
          }
          const size = Math.sqrt(c * c + s * s), m = N - peak & N - 1
          const before = peak > top ? 0 : pr[peak] * pr[peak] + pi[peak] * pi[peak] + pr[m] * pr[m] + pi[m] * pi[m]
          // Bins that just burst into life belong to an attack: keep their own phases so it stays sharp.
          if (size < 1e-12 || energy[peak] > before * 3) { c = 1; s = 0 } else { c /= size; s /= size }
          for (let k = from; k <= to; k++) {
            const m = N - k & N - 1, a = xr[k], b = xi[k]
            yr[k] = a * c - b * s
            yi[k] = a * s + b * c
            if (m !== k) {
              const d = xr[m], e = xi[m]
              yr[m] = d * c + e * s
              yi[m] = e * c - d * s
            }
          }
          from = to + 1
          peak = next
        }
      }
      for (let k = top + 1; k < N - top; k++) yr[k] = yi[k] = 0
    }
    overlap() {
      const {outL, outR} = this, scale = 1 / (N * 1.5), start = this.frame * HOP - HALF + RING * 4
      workR.set(this.yr)
      workI.set(this.yi)
      fft(workI, workR)
      for (let i = 0; i < N; i++) {
        const j = start + i & RMASK, w = hann[i] * scale
        if (i < N - HOP) {
          outL[j] += workR[i] * w
          outR[j] += workI[i] * w
        } else {
          outL[j] = workR[i] * w
          outR[j] = workI[i] * w
        }
      }
      this.frame++
      if (this.frame >= 3) this.ready = true
    }
    // Renders n samples while the rate glides linearly from `step` to `target`.
    render(L, R, n, target) {
      const slope = (target - this.step) / n
      let step = this.step, pos = this.pos, bufL, bufR, mask, shift = 0, cutoff = 1
      const span = (step + target) / 2 * n, high = Math.max(step, target)
      if (this.stretched) {
        this.cutBins = HALF / Math.max(1, high)
        const need = pos + span + TAPS
        while (this.filled < need) this.prepare()
        if (this.filled < need + HOP) this.prepare()
        bufL = this.outL; bufR = this.outR; mask = RMASK
      } else {
        if (step === 1 && target === 1) {
          // Coming off a varispeed move the position may be fractional: glide onto the sample grid, then copy.
          const whole = Math.round(pos)
          if (whole === pos) {
            this.source.read(this.dir > 0 ? pos : pos - n + 1, n, tempL, tempR)
            if (this.dir < 0) for (let i = 0; i < n; i++) { L[i] = tempL[n - 1 - i]; R[i] = tempR[n - 1 - i] }
            else for (let i = 0; i < n; i++) { L[i] = tempL[i]; R[i] = tempR[i] }
            this.pos += this.dir * n
            return
          }
          step = 1 + this.dir * (whole - pos) / n
        }
        if (high > 1) cutoff = 1 / high
        const pad = Math.ceil(TAPS / 2 / cutoff) + 1, from = Math.floor(pos), count = Math.min(N, Math.ceil(span) + 2 * pad + 3)
        this.source.read(this.dir > 0 ? from - pad : from + pad - count + 1, count, tempL, tempR)
        if (this.dir < 0) { tempL.subarray(0, count).reverse(); tempR.subarray(0, count).reverse() }
        bufL = tempL; bufR = tempR; mask = N - 1
        shift = from
        pos = this.dir > 0 ? pos - from + pad : pad - (pos - from)
      }
      const origin = pos
      for (let i = 0; i < n; i++) {
        interpolate(bufL, bufR, mask, pos, cutoff)
        L[i] = sumL
        R[i] = sumR
        step += slope
        pos += step
      }
      if (this.stretched) this.pos = pos
      else {
        this.pos += this.dir * (pos - origin)
        if (target === 1 && slope === 0 && Math.abs(this.pos - Math.round(this.pos)) < 1e-6) this.pos = Math.round(this.pos)
      }
      this.step = target
    }
  }
  function nextPeak(k, top) {
    for (; k <= top; k++) {
      const e = energy[k]
      if (e >= energy[k + 1] && e > energy[k + 2] && (k < 1 || e > energy[k - 1]) && (k < 2 || e > energy[k - 2])) return k
    }
    return top + 1
  }

  // ---------------------------------------------------------------- deck

  const PREP = 8                                    // quanta needed to prime a stretched voice, two steps each
  const FADE = Math.round(sampleRate * .008 / BLOCK) * BLOCK
  const GATE = 1 / Math.round(sampleRate * .006), SLOW = 1 / Math.round(sampleRate * .03)
  const LAG = HALF + 5500                           // delay of the live pitch shifter, enough for an octave down

  // Output 0 is the song. It comes from memory (deck) or from a media element on input 0 (stream), each with a gate.
  class Deck extends AudioWorkletProcessor {
    constructor({processorOptions: o = {}} = {}) {
      super()
      this.base = null                              // timeline with the user's loop
      this.voice = new Voice()
      this.next = new Voice()
      this.fading = -1                              // samples into a crossfade from voice to next, -1: none
      this.countdown = -1                           // quanta until next may start, -1: next unused
      this.wanted = false                           // a jump was requested
      this.wantedPos = NaN                          // NaN: carry on from the current position
      this.dir = 1
      this.special = null                           // timeline while rolling
      this.slipping = false
      this.slip = 0
      this.brake = 1
      this.brakeTo = 1
      this.speed = this.ratio = this.ratioTo = 1
      this.settled = 0
      this.playing = false
      this.gate = 0
      this.gateStep = GATE
      this.handover = -1
      this.seq = 0
      this.tick = 0
      this.offline = !!o.offline
      this.aL = new Float32Array(BLOCK); this.aR = new Float32Array(BLOCK)
      this.bL = new Float32Array(BLOCK); this.bR = new Float32Array(BLOCK)

      this.live = new Live()
      this.shifter = new Voice()
      this.shifting = false
      this.shiftMix = 0
      this.shiftWait = 0
      this.pitch = this.pitchTo = 1
      this.streaming = false
      this.streamGate = 0
      this.streamStep = GATE

      this.port.onmessage = e => this.receive(e.data)
      if (o.messages) for (const m of o.messages) this.receive(m)
    }

    receive(m) {
      switch (m.type) {
        case 'song':
          this.song = m.song
          this.reset()
          this.base = new Timeline(m.song, m.clips, m.loop)
          this.jump(m.pos)
          this.seq = m.seq
          break
        case 'clear':
          this.playing = false
          this.clearing = true
          this.handover = -1
          break
        case 'timeline': {
          const old = this.base
          if (!old) break
          this.base = new Timeline(old.song, m.clips || old.clips, m.loop)
          const pos = this.slipping ? old.map(this.slip) : this.wantedPos
          this.release()
          // Without a fixed target the position is worked out when the crossfade starts.
          this.wanted = true
          this.wantedPos = isNaN(pos) ? NaN : this.enter(remap(old, this.base, pos))
          this.seq = m.seq
          break
        }
        case 'seek':
          if (!this.base) break
          this.release()
          this.jump(m.pos)
          this.seq = m.seq
          break
        case 'play':
          this.playing = m.on
          this.gateStep = GATE
          break
        case 'rates':
          this.speed = m.speed
          this.ratioTo = m.ratio
          this.pitchTo = m.pitch
          if (m.now) { this.ratio = m.ratio; this.pitch = m.pitch }
          break
        case 'stream':
          this.streaming = m.on
          this.streamStep = GATE
          break
        case 'probe': {
          const n = Math.min(Math.round(sampleRate * .5), this.live.end), data = new Float32Array(n), mask = RING * 2 - 1
          for (let i = 0, j = this.live.end - n; i < n; i++, j++) data[i] = (this.live.left[j & mask] + this.live.right[j & mask]) / 2
          this.port.postMessage({type: 'probe', id: m.id, data, frame: currentFrame}, [data.buffer])
          break
        }
        case 'handover':
          if (!this.base) break
          this.release()
          this.playing = false
          this.gate = 0
          this.wanted = false
          this.start(this.voice, this.base, this.enter(m.pos + (currentFrame - m.frame + PREP * BLOCK - (this.shifting ? LAG : 0)) * this.speed))
          this.handover = PREP
          this.seq = m.seq
          break
        case 'cancel': this.handover = -1; break
        case 'roll': this.roll(m.length); break
        case 'reverse': this.reverse(m.on); break
        case 'brake': this.brakeTo = m.on ? 0 : 1; break
      }
    }
    reset() {
      this.release()
      this.voice.source = this.next.source = null
      this.fading = this.countdown = this.handover = -1
      this.gate = 0
      this.playing = this.clearing = false
      this.brake = this.brakeTo = 1
    }
    release() {
      this.slipping = false
      this.special = null
      this.dir = 1
    }
    jump(pos) {
      this.wanted = true
      this.wantedPos = this.enter(pos)
    }
    // Where to go for a requested time: past the end of the loop means its start.
    enter(pos) {
      const {loop, total} = this.base
      pos = Math.max(0, Math.min(total, pos))
      return loop && pos >= loop.end ? loop.start : pos
    }
    roll(length) {
      if (!this.base || !this.voice.source) return
      if (length) {
        const end = this.special ? this.special.loop.end : Math.max(64, Math.round(this.voice.source.map(this.voice.position)))
        const start = Math.max(0, end - Math.max(256, Math.round(length)))
        if (!this.slipping) this.slip = this.voice.position
        this.slipping = true
        this.dir = 1
        this.special = new Timeline(this.song, this.base.clips, {start, end: Math.max(end, start + 256)})
        this.wanted = true
        this.wantedPos = end
      } else if (this.special) this.resume()
    }
    reverse(on) {
      if (!this.base || !this.voice.source) return
      if (on) {
        if (!this.slipping) this.slip = this.voice.position
        this.slipping = true
        this.special = null
        this.dir = -1
        this.wanted = true
        this.wantedPos = NaN
      } else if (this.dir < 0) this.resume()
    }
    resume() {
      this.special = null
      this.dir = 1
      this.wanted = true
      this.wantedPos = NaN                          // start() picks up the slipped position
    }

    get stretching() { return Math.abs(this.speed / this.ratioTo - 1) > 1e-6 }
    start(voice, timeline, pos) {
      voice.start(timeline, pos, this.dir, this.stretching, this.speed / this.ratioTo, this.ratio * this.brake)
    }
    rateOf(voice) { return (voice.stretched ? voice.alpha : 1) * voice.step * voice.dir }

    // Prepare the second voice at the requested spot, timed so that it takes over without a gap.
    begin() {
      const wait = this.stretching ? PREP : 0
      let pos = this.wantedPos
      if (isNaN(pos)) {
        if (this.slipping && !this.special && this.dir > 0) {
          pos = this.base.map(this.slip + this.speed * BLOCK * wait)
          this.slipping = false
        } else {
          const from = this.voice.source
          pos = from.map(this.voice.position + this.rateOf(this.voice) * BLOCK * wait)
          if (from.clips !== this.base.clips) pos = remap(from, this.base, pos)
        }
        if (!this.special && this.dir > 0) pos = this.enter(pos)
      }
      this.start(this.next, this.special || this.base, pos)
      this.countdown = wait
      this.wanted = false
      this.wantedPos = NaN
      this.settled = 0
    }

    process(inputs, outputs) {
      const L = outputs[0][0], R = outputs[0][1], n = L.length
      this.ratio = glide(this.ratio, this.ratioTo)
      this.pitch = glide(this.pitch, this.pitchTo)
      if (this.base) this.runDeck(L, R, n)
      this.runStream(inputs[0], L, R, n)
      if (++this.tick >= 16) {
        this.tick = 0
        this.report()
      }
      return true
    }
    report() {
      const v = this.voice
      if (this.base && v.source) {
        const {loop} = v.source, held = this.wanted && !isNaN(this.wantedPos) ? this.wantedPos : v.source.map(v.position)
        this.port.postMessage({type: 'position', pos: held, rate: this.gate > 0 && this.playing ? this.rateOf(v) : 0,
          wrapped: !!loop && v.position >= loop.end, frame: currentFrame + BLOCK, seq: this.seq, lag: 0})
      } else if (this.offline || this.streaming) this.port.postMessage({type: 'position', lag: this.shifting ? LAG : 0})
    }

    runDeck(L, R, n) {
      if (this.handover >= 0) {
        this.voice.prepare()
        this.voice.prepare()
        if (--this.handover < 0) {
          while (!this.voice.ready) this.voice.prepare()
          this.playing = true
          this.streaming = false
          this.gateStep = this.streamStep = SLOW
          this.port.postMessage({type: 'handed', seq: this.seq})
        } else return
      }
      if (this.gate === 0) {
        if (this.clearing) {
          this.base = this.song = null
          this.reset()
          return
        }
        // Silent: jump directly.
        if (!this.voice.source && !this.wanted) return
        if (this.wanted || this.voice.stretched !== this.stretching || this.fading >= 0 || this.countdown >= 0) {
          this.begin()
          this.swap()
        }
        if (!this.playing) return
        for (let i = 0; !this.voice.ready && (this.offline || i < 2); i++) this.voice.prepare()
        if (!this.voice.ready) return
        if (this.offline) this.gate = 1
      }

      if (this.brake !== this.brakeTo) {
        const d = n / sampleRate
        this.brake = this.brakeTo ? Math.min(1, this.brake + d / .35) : Math.max(0, this.brake - d / .9)
      }
      if (this.slipping) this.slip += this.speed * n

      // Leaving the stretcher waits a moment, so a slider passing through 1 does not flip back and forth.
      const mismatch = this.voice.stretched !== this.stretching
      this.settled = mismatch && this.voice.stretched ? this.settled + 1 : 0
      if (this.fading < 0) {
        if (this.wanted) this.begin()
        else if (this.countdown < 0 && mismatch && (!this.voice.stretched || this.settled > 90)) this.begin()
        if (this.countdown >= 0) {
          if (!this.next.ready) { this.next.prepare(); this.next.prepare() }
          if (--this.countdown < 0) {
            while (!this.next.ready) this.next.prepare()
            this.fading = 0
          }
        }
      }

      const step = this.ratio * this.brake
      if (!this.brake && !this.brakeTo) {
        this.voice.step = this.next.step = 0
        return this.fadeGate(L, R, n, true)
      }
      this.play(this.voice, this.aL, this.aR, n, step)
      if (this.fading >= 0) {
        this.play(this.next, this.bL, this.bR, n, step)
        const {aL, aR, bL, bR} = this
        for (let i = 0; i < n; i++) {
          const w = (this.fading + i) / FADE
          aL[i] += (bL[i] - aL[i]) * w
          aR[i] += (bR[i] - aR[i]) * w
        }
        this.fading += n
        if (this.fading >= FADE) this.swap()
      }
      this.fadeGate(L, R, n, false)

      if (this.playing && !this.slipping && !this.wanted && this.countdown < 0 && this.fading < 0 &&
        !this.voice.source.loop && this.voice.position >= this.base.total) {
        this.playing = false
        this.gate = 0
        this.port.postMessage({type: 'ended', seq: this.seq})
      }
    }
    play(voice, L, R, n, step) {
      if (voice.stretched) voice.alpha = this.speed / this.ratioTo
      voice.render(L, R, n, step)
    }
    swap() {
      const t = this.voice
      this.voice = this.next
      this.next = t
      t.source = null
      this.fading = this.countdown = -1
    }
    fadeGate(L, R, n, silent) {
      const to = this.playing ? 1 : 0, {aL, aR} = this
      let g = this.gate
      if (g === 1 && to === 1) {
        if (!silent) { L.set(aL); R.set(aR) }
        return
      }
      for (let i = 0; i < n; i++) {
        g = to ? Math.min(1, g + this.gateStep) : Math.max(0, g - this.gateStep)
        if (!silent) { L[i] = aL[i] * g; R[i] = aR[i] * g }
      }
      this.gate = g
    }

    runStream(input, L, R, n) {
      const to = this.streaming ? 1 : 0
      if (!to && !this.streamGate) { this.shifting = false; this.shiftMix = 0; return }
      if (!input || !input.length) {
        if (!to) this.streamGate = 0
        return
      }
      const inL = input[0], inR = input[1] || inL, {live, shifter, aL, aR} = this
      live.write(inL, inR, n)
      const want = Math.abs(this.pitchTo - 1) > 1e-6 || Math.abs(this.pitch - 1) > 1e-6
      if (want && !this.shifting) {
        this.shifting = true
        this.shiftWait = PREP
        shifter.start(live, live.end - LAG + PREP * BLOCK, 1, true, 1 / this.pitch, this.pitch)
      }
      if (this.shiftWait) {
        this.shiftWait--
        shifter.prepare()
        shifter.prepare()
      } else if (this.shifting) {
        const late = live.end - n - shifter.position - LAG
        shifter.alpha = (1 + Math.max(-.02, Math.min(.02, late / sampleRate))) / this.pitch
        shifter.render(aL, aR, n, this.pitch)
      }
      const mixTo = want && !this.shiftWait ? 1 : 0
      let g = this.streamGate, x = this.shiftMix
      for (let i = 0; i < n; i++) {
        g = to ? Math.min(1, g + this.streamStep) : Math.max(0, g - this.streamStep)
        if (x !== mixTo) x = mixTo ? Math.min(1, x + GATE) : Math.max(0, x - GATE)
        L[i] += (x ? inL[i] + (aL[i] - inL[i]) * x : inL[i]) * g
        R[i] += (x ? inR[i] + (aR[i] - inR[i]) * x : inR[i]) * g
      }
      this.streamGate = g
      this.shiftMix = x
      if (!want && !x) this.shifting = false
    }
  }
  // The moment heard at a position of one edit, found again in another edit of the same song.
  function remap(from, to, pos) {
    const clip = from.clips.find(c => pos < c.at + c.length)
    if (!clip) return to.total
    const i = pos - clip.at, src = clip.reverse ? clip.end - i : clip.start + i
    let best = NaN, after = NaN
    for (const c of to.clips) {
      if (src >= c.start && src <= c.end) {
        const t = c.at + (c.reverse ? c.end - src : src - c.start)
        if (!(Math.abs(t - pos) >= Math.abs(best - pos))) best = t
      } else if (c.start > src && isNaN(after)) after = c.at
    }
    return isNaN(best) ? isNaN(after) ? Math.min(pos, to.total) : after : best
  }
  const glide = (x, to) => Math.abs(to - x) < 1e-5 ? to : x + (to - x) * .25

  // ---------------------------------------------------------------- centre channel

  // Splits off whatever is identical in both channels (usually the lead vocal), frequency by frequency.
  // amount -1 removes it, 1 keeps only it. Below 120 Hz is left alone when removing, so bass and kick stay.
  class Centre extends AudioWorkletProcessor {
    static get parameterDescriptors() { return [{name: 'amount', defaultValue: 0, minValue: -1, maxValue: 1, automationRate: 'k-rate'}] }
    constructor() {
      super()
      const f = n => new Float32Array(n)
      this.inL = f(N); this.inR = f(N); this.outL = f(N * 2); this.outR = f(N * 2)
      this.re = f(N); this.im = f(N); this.mask = f(HALF + 1)
      this.low = f(HALF + 1)
      for (let k = 0; k <= HALF; k++) this.low[k] = curve((k * sampleRate / N - 110) / 90)
      this.at = 0
    }
    process(inputs, outputs, {amount}) {
      const input = inputs[0], L = outputs[0][0], R = outputs[0][1], n = L.length, at = this.at, mask = N * 2 - 1
      for (let i = 0; i < n; i++) {
        const j = at + i & N - 1, o = at + i & mask
        this.inL[j] = input[0] ? input[0][i] : 0
        this.inR[j] = input[1] ? input[1][i] : this.inL[j]
        L[i] = this.outL[o]
        R[i] = this.outR[o]
        this.outL[o] = this.outR[o] = 0
      }
      this.at += n
      const phase = this.at % HOP
      if (phase === 0) {
        for (let i = 0; i < N; i++) {
          const j = this.at + i & N - 1
          this.re[i] = this.inL[j] * hann[i]
          this.im[i] = this.inR[j] * hann[i]
        }
        this.origin = this.at
        fft(this.re, this.im)
      } else if (this.origin && phase === BLOCK) this.split(amount[0])
      else if (this.origin && phase === 2 * BLOCK) {
        const {re, im} = this, scale = 1 / (N * 1.5)
        fft(im, re)
        for (let i = 0; i < N; i++) {
          const o = this.origin + 2 * BLOCK + i & mask
          this.outL[o] += re[i] * hann[i] * scale
          this.outR[o] += im[i] * hann[i] * scale
        }
      }
      return true
    }
    split(amount) {
      const {re, im, mask, low} = this, keep = 1 - Math.max(0, amount)
      for (let k = 1; k < HALF; k++) {
        const m = N - k
        const lr = (re[k] + re[m]) / 2, li = (im[k] - im[m]) / 2, rr = (im[k] + im[m]) / 2, ri = (re[m] - re[k]) / 2
        const alike = 2 * (lr * rr + li * ri) / (lr * lr + li * li + rr * rr + ri * ri + 1e-9)
        mask[k] += (curve((alike - .5) / .42) - mask[k]) * .6
        const g = mask[k] * low[k] * amount / 2, cr = (lr + rr) * g, ci = (li + ri) * g
        const a = lr * keep + cr, b = li * keep + ci, c = rr * keep + cr, d = ri * keep + ci
        re[k] = a - d; im[k] = b + c
        re[m] = a + d; im[m] = c - b
      }
      re[0] *= keep; im[0] *= keep; re[HALF] *= keep; im[HALF] *= keep
    }
  }

  // ---------------------------------------------------------------- master

  // Look-ahead limiter at -1 dBFS that leaves anything quieter untouched, plus the recorder tap.
  const CEILING = 10 ** (-1.02 / 20), AHEAD = Math.round(sampleRate * .003)
  class Master extends AudioWorkletProcessor {
    constructor() {
      super()
      this.delayL = new Float32Array(1024); this.delayR = new Float32Array(1024)
      this.gains = new Float64Array(1024).fill(1)   // gain after release, averaged over AHEAD samples for the attack
      this.queue = new Int32Array(1024)             // positions of candidates for the sliding minimum
      this.peaks = new Float64Array(1024).fill(1)
      this.head = this.tail = 0
      this.at = 0
      this.held = 1
      this.quiet = 0
      this.tape = null
      this.port.onmessage = ({data}) => {
        if (data.record) this.tape = {L: new Float32Array(8192), R: new Float32Array(8192), n: 0}
        else if (this.tape) { this.flush(true); this.tape = null }
      }
    }
    flush(last) {
      const {L, R, n} = this.tape, l = L.slice(0, n), r = R.slice(0, n)
      this.port.postMessage({left: l, right: r, last}, [l.buffer, r.buffer])
      this.tape.n = 0
    }
    process(inputs, outputs) {
      const input = inputs[0], L = outputs[0][0], R = outputs[0][1], n = L.length, inL = input[0], inR = input[1] || inL
      const {delayL, delayR, gains, queue, peaks} = this, release = 1 - Math.exp(-1 / (sampleRate * .09))
      let peak = 0
      if (inL) for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(inL[i]), Math.abs(inR[i]))
      this.quiet = peak <= CEILING && this.held === 1 ? this.quiet + n : 0
      const idle = this.quiet > AHEAD * 2 + n
      let at = this.at, sum = 0
      if (!idle) for (let k = 1; k <= AHEAD; k++) sum += gains[at - k & 1023]
      for (let i = 0; i < n; i++, at++) {
        const l = inL ? inL[i] : 0, r = inL ? inR[i] : 0, d = at & 1023, e = at - AHEAD & 1023
        delayL[d] = l
        delayR[d] = r
        if (idle) {
          gains[d] = peaks[d] = 1
          L[i] = delayL[e]
          R[i] = delayR[e]
          continue
        }
        const top = Math.max(Math.abs(l), Math.abs(r)), want = top > CEILING ? CEILING / top : 1
        peaks[d] = want
        while (this.tail > this.head && peaks[queue[this.tail - 1 & 1023] & 1023] >= want) this.tail--
        queue[this.tail++ & 1023] = at
        while (queue[this.head & 1023] < at - AHEAD) this.head++
        const low = peaks[queue[this.head & 1023] & 1023]
        this.held = low < this.held ? low : this.held + (low - this.held) * release
        if (this.held > .9999 && low === 1) this.held = 1
        sum += this.held - gains[d - AHEAD & 1023]
        gains[d] = this.held
        const g = Math.min(1, sum / AHEAD)
        L[i] = delayL[e] * g
        R[i] = delayR[e] * g
      }
      if (idle) this.head = this.tail = 0
      this.at = at
      const tape = this.tape
      if (tape) {
        tape.L.set(L, tape.n)
        tape.R.set(R, tape.n)
        tape.n += n
        if (tape.n >= tape.L.length) this.flush(false)
      }
      return true
    }
  }

  registerProcessor('roomtone-deck', Deck)
  registerProcessor('roomtone-centre', Centre)
  registerProcessor('roomtone-master', Master)
}

// ---------------------------------------------------------------- effect graph

// Space rendering and mp3 encoding run in workers that import the same script files the page uses. Where that is not
// possible the worker reports an error and callers fall back to the main thread.
function roomtoneWorker(script, body) {
  const tag = document.querySelector(`script[src*="${script}"]`)
  if (!tag) return null
  try {
    const url = URL.createObjectURL(new Blob([`importScripts(${JSON.stringify(tag.src)})\n;(${body})()`], {type: 'text/javascript'}))
    const worker = new Worker(url)
    setTimeout(() => URL.revokeObjectURL(url), 10000)
    return worker
  } catch { return null }
}

const roomtoneGraph = (() => {
  'use strict'

  // ---- impulse responses

  let spaceWorker, jobId = 0
  const spaceJobs = new Map(), cache = new Map()
  const roomOptions = p => ({size: p.spaceSize, distance: p.spaceDistance, tone: p.spaceTone})
  function renderSpace(id, options, rate) {
    const key = [id, options.size, options.distance, options.tone, rate].join()
    if (!cache.has(key)) {
      const job = compute(id, options, rate)
      cache.set(key, job)
      job.catch(() => cache.delete(key))
      if (cache.size > 4) cache.delete(cache.keys().next().value)
    }
    return cache.get(key)
  }
  function compute(id, options, rate) {
    if (typeof Spaces === 'undefined') return Promise.resolve(null)
    const local = () => { const space = Spaces.byId(id); return space ? Spaces.render(space, options, rate) : null }
    if (spaceWorker === undefined) {
      spaceWorker = roomtoneWorker('spaces.js', `() => onmessage = ({data: {job, id, options, rate}}) => {
        try {
          const ir = Spaces.render(Spaces.byId(id), options, rate)
          postMessage({job, ir}, ir ? [...new Set(ir.channels.map(c => c.buffer))] : [])
        } catch (error) { postMessage({job, error: String(error)}) }
      }`)
      if (spaceWorker) {
        spaceWorker.onmessage = ({data}) => {
          const job = spaceJobs.get(data.job)
          spaceJobs.delete(data.job)
          if (data.error) job.reject(Error(data.error)); else job.resolve(data.ir)
        }
        spaceWorker.onerror = event => {
          event.preventDefault()
          spaceWorker = null
          for (const job of spaceJobs.values()) job.retry()
          spaceJobs.clear()
        }
      }
    }
    if (!spaceWorker) return new Promise(resolve => setTimeout(resolve)).then(local)
    return new Promise((resolve, reject) => {
      const job = ++jobId
      spaceJobs.set(job, {resolve, reject, retry: () => { try { resolve(local()) } catch (e) { reject(e) } }})
      spaceWorker.postMessage({job, id, options, rate})
    })
  }

  // ---- helpers

  const db = x => 10 ** (x / 20)
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))

  // Estimated loudness gain of the equaliser settings on music, used to keep boosts out of the limiter.
  function boost({eq, bass, treble}) {
    let power = 0
    for (let i = 0; i < 10; i++) {
      const f = 31.25 * 2 ** i, around = (eq[i - 1] || 0) + (eq[i + 1] || 0)
      power += 10 ** ((eq[i] + around * .2 + bass / (1 + (f / 120) ** 2) + treble / (1 + (6000 / f) ** 2)) / 10)
    }
    return Math.max(0, 10 * Math.log10(power / 10)) * .8
  }
  // Seconds an echo takes to fall by 60 dB
  function echoTail(p) {
    if (!p.echo) return 0
    return Math.min(12, p.echoTime / 1000 * (1 + Math.log(.001) / Math.log(clamp(p.echoFeedback / 100, .01, .95))))
  }
  // Seconds of sound after the input ends
  async function tail(p, rate) {
    const ir = p.space !== 'studio' && p.spaceAmount > 0 ? await renderSpace(p.space, roomOptions(p), rate).catch(() => null) : null
    return echoTail(p) + (ir ? ir.seconds : 0)
  }

  function build(ctx, initial) {
    const live = !(ctx instanceof OfflineAudioContext), params = {...initial}
    let running = false                      // the first settings are applied at once, later ones glide
    const set = (param, value, time = .025) => {
      if (live && running) param.setTargetAtTime(value, ctx.currentTime, time)
      else param.value = value
    }
    const gain = (value = 1) => new GainNode(ctx, {gain: value})
    const stereo = () => new GainNode(ctx, {channelCount: 2, channelCountMode: 'explicit'})
    const filter = (type, frequency, Q = 1) => new BiquadFilterNode(ctx, {type, frequency, Q})
    const chain = (...nodes) => { nodes.reduce((a, b) => (a.connect(b), b)); return nodes }
    const splitter = () => new ChannelSplitterNode(ctx, {numberOfOutputs: 2})
    const merger = () => new ChannelMergerNode(ctx, {numberOfInputs: 2})
    const lfo = (frequency, phase = 0) => {
      const wave = new PeriodicWave(ctx, {real: [0, Math.sin(phase)], imag: [0, Math.cos(phase)], disableNormalization: true})
      const node = new OscillatorNode(ctx, {frequency, periodicWave: wave})
      node.start()
      return node
    }
    const depth = (source, amount, target) => { const g = gain(amount); source.connect(g); g.connect(target); return g.gain }

    const input = gain(), slots = []
    let last = input

    // One effect in the chain. While idle only a plain wire is left; nodes are made on first use.
    // make() returns {input, output, update(params), latency?}; mix(params) gives the dry and wet levels.
    function slot(keys, active, make, mix = () => [0, 1]) {
      const entry = gain(), dry = gain(1), wet = gain(0), exit = gain()
      last.connect(entry)
      chain(entry, dry, exit)
      wet.connect(exit)
      last = exit
      let connected = false, timer
      const self = {
        fx: null, on: false, dry,
        update(changed) {
          if (!changed || keys.some(k => changed.has(k))) self.apply(active(params))
        },
        apply(on) {
          if (on) {
            clearTimeout(timer)
            self.fx ||= make()
            if (!connected) {
              entry.connect(self.fx.input)
              self.fx.output.connect(wet)
              connected = true
            }
            self.fx.update(params)
          }
          if (on || self.on) {
            const [d, w] = on ? mix(params) : [1, 0]
            set(dry.gain, d)
            set(wet.gain, w)
          }
          if (!on && self.on) timer = setTimeout(() => {
            entry.disconnect(self.fx.input)
            self.fx.output.disconnect(wet)
            connected = false
            dry.gain.cancelScheduledValues(0)
            dry.gain.value = 1
          }, 400)
          self.on = on
        }
      }
      slots.push(self)
      return self
    }

    // Two-by-two channel matrix: left to left, left to right, right to left, right to right
    function matrix() {
      const split = splitter(), merge = merger(), entry = stereo()
      entry.connect(split)
      const levels = [[0, 0], [0, 1], [1, 0], [1, 1]].map(([from, to]) => {
        const node = gain(from === to ? 1 : 0)
        split.connect(node, from)
        node.connect(merge, 0, to)
        return node.gain
      })
      return {input: entry, output: merge, set: values => values.forEach((v, i) => set(levels[i], v))}
    }

    // ---- live filter sweep
    let sweep = null
    const sweeper = slot([], () => false, () => {
      const [low, high] = chain(filter('lowpass', 20000, 5), filter('highpass', 10, 5))
      return {input: low, output: high, update() {
        const x = clamp(sweep || 0, -1, 1)
        set(low.frequency, Math.min(ctx.sampleRate * .45, x < 0 ? 20000 * (110 / 20000) ** -x : 20000))
        set(high.frequency, x > 0 ? 10 * 700 ** x : 10)
      }}
    })

    // ---- tone
    slot(['lowcut', 'highcut'], p => p.lowcut > 20 || p.highcut < 20000, () => {
      // Fourth-order Butterworth, Q given in dB
      const nodes = chain(filter('highpass', 20, -5.33), filter('highpass', 20, 2.32), filter('lowpass', 20000, -5.33), filter('lowpass', 20000, 2.32))
      return {input: nodes[0], output: nodes[3], update(p) {
        for (const n of nodes) set(n.frequency, n.type === 'highpass' ? (p.lowcut > 20 ? p.lowcut : 5) : Math.min(p.highcut, ctx.sampleRate * .49))
      }}
    })
    slot(['eq', 'bass', 'treble'], p => p.bass || p.treble || p.eq.some(Boolean), () => {
      const trim = gain(), bass = filter('lowshelf', 110), treble = filter('highshelf', 6000)
      const bands = Array.from({length: 10}, (_, i) => filter('peaking', 31.25 * 2 ** i, 1.2))
      chain(trim, bass, ...bands, treble)
      return {input: trim, output: treble, update(p) {
        set(trim.gain, db(-boost(p)))
        set(bass.gain, p.bass)
        set(treble.gain, p.treble)
        bands.forEach((b, i) => set(b.gain, p.eq[i]))
      }}
    })
    slot(['vocals'], p => p.vocals, () => {
      const node = new AudioWorkletNode(ctx, 'roomtone-centre', {outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit'})
      return {input: node, output: node, latency: 4096 + 256, update: p => set(node.parameters.get('amount'), p.vocals / 100)}
    })

    // ---- dynamics
    slot(['drive'], p => p.drive, () => {
      const RANGE = 8, curve = new Float32Array(4097).map((_, i) => Math.tanh((i / 2048 - 1) * RANGE))
      const before = gain(), shape = new WaveShaperNode(ctx, {curve, oversample: '2x'}), after = gain()
      chain(before, shape, after)
      return {input: before, output: after, update(p) {
        const k = .6 * 14 ** (p.drive / 100)
        set(before.gain, k / RANGE)
        set(after.gain, .25 / Math.tanh(.25 * k))      // keeps typical levels where they were
      }}
    })
    slot(['compress'], p => p.compress, () => {
      const comp = new DynamicsCompressorNode(ctx, {knee: 10, attack: .008, release: .18}), after = gain()
      chain(comp, after)
      return {input: comp, output: after, latency: Math.round(.006 * ctx.sampleRate), update(p) {
        const a = p.compress / 100
        set(comp.threshold, -10 - 24 * a)
        set(comp.ratio, 1.5 + 5 * a)
        set(after.gain, db(2 * a))
      }}
    })

    // ---- movement
    slot(['chorus'], p => p.chorus, () => {
      const entry = gain(), exit = gain(), split = splitter(), merge = merger(), wet = gain(0)
      chain(entry, stereo(), split)
      entry.connect(exit)
      for (const [channel, time, rate, phase] of [[0, .017, .7, 0], [0, .026, .43, 2], [1, .019, .7, Math.PI], [1, .023, .43, 5]]) {
        const delay = new DelayNode(ctx, {delayTime: time, maxDelayTime: .05})
        depth(lfo(rate, phase), .0024, delay.delayTime)
        split.connect(delay, channel)
        delay.connect(merge, 0, channel)
      }
      chain(merge, wet, exit)
      return {input: entry, output: exit, update(p) {
        const a = p.chorus / 100
        set(wet.gain, .6 * a)
        set(entry.gain, 1 / Math.sqrt(1 + .72 * a * a))
      }}
    })
    slot(['flanger'], p => p.flanger, () => {
      const entry = gain(), exit = gain(), wet = gain(0), back = gain(0)
      const delay = new DelayNode(ctx, {delayTime: .0046, maxDelayTime: .02})
      depth(lfo(.17), .0016, delay.delayTime)
      entry.connect(exit)
      chain(entry, delay, wet, exit)
      chain(delay, back, delay)
      return {input: entry, output: exit, update(p) {
        const a = p.flanger / 100
        set(wet.gain, .9 * a)
        set(back.gain, .6 * a)
        set(entry.gain, 1 / (1 + .55 * a))
      }}
    })
    slot(['phaser'], p => p.phaser, () => {
      const entry = gain(), exit = gain(), wet = gain(0), sweepLfo = lfo(.3)
      const stages = Array.from({length: 6}, () => {
        const stage = filter('allpass', 800, .6)
        for (const name of ['gain', 'frequency', 'detune', 'Q']) stage[name].automationRate = 'k-rate'
        depth(sweepLfo, 2200, stage.detune)
        return stage
      })
      entry.connect(exit)
      chain(entry, ...stages, wet, exit)
      return {input: entry, output: exit, update(p) {
        const a = p.phaser / 100
        set(wet.gain, a)
        set(entry.gain, 1 / (1 + .4 * a))
      }}
    })
    slot(['tremolo'], p => p.tremolo, () => {
      const node = gain(), amount = depth(lfo(5), 0, node.gain)
      return {input: node, output: node, update(p) {
        const a = p.tremolo / 100
        set(node.gain, 1 - a * .45)
        set(amount, a * .45)
      }}
    })

    // ---- stereo field
    slot(['width'], p => p.width !== 100, () => {
      const m = matrix()
      return {...m, update(p) {
        const w = p.width / 100, level = w > 1 ? ((1 + w * w) / 2) ** -.25 : 1
        const same = (1 + w) / 2 * level, cross = (1 - w) / 2 * level
        m.set([same, cross, cross, same])
      }}
    })
    slot(['orbit', 'orbitRate'], p => p.orbit, () => {
      // Round the head: left to right by panning, and duller while behind.
      const side = lfo(.12), front = lfo(.12, Math.PI / 2)
      const shade = filter('highshelf', 2500), pan = new StereoPannerNode(ctx)
      for (const name of ['gain', 'frequency', 'detune', 'Q']) shade[name].automationRate = 'k-rate'
      const swing = depth(side, 0, pan.pan), dull = depth(front, 0, shade.gain)
      chain(shade, pan)
      return {input: shade, output: pan, update(p) {
        const a = p.orbit / 100
        set(side.frequency, p.orbitRate)
        set(front.frequency, p.orbitRate)
        set(swing, a * .95)
        set(dull, a * 4)
        set(shade.gain, a * -4)
      }}
    })

    // ---- echo
    let frozen = false
    const echo = slot(['echo', 'echoTime', 'echoFeedback', 'echoPingpong'], p => p.echo || frozen, () => {
      const send = stereo(), split = splitter(), merge = merger(), level = gain(0)
      const mono = new GainNode(ctx, {channelCount: 1, channelCountMode: 'explicit', gain: 0})
      const lines = [0, 1].map(() => new DelayNode(ctx, {maxDelayTime: 4}))
      const ends = lines.map((line, i) => {
        line.connect(merge, 0, i)
        return chain(line, filter('lowpass', 6500, -3), filter('highpass', 90, -3))[2]
      })
      const feed = lines.map((line, i) => { const g = gain(); split.connect(g, i); g.connect(line); return g.gain })
      const same = ends.map((end, i) => depth(end, 0, lines[i])), cross = ends.map((end, i) => depth(end, 0, lines[1 - i]))
      chain(send, split)
      chain(send, mono, lines[0])
      merge.connect(level)
      return {input: send, output: level, send: send.gain, update(p) {
        const pp = p.echoPingpong, back = frozen ? .97 : clamp(p.echoFeedback / 100, 0, .95)
        for (const line of lines) set(line.delayTime, clamp(p.echoTime / 1000, .02, 4), .08)
        for (const g of feed) set(g, pp ? 0 : 1)
        set(mono.gain, pp ? 1 : 0)
        for (const g of same) set(g, pp ? 0 : back)
        for (const g of cross) set(g, pp ? back : 0)
        set(level.gain, Math.max(p.echo / 100, frozen ? .85 : 0))
      }}
    }, () => [1, 1])

    // ---- space
    let room = null, roomKey = '', roomTimer, ready = Promise.resolve()
    const space = slot(['space', 'spaceAmount'], p => p.space !== 'studio' && p.spaceAmount > 0,
      () => ({input: stereo(), output: gain(), update() {}}),
      p => {
        if (!room) return [1, 0]             // nothing to hear it through yet
        const x = clamp(p.spaceAmount / 100, 0, 1) * Math.PI / 2
        return [p.spaceAmount >= 100 ? 0 : Math.cos(x), Math.sin(x)]
      })
    function dropRoom() {
      const old = room, input = space.fx?.input
      room = null
      if (!old) return
      set(old.level.gain, 0, .06)
      setTimeout(() => { input.disconnect(old.node); old.level.disconnect() }, 500)
    }
    async function changeRoom() {
      const id = params.space
      if (id === 'studio') { roomKey = ''; dropRoom(); return }
      const options = roomOptions(params), key = JSON.stringify([id, options])
      if (key === roomKey) return
      roomKey = key
      let ir = null
      try { ir = await renderSpace(id, options, ctx.sampleRate) } catch (error) { console.warn('Space failed', error) }
      if (key !== roomKey) return
      const follows = !!room
      dropRoom()
      if (ir) {
        const buffer = new AudioBuffer({numberOfChannels: 4, length: ir.channels[0].length, sampleRate: ctx.sampleRate})
        ir.channels.forEach((c, i) => buffer.copyToChannel(c, i))
        space.fx ||= {input: stereo(), output: gain(), update() {}}
        const node = new ConvolverNode(ctx, {disableNormalization: true, buffer}), level = gain(follows ? 0 : 1)
        chain(space.fx.input, node, level, space.fx.output)
        if (follows) set(level.gain, 1, .06)
        room = {node, level}
      }
      space.update()
    }

    // ---- out
    slot(['balance'], p => p.balance, () => {
      const m = matrix()
      return {...m, update(p) {
        const b = p.balance / 100
        m.set([Math.min(1, 1 - b), 0, 0, Math.min(1, 1 + b)])
      }}
    })
    const volume = gain(), master = new AudioWorkletNode(ctx, 'roomtone-master', {outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit'})
    chain(last, volume, master)

    const roomKeys = ['space', 'spaceSize', 'spaceDistance', 'spaceTone']
    function update(changes) {
      const changed = changes && new Set(Object.keys(changes))
      Object.assign(params, changes)
      for (const s of slots) if (s !== sweeper) s.update(changed)
      if (!changed || changed.has('volume')) set(volume.gain, clamp(params.volume / 100, 0, 1) ** 1.5)
      if (changed && !roomKeys.some(k => changed.has(k))) return
      clearTimeout(roomTimer)
      if (!changed || changed.has('space')) ready = changeRoom()
      else roomTimer = setTimeout(changeRoom, 140)
    }
    update()
    running = true

    let holdTimer
    return {
      input, output: master,
      master,                                // anything else connected here joins after all song effects
      get ready() { return ready },          // resolves when the space is in place
      set: update,
      // Samples between input and output
      get latency() { return Math.round(ctx.sampleRate * .003) + slots.reduce((sum, s) => sum + (s.on && s.fx.latency || 0), 0) },
      filter(x) {
        sweep = x
        sweeper.apply(!!x)
      },
      echoOut(on) {
        clearTimeout(holdTimer)
        const full = echo.on
        frozen = on
        echo.update()
        if (!on) {
          set(echo.dry.gain, 1)
          if (echo.fx) set(echo.fx.send, 1)
          return
        }
        // Let one echo's worth of sound in first if the delay line is still empty.
        holdTimer = setTimeout(() => {
          set(echo.dry.gain, 0, .01)
          set(echo.fx.send, 0, .01)
        }, full ? 0 : params.echoTime)
      }
    }
  }
  return {build, tail}
})()

// ---------------------------------------------------------------- engine

const Engine = (() => {
  'use strict'

  const DECK_LIMIT = 720                     // seconds. 12 minutes of stereo Int16 is about 140 MB, held twice
  const defaults = {
    speed: 1, pitch: 0, vinyl: false, volume: 100, balance: 0,
    eq: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bass: 0, treble: 0, lowcut: 20, highcut: 20000,
    width: 100, vocals: 0, drive: 0, compress: 0,
    chorus: 0, flanger: 0, phaser: 0, tremolo: 0, orbit: 0, orbitRate: .12,
    echo: 0, echoTime: 375, echoFeedback: 35, echoPingpong: true,
    space: 'studio', spaceAmount: 100, spaceSize: 100, spaceDistance: 100, spaceTone: 0
  }
  const params = {...defaults, eq: [...defaults.eq]}
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  const listeners = {}
  const emit = (name, value) => {
    for (const fn of listeners[name] || []) try { fn(value) } catch (error) { console.error(error) }
  }

  let ctx = null, deck = null, graph = null, analyser = null, media = null, aux = null, starting = null
  let playing = false, loading = false, mode = 'none', duration = 0, sourceDuration = 0
  let buffer = null, edit = null, loop = null
  let generation = 0                         // of the current load; anything older is stale
  let seq = 0                                // of the last jump sent to the deck, to ignore older position reports
  let cursor = 0                             // position while nothing better is known
  let report = null                          // last position from the deck
  let lag = 0                                // samples by which the live pitch shifter trails the element
  let sent = false                           // the deck holds the current song
  let auxActive = false                      // ambience is playing, so stay awake without a song

  // ---- setup

  let workletURL
  function addWorklets(context) {
    const source = `(${roomtoneWorklet})()`
    // Pages opened from disk may not load modules from blob: URLs, data: URLs are fine everywhere.
    workletURL ||= location.protocol === 'file:' ? 'data:text/javascript;charset=utf-8,' + encodeURIComponent(source)
      : URL.createObjectURL(new Blob([source], {type: 'text/javascript'}))
    return context.audioWorklet.addModule(workletURL)
  }
  function init() {
    if (!starting) starting = create().catch(error => { starting = null; throw error })
    else if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {})
    return starting
  }
  async function create() {
    let context = new AudioContext({latencyHint: 'playback'})
    // Odd device rates (Bluetooth calls, 96 kHz and up) cost quality or battery.
    if (context.sampleRate !== 44100 && context.sampleRate !== 48000) {
      context.close()
      context = new AudioContext({latencyHint: 'playback', sampleRate: 48000})
    }
    context.resume().catch(() => {})         // settles only after a user gesture
    await addWorklets(context)
    ctx = context
    deck = new AudioWorkletNode(ctx, 'roomtone-deck', {outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit'})
    deck.port.onmessage = e => receive(e.data)
    graph = roomtoneGraph.build(ctx, params)
    graph.master.port.onmessage = e => tape(e.data)
    analyser = new AnalyserNode(ctx, {fftSize: 2048, smoothingTimeConstant: .8})
    aux = new GainNode(ctx)
    deck.connect(graph.input)
    aux.connect(graph.master)
    graph.output.connect(analyser)
    graph.output.connect(ctx.destination)
    media = new Audio()
    media.preload = 'auto'
    ctx.createMediaElementSource(media).connect(deck)
    for (const name of ['play', 'pause', 'ended']) media.addEventListener(name, () => mediaEvent(name))
    sendRates(true)
  }
  const post = (message, transfer = []) => { if (deck) deck.port.postMessage(message, transfer) }

  // ---- state

  const state = {
    get playing() { return playing },
    get time() { return time() },
    get duration() { return duration },
    get sourceDuration() { return sourceDuration },
    get mode() { return mode },
    get loading() { return loading }
  }
  const latency = () => Math.min(.5, (ctx.outputLatency || ctx.baseLatency || 0) + graph.latency / ctx.sampleRate)
  function time() {
    let t = cursor
    if (mode === 'stream' && !media.seeking) t = media.currentTime - (playing ? (lag / ctx.sampleRate + latency()) * params.speed : 0)
    else if (mode === 'deck' && report && report.seq === seq) {
      t = report.pos / ctx.sampleRate
      if (playing && report.rate) {
        t += report.rate * clamp(ctx.currentTime - report.frame / ctx.sampleRate - latency(), -.5, .5)
        if (loop && report.rate > 0) {
          if (t >= loop.end && report.pos < loop.end * ctx.sampleRate) t = loop.start + (t - loop.end) % (loop.end - loop.start)
          else if (t < loop.start && report.wrapped) t += loop.end - loop.start   // still hearing the last lap
        }
      }
    }
    return clamp(t, 0, duration || Infinity)
  }

  // ---- edits and loop

  const plain = (e, seconds) => !e || !e.clips || (e.clips.length === 1 && !e.clips[0].reverse && !e.clips[0].fadeIn &&
    !e.clips[0].fadeOut && (e.clips[0].gain ?? 1) === 1 && e.clips[0].start < .01 && e.clips[0].end > seconds - .01)
  // Edit list in samples, as the deck wants it. `seam` is the crossfade into the next clip.
  function toClips(e, audio) {
    const rate = audio.sampleRate, clips = []
    const list = plain(e, audio.length / rate) ? [{start: 0, end: audio.length / rate}] : e.clips
    let at = 0
    for (const c of list) {
      const start = clamp(Math.round(c.start * rate), 0, audio.length), end = clamp(Math.round(c.end * rate), 0, audio.length), length = end - start
      if (length <= 0) continue
      const cap = x => clamp(Math.round((x || 0) * rate), 0, length)
      clips.push({at, start, end, length, gain: c.gain ?? 1, fadeIn: cap(c.fadeIn), fadeOut: cap(c.fadeOut), reverse: !!c.reverse, seam: 0})
      at += length
    }
    return join(clips, audio)
  }
  function join(clips, audio) {
    const size = Math.round(audio.sampleRate * .005)
    clips.forEach((c, i) => {
      const next = clips[i + 1], cut = next || (c.reverse ? c.start > 0 : c.end < audio.length)
      c.seam = cut ? Math.min(size, c.length >> 1, next ? next.length >> 1 : size) : 0
    })
    const first = clips[0]
    if (first && (first.reverse ? first.end < audio.length : first.start > 0)) first.fadeIn = Math.max(first.fadeIn, Math.min(size, first.length >> 1))
    return clips
  }
  const total = clips => clips.length ? clips[clips.length - 1].at + clips[clips.length - 1].length : 0
  function deckLoop() {
    if (!loop) return null
    const start = Math.round(loop.start * buffer.sampleRate), end = Math.round(Math.min(loop.end, duration) * buffer.sampleRate)
    return end > start ? {start, end} : null
  }

  function setEdit(next) {
    edit = next || null
    if (buffer) {
      const clips = toClips(edit, buffer)
      if (mode === 'deck') cursor = time()
      duration = total(clips) / buffer.sampleRate
      post({type: 'timeline', clips, loop: deckLoop(), seq: ++seq})
      if (mode === 'stream' && !plain(edit, sourceDuration)) adopt(time())
      emit('state')
    } else if (mode === 'stream' && loading && !plain(edit, sourceDuration)) {
      // Not decoded yet: silence is better than the uncut song.
      cursor = time()
      mode = 'none'
      stopMedia()
      emit('state')
    }
  }
  function setLoop(next) {
    loop = next && next.end > next.start ? {start: Math.max(0, next.start), end: next.end} : null
    if (mode === 'deck') {
      cursor = time()
      if (loop && cursor >= loop.end) cursor = loop.start
    }
    if (sent) post({type: 'timeline', loop: deckLoop(), seq: ++seq})
    watchLoop()
  }
  let loopTimer
  function watchLoop() {
    clearInterval(loopTimer)
    if (!loop || mode !== 'stream') return
    loopTimer = setInterval(() => {
      if (mode !== 'stream') return clearInterval(loopTimer)
      if (playing && !media.seeking && media.currentTime >= loop.end) media.currentTime = loop.start
    }, 20)
  }

  // ---- parameters

  function set(changes) {
    const changed = {}
    for (const key in changes) {
      if (!(key in defaults) || changes[key] == null) continue
      const value = key === 'eq' ? Array.from({length: 10}, (_, i) => +changes.eq[i] || 0) : changes[key]
      if (typeof defaults[key] === 'number' && !Number.isFinite(value)) continue
      if (JSON.stringify(value) === JSON.stringify(params[key])) continue
      params[key] = changed[key] = value
    }
    if (!graph || !Object.keys(changed).length) return
    graph.set(changed)
    if ('speed' in changed || 'pitch' in changed || 'vinyl' in changed) sendRates()
  }
  // speed: song seconds per second. ratio: pitch factor on the deck. pitch: the factor on top of the element's own.
  function rates(p) {
    const speed = clamp(p.speed, .25, 3), pitch = 2 ** (clamp(p.pitch, -12, 12) / 12)
    return {type: 'rates', speed, ratio: p.vinyl ? speed * pitch : pitch, pitch}
  }
  function sendRates(now) {
    const r = rates(params)
    post({...r, now})
    media.defaultPlaybackRate = media.playbackRate = r.speed
    media.preservesPitch = !params.vinyl
  }

  // ---- transport

  let wanted = false                         // what we last asked of the element
  let pauseTimer = 0, sleepTimer = 0
  let interrupted = false                    // the system paused the element, for a phone call say

  function play() {
    if (mode === 'none' && !loading) return
    clearTimeout(sleepTimer)
    init().catch(() => {})
    if (!loop && mode !== 'none' && time() >= duration - .02) seek(0)
    const changed = !playing
    playing = true
    interrupted = false
    if (mode === 'deck') post({type: 'play', on: true})
    else if (mode === 'stream' && changed) { if (sent) adopt(time()); else playMedia() }
    if (changed) emit('state')
  }
  function pause() {
    if (!playing) return
    if (mode !== 'none') cursor = time()
    playing = interrupted = false
    if (mode === 'deck') post({type: 'play', on: false})
    else if (mode === 'stream') { if (sent) adopt(cursor); else pauseMedia() }
    sleepSoon()
    emit('state')
  }
  const toggle = () => playing ? pause() : play()
  // Let the phone rest once echoes and reverb have rung out.
  function sleepSoon() {
    clearTimeout(sleepTimer)
    sleepTimer = setTimeout(() => { if (!playing && !recording && !auxActive && ctx) ctx.suspend() }, 15000)
  }
  function setAuxActive(on) {
    auxActive = !!on
    if (auxActive) {
      clearTimeout(sleepTimer)
      if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {})
    } else if (!playing) sleepSoon()
  }
  function seek(t) {
    t = clamp(+t || 0, 0, duration || Infinity)
    if (loop && t >= loop.end) t = loop.start
    cursor = t
    if (mode === 'deck') post({type: 'seek', pos: Math.round(t * buffer.sampleRate), seq: ++seq})
    else if (mode === 'stream') { if (sent) adopt(t); else media.currentTime = t }
  }

  function playMedia() {
    clearTimeout(pauseTimer)
    pauseTimer = 0
    wanted = true
    post({type: 'stream', on: true})
    const id = generation
    media.play().catch(error => {
      if (id !== generation || mode !== 'stream' || !wanted || !media.paused || error.name === 'AbortError') return
      wanted = playing = false
      emit('state')
      if (error.name !== 'NotAllowedError') fail(id, error)
    })
  }
  function pauseMedia() {
    wanted = false
    post({type: 'stream', on: false})
    clearTimeout(pauseTimer)
    pauseTimer = setTimeout(() => { pauseTimer = 0; media.pause() }, 40)   // after the fade
  }
  function stopMedia() {
    clearTimeout(pauseTimer)
    pauseTimer = 0
    wanted = false
    if (!media.hasAttribute('src')) return
    media.pause()
    media.removeAttribute('src')
    media.load()                             // frees the decoder
  }
  // Once the deck has taken over, whatever the old element does is ignored.
  function mediaEvent(name) {
    if (mode !== 'stream') return
    if (name === 'ended') {
      if (loop) { media.currentTime = loop.start; playMedia() }
      else if (playing) finish()
    } else if (name === 'pause' && wanted && media.paused && !media.ended) {
      cursor = media.currentTime
      wanted = playing = false
      interrupted = true
      if (sent) { post({type: 'cancel'}); post({type: 'play', on: false}); seq++ }
      sleepSoon()
      emit('state')
    } else if (name === 'play' && !wanted && !media.paused && !pauseTimer) {
      clearTimeout(sleepTimer)
      init().catch(() => {})
      wanted = playing = true
      interrupted = false
      post({type: 'stream', on: true})
      emit('state')
      if (sent) handover(generation)
    }
  }
  function finish() {
    playing = wanted = false
    cursor = duration
    report = null
    if (mode === 'stream') post({type: 'stream', on: false})
    sleepSoon()
    emit('state')
    emit('ended')
  }

  // ---- loading

  let abort = null, decoding = Promise.resolve()
  const stale = () => new DOMException('Replaced by a newer load', 'AbortError')

  async function load({url}, options = {}) {
    const id = ++generation
    if (abort) abort.abort()
    abort = new AbortController()
    clearTimeout(sleepTimer)
    mode = 'none'
    if (media) {
      stopMedia()
      for (const type of ['cancel', 'clear']) post({type})
      post({type: 'stream', on: false})
    }
    buffer = report = null
    sent = interrupted = false
    cursor = duration = sourceDuration = lag = 0
    edit = options.edit || null
    playing = !!options.autoplay
    loading = true
    emit('state')
    await init()
    if (id !== generation) throw stale()
    if (!playing) sleepSoon()

    const streamable = await openMedia(url)
    if (id !== generation) throw stale()
    sourceDuration = streamable && Number.isFinite(media.duration) ? media.duration : 0
    if (sourceDuration > DECK_LIMIT) {
      loading = false
      return startStream()
    }
    const direct = streamable && plain(edit, sourceDuration || Infinity)
    const decoded = decode(url, id, direct)
    if (direct) {
      startStream()
      decoded.catch(error => {
        if (id !== generation) return
        console.warn('Staying with the media element', error)
        loading = false
        emit('state')
      })
      return
    }
    try { await decoded } catch (error) {
      if (id !== generation) throw stale()
      fail(id, error)
      throw error
    }
  }
  function fail(id, error) {
    if (id !== generation) return
    playing = loading = false
    mode = 'none'
    stopMedia()
    emit('state')
    emit('error', error)
  }
  // True once the element knows the song, false if it cannot play it.
  function openMedia(url) {
    const {signal} = abort
    return new Promise(resolve => {
      const done = ok => {
        media.removeEventListener('loadedmetadata', good)
        media.removeEventListener('error', bad)
        signal.removeEventListener('abort', bad)
        resolve(ok)
      }
      const good = () => done(true), bad = () => done(false)
      media.addEventListener('loadedmetadata', good)
      media.addEventListener('error', bad)
      signal.addEventListener('abort', bad)
      media.src = url
      media.load()
      sendRates()
    })
  }
  function startStream() {
    mode = 'stream'
    duration = sourceDuration
    if (loop && cursor >= loop.end) cursor = loop.start
    if (cursor) media.currentTime = cursor
    if (playing) playMedia()
    watchLoop()
    emit('state')
  }

  // One decode at a time, so that skipping through a list does not pile up memory.
  function decode(url, id, relaxed) {
    const {signal} = abort
    const job = decoding.then(async () => {
      if (relaxed && id === generation) await sleep(250)
      if (id !== generation) throw stale()
      const response = await fetch(url, {signal})
      if (!response.ok) throw Error('HTTP ' + response.status)
      const data = await response.arrayBuffer()
      if (id !== generation) throw stale()
      const result = await pack(await ctx.decodeAudioData(data), () => id === generation)
      if (!result) throw stale()
      adoptBuffer(result, id)
    })
    decoding = job.catch(() => {})
    return job
  }
  const channel = new MessageChannel(), breathers = []
  channel.port1.onmessage = () => breathers.shift()()
  const breathe = () => new Promise(resolve => { breathers.push(resolve); channel.port2.postMessage(0) })

  // Float to Int16 in small steps. Decoded mp3s often peak above 1: those are scaled down and `scale` restores them.
  async function pack(audio, current) {
    const {length, numberOfChannels: count, sampleRate} = audio, STEP = 1 << 17
    const sources = Array.from({length: count}, (_, i) => audio.getChannelData(i))
    // Surround: fold centre and rear into the front pair. Four channels have no centre.
    const extras = c => count < 3 ? [] : count === 4 ? [[2 + c, .5]] : [[2, .7], ...(count > 4 ? [[Math.min(count - 1, (count > 5 ? 4 : 3) + c), .5]] : [])]
    const block = new Float32Array(STEP), outputs = Math.min(2, count), channels = []
    const fill = (c, at, n) => {
      block.set(sources[c].subarray(at, at + n))
      for (const [from, level] of extras(c)) for (let i = 0, s = sources[from]; i < n; i++) block[i] += s[at + i] * level
    }
    let peak = 0
    for (let c = 0; c < outputs; c++) for (let at = 0; at < length; at += STEP) {
      const n = Math.min(STEP, length - at)
      fill(c, at, n)
      for (let i = 0; i < n; i++) { const x = Math.abs(block[i]); if (x > peak) peak = x }
      await breathe()
      if (!current()) return null
    }
    const up = peak > 1 ? 32767 / peak : 32768
    for (let c = 0; c < outputs; c++) {
      const out = new Int16Array(length)
      for (let at = 0; at < length; at += STEP) {
        const n = Math.min(STEP, length - at)
        fill(c, at, n)
        for (let i = 0; i < n; i++) out[at + i] = Math.max(-32768, Math.min(32767, Math.round(block[i] * up)))
        await breathe()
        if (!current()) return null
      }
      channels.push(out)
    }
    if (outputs === 1) channels.push(channels[0])
    return {channels, sampleRate, length, scale: 1 / up}
  }

  function adoptBuffer(result, id) {
    buffer = result
    sourceDuration = buffer.length / buffer.sampleRate
    // The deck gets its own copy; a mono song shares one array for both sides.
    const {channels: [l, r], length, scale} = buffer, left = l.slice(), right = r === l ? left : r.slice()
    const clips = toClips(edit, buffer)
    duration = total(clips) / buffer.sampleRate
    loading = false
    post({type: 'song', song: {left, right, length, scale}, clips, loop: deckLoop(), pos: Math.round(cursor * buffer.sampleRate), seq: ++seq},
      left === right ? [left.buffer] : [left.buffer, right.buffer])
    sent = true
    if (mode !== 'stream') adopt(cursor)
    else if (playing) handover(id)
    else if (!interrupted) adopt(time())     // after a phone call the system resumes the element, so wait for that
    emit('state')
    emit('buffer')
  }
  // Continue on the deck right away from t.
  function adopt(t) {
    const streaming = mode === 'stream'
    mode = 'deck'
    cursor = t
    post({type: 'cancel'})
    post({type: 'stream', on: false})
    post({type: 'seek', pos: Math.round(t * buffer.sampleRate), seq: ++seq})
    post({type: 'play', on: playing})
    retire()
    if (streaming) emit('state')
  }
  // Drop the element once its fade is over.
  function retire() {
    wanted = interrupted = false
    const id = generation
    clearTimeout(pauseTimer)
    pauseTimer = setTimeout(() => { pauseTimer = 0; if (id === generation && mode === 'deck') stopMedia() }, 80)
  }

  // ---- moving from the element to the deck while playing

  let probeId = 0, probing = null
  async function handover(id) {
    const current = () => id === generation && mode === 'stream' && playing
    for (let i = 0; i < 25 && current() && (media.seeking || media.readyState < 3 || media.currentTime < .25); i++) await sleep(60)
    if (!current()) return
    const found = await new Promise(resolve => { probing = {id: ++probeId, resolve}; post({type: 'probe', id: probeId}) })
    if (!current()) return
    const rate = ctx.sampleRate, speed = media.playbackRate
    const guess = (media.currentTime - (ctx.currentTime - found.frame / rate) * speed) * rate
    const pos = align(found.data, buffer, guess, speed, speed !== 1 && media.preservesPitch)
    post({type: 'handover', pos, frame: found.frame, seq: ++seq})
  }
  function receive(m) {
    if (m.type === 'position') {
      lag = m.lag
      if (m.pos !== undefined && m.seq === seq) report = m
    } else if (m.type === 'probe') { if (probing && probing.id === m.id) probing.resolve(m) }
    else if (m.type === 'handed') {
      if (m.seq !== seq || mode !== 'stream') return
      cursor = time()
      mode = 'deck'
      report = null
      retire()
      emit('state')
    } else if (m.type === 'ended' && m.seq === seq && mode === 'deck' && playing) finish()
  }

  // The element's clock is only good to some tens of milliseconds. Compare what it played with the decoded song to find
  // the exact source sample at the end of `heard`. Stretched sound has a different waveform, so loudness is compared then.
  function align(heard, song, guess, speed, stretched) {
    const rate = song.sampleRate, size = stretched ? Math.round(rate * .001) : 8, [left, right] = song.channels
    const points = Math.floor(Math.min(heard.length, rate * (stretched ? .5 : .17)) / size), reach = Math.ceil(rate * .35 / size)
    if (points < 60) return guess
    const squeeze = (read, count) => {
      const out = new Float32Array(count)
      let sum = 0
      for (let i = 0; i < count; i++) {
        for (let k = i * size, end = k + size; k < end; k++) out[i] += stretched ? Math.abs(read(k) - read(k - 1)) : read(k)
        sum += out[i]
      }
      if (stretched) for (let i = 0; i < count; i++) out[i] -= sum / count
      return out
    }
    const skip = heard.length - points * size, a = squeeze(i => heard[skip + i] || 0, points)
    const before = Math.ceil(points * speed) + reach + 2, origin = Math.round(guess) - before * size
    const b = squeeze(i => { const j = origin + i; return j >= 0 && j < song.length ? (left[j] + right[j]) / 65536 : 0 }, before + reach + 2)
    let energy = 0, best = 0, at = 0
    for (const v of a) energy += v * v
    if (energy < 1e-7 * points) return guess
    for (let shift = -reach; shift <= reach; shift++) {
      let dot = 0, other = 1e-9
      for (let i = 0; i < points; i++) {
        const x = before + shift - (points - i) * speed, j = Math.floor(x), v = b[j] + (x - j) * (b[j + 1] - b[j])
        dot += a[i] * v
        other += v * v
      }
      const score = dot / Math.sqrt(energy * other) * (1 - .1 * Math.abs(shift) / reach)
      if (score > best) { best = score; at = shift }
    }
    if (best < (stretched ? .4 : .6)) return guess
    const pos = Math.round(guess) + at * size
    if (speed !== 1) return pos
    let top = -Infinity, fine = 0
    for (let d = -size * 2, n = Math.min(4096, heard.length); d <= size * 2; d++) {
      let dot = 0
      for (let i = 1; i <= n; i++) { const j = pos + d - i; if (j >= 0 && j < song.length) dot += heard[heard.length - i] * (left[j] + right[j]) }
      if (dot > top) { top = dot; fine = d }
    }
    return pos + fine
  }

  // ---- performance effects

  let spin
  const fx = {
    roll: seconds => { if (mode === 'deck') post({type: 'roll', length: Math.max(0, seconds || 0) * ctx.sampleRate}) },
    reverse: on => { if (mode === 'deck') post({type: 'reverse', on: !!on}) },
    brake(on) {
      if (mode !== 'stream') return post({type: 'brake', on: !!on})
      // The element can be slowed as well, though not quite to a standstill.
      clearInterval(spin)
      const speed = rates(params).speed, goal = on ? .07 : speed, step = speed * (on ? -.035 : .08)
      media.preservesPitch = false
      if (!on && playing) post({type: 'stream', on: true})
      spin = setInterval(() => {
        if (mode !== 'stream') return clearInterval(spin)
        const next = on ? Math.max(goal, media.playbackRate + step) : Math.min(goal, media.playbackRate + step)
        media.playbackRate = next
        if (next !== goal) return
        clearInterval(spin)
        if (on) post({type: 'stream', on: false}); else sendRates()
      }, 30)
    },
    filter: x => { if (graph) graph.filter(x) },
    echoOut: on => { if (graph) graph.echoOut(!!on) }
  }

  // ---- metering and recording

  let wave = null, loudness = 0, recording = null
  function meter(bytes) { if (analyser) analyser.getByteFrequencyData(bytes); else bytes.fill(0) }
  function level() {
    if (!analyser || ctx.state !== 'running') return loudness *= .8
    wave ||= new Float32Array(1024)
    analyser.getFloatTimeDomainData(wave)
    let sum = 0
    for (const x of wave) sum += x * x
    const now = Math.min(1, Math.sqrt(sum / wave.length) * 2.5)
    loudness += (now - loudness) * (now > loudness ? .5 : .12)
    return loudness
  }
  function startRecording() {
    if (!graph || recording) return false
    recording = {left: [], right: []}
    clearTimeout(sleepTimer)
    if (ctx.state !== 'running') ctx.resume().catch(() => {})
    graph.master.port.postMessage({record: true})
    return true
  }
  function stopRecording() {
    if (recording) graph.master.port.postMessage({record: false})
    if (!playing) sleepSoon()
  }
  function tape({left, right, last}) {
    if (!recording) return
    recording.left.push(left)
    recording.right.push(right)
    if (!last) return
    const glue = parts => {
      const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
      let at = 0
      for (const p of parts) { out.set(p, at); at += p.length }
      return out
    }
    const channels = [glue(recording.left), glue(recording.right)]
    recording = null
    emit('recorded', {channels, sampleRate: ctx.sampleRate})
  }

  return {
    DECK_LIMIT, defaults, params, state, fx,
    get context() { return ctx },
    get buffer() { return buffer },
    get edit() { return edit },
    get recording() { return !!recording },
    get loop() { return loop },
    set loop(value) { setLoop(value) },
    get aux() { return aux },                // GainNode for ambience: past the song effects, before limiter, meter and tape
    get auxActive() { return auxActive },
    set auxActive(on) { setAuxActive(on) },
    on(name, fn) { (listeners[name] ||= []).push(fn) },
    off(name, fn) { listeners[name] = (listeners[name] || []).filter(f => f !== fn) },
    init, load, play, pause, toggle, seek, set, setEdit, meter, level, startRecording, stopRecording,
    addWorklets,                             // await this on a context before buildGraph
    buildGraph: roomtoneGraph.build,
    offline: {toClips, join, total, rates, breathe, tail: roomtoneGraph.tail}   // for Exporter
  }
})()
