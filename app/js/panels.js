'use strict'
// The panels under the waveform: Speed, Tone, Effects, Edit, Live, Lyrics, and the export sheet.

const param = (key, label, options) => control(label, () => params[key], v => set({[key]: v}),
  {min: 0, max: 100, step: 1, fmt: percent, reset: Engine.defaults[key], ...options})

const PANELS = {Speed: speedPanel, Tone: tonePanel, Effects: effectsPanel, Edit: editPanel, Live: livePanel, Lyrics: lyricsPanel}
let panel = 'Speed', panelTick = null
function showPanel(name) {
  panel = name
  tabs($('panels'), Object.keys(PANELS), name, showPanel)
  panelRefresh()
  $('panel').scrollTop = 0
}
function panelRefresh() {
  // Rebuilding under a finger would drop the drag.
  if (padHeld) return
  watchers.clear()
  panelTick = null
  const root = $('panel'), top = root.scrollTop
  root.replaceChildren(...[PANELS[panel]()].flat(3).filter(Boolean))
  root.scrollTop = top
  for (const row of document.querySelectorAll('#panel .row, #spaceControls .row')) if (row.refresh) watchers.add(row.refresh)
}

// ---------- Speed ----------
const tune = () => +(params.pitch - Math.round(params.pitch)).toFixed(3)
function loopRow() {
  const {loop, beats, song} = track, snap = store.get('snap', true)
  const a = button('A', markA, loop || track.pendingA !== null ? 'set' : '', {'aria-label': 'Set loop start here'})
  const b = button('B', markB, loop ? 'set' : '', {'aria-label': 'Set loop end here'})
  const clear = el('button', {class: 'icon reset', 'aria-label': 'Clear loop', onclick: () => setLoop(null)}, icon('close'))
  a.disabled = b.disabled = !song
  clear.disabled = !loop && track.pendingA === null
  return el('div', {class: 'row loop'},
    el('div', {class: 'head'}, el('span', {text: 'Loop'}), el('div', {class: 'ab'}, a, b), clear),
    song && el('div', {class: 'chips'},
      beats && chip('Snap to beat', snap, () => { store.set('snap', !snap); panelRefresh() }),
      loop && chip('Half', null, () => setLoop({start: loop.start, end: (loop.start + loop.end) / 2})),
      loop && chip('Double', null, () => setLoop({start: loop.start, end: Math.min(track.duration, loop.end * 2 - loop.start)})),
      beats && [4, 8, 16, 32].map(n => chip(n + ' beats', null, () => loopBeats(n))),
      chip('Add marker', null, addMarker),
      track.markers.map(m => chip(m.name, null, () => seek(m.t)))))
}
function speedPanel() {
  const t = trainer, change = fn => () => { fn(); t.count = 0; panelRefresh() }
  return [
    control('Tempo', () => params.speed * 100, v => set({speed: +(v / 100).toFixed(3)}), {min: 25, max: 300, fmt: percent, reset: 100, centre: 100}),
    control('Pitch', () => Math.round(params.pitch), v => set({pitch: clamp(Math.round(v) + tune(), -12, 12)}), {min: -12, max: 12, fmt: v => signed(v), centre: 0}),
    control('Tune', tune, v => set({pitch: clamp(Math.round(params.pitch) + v, -12, 12)}), {min: -.49, max: .49, step: .01, fmt: v => signed(v, 2), centre: 0}),
    loopRow(),
    el('div', {class: 'chips', style: 'padding-top:12px'},
      chip('Vinyl: pitch follows tempo', params.vinyl, () => { set({vinyl: !params.vinyl}); panelRefresh() }),
      chip('Speed trainer', t.on, change(() => t.on = !t.on)),
      t.on && [
        chip(`+${t.by}%`, null, change(() => t.by = {2: 5, 5: 10, 10: 2}[t.by])),
        chip(`every ${plural(t.every, 'loop')}`, null, change(() => t.every = t.every % 4 + 1)),
        chip(`up to ${t.to}%`, null, change(() => t.to = t.to >= 130 ? 80 : t.to + 10))]),
    t.on && note('Set a loop and play. The tempo rises by itself as you go round.')]
}

