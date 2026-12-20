'use strict'
// Player state: sound settings, queue, loops, markers and edits. No markup here beyond sheets.

// ---------- Sound settings ----------
let params = structuredClone(Engine.defaults)
{
  const saved = store.get('params', {})
  for (const k in params) if (typeof saved[k] === typeof params[k]) params[k] = saved[k]
  if (!Array.isArray(params.eq) || params.eq.length !== 10) params.eq = [...Engine.defaults.eq]
  if (!Spaces.byId(params.space)) params.space = 'studio'
}
const watchers = new Set()   // refresh functions of the controls on screen
const isDefault = key => JSON.stringify(params[key]) === JSON.stringify(Engine.defaults[key])
const cleanSound = () => ({...structuredClone(Engine.defaults), volume: params.volume})

let paramTimer
function set(changes) {
  params = {...params, ...changes}
  Engine.set(changes)
  refreshControls()
  clearTimeout(paramTimer)
  paramTimer = setTimeout(saveParams, 400)
}
function saveParams() {
  store.set('params', track.remember ? track.before : params)
  if (track.remember) saveMix()
}

// ---------- Queue ----------
let queue = [], index = -1, unshuffled = null
let shuffle = store.get('shuffle', false), repeat = store.get('repeat', 0)
const track = {
  song: null, peaks: null, edit: null, duration: 0, loop: null, markers: [], beats: null, key: null,
  pendingA: null, version: 0, remember: false, before: null
}
let undo = [], redo = []
let loadId = 0, scrub = null, wantPlay = false, restoreAt = null
let lazy = false     // the song is shown, but the engine has not been asked to load it yet
const bump = () => { track.version++ }
const position = () => scrub ?? restoreAt ?? (lazy ? 0 : Engine.state.time)

let listened = 0, listenedId = null, lastTick = performance.now()
function tally() {
  const now = performance.now()
  if (Engine.state.playing && track.song && !lazy) {
    if (listenedId !== track.song.id) flushListen()
    listenedId = track.song.id
    // Background timers may be throttled to once a minute.
    listened += Math.min(65, (now - lastTick) / 1000)
  }
  lastTick = now
}
function flushListen() {
  if (listenedId && listened >= 20) Library.notePlay(listenedId, Math.round(listened))
  listened = 0
  listenedId = null
}

function playSongs(songs, at = 0, shuffled = false) {
  if (!songs.length) return
  queue = songs.slice()
  unshuffled = null
  if (shuffled) { shuffle = true; store.set('shuffle', true) }
  index = shuffled ? Math.floor(Math.random() * queue.length) : at
  if (shuffle) applyShuffle()
  load(queue[index], true)
}
function applyShuffle() {
  unshuffled = queue.slice()
  const [now] = queue.splice(index, 1)
  for (let i = queue.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [queue[i], queue[j]] = [queue[j], queue[i]]
  }
  queue.unshift(now)
  index = 0
}
function toggleShuffle() {
  shuffle = !shuffle
  store.set('shuffle', shuffle)
  if (queue.length && shuffle) applyShuffle()
  else if (unshuffled) {
    const now = queue[index], added = queue.filter(s => !unshuffled.includes(s))
    queue = [...unshuffled, ...added]
    index = Math.max(0, queue.indexOf(now))
    unshuffled = null
  }
  playerView()
  saveSession()
}
// Takes a deleted song out of the queue. If it was playing, the next one takes over.
function dropSong(id) {
  const keep = s => s.id !== id, current = track.song?.id === id, playing = !lazy && Engine.state.playing
  index -= queue.slice(0, Math.max(0, index)).filter(s => !keep(s)).length
  queue = queue.filter(keep)
  unshuffled = unshuffled && unshuffled.filter(keep)
  if (!current) return saveSession()
  if (queue.length) {
    const more = index < queue.length
    if (!more) index = 0
    return load(queue[index], playing && more)
  }
  tally()
  flushListen()
  loadId++
  Engine.pause()
  Engine.loop = null
  if (track.remember) params = track.before
  Object.assign(track, {song: null, peaks: null, edit: null, duration: 0, loop: null, markers: [], beats: null, key: null, pendingA: null, remember: false})
  Engine.set(params)
  index = -1
  undo = []
  redo = []
  scrub = restoreAt = null
  wantPlay = false
  lazy = true
  bump()
  store.set('session', null)
  playerView(); panelRefresh(); refreshControls(); spacesView(); tellHost()
}
function step(d) {
  if (!queue.length) return
  if (d < 0 && position() > 4) return seek(0)
  index = (index + d + queue.length) % queue.length
  load(queue[index], true)
}

