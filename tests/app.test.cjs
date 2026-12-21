// Drives the whole app in headless Chrome with generated songs. SHOTS=<folder> also saves screenshots.
//   node tests/app.test.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const {spawn} = require('node:child_process')
const {once} = require('node:events')
const wait = require('node:timers/promises').setTimeout

const ROOT = path.join(__dirname, '..', 'app')
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const TYPES = {'.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2'}
const shots = process.env.SHOTS

// ---------- In the page ----------
function setup() {
  window.until = async (check, label, ms = 30000) => {
    const end = performance.now() + ms
    while (performance.now() < end) { const v = await check(); if (v) return v; await new Promise(r => setTimeout(r, 30)) }
    throw Error('Timed out waiting for ' + label)
  }
  window.same = (a, b, slack, label) => { if (!(Math.abs(a - b) <= slack)) throw Error(`${label}: ${a} is not ${b}`) }
  window.tap = (root, text) => {
    const b = [...document.querySelectorAll(root + ' button')].find(x => x.textContent.trim().startsWith(text) || x.getAttribute('aria-label') === text)
    if (!b) throw Error(`No button "${text}" in ${root}`)
    if (b.disabled) throw Error(`Button "${text}" is disabled`)
    b.click()
  }
  // Four-on-the-floor kick, hats and a chord loop in A minor at 120 BPM.
  window.song = (name, seconds, shift) => {
    const rate = 44100, n = rate * seconds, v = new DataView(new ArrayBuffer(44 + n * 4))
    const text = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)))
    text(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); text(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true)
    v.setUint32(24, rate, true); v.setUint32(28, rate * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); text(36, 'data'); v.setUint32(40, n * 4, true)
    const chords = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]]
    for (let i = 0; i < n; i++) {
      const t = i / rate, beat = t % .5, chord = chords[Math.floor(t / 2) % 4]
      let x = .5 * Math.exp(-beat * 14) * Math.sin(2 * Math.PI * (48 * beat + 9 * (1 - Math.exp(-beat * 30))))
      const hat = (t + .25) % .5
      x += .08 * Math.exp(-hat * 60) * (Math.random() * 2 - 1)
      let l = x, r = x
      chord.forEach((note, k) => { const s = .09 * (.6 + .4 * Math.sin(t * .4)) * Math.sin(2 * Math.PI * 440 * 2 ** ((note + shift - 69) / 12) * t); l += s * (k === 0 ? 1.2 : .7); r += s * (k === 2 ? 1.2 : .7) })
      v.setInt16(44 + i * 4, Math.max(-1, Math.min(1, l)) * 32000, true); v.setInt16(46 + i * 4, Math.max(-1, Math.min(1, r)) * 32000, true)
    }
    return new File([v.buffer], name + '.wav', {type: 'audio/wav', lastModified: 1})
  }
}