// ---------- Tone ----------
const BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
const CURVES = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], Bass: [5, 5, 4, 2, 0, 0, 0, 0, 0, 0], Voice: [-4, -3, -2, 0, 2, 4, 4, 2, 0, -1],
  Loud: [5, 4, 1, 0, -1, 0, 0, 1, 3, 4], Bright: [0, 0, 0, 0, 0, 0, 1, 3, 4, 5], Warm: [2, 2, 3, 2, 1, 0, -1, -2, -3, -3],
  Electronic: [5, 4, 1, -1, -2, 0, 1, 2, 4, 4], 'Small speaker': [-8, -6, 0, 3, 2, 0, 0, 1, 2, 1]
}
function equaliser() {
  const cols = BANDS.map((f, i) => {
    const gain = el('em'), bar = el('i', {}, el('u')), name = f < 1000 ? String(f) : f / 1000 + 'k'
    const col = el('div', {role: 'slider', tabindex: 0, 'aria-label': f + ' hertz', 'aria-valuemin': -12, 'aria-valuemax': 12}, gain, bar, name)
    col.put = v => set({eq: params.eq.map((x, j) => j === i ? clamp(v, -12, 12) : x)})
    col.bar = bar
    col.onkeydown = e => {
      const d = {ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1}[e.key]
      if (d) { e.preventDefault(); col.put(params.eq[i] + d) }
    }
    col.refresh = () => {
      const v = params.eq[i], y = 50 - v / 12 * 46
      gain.textContent = signed(v, v % 1 ? 1 : 0)
      col.setAttribute('aria-valuenow', v)
      bar.style.setProperty('--y', y + '%')
      bar.style.setProperty('--top', Math.min(y, 50) + '%')
      bar.style.setProperty('--bottom', 100 - Math.max(y, 50) + '%')
    }
    return col
  })
  const eq = el('div', {id: 'eq'}, cols)
  // One finger can sweep across the bands to draw a curve.
  const paint = e => {
    const box = eq.getBoundingClientRect()
    const col = cols[clamp(Math.floor((e.clientX - box.left - 10) / (box.width - 20) * 10), 0, 9)], r = col.bar.getBoundingClientRect()
    col.put(Math.round((.5 - (e.clientY - r.top) / r.height) / .92 * 48) / 2)
  }
  eq.onpointerdown = e => { eq.setPointerCapture(e.pointerId); paint(e) }
  eq.onpointermove = e => { if (eq.hasPointerCapture(e.pointerId)) paint(e) }
  const refresh = () => cols.forEach(c => c.refresh())
  refresh()
  watchers.add(refresh)
  return eq
}
function tonePanel() {
  const db = {min: -12, max: 12, step: .5, fmt: v => signed(v, v % 1 ? 1 : 0) + ' dB', centre: 0}
  const hz = v => v >= 1000 ? (v / 1000).toFixed(1) + ' kHz' : Math.round(v) + ' Hz'
  return [
    equaliser(),
    el('div', {class: 'chips', style: 'padding-top:10px'}, Object.entries(CURVES).map(([n, c]) => chip(n, null, () => set({eq: [...c]})))),
    param('bass', 'Bass', db),
    param('treble', 'Treble', db),
    param('lowcut', 'Low cut', {min: 20, max: 2000, curve: 'log', fmt: v => v <= 20 ? 'Off' : hz(v)}),
    param('highcut', 'High cut', {min: 200, max: 20000, curve: 'log', centre: 20000, fmt: v => v >= 20000 ? 'Off' : hz(v)}),
    param('width', 'Stereo width', {max: 200, centre: 100}),
    param('balance', 'Balance', {min: -100, centre: 0, fmt: v => v ? Math.abs(v) + (v < 0 ? ' left' : ' right') : 'Centre'}),
    param('volume', 'Volume')]
}