async function load(song, autoplay, at = 0) {
  tally()
  flushListen()
  saveMix()
  if (track.remember) params = track.before
  const id = ++loadId, mix = Library.getMix(song.id) || {}
  Object.assign(track, {
    song, peaks: null, edit: mix.edit || null, loop: mix.loop || null, markers: mix.markers || [],
    duration: mix.edit ? Edits.duration(mix.edit) : song.seconds || 0,
    beats: mix.bpm || null, key: mix.key || null, pendingA: null, remember: !!mix.params, before: params
  })
  if (mix.params) {
    params = {...structuredClone(Engine.defaults), ...mix.params, volume: params.volume}
    if (!Spaces.byId(params.space)) params.space = 'studio'
  }
  Engine.set(params)
  undo = []
  redo = []
  scrub = null
  trainer.count = 0
  restoreAt = at || null
  wantPlay = autoplay
  lazy = !autoplay
  bump()
  playerView(); markLive(); panelRefresh(); refreshControls(); spacesView()
  saveSession()
  Library.getAnalysis(song.id).then(saved => {
    if (id === loadId && saved?.peaks?.max && !track.peaks) { track.peaks = saved.peaks; bump() }
  }, () => {})
  if (lazy) return Engine.pause()
  try {
    await Engine.init()
    if (id !== loadId) return
    Engine.loop = null
    await Engine.load({id: song.id, url: song.url}, {edit: track.edit, autoplay: !at})
    if (id !== loadId) return
    Engine.loop = track.loop
    if (at) { Engine.seek(at); Engine.play() }
    restoreAt = null
  } catch (error) {
    if (id === loadId && error?.name !== 'AbortError') failed()
  }
}
function failed() {
  wantPlay = false
  restoreAt = null
  playerView()
  toast('This file could not be played')
}
function toggle() {
  if (!track.song) {
    if (Library.songs.length) playSongs(Library.sort(Library.songs, 'title'))
    else go('library')
  } else if (lazy) load(track.song, true, restoreAt || 0)
  else Engine.toggle()
}
function seek(t, done = true) {
  t = clamp(t, 0, Math.max(0, track.duration - .05))
  if (lazy) { restoreAt = t; return }
  scrub = done ? null : t
  if (done) Engine.seek(t)
}

Engine.on('state', () => {
  const s = Engine.state
  if (!lazy && s.duration) track.duration = s.duration
  if (!s.loading) wantPlay = s.playing
  playerView()
  tellHost()
})
Engine.on('ended', () => {
  tally()
  flushListen()
  if (repeat === 1) { Engine.seek(0); Engine.play() }
  else if (index < queue.length - 1) step(1)
  else if (repeat === 2) { index = 0; load(queue[0], true) }
})
Engine.on('error', () => { if (track.song && !lazy) failed() })
Engine.on('buffer', analyse)

async function analyse() {
  const id = loadId, buffer = Engine.buffer, current = () => id === loadId
  if (!buffer || !track.song || lazy) return
  track.edit ||= Edits.whole(buffer.length / buffer.sampleRate)
  track.duration = Edits.duration(track.edit)
  bump()
  panelRefresh()
  try {
    if (!track.peaks) {
      const peaks = await Analysis.peaks(buffer)
      if (!current()) return
      track.peaks = peaks
      bump()
      Library.setAnalysis(track.song.id, {peaks})
    }
    if (!track.beats) {
      const tempo = await Analysis.tempo(buffer)
      if (!current()) return
      if (tempo?.bpm > 0 && tempo.confidence > .05) track.beats = {bpm: tempo.bpm, offset: tempo.offset}
      bump()
      factsView()
    }
    if (!track.key) {
      const key = await Analysis.key(buffer)
      if (!current()) return
      track.key = key
    }
    saveMix()
    factsView()
    panelRefresh()
  } catch (error) { console.warn('Analysis failed', error) }
}

// ---------- Remembering ----------
function saveMix() {
  if (!track.song) return
  const whole = !track.edit || Edits.isWhole(track.edit, Engine.state.sourceDuration || track.duration)
  const mix = {}
  if (!whole) mix.edit = track.edit
  if (track.loop) mix.loop = track.loop
  if (track.markers.length) mix.markers = track.markers
  if (track.beats) mix.bpm = track.beats
  if (track.key) mix.key = track.key
  if (track.remember) mix.params = params
  Library.setMix(track.song.id, Object.keys(mix).length ? mix : null)
}
let mixTimer
function saveMixSoon() {
  const id = loadId
  clearTimeout(mixTimer)
  mixTimer = setTimeout(() => id === loadId && saveMix(), 600)
}
function saveSession() {
  if (!track.song) return
  const from = Math.max(0, index - 50)
  store.set('session', {queue: queue.slice(from, from + 500).map(s => s.id), at: index - from, t: position()})
}
// The notification controls the music and the ambience together.
let resumeAmbience = false
function pauseAll() {
  resumeAmbience = Ambience.playing
  Engine.pause()
  if (resumeAmbience) Ambience.pause()
}
function tellHost() {
  if (Ambience.playing && !Engine.state.playing)
    return Host.nowPlaying({id: '', title: 'Ambience', artist: Ambience.names.join(', '), album: '', duration: 0, position: 0, playing: true, speed: 1, mode: 'deck'})
  if (!track.song || lazy) return Host.nowPlaying(resumeAmbience ? {id: '', title: 'Ambience', artist: '', album: '', duration: 0, position: 0, playing: false, speed: 1, mode: 'deck'} : null)
  Host.nowPlaying({id: track.song.id, title: track.song.title, artist: track.song.artist, album: track.song.album,
    duration: track.duration, position: position(), playing: Engine.state.playing, speed: params.speed})
}
Host.onCommand = command => {
  if (command === 'play') {
    if (resumeAmbience) Ambience.resume()
    if (!Engine.state.playing && track.song && !(resumeAmbience && lazy)) toggle()
    resumeAmbience = false
  } else if (command === 'pause' || command === 'stop') pauseAll()
  else if (command === 'next') step(1)
  else if (command === 'previous') step(-1)
  else if (command.startsWith('seek:') && isFinite(command.slice(5))) seek(+command.slice(5))
}