const steps = {
  async library() {
    await Library.addFiles([song('Harbour lights', 40, 0), song('Late tram home', 24, 3), song('Áine on the pier', 24, -2)])
    await until(() => document.querySelectorAll('#libList .item[data-id]').length === 3, 'three rows')
    $('q').value = 'aine'
    $('q').dispatchEvent(new Event('input'))
    await until(() => document.querySelectorAll('#libList .item[data-id]').length === 1, 'accent-free search')
    $('q').value = ''
    $('q').dispatchEvent(new Event('input'))
    await until(() => document.querySelectorAll('#libList .item[data-id]').length === 3, 'search cleared')
  },
  async find() {
    const rows = () => document.querySelectorAll('#libList .item[data-id]').length
    go('player')
    tap('#player', 'Search songs')
    if (view !== 'library' || document.activeElement !== $('q')) throw Error('The player search button did not open the search box')
    openDetail({kind: 'smart', key: 'never-played'})
    tap('#detail', 'Search songs')
    if (view !== 'library' || stack.length || document.activeElement !== $('q')) throw Error('The collection search button did not open the search box')
    $('q').value = 'tram'
    $('q').dispatchEvent(new Event('input'))
    await until(() => rows() === 1, 'a search from the button')
    $('q').dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}))
    await until(() => !$('q').value && rows() === 3, 'Escape to clear the search')
    $('q').blur()
    go('stats')
    dispatchEvent(new KeyboardEvent('keydown', {key: '/'}))
    if (view !== 'library' || document.activeElement !== $('q')) throw Error('/ did not open the search box')
    $('q').blur()
  },
  async play() {
    ;[...document.querySelectorAll('#libList .item')].find(r => r.textContent.includes('Harbour')).querySelector('button').click()
    go('player')
    await until(() => Engine.state.playing && Engine.state.time > .3, 'playback')
    await until(() => Engine.state.mode === 'deck', 'hand-over to the deck')
    await until(() => track.peaks && track.beats && track.key, 'analysis')
    same(track.beats.bpm, 120, 1, 'tempo')
    if (!/^A minor|^C major/.test($('key').textContent)) throw Error('Key read as ' + $('key').textContent)
  },
  async speed() {
    set({speed: 1.5, pitch: 2.15})
    if ([...document.querySelectorAll('#panel .value')].map(x => x.textContent).join() !== '150%,+2,+0.15') throw Error('Wrong readouts')
    const a = Engine.state.time, t = performance.now()
    await new Promise(r => setTimeout(r, 1500))
    same((Engine.state.time - a) / ((performance.now() - t) / 1000), 1.5, .12, 'speed')
    tap('#panel', 'Reset Tempo'); tap('#panel', 'Reset Pitch'); tap('#panel', 'Reset Tune')
    same(params.pitch, 0, 1e-9, 'pitch reset')
  },
  async loop() {
    seek(4.02); tap('#panel', 'Set loop start here')
    seek(5.98); tap('#panel', 'Set loop end here')
    same(track.loop.start, 4, .06, 'A snapped to the beat')
    same(track.loop.end, 6, .06, 'B snapped to the beat')
    seek(5.6)
    await until(() => Engine.state.time < 5, 'loop going round', 4000)
    await new Promise(r => setTimeout(r, 2500))
    if (Engine.state.time > 6.1 || Engine.state.time < 3.9) throw Error('Left the loop')
  },
  async edit() {
    showPanel('Edit')
    const full = track.duration
    tap('#panel', 'Cut out')
    same(track.duration, full - 2, .1, 'length after a cut')
    await until(() => Math.abs(Engine.state.duration - track.duration) < .05, 'engine to take the edit')
    tap('#panel', 'Undo')
    same(track.duration, full, .01, 'length after undo')
    if (!track.loop) throw Error('Undo lost the loop')
    tap('#panel', 'Redo')
    same(track.duration, full - 2, .1, 'length after redo')
    if (!Engine.state.playing) throw Error('Editing stopped the music')
  },
  async sound() {
    showPanel('Tone'); set({eq: [5, 5, 4, 2, 0, 0, 0, 1, 2, 3]})
    showPanel('Effects'); set({echo: 25, orbit: 40})
    go('spaces')
    for (const id of ['cathedral', 'next-door', 'canyon-rim', 'nightclub']) {
      set({space: id}); spacesView()
      await new Promise(r => setTimeout(r, 900))
    }
    const bins = new Uint8Array(1024)
    await until(() => { Engine.meter(bins); return bins.some(x => x > 20) }, 'sound through the effects')
    if (!Engine.state.playing) throw Error('Effects stopped the music')
  },
  async live() {
    go('player'); showPanel('Live')
    Engine.startRecording(); recording = true
    Engine.fx.roll(.25); await new Promise(r => setTimeout(r, 500)); Engine.fx.roll(0)
    Engine.fx.filter(-.6); await new Promise(r => setTimeout(r, 300)); Engine.fx.filter(null)
    Engine.stopRecording()
    await until(() => sheet.open && sheet.textContent.includes('Save recording'), 'recording sheet')
    closeSheet()
  },
  async ambience() {
    Engine.pause()
    await until(() => !Engine.state.playing, 'pause')
    await new Promise(r => setTimeout(r, 1500))
    go('ambience'); tap('#ambienceBody', 'Rain'); tap('#ambienceBody', 'Fireplace')
    const bins = new Uint8Array(1024)
    await until(() => { bins.fill(0); Engine.meter(bins); return bins.reduce((a, b) => a + b) > 500 }, 'ambience without music')
    const own = await Ambience.add(song('Own', 3, 0), 'My crowd', 'hit')
    if (!$('ambienceBody').textContent.includes('My crowd')) throw Error('Own sound missing')
    Ambience.hit(own.id)
    Host.onCommand('pause')
    if (Ambience.playing) throw Error('Notification pause left the ambience on')
    Host.onCommand('play')
    await until(() => Ambience.playing && Engine.state.playing, 'both to resume')
  },
  async export() {
    Engine.pause() // or the queue may move to the next song during the export
    let saved
    Host.save = async (blob, name) => { saved = {blob, name}; return name }
    for (const [format, head] of [['WAV', [82, 73, 70, 70]], ['MP3', null]]) {
      exportSheet(); tap('#sheet', format); tap('#sheet', 'Export')
      await until(() => sheet.textContent.includes('Saved to') || sheet.textContent.includes('did not finish'), format + ' export', 90000)
      const bytes = new Uint8Array(await saved.blob.slice(0, 4).arrayBuffer())
      if (head ? head.some((x, i) => bytes[i] !== x) : !(bytes[0] === 255 || (bytes[0] === 73 && bytes[1] === 68))) throw Error(format + ' has a bad header')
      const audio = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(await saved.blob.arrayBuffer())
      if (audio.duration < track.duration - .2 || audio.duration > track.duration + 10) throw Error(`${format} lasts ${audio.duration}`)
      closeSheet()
    }
  },
  async queue() {
    const first = track.song.id
    step(1)
    await until(() => track.song.id !== first && Engine.state.playing && Engine.state.mode === 'deck', 'next song')
    if (track.loop || undo.length) throw Error('Loop or undo leaked into the next song')
    $('play').click()
    await until(() => !Engine.state.playing, 'pause')
    set(cleanSound())
    Library.createPlaylist('Commute', Library.songs.map(s => s.id))
    for (let i = 0; i < 3; i++) Library.notePlay(Library.songs[i].id, 60 + i * 50)
    go('stats')
    if (!$('statBody').textContent.includes('Top songs')) throw Error('No stats')
  },
  async hide() {
    libTab = 'Songs'; go('library'); libraryView()
    const rows = root => document.querySelectorAll(root + ' .item[data-id]').length
    await until(() => rows('#libList') === 3, 'three rows')
    tap('#libList', 'Options for Late tram home'); tap('#sheet', 'Hide from library')
    await until(() => rows('#libList') === 2, 'the song to leave the library')
    $('appMenu').click(); tap('#sheet', 'Hidden songs')
    await until(() => view === 'detail' && rows('#detailList') === 1, 'the hidden songs page')
    tap('#detailList', 'Options for Late tram home'); tap('#sheet', 'Show in library')
    await until(() => rows('#detailList') === 0 && Library.songs.length === 3, 'the song to come back')
    roomtoneBack()
    await until(() => view === 'library' && rows('#libList') === 3, 'three rows again')
  },
  async remove() {
    const rows = () => document.querySelectorAll('#libList .item[data-id]').length
    const real = {canDelete: Host.canDelete, deleteSong: Host.deleteSong}
    let answer = 'cancelled'
    Host.canDelete = () => true
    Host.deleteSong = async () => answer
    const remove = async title => {
      tap('#libList', 'Options for ' + title); tap('#sheet', 'Delete from phone')
      await until(() => sheet.open && sheet.textContent.includes('for good'), 'the question')
      tap('#sheet', 'Delete')
    }
    const extra = name => Library.addFiles([song(name, 3, 1)])
    const [one] = await extra('Spare one'), [two] = await extra('Spare two')
    await until(() => rows() === 5, 'five rows')
    playSongs([one, two])
    await until(() => track.song === one && Engine.state.playing, 'the spare song')
    await remove('Spare one')
    await new Promise(r => setTimeout(r, 100))
    if (!Library.byId(one.id) || track.song !== one) throw Error('A refused question deleted the song')
    answer = 'done'
    await remove('Spare one')
    await until(() => rows() === 4 && track.song === two, 'the next song to take over')
    if (queue.length !== 1) throw Error('The deleted song is still in the queue')
    await remove('Spare two')
    await until(() => rows() === 3 && !track.song && $('mini').hidden && !Engine.state.playing, 'an empty player')
    Object.assign(Host, real)
    playSongs(Library.songs)
    await until(() => Engine.state.playing, 'playback after a delete')
    Engine.pause()
  },
  async overflow() {
    const wide = []
    for (const name of ['library', 'spaces', 'ambience', 'stats', 'player']) {
      go(name)
      const root = name === 'player' ? $('player') : $(name)
      for (const x of root.querySelectorAll('*')) {
        const r = x.getBoundingClientRect()
        if (r.width && r.right > innerWidth + 1 && !x.closest('.chips,#spaceGroups')) { wide.push(name + ' ' + (x.id || x.className || x.tagName)); break }
      }
    }
    if (wide.length) throw Error('Runs off the screen: ' + wide.join(', '))
  }
}