// ---------- Effects ----------
const EFFECT_KEYS = ['vocals', 'echo', 'echoTime', 'echoFeedback', 'echoPingpong', 'orbit', 'drive', 'compress', 'chorus', 'flanger', 'phaser', 'tremolo']
function effectsPanel() {
  const beat = track.beats && 60000 / (track.beats.bpm * params.speed)
  const timed = (name, part) => chip(name, null, () => {
    let ms = beat * part
    while (ms > 1500) ms /= 2
    set({echoTime: Math.round(ms)})
  })
  return [
    param('vocals', 'Vocals', {min: -100, centre: 0, fmt: v => v ? (v < 0 ? 'Remove ' : 'Isolate ') + Math.abs(v) + '%' : 'Normal'}),
    param('echo', 'Echo'),
    param('echoTime', 'Echo time', {min: 40, max: 1500, step: 5, fmt: v => Math.round(v) + ' ms'}),
    param('echoFeedback', 'Echo repeats', {max: 85}),
    el('div', {class: 'chips', style: 'padding-top:10px'},
      chip('Ping pong', params.echoPingpong, () => { set({echoPingpong: !params.echoPingpong}); panelRefresh() }),
      beat && [timed('1 beat', 1), timed('¾ beat', .75), timed('½ beat', .5), timed('¼ beat', .25)]),
    param('orbit', 'Orbit'), param('drive', 'Drive'), param('compress', 'Compress'), param('chorus', 'Chorus'),
    param('flanger', 'Flanger'), param('phaser', 'Phaser'), param('tremolo', 'Tremolo'),
    note('Vocal removal works best when the singer is in the centre of the mix. Orbit needs headphones.'),
    el('div', {class: 'actions'}, button('Reset effects', () => {
      set(Object.fromEntries(EFFECT_KEYS.map(k => [k, Engine.defaults[k]])))
      panelRefresh()
    }))]
}

// ---------- Edit ----------
function editPanel() {
  if (!track.song) return note('Play a song to edit it.')
  if (lazy) return note('Press play to load the song for editing.')
  if (!track.edit || !Engine.buffer) return note((Engine.state.duration || track.duration) > Engine.DECK_LIMIT
    ? `Songs over ${Math.round(Engine.DECK_LIMIT / 60)} minutes play with every effect, but are too long to cut here.`
    : 'Getting the song ready for editing.')
  const {loop, edit} = track
  const tool = (name, op, factor) => {
    const b = button(name, () => applyEdit(Edits[op](edit, loop.start, loop.end, factor)))
    b.disabled = !loop
    return b
  }
  const travel = (name, symbol, from, to) => {
    const b = el('button', {class: 'btn', onclick: () => history(from, to)}, icon(symbol), name)
    b.disabled = !from.length
    return b
  }
  return [
    loopRow(),
    note(loop ? `Selected ${clock(loop.start)} to ${clock(loop.end)}, ${(loop.end - loop.start).toFixed(1)} seconds.` : 'Set A and B to select a part, then choose what to do with it.'),
    el('div', {class: 'tools'},
      tool('Cut out', 'cut'), tool('Keep only', 'keep'), tool('Repeat', 'repeat'), tool('Reverse', 'reverse'), tool('Fade in', 'fadeIn'),
      tool('Fade out', 'fadeOut'), tool('Louder', 'gain', 1.26), tool('Quieter', 'gain', .794), tool('Silence', 'gain', 0)),
    el('div', {class: 'tools'}, travel('Undo', 'undo', undo, redo), travel('Redo', 'redo', redo, undo),
      button('Split here', () => applyEdit(Edits.split(edit, snapTime(position())), loop))),
    el('div', {class: 'actions', style: 'padding-top:8px'},
      el('button', {class: 'btn main', onclick: () => exportSheet()}, icon('save'), 'Export'),
      !Edits.isWhole(edit, Engine.state.sourceDuration) && button('Restore original', () => applyEdit(Edits.whole(Engine.state.sourceDuration)))),
    note('Your original file is never changed.')]
}

