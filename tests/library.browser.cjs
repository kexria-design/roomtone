// node tests/library.browser.cjs
// The parts of the library that need a browser: artwork, IndexedDB and media lengths, over http and from file://.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const zlib = require('node:zlib')
const {spawn} = require('node:child_process')
const {once} = require('node:events')
const {pathToFileURL} = require('node:url')
const wait = require('node:timers/promises').setTimeout
const fx = require('./library.fixtures.cjs')

const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const SCRIPT = path.resolve(__dirname, '../app/js/library.js')

function png(width, height, shade) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), frame = Buffer.alloc(8 + body.length)
    frame.writeUInt32BE(data.length)
    body.copy(frame, 4)
    frame.writeUInt32BE(zlib.crc32(body), 4 + body.length)
    return frame
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header.set([8, 2], 8)
  const pixels = Buffer.alloc((width * 3 + 1) * height, shade)
  for (let y = 0; y < height; y++) pixels[y * (width * 3 + 1)] = 0
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))])
}

function wav(seconds) {
  const size = 8000 * seconds, b = Buffer.alloc(44 + size, 128)
  b.write('RIFF', 0); b.writeUInt32LE(36 + size, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28)
  b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(size, 40)
  return b
}

// ids 0-9: one tagged album. 10-19: no album tag, so the "album" is only the folder. 20-29: no picture.
// 30: broken picture. 31: cannot be read. 100-549: an album each.
const big = png(1200, 900, 90), small = png(32, 32, 200)
const tagged = (album, data) => fx.id3(3, [...album ? [fx.text('TALB', album, 3)] : [], ...data ? [fx.picture(3, data)] : []])
const shared = tagged('Shared', big), folder = tagged('', small), bare = tagged('', null), broken = tagged('', Buffer.alloc(500, 7))
const fileOf = id => id < 10 ? shared : id < 20 ? folder : id < 30 ? bare : id === 30 ? broken : tagged('Album ' + id, small)
const albumOf = id => id < 10 ? 'Shared' : id < 100 ? 'Download' : 'Album ' + id
const range = (from, to) => Array.from({length: to - from}, (_, i) => from + i)
const ROWS = [...range(0, 32), ...range(100, 550)].map(id => ({id: String(id), name: 'Song ' + id, artist: 'Someone', album: albumOf(id), seconds: 100, added: 1e9 + id, url: '/music/' + id}))
const PAGE = script => `<!doctype html><meta charset=utf-8><title>library</title>
<script>var Host = {library: async () => ${JSON.stringify(ROWS)}}</script><script src="${script}"></script>`

// ---------------------------------------------------------------- run inside the page

async function firstVisit() {
  await Library.init()
  const art = id => Library.art(Library.byId(id)), all = ids => Promise.all(ids.map(art))
  const range = (from, to) => Array.from({length: to - from}, (_, i) => from + i)
  const album = await all(range(0, 10)), folder = await all(range(10, 20)), none = await all(range(20, 32))
  const bitmap = await createImageBitmap(await (await fetch(album[0])).blob())
  Library.setLyrics(5, '[00:01]kept')
  await Library.setAnalysis('5', {bpm: 120, peaks: new Int8Array([1, 2])})
  Library.toggleFavourite(5)
  return {
    album: new Set(album).size, albumUrl: album[0], folder: new Set(folder).size, none: none.filter(Boolean).length,
    size: [bitmap.width, bitmap.height], again: await art(3) === album[0]
  }
}

async function secondVisit() {
  await Library.init()
  const art = id => Library.art(Library.byId(id))
  const results = await Promise.all(Array.from({length: 31}, (_, i) => art(i)))
  const loads = async url => fetch(url).then(() => true, () => false)
  const first = []
  for (let i = 100; i < 120; i++) first.push(await art(i))
  const now = Date.now
  Date.now = () => now() + 180000
  const rest = await Promise.all(Array.from({length: 430}, (_, i) => art(120 + i)))
  const old = await Promise.all(first.map(loads)), recent = await Promise.all(rest.map(loads))
  const renewed = await art(100)
  return {
    found: results.filter(Boolean).length, lyrics: (await Library.lyrics('5')).synced, favourite: Library.isFavourite(5),
    bpm: (await Library.getAnalysis('5')).bpm, peaks: (await Library.getAnalysis('5')).peaks.length, other: await Library.getAnalysis('6'),
    oldAlive: old.filter(Boolean).length, recentAlive: recent.filter(Boolean).length, renewed: renewed !== first[0] && await loads(renewed)
  }
}

async function pickedFiles(song, sound) {
  const bytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0))
  await Library.init()
  const files = [new File([bytes(song)], 'song.mp3'), new File([bytes(sound)], 'sound.wav'), new File(['[00:02]hi'], 'sound.lrc')]
  const songs = await Library.addFiles(files)
  const url = await Library.art(songs[0])
  Library.setMix(songs[0].id, {params: {speed: 1.5}})
  Library.flush()
  return {
    titles: songs.map(s => s.title), seconds: songs[1].seconds, art: url && (await (await fetch(url)).blob()).type,
    lyrics: (await Library.lyrics(songs[1])).synced, storageOk: Library.storageOk, mix: localStorage.getItem('rt.mixes')
  }
}