// ---------- Loop and markers ----------
function snapTime(t) {
  if (!store.get('snap', true) || !track.beats || !track.edit) return t
  const beat = 60 / track.beats.bpm, src = Edits.toSource(track.edit, t)
  const near = Edits.fromSource(track.edit, track.beats.offset + Math.round((src - track.beats.offset) / beat) * beat)
  // In a repeated part the first match can be far away. Keep the exact time then.
  return near !== null && Math.abs(near - t) <= beat ? near : t
}
function setLoop(loop, save = true) {
  track.loop = loop
  track.pendingA = null
  trainer.count = 0
  if (!lazy) Engine.loop = loop
  bump()
  if (save) { saveMixSoon(); panelRefresh() }
}
function markA() {
  if (!track.song) return
  const t = snapTime(position())
  if (track.loop && t < track.loop.end - .05) return setLoop({start: t, end: track.loop.end})
  setLoop(null)
  track.pendingA = t
  bump()
  panelRefresh()
}
function markB() {
  if (!track.song) return
  const t = snapTime(position()), start = track.loop?.start ?? track.pendingA ?? 0
  if (t - start > .05) setLoop({start, end: t})
  else toast('B has to come after A')
}
function loopBeats(n) {
  const start = track.loop?.start ?? track.pendingA ?? snapTime(position())
  setLoop({start, end: Math.min(track.duration, start + n * 60 / track.beats.bpm)})
}
function setMarkers(list) {
  track.markers = list.sort((a, b) => a.t - b.t)
  bump()
  saveMixSoon()
  panelRefresh()
}
async function addMarker() {
  if (!track.song) return
  const t = snapTime(position()), id = loadId
  const name = await ask('Marker name', String(track.markers.length + 1), {ok: 'Add'})
  if (name && id === loadId) setMarkers([...track.markers, {t, name: name.slice(0, 24)}])
}
function markerMenu(marker) {
  const replace = m => setMarkers(track.markers.flatMap(x => x === marker ? m : [x]))
  openSheet(marker.name + ' at ' + clock(marker.t),
    choice('Jump here', () => seek(marker.t)),
    choice('Loop from here to the next marker', () => {
      const next = track.markers.find(m => m.t > marker.t + .05)
      setLoop({start: marker.t, end: next?.t ?? track.duration})
    }),
    choice('Rename', async () => { const name = await ask('Marker name', marker.name); if (name) replace([{...marker, name: name.slice(0, 24)}]) }),
    choice('Delete', () => replace([])))
}

// Raises the tempo a little every few times round the loop.
const trainer = {on: false, count: 0, every: 2, by: 5, to: 100, last: 0}
function watchLoop() {
  const t = Engine.state.time
  const wrapped = track.loop && trainer.last - t > (track.loop.end - track.loop.start) * .6
  trainer.last = t
  if (!trainer.on || !wrapped || !Engine.state.playing || scrub !== null) return
  const now = Math.round(params.speed * 100)
  if (++trainer.count % trainer.every === 0 && now < trainer.to) set({speed: Math.min(trainer.to, now + trainer.by) / 100})
}

// ---------- Edits ----------
function applyEdit(next, loop = null) {
  if (!next.clips.length) return toast('That would remove the whole song')
  undo.push({edit: track.edit, markers: track.markers, loop: track.loop})
  if (undo.length > 100) undo.shift()
  redo = []
  const move = t => Edits.fromSource(next, Edits.toSource(track.edit, t))
  const markers = track.markers.map(m => ({...m, t: move(m.t)})).filter(m => m.t !== null)
  restore({edit: next, markers, loop}, move(position()))
}
function restore(state, at = null) {
  track.edit = state.edit
  track.markers = state.markers
  track.duration = Edits.duration(state.edit)
  const here = clamp(at ?? position(), 0, Math.max(0, track.duration - .05))
  Engine.loop = null
  Engine.setEdit(state.edit)
  Engine.seek(here)
  setLoop(state.loop)
}
function history(from, to) {
  if (!from.length) return
  to.push({edit: track.edit, markers: track.markers, loop: track.loop})
  restore(from.pop())
}