// ---------- Live ----------
let recording = false, recordStart = 0, padHeld = 0
function holdPad(name, on, off, cls = '') {
  const b = button(name, null, cls)
  let held = false
  const start = () => { if (held || !Engine.state.playing) return; held = true; padHeld++; b.classList.add('held'); on() }
  const stop = () => { if (!held) return; held = false; padHeld--; b.classList.remove('held'); off() }
  b.onpointerdown = e => { b.setPointerCapture(e.pointerId); start() }
  b.onpointerup = b.onpointercancel = b.onlostpointercapture = b.onblur = stop
  b.onkeydown = e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); start() } }
  b.onkeyup = stop
  b.oncontextmenu = e => e.preventDefault()
  return b
}
function livePanel() {
  const fx = Engine.fx, beat = track.beats ? 60 / track.beats.bpm : .5
  const roll = (name, part) => holdPad(name, () => fx.roll(beat * part), () => fx.roll(0))
  const filter = el('div', {id: 'filter', role: 'slider', tabindex: 0, 'aria-label': 'Filter sweep', 'aria-valuemin': -1, 'aria-valuemax': 1, 'aria-valuenow': 0},
    el('span', {text: 'Muffle'}), el('u'), el('span', {text: 'Thin out'}))
  const sweep = x => {
    if (!Engine.context) return
    const centred = Math.abs(x) < .06 ? 0 : x
    filter.style.setProperty('--x', (x + 1) * 50 + '%')
    filter.setAttribute('aria-valuenow', centred.toFixed(2))
    fx.filter(centred)
  }
  const drag = e => { const r = filter.getBoundingClientRect(); sweep(clamp((e.clientX - r.left) / r.width, 0, 1) * 2 - 1) }
  const letGo = () => { filter.style.setProperty('--x', '50%'); filter.setAttribute('aria-valuenow', 0); if (Engine.context) fx.filter(null) }
  filter.onpointerdown = e => { filter.setPointerCapture(e.pointerId); padHeld++; drag(e) }
  filter.onpointermove = e => { if (filter.hasPointerCapture(e.pointerId)) drag(e) }
  filter.onlostpointercapture = () => { padHeld--; letGo() }
  filter.onkeydown = e => {
    const d = {ArrowRight: .1, ArrowLeft: -.1}[e.key]
    if (d) { e.preventDefault(); sweep(clamp(+filter.getAttribute('aria-valuenow') + d, -1, 1)) }
  }
  filter.onblur = letGo
  return [
    note('Hold a pad while the song plays. Let go and it lands back in time.'),
    el('div', {class: 'pads', style: 'padding-top:0'},
      roll('1 beat', 1), roll('½', .5), roll('¼', .25), roll('⅛', .125),
      holdPad('Reverse', () => fx.reverse(true), () => fx.reverse(false)),
      holdPad('Brake', () => fx.brake(true), () => fx.brake(false)),
      holdPad('Echo out', () => fx.echoOut(true), () => fx.echoOut(false), 'wide')),
    filter,
    el('div', {class: 'actions', style: 'padding-top:16px'}, button(recording ? 'Stop and save' : 'Record this performance', toggleRecording, 'btn main'), el('span', {id: 'recTime', class: 'soft'})),
    note('Recording captures what you hear, with every pad, slider and space change you make.')]
}
async function toggleRecording() {
  await Engine.init()
  recording = !recording
  recordStart = performance.now()
  if (recording) Engine.startRecording()
  else Engine.stopRecording()
  panelRefresh()
}
Engine.on('recorded', audio => {
  recording = false
  if (panel === 'Live') panelRefresh()
  if (audio?.channels?.[0]?.length) exportSheet(audio)
  else toast('Nothing was recorded')
})

// ---------- Lyrics ----------
const words = {id: null, found: null, busy: null}
function lyricsPanel() {
  const song = track.song
  if (!song) return note('Play a song to see its lyrics.')
  if (words.id !== song.id) {
    if (words.busy !== song.id) {
      words.busy = song.id
      Library.lyrics(song).catch(() => null).then(found => {
        if (words.busy !== song.id) return
        Object.assign(words, {id: song.id, found: found || {}, busy: null})
        if (panel === 'Lyrics') panelRefresh()
      })
    }
    return note('Looking in the file.')
  }
  const {synced, plain} = words.found
  const put = text => { Library.setLyrics(song.id, text); words.id = null; panelRefresh() }
  const stamp = t => `[${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(2).padStart(5, '0')}]`
  const write = async () => {
    const before = synced?.length ? synced.map(l => stamp(l.t) + l.text).join('\n') : plain || ''
    const text = await ask('Lyrics', before, {long: true, note: 'Paste plain words, or LRC text with times to follow along.'})
    if (text !== null) put(text)
  }
  const attach = () => pickFile('.lrc,.txt,text/plain', async f => put(await f.text()))
  if (!synced?.length && !plain) return el('div', {class: 'empty'}, el('h2', {text: 'No lyrics in this file'}), el('p', {text: 'Add an .lrc file, or paste the words yourself.'}),
    el('div', {class: 'actions', style: 'padding-inline:0'}, button('Choose file', attach, 'btn main'), button('Paste lyrics', write)))

  const box = el('div', {class: 'lyrics'}), more = el('div', {class: 'actions', style: 'padding:24px 0;font-size:16px'}, button('Edit lyrics', write))
  if (!synced?.length) { box.append(el('pre', {text: plain}), more); return box }
  const lines = synced.map(l => button(l.text || '♪', () => {
    const t = track.edit ? Edits.fromSource(track.edit, l.t) : l.t
    if (t !== null) seek(t)
  }, ''))
  box.append(...lines, more)
  let live = -1
  panelTick = t => {
    const src = track.edit ? Edits.toSource(track.edit, t) : t
    const next = synced.findIndex(l => l.t > src + .1), i = (next < 0 ? lines.length : next) - 1
    if (i === live) return
    lines[live]?.classList.remove('live')
    lines[i]?.classList.add('live')
    lines[i]?.scrollIntoView({block: 'center', behavior: live < 0 ? 'auto' : 'smooth'})
    live = i
  }
  return box
}

