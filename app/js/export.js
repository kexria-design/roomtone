// Renders a song with its edit and effects faster than real time, and encodes the result as WAV or MP3.
const Exporter = (() => {
  'use strict'

  // Part of an edit, as a new clip list starting at 0
  function trim(clips, from, to, buffer) {
    const out = []
    for (const c of clips) {
      const a = Math.max(0, from - c.at), b = Math.min(c.length, to - c.at)
      if (b <= a) continue
      const part = {...c, at: Math.max(0, c.at - from), length: b - a}
      if (c.reverse) { part.start = c.end - b; part.end = c.end - a }
      else { part.start = c.start + a; part.end = c.start + b }
      part.fadeIn = a ? 0 : Math.min(c.fadeIn, b - a)
      part.fadeOut = b < c.length ? 0 : Math.min(c.fadeOut, b - a)
      out.push(part)
    }
    return Engine.offline.join(out, buffer)
  }

  // Loops every ambience buffer under the whole export, fading over its last second.
  function addAmbience(ctx, graph, ambience, seconds) {
    for (const {buffer, gain = 1} of ambience) {
      const source = new AudioBufferSourceNode(ctx, {buffer, loop: true}), level = new GainNode(ctx, {gain})
      source.connect(level)
      level.connect(graph.master)
      level.gain.setValueAtTime(gain, Math.max(0, seconds - 1))
      level.gain.linearRampToValueAtTime(0, seconds)
      source.start()
    }
  }

  async function render({buffer, params, edit = null, range = null, tail = true, ambience = [], onProgress = () => {}}) {
    const {toClips, total, rates, tail: tailOf} = Engine.offline, rate = buffer.sampleRate
    ambience = (ambience || []).filter(a => a.buffer && a.gain !== 0)
    // The volume knob is for listening, not for the file.
    params = {...Engine.defaults, ...params, volume: 100}
    let clips = toClips(edit, buffer)
    if (range) clips = trim(clips, Math.round(range.start * rate), Math.round(range.end * rate), buffer)
    if (!total(clips)) throw Error('Nothing to export')
    const rateMessage = {...rates(params), now: true}
    const body = Math.round(total(clips) / rateMessage.speed), ring = tail ? Math.round(await tailOf(params, rate) * rate) : 0
    const SPARE = 8192                       // room for the latency of the effects
    const ctx = new OfflineAudioContext(2, body + ring + SPARE, rate)
    await Engine.addWorklets(ctx)
    const {channels: [left, right], length, scale = 1 / 32768} = buffer
    const deck = new AudioWorkletNode(ctx, 'roomtone-deck', {
      outputChannelCount: [2],
      processorOptions: {offline: true, messages: [
        {type: 'song', song: {left, right, length, scale}, clips, loop: null, pos: 0, seq: 0}, rateMessage, {type: 'play', on: true}
      ]}
    })
    deck.port.onmessage = ({data}) => { if (data.frame) onProgress(Math.min(1, data.frame / ctx.length)) }
    const graph = Engine.buildGraph(ctx, params)
    deck.connect(graph.input)
    graph.output.connect(ctx.destination)
    await graph.ready
    const start = graph.latency
    addAmbience(ctx, graph, ambience, (start + body + ring) / rate)
    const result = await ctx.startRendering()
    deck.port.close()

    const all = [0, 1].map(c => result.getChannelData(c).subarray(start))
    let end = body + ring
    const quiet = 10 ** (-72 / 20)
    while (end > body && Math.abs(all[0][end - 1]) < quiet && Math.abs(all[1][end - 1]) < quiet) end--
    const fade = Math.min(end >> 1, Math.round(rate * (end > body ? .05 : .003)))
    const channels = all.map(c => {
      const out = c.slice(0, end)
      if (end > body || !tail) for (let i = 0; i < fade; i++) out[end - 1 - i] *= i / fade
      return out
    })
    onProgress(1)
    return {channels, sampleRate: rate}
  }

  // Runs in a worker, or on the main thread where the worker cannot load lamejs. Returns an encoder fed block by block.
  function encoder({format, kbps, rate}) {
    const toInt = (x, dither) => {
      x = x * 32768 + (dither && x ? Math.random() - Math.random() : 0)
      return x > 32767 ? 32767 : x < -32768 ? -32768 : Math.round(x)
    }
    if (format === 'wav') return {
      block(l, r) {
        const out = new Int16Array(l.length * 2)
        for (let i = 0; i < l.length; i++) { out[i * 2] = toInt(l[i], true); out[i * 2 + 1] = toInt(r[i], true) }
        return out
      },
      end: () => null
    }
    const mp3 = new lamejs.Mp3Encoder(2, rate, kbps)
    return {
      block(l, r) {
        const a = new Int16Array(l.length), b = new Int16Array(l.length)
        for (let i = 0; i < l.length; i++) { a[i] = toInt(l[i]); b[i] = toInt(r[i]) }
        return mp3.encodeBuffer(a, b).slice()
      },
      end: () => mp3.flush().slice()
    }
  }
  const workerBody = `() => {
    const encoder = ${encoder}
    let current
    onmessage = ({data}) => {
      if (data.start) { current = encoder(data.start); postMessage({}); return }
      const out = data.end ? current.end() : current.block(data.l, data.r)
      postMessage({out}, out ? [out.buffer] : [])
    }
  }`

  function openWorker(format) {
    if (format === 'mp3') return roomtoneWorker('lamejs.js', workerBody)
    try {
      const url = URL.createObjectURL(new Blob([`(${workerBody})()`], {type: 'text/javascript'}))
      setTimeout(() => URL.revokeObjectURL(url), 10000)
      return new Worker(url)
    } catch { return null }
  }

  async function encode({channels, sampleRate}, {format = 'wav', kbps = 320, onProgress = () => {}} = {}) {
    if (format !== 'wav' && format !== 'mp3') throw Error('Unknown format ' + format)
    const [left, right = left] = channels, length = left.length, settings = {format, kbps, rate: sampleRate}, parts = []
    let worker = openWorker(format), local = null
    const ask = (message, transfer = []) => new Promise((resolve, reject) => {
      worker.onmessage = e => resolve(e.data.out)
      worker.onerror = e => { e.preventDefault(); reject(Error(e.message || 'Encoder failed')) }
      worker.postMessage(message, transfer)
    })
    if (worker) try { await ask({start: settings}) } catch { worker.terminate(); worker = null }
    if (!worker) local = encoder(settings)
    const STEP = 1152 * (worker ? 64 : 8)    // whole mp3 frames; small steps keep the page alive without a worker
    try {
      for (let at = 0; at < length; at += STEP) {
        const l = left.slice(at, at + STEP), r = right.slice(at, at + STEP)
        parts.push(worker ? await ask({l, r}, [l.buffer, r.buffer]) : local.block(l, r))
        if (!worker) await Engine.offline.breathe()
        onProgress(Math.min(1, (at + STEP) / length))
      }
      const last = worker ? await ask({end: true}) : local.end()
      if (last) parts.push(last)
    } finally { if (worker) worker.terminate() }
    if (format === 'mp3') return new Blob(parts, {type: 'audio/mpeg'})

    const head = new DataView(new ArrayBuffer(44)), bytes = length * 4
    const text = (at, s) => { for (let i = 0; i < s.length; i++) head.setUint8(at + i, s.charCodeAt(i)) }
    text(0, 'RIFF'); head.setUint32(4, 36 + bytes, true); text(8, 'WAVEfmt ')
    head.setUint32(16, 16, true); head.setUint16(20, 1, true); head.setUint16(22, 2, true)
    head.setUint32(24, sampleRate, true); head.setUint32(28, sampleRate * 4, true)
    head.setUint16(32, 4, true); head.setUint16(34, 16, true)
    text(36, 'data'); head.setUint32(40, bytes, true)
    return new Blob([head, ...parts], {type: 'audio/wav'})
  }

  return {render, encode}
})()