const scenes = [
  ['library', `go('library')`], ['player', `seek(8);setLoop({start:8,end:12});showPanel('Speed');go('player')`], ['tone', `set({eq:[5,5,4,2,0,0,0,1,2,3]});showPanel('Tone')`],
  ['effects', `showPanel('Effects')`], ['edit', `showPanel('Edit')`], ['live', `showPanel('Live')`], ['mixes', `$('mixes').click()`],
  ['space-cathedral', `closeSheet();set({space:'cathedral'});spacesView();go('spaces')`], ['space-next-door', `set({space:'next-door'});spacesView()`],
  ['space-canyon', `set({space:'canyon-rim'});spacesView()`], ['space-closet', `set({space:'walk-in-closet'});spacesView()`],
  ['space-list', `$('spaces').firstElementChild.scrollTop=820`], ['ambience', `go('ambience')`], ['stats', `go('stats')`], ['playlists', `libTab='Playlists';go('library');libraryView()`],
  ['song-menu', `Host.canDelete=()=>true;songSheet(Library.songs[0])`], ['delete', `closeSheet();deleteSong(Library.songs[0])`], ['hidden', `closeSheet();Library.setHidden(Library.songs[0].id,true);openDetail({kind:'hidden',key:'hidden'})`]
]

// ---------- Harness ----------
async function main() {
  const server = http.createServer((req, res) => {
    const file = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname))
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.statusCode = 404; return res.end() }
    res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream')
    fs.createReadStream(file).pipe(res)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'roomtone-app-'))
  const chrome = spawn(CHROME, ['--headless=new', '--mute-audio', '--no-first-run', '--disable-background-networking', '--autoplay-policy=no-user-gesture-required',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, '--window-size=412,915', 'about:blank'], {stdio: 'ignore', windowsHide: true})
  const closed = once(chrome, 'close')
  let ws, failed = 0
  try {
    const portFile = path.join(profile, 'DevToolsActivePort')
    for (let i = 0; i < 150 && !fs.existsSync(portFile); i++) await wait(100)
    const port = fs.readFileSync(portFile, 'utf8').split(/\s/)[0]
    const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    ws = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl)
    await once(ws, 'open')
    let id = 0
    const waiting = new Map(), problems = [], loads = []
    ws.onmessage = ({data}) => {
      const m = JSON.parse(data)
      if (m.id) { const p = waiting.get(m.id); waiting.delete(m.id); if (!p) return; return m.error ? p.reject(Error(m.error.message)) : p.resolve(m.result) }
      if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text)
      if (m.method === 'Runtime.consoleAPICalled' && /error|warning/.test(m.params.type)) problems.push(m.params.args.map(a => a.description || a.value).join(' '))
      if (m.method === 'Page.loadEventFired') loads.shift()?.()
    }
    const send = (method, params = {}) => new Promise((resolve, reject) => { waiting.set(++id, {resolve, reject}); ws.send(JSON.stringify({id, method, params})) })
    const run = async expression => {
      const r = await send('Runtime.evaluate', {expression, awaitPromise: true, userGesture: true, returnByValue: true})
      if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
      return r.result.value
    }
    const size = (width, height, mobile) => send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile})
    const open = async () => { const loaded = new Promise(r => loads.push(r)); await send('Page.navigate', {url: `http://127.0.0.1:${server.address().port}/index.html`}); await loaded; await run(`(${setup})()`) }
    const shoot = async name => {
      if (!shots) return
      await wait(350)
      const {data} = await send('Page.captureScreenshot', {format: 'png'})
      fs.writeFileSync(path.join(shots, name + '.png'), Buffer.from(data, 'base64'))
    }
    await send('Runtime.enable')
    await send('Page.enable')
    await size(412, 915, true)
    await open()
    await shoot('empty')
    for (const [name, fn] of Object.entries(steps)) {
      const t = Date.now()
      try {
        await run(`(async ${fn.toString().replace(/^async \w+/, 'function ')})()`)
        console.log(`ok   ${name} (${((Date.now() - t) / 1000).toFixed(1)} s)`)
      } catch (error) { failed++; console.log(`FAIL ${name}: ${error.message}`) }
    }
    for (const [name, code] of shots ? scenes : []) { await run(code + ';0'); await shoot(name) }
    if (shots) { await size(1280, 800, false); await run(`libTab='Songs';libraryView();go('library');0`); await shoot('wide') }
    await size(412, 915, true)
    await open()
    await wait(600)
    if (await run(`JSON.stringify(Library.playlists.map(p=>p.name)).includes('Commute')`)) console.log('ok   playlists survive a restart')
    else { failed++; console.log('FAIL playlists lost after a restart') }
    if (problems.length) { failed++; console.log('FAIL page errors:\n  ' + [...new Set(problems)].join('\n  ')) }
  } finally {
    server.close()
    server.closeAllConnections()
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({id: 1e9, method: 'Browser.close'}))
    const timer = setTimeout(() => chrome.kill(), 4000)
    await closed
    clearTimeout(timer)
    try { fs.rmSync(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 200}) } catch {}
  }
  if (failed) process.exitCode = 1
}
main().catch(error => { console.error(error); process.exitCode = 1 })