// ---------- Export ----------
function exportSheet(recorded = null) {
  if (!recorded && (!Engine.buffer || lazy)) return toast(lazy ? 'Press play to load the song first' : 'This song is still loading, or too long to export')
  const pick = {format: store.get('format', 'mp3'), part: 'all', ambience: 'with'}
  const job = recorded ? null : {buffer: Engine.buffer, params: structuredClone(params), edit: track.edit}
  const name = el('input', {type: 'text', 'aria-label': 'File name'})
  name.value = fileName((track.song?.title || 'Roomtone') + (recorded ? ' (live)' : ' (mix)'))
  const chips = (key, options) => {
    const root = el('div', {class: 'chips'})
    const draw = () => root.replaceChildren(...options.map(([v, t]) => chip(t, pick[key] === v, () => { pick[key] = v; draw() })))
    draw()
    return root
  }
  const bar = el('progress', {max: 1, value: 0}), actions = el('div', {class: 'actions'})
  bar.hidden = true
  const status = el('p', {role: 'status', text: recorded
    ? `${clock(recorded.channels[0].length / recorded.sampleRate)} recorded.`
    : 'Saves the song as you hear it, with tempo, effects, space and edits.'})
  const options = el('div', {}, name, chips('format', [['mp3', 'MP3'], ['wav', 'WAV, lossless']]), job && track.loop && chips('part', [['all', 'Whole song'], ['loop', 'A to B only']]), job && Ambience.playing && chips('ambience', [['with', 'With ambience'], ['without', 'Song only']]))
  const range = track.loop

  async function run() {
    store.set('format', pick.format)
    sheetLocked = true
    options.hidden = true
    bar.hidden = false
    actions.replaceChildren()
    try {
      status.textContent = 'Rendering'
      const audio = recorded || await Exporter.render({...job, ambience: pick.ambience === 'with' ? await Ambience.layers() : [], range: pick.part === 'loop' ? range : null, tail: true, onProgress: p => bar.value = p * .6})
      status.textContent = 'Encoding'
      const blob = await Exporter.encode(audio, {format: pick.format, kbps: 320, onProgress: p => bar.value = .6 + p * .35})
      status.textContent = 'Saving'
      const place = await Host.save(blob, fileName(name.value) + '.' + pick.format, p => bar.value = .95 + (p || 0) * .05)
      status.textContent = 'Saved to ' + place
      actions.replaceChildren(...[Host.native && button('Share', () => Host.share(place)), button('Done', closeSheet, 'btn main')].filter(Boolean))
      Library.scan(true)
    } catch (error) {
      console.error(error)
      status.textContent = 'The export did not finish. Check your free space and try again.'
      options.hidden = false
      actions.replaceChildren(button('Close', closeSheet), button('Try again', run, 'btn main'))
    } finally {
      sheetLocked = false
      bar.hidden = true
    }
  }
  actions.append(button('Cancel', closeSheet), button('Export', run, 'btn main'))
  openSheet(recorded ? 'Save recording' : 'Export', status, options, bar, actions)
}