// ---------------------------------------------------------------- driving Chrome

async function connect(profile, chrome) {
  const portFile = path.join(profile, 'DevToolsActivePort')
  for (let i = 0; i < 200 && !fs.existsSync(portFile) && chrome.exitCode === null; i++) await wait(100)
  const port = fs.readFileSync(portFile, 'utf8').split(/\s/)[0]
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  const socket = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl)
  await once(socket, 'open')
  const waiting = new Map(), loaded = []
  let last = 0
  socket.onmessage = event => {
    const message = JSON.parse(event.data)
    if (message.method === 'Page.loadEventFired') loaded.splice(0).forEach(f => f())
    const entry = waiting.get(message.id)
    if (!entry) return
    waiting.delete(message.id)
    clearTimeout(entry.timer)
    message.error ? entry.reject(Error(message.error.message)) : entry.resolve(message.result)
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++last, timer = setTimeout(() => reject(Error('Timeout: ' + method)), 90000)
    waiting.set(id, {resolve, reject, timer})
    socket.send(JSON.stringify({id, method, params}))
  })
  await send('Page.enable')
  return {
    send, socket,
    async open(url) {
      const ready = new Promise(resolve => loaded.push(resolve))
      await send('Page.navigate', {url})
      await ready
    },
    async run(fn, ...args) {
      const expression = `(${fn})(${args.map(a => JSON.stringify(a)).join()})`
      const {result, exceptionDetails} = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true})
      if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text)
      return result.value
    }
  }
}

async function main() {
  let requests = [], active = 0, most = 0
  const server = http.createServer(async (request, response) => {
    if (request.url === '/library.js') return response.end(fs.readFileSync(SCRIPT))
    const id = /^\/music\/(\d+)$/.exec(request.url)?.[1]
    if (!id) {
      response.setHeader('Content-Type', 'text/html')
      return response.end(PAGE('/library.js'))
    }
    requests.push(Number(id))
    most = Math.max(most, ++active)
    await wait(3)
    active--
    if (id === '31') { response.statusCode = 500; return response.end() }
    const file = fileOf(Number(id)), [, from, to] = /bytes=(\d+)-(\d+)/.exec(request.headers.range)
    const part = file.subarray(Number(from), Number(to) + 1)
    response.writeHead(206, {'Content-Range': `bytes ${from}-${Number(from) + part.length - 1}/${file.length}`, 'Content-Length': part.length, 'Cache-Control': 'no-store'})
    response.end(part)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}/`
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'roomtone-library-'))
  const local = path.join(profile, 'page.html')
  fs.writeFileSync(local, PAGE(pathToFileURL(SCRIPT).href))
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--disable-background-networking',
    '--mute-audio', '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'
  ], {stdio: 'ignore', windowsHide: true})
  const closed = once(chrome, 'close')
  let browser
  try {
    browser = await connect(profile, chrome)

    await browser.open(base)
    const first = await browser.run(firstVisit)
    console.log('first visit', first)
    assert.deepEqual([first.album, first.folder, first.none, first.size, first.again], [1, 10, 0, [480, 360], true])
    assert.equal(new Set(requests.filter(id => id < 10)).size, 1, 'one song answers for its album')
    assert.ok(most <= 3, `${most} requests at once`)

    requests = []
    await browser.open(base)
    const second = await browser.run(secondVisit)
    console.log('second visit', second)
    assert.deepEqual(requests.filter(id => id < 31), [], 'covers and their absence are remembered')
    assert.equal(new Set(requests).size, requests.length, 'small tags need one request each')
    assert.deepEqual(
      [second.found, second.favourite, second.bpm, second.peaks, second.other, second.lyrics], [20, true, 120, 2, null, [{t: 1, text: 'kept'}]])
    assert.equal(second.oldAlive, 0)
    assert.equal(second.recentAlive, 430)
    assert.equal(second.renewed, true)
    assert.ok(most <= 3)

    await browser.open(pathToFileURL(local).href)
    const picked = await browser.run(pickedFiles, fx.id3(3, [fx.text('TIT2', 'Picked', 3), fx.picture(3, big)]).toString('base64'), wav(2).toString('base64'))
    console.log('file://', picked)
    assert.deepEqual([picked.titles, picked.seconds, picked.art, picked.storageOk], [['Picked', 'sound'], 2, 'image/jpeg', true])
    assert.deepEqual(picked.lyrics, [{t: 2, text: 'hi'}])
    assert.ok(picked.mix.includes('1.5'))
    console.log('ok')
  } finally {
    server.closeAllConnections()
    server.close()
    browser?.send('Browser.close').catch(() => {})
    const timer = setTimeout(() => chrome.kill(), 4000)
    await closed
    clearTimeout(timer)
    browser?.socket.close()
    fs.rmSync(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 200})
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
