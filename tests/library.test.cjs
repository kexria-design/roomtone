// node --test tests/library.test.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const path = require('node:path')
const {performance} = require('node:perf_hooks')
const fx = require('./library.fixtures.cjs')

const FILE = path.resolve(__dirname, '../app/js/library.js')
const turn = ms => new Promise(resolve => setTimeout(resolve, ms))

function fakeStorage(initial = {}, {quota = Infinity} = {}) {
  const data = new Map(Object.entries(initial).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]))
  return {
    data, quota,
    getItem: k => data.get(k) ?? null,
    setItem(k, v) {
      if (v.length > this.quota) throw Object.assign(Error('full'), {name: 'QuotaExceededError'})
      data.set(k, String(v))
    },
    json: k => JSON.parse(data.get(k))
  }
}

// A fresh library, as after starting the app.
function load(storage = fakeStorage(), rows = []) {
  Object.defineProperty(globalThis, 'localStorage', {value: storage, configurable: true, writable: true})
  globalThis.Host = {rows, library: async () => globalThis.Host.rows}
  delete require.cache[FILE]
  return require(FILE)
}

async function start(storage, rows) {
  const {Library} = load(storage, rows)
  await Library.init()
  return Library
}

const song = (id, title, artist, album = 'Album', seconds = 200, added = 1700000000) =>
  ({id, name: title, artist, album, seconds, added, url: 'x:' + id})

const tagsOf = (bytes, want) => {
  const {readTags, blobSource} = load()
  return readTags(blobSource(new Blob([bytes])), want)
}
const ALL = {art: true, lyrics: true}

// ---------------------------------------------------------------- tags

test('ID3v2.3 text in every encoding', async () => {
  for (const encoding of [0, 1, 3]) {
    const tags = await tagsOf(fx.id3(3, [fx.text('TIT2', 'Zażółć', encoding), fx.text('TPE1', 'Björk', encoding), fx.text('TALB', 'Début', encoding)]))
    assert.equal(tags.artist, 'Björk', 'encoding ' + encoding)
    assert.equal(tags.album, 'Début')
    if (encoding) assert.equal(tags.title, 'Zażółć')
  }
  const tags = await tagsOf(fx.id3(4, [fx.text('TIT2', 'Żółw', 2), fx.text('TPE1', 'A\0B', 3)]))
  assert.equal(tags.title, 'Żółw')
  assert.equal(tags.artist, 'A, B')
})

test('ID3 pictures and lyrics, all versions', async () => {
  for (const version of [2, 3, 4]) for (const unsync of [false, true]) {
    const tags = await tagsOf(fx.id3(version, [
      fx.text('TIT2', 'T', 1), fx.picture(4, fx.PIXELS.map(x => x ^ 1)), fx.picture(3, fx.PIXELS), fx.uslt('First\nSecond'),
      fx.sylt([[1000, 'One'], [2500, 'Two']])
    ], {unsync}), ALL)
    const label = `2.${version} unsync ${unsync}`
    assert.deepEqual(Buffer.from(tags.picture), fx.PIXELS, label)
    assert.equal(tags.plain, 'First\nSecond', label)
    assert.deepEqual(tags.synced, [{t: 1, text: 'One'}, {t: 2.5, text: 'Two'}], label)
  }
})

test('ID3 oddities', async () => {
  const long = 'x'.repeat(300)
  assert.equal((await tagsOf(fx.id3(4, [fx.text('TIT2', long, 3), fx.text('TPE1', 'After', 3)], {plainSizes: true}))).artist, 'After')
  assert.equal((await tagsOf(fx.id3(4, [fx.text('TIT2', long, 3), fx.text('TPE1', 'After', 3)]))).artist, 'After')
  for (const version of [3, 4])
    assert.equal((await tagsOf(fx.id3(version, [fx.text('TIT2', 'Extended', 3)], {extended: true}))).title, 'Extended')
  const karaoke = await tagsOf(fx.id3(3, [fx.sylt([[0, '\nHel'], [200, 'lo'], [900, '\nyou']])]), ALL)
  assert.deepEqual(karaoke.synced, [{t: 0, text: 'Hello'}, {t: .9, text: 'you'}])
  const lrc = await tagsOf(fx.id3(3, [fx.uslt('[00:01.50]Hi')]), ALL)
  assert.deepEqual(lrc.synced, [{t: 1.5, text: 'Hi'}])
  const old = await tagsOf(Buffer.concat([Buffer.alloc(500, 1), fx.id3v1('Old', 'Timer', 'LP')]))
  assert.deepEqual([old.title, old.artist, old.album], ['Old', 'Timer', 'LP'])
  assert.equal((await tagsOf(Buffer.concat([fx.id3(3, [fx.text('TPE1', 'Id3', 0)], {sound: 0}), fx.flac({TITLE: 'Flac'})]))).title, 'Flac')
})

test('MP4, moov first or last', async () => {
  for (const moovLast of [false, true]) {
    const tags = await tagsOf(fx.mp4({title: 'Tytuł', artist: 'Ar', album: 'Al', albumArtist: 'AA', track: 7, lyrics: 'La\nla', seconds: 12.5, moovLast}), ALL)
    assert.deepEqual([tags.title, tags.artist, tags.album, tags.albumArtist, tags.track, tags.seconds], ['Tytuł', 'Ar', 'Al', 'AA', 7, 12.5])
    assert.deepEqual(Buffer.from(tags.picture), fx.PIXELS)
    assert.equal(tags.plain, 'La\nla')
  }
})

test('FLAC, Vorbis, Opus and FLAC in Ogg', async () => {
  const comments = {title: 'Tęcza', ARTIST: 'Ar', ALBUM: 'Al', TRACKNUMBER: '3/10', LYRICS: 'plain words', SYNCEDLYRICS: '[00:02.00]timed'}
  const files = {
    flac: fx.flac(comments, {picture: true, seconds: 30}),
    vorbis: fx.ogg('vorbis', comments, {seconds: 30, picture: true}),
    opus: fx.ogg('opus', comments, {seconds: 30, picture: true}),
    oggflac: fx.ogg('flac', comments, {seconds: 30, picture: true})
  }
  for (const [kind, bytes] of Object.entries(files)) {
    const tags = await tagsOf(bytes, ALL)
    assert.deepEqual([tags.title, tags.artist, tags.album, tags.track, tags.plain], ['Tęcza', 'Ar', 'Al', 3, 'plain words'], kind)
    assert.deepEqual(tags.synced, [{t: 2, text: 'timed'}], kind)
    assert.deepEqual(Buffer.from(tags.picture), fx.PIXELS, kind)
    assert.equal((await tagsOf(bytes)).seconds, 30, kind)
  }
})

test('malformed files neither throw nor hang', async () => {
  const {readTags, blobSource} = load()
  const samples = [
    fx.id3(2, [fx.text('TIT2', 'T', 0), fx.picture(3, fx.PIXELS)]),
    fx.id3(3, [fx.text('TIT2', 'T', 1), fx.picture(3, fx.PIXELS), fx.uslt('abc'), fx.sylt([[1, 'a'], [2, 'b']])], {unsync: true}),
    fx.id3(4, [fx.text('TIT2', 'T', 3), fx.picture(3, fx.PIXELS), fx.sylt([[1, 'a'], [2, 'b']])]),
    fx.mp4({title: 'T', lyrics: 'x', seconds: 3}), fx.flac({TITLE: 'x'}, {picture: true}),
    fx.ogg('vorbis', {TITLE: 'x'}, {picture: true}), fx.ogg('opus', {TITLE: 'x'}, {}), fx.ogg('flac', {TITLE: 'x'}, {})
  ]
  let seed = 7
  const random = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
  const began = performance.now()
  for (const sample of samples) {
    for (let i = 0; i < 250; i++) {
      const bytes = Buffer.from(sample.subarray(0, i % 3 ? sample.length : random(sample.length)))
      for (let j = 0; bytes.length && j < i % 8; j++) bytes[random(bytes.length)] = [0, 255, 127, random(256)][random(4)]
      await readTags(blobSource(new Blob([bytes])), i % 2 ? ALL : {})
    }
  }
  for (const size of [0, 1, 9, 16, 200]) await readTags(blobSource(new Blob([Buffer.alloc(size, 255)])), ALL)
  // A valid looking row of minimal boxes, and a tag that claims to be enormous
  await readTags(blobSource(new Blob([Buffer.concat([fx.box('ftyp', Buffer.alloc(8)), Buffer.concat(Array(200000).fill(fx.box('free')))])])), ALL)
  await readTags(blobSource(new Blob([Buffer.from([73, 68, 51, 3, 0, 0x80, 127, 127, 127, 127, 1, 2, 3, 4, 5, 6, 7])])), ALL)
  assert.ok(performance.now() - began < 20000)
})

test('tags over HTTP read only what they need', async t => {
  const body = Buffer.concat([fx.id3(3, [fx.text('TIT2', 'Net', 3), fx.picture(3, fx.PIXELS)]), Buffer.alloc(8 << 20)])
  const last = fx.mp4({title: 'Last', seconds: 4, moovLast: true, padding: 6 << 20})
  let sent = 0, mode = 'range'
  const server = http.createServer((request, response) => {
    const file = request.url === '/m' ? last : body
    const [, from, to] = /bytes=(\d+)-(\d*)/.exec(request.headers.range)
    if (mode === 'error') { response.statusCode = 500; return response.end() }
    let start = Number(from), end = file.length
    if (mode === 'range') end = Math.min(end, Number(to) + 1)
    if (mode === 'ignored') start = 0
    else {
      response.statusCode = 206
      response.setHeader('Content-Range', `bytes ${start}-${end - 1}/${file.length}`)
    }
    response.setHeader('Content-Length', end - start)
    const timer = setInterval(() => {
      const part = file.subarray(start, Math.min(end, start + 65536))
      start += part.length
      sent += part.length
      response.write(part)
      if (start >= end) { clearInterval(timer); response.end() }
    }, 1)
    response.on('close', () => clearInterval(timer))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const base = `http://127.0.0.1:${server.address().port}`
  const {readTags, urlSource} = load()
  for (mode of ['range', 'openended', 'ignored']) {
    sent = 0
    const tags = await readTags(urlSource(base + '/a'), ALL)
    assert.equal(tags.title, 'Net', mode)
    assert.deepEqual(Buffer.from(tags.picture), fx.PIXELS, mode)
    assert.ok(sent < 2 << 20, `${mode}: ${sent} bytes sent`)
  }
  mode = 'range'
  sent = 0
  const tags = await readTags(urlSource(base + '/m'), ALL)
  assert.deepEqual([tags.title, tags.seconds], ['Last', 4])
  assert.ok(sent < 1 << 20)
  mode = 'error'
  await assert.rejects(readTags(urlSource(base + '/a'), ALL))
  const Library = await start(undefined, [{...song(1, 'a', 'b'), url: base + '/a'}])
  assert.deepEqual(await Library.lyrics(Library.byId(1)), {synced: null, plain: null})
  assert.equal(await Library.art(Library.byId(1)), null)
})

// ---------------------------------------------------------------- lyrics

test('LRC', async () => {
  const {Library} = load()
  const {synced, plain} = Library.parseLyrics('\ufeff[ar:X]\r\n[offset:+500]\r\n[00:10.00][00:02.5]Twice\r\n[00:05]<00:05.10> word <00:05.90>by word\n[01:02:50]colon\n[01:00:00.00]late\n[00:00.10]early\nuntimed')
  assert.deepEqual(synced, [
    {t: 0, text: 'early'}, {t: 2, text: 'Twice'}, {t: 4.5, text: 'word by word'}, {t: 9.5, text: 'Twice'}, {t: 62, text: 'colon'}, {t: 3599.5, text: 'late'}
  ])
  assert.ok(plain.startsWith('early\nTwice'))
  assert.deepEqual(Library.parseLyrics('Just\nwords'), {synced: null, plain: 'Just\nwords'})
  assert.deepEqual(Library.parseLyrics(''), {synced: null, plain: null})
})

test('lyrics are kept without IndexedDB and can be cleared', async () => {
  const storage = fakeStorage()
  let Library = await start(storage, [song(1, 'A', 'B')])
  Library.setLyrics(1, '[00:01]hey')
  await turn(0)
  Library.flush()
  Library = await start(storage, [song(1, 'A', 'B')])
  assert.deepEqual((await Library.lyrics('1')).synced, [{t: 1, text: 'hey'}])
  Library.setLyrics(1, '')
  await turn(0)
  Library.flush()
  assert.deepEqual(storage.json('rt.lyrics'), [])
})

// ---------------------------------------------------------------- picked files

test('picked files: tags, stable ids, attached .lrc', async () => {
  const storage = fakeStorage()
  const mp3 = new File([fx.id3(3, [fx.text('TIT2', 'Tagged', 3), fx.text('TALB', 'LP', 3)])], 'one.mp3', {lastModified: 5})
  const bare = new File(['nothing'], '02 - Some One - Nice_Song.flac'), number = new File(['n'], '99 Problems.mp3')
  const lrc = new File(['[00:03]line'], 'ONE.lrc')
  let Library = await start(storage)
  const changes = []
  Library.on('change', what => changes.push(what))
  const songs = await Library.addFiles([mp3, bare, number, lrc, new File(['x'], 'photo.jpg'), mp3])
  assert.equal(songs.length, 3)
  assert.deepEqual([songs[0].id, songs[0].title, songs[0].album, songs[0].artist], ['one.mp3' + mp3.size, 'Tagged', 'LP', 'Unknown artist'])
  assert.deepEqual([songs[1].title, songs[1].artist, songs[2].title], ['Nice Song', 'Some One', '99 Problems'])
  assert.deepEqual((await Library.lyrics(songs[0])).synced, [{t: 3, text: 'line'}])
  assert.ok(changes.includes('songs') && changes.includes('lyrics'))
  Library.toggleFavourite(songs[0].id)
  Library.flush()
  Library = await start(storage)
  assert.equal(Library.songs.length, 0)
  const [again] = await Library.addFiles([mp3])
  assert.ok(Library.isFavourite(again.id))
  await Library.scan(true)
  assert.equal(Library.songs.length, 1)
})

// ---------------------------------------------------------------- scanning and grouping

test('scan reports changes once and tidies names', async () => {
  const Library = await start(undefined, [song(1, 'A', '<unknown>', '<unknown>'), song('2', 'B', 'X')])
  let changes = 0
  Library.on('change', () => changes++)
  const first = Library.byId('1')
  assert.deepEqual([first.artist, first.album, first.added], ['Unknown artist', 'Unknown album', 1700000000000])
  assert.equal(Library.byId(1), first)
  assert.equal(await Library.scan(), false)
  assert.equal(await Library.scan(true), false)
  assert.equal(changes, 0)
  Host.rows = [song(1, 'A2', 'Y'), song(3, 'C', 'Z')]
  assert.equal(await Library.scan(), true)
  assert.equal(changes, 1)
  assert.equal(first.title, 'A2')
  assert.equal(Library.byId(2), undefined)
  Host.library = async () => { throw Error('denied') }
  assert.equal(await Library.scan(true), false)
  assert.equal(Library.songs.length, 2)
})

test('albums, artists, sorting, search', async () => {
  const Library = await start(undefined, [
    song(1, 'Track 10', 'Queen feat. Bowie', 'Greatest Hits'), song(2, 'Track 9', 'Queen', 'Greatest Hits', 100),
    song(3, 'Fernando', 'ABBA', 'Greatest Hits'), song(4, 'Thunderstruck', 'AC/DC', "The Razor's Edge"),
    song(5, 'Żółty łabędź', 'Mój Zespół', 'Płyta'), song(6, '!!!', '<unknown>', '<unknown>'), song(7, 'Queen of Hearts', 'Juice', 'Q')
  ])
  assert.equal(Library.albums().filter(a => a.name === 'Greatest Hits').length, 2)
  assert.equal(Library.albums().at(-1).name, 'Unknown album')
  assert.deepEqual(Library.artists().find(a => a.name === 'Queen').songs.map(s => s.id), ['2', '1'])
  assert.deepEqual(Library.sort(Library.songs, 'title').slice(-4).map(s => s.title).slice(0, 2), ['Thunderstruck', 'Track 9'])
  assert.equal(Library.sort(Library.songs, 'seconds')[0].id, '2')
  assert.equal(Library.search('zolty lab').songs[0].id, '5')
  assert.equal(Library.search('acdc').artists[0].name, 'AC/DC')
  assert.equal(Library.search('razors').albums.length, 1)
  assert.equal(Library.search('!!!').songs[0].id, '6')
  assert.equal(Library.search('queen').songs[0].title, 'Queen of Hearts')
  assert.equal(Library.search('track queen').songs.length, 2)
  assert.deepEqual(Library.search('  '), {songs: [], albums: [], artists: []})
  assert.equal(Library.search('nothing here').songs.length, 0)
})

// ---------------------------------------------------------------- playlists

test('playlists, with songs that went missing', async () => {
  const storage = fakeStorage()
  let Library = await start(storage, [1, 2, 3, 4].map(n => song(n, 'S' + n, 'A')))
  const list = Library.createPlaylist('  Mix\n', [1, 'gone', 2, 3, 2])
  assert.equal(list.name, 'Mix')
  assert.deepEqual(list.songs, ['1', 'gone', '2', '3'])
  assert.equal(Library.addTo(list.id, [3, 4]), 1)
  assert.equal(Library.move(list.id, 0, 2), true)
  assert.deepEqual(Library.playlistSongs(list.id).map(s => s.id), ['2', '3', '1', '4'])
  assert.ok(list.songs.includes('gone'))
  assert.equal(Library.move(list.id, 9, 0), false)
  assert.equal(Library.removeFrom(list.id, 3), true)
  assert.equal(Library.toggleFavourite(2), true)
  assert.equal(Library.toggleFavourite(2), false)
  assert.equal(Library.deletePlaylist('favourites'), false)
  assert.equal(Library.renamePlaylist('favourites', 'x'), false)
  assert.equal(Library.renamePlaylist(list.id, 'New'), true)
  Library.flush()
  Library = await start(storage)
  assert.deepEqual(Library.playlists.map(l => l.name), ['Favourites', 'New'])
  assert.equal(Library.deletePlaylist(list.id), true)
})

test('hidden songs leave the library but not playlists, and survive restarts and backups', async () => {
  const storage = fakeStorage(), rows = [song(1, 'One', 'A', 'X'), song(2, 'Two', 'B', 'Y')]
  let Library = await start(storage, rows)
  const list = Library.createPlaylist('Mix', [1, 2])
  Library.setHidden(1, true)
  Library.flush()
  Library = await start(storage, rows)
  const ids = songs => songs.map(s => s.id)
  assert.deepEqual([ids(Library.songs), ids(Library.hiddenSongs())], [['2'], ['1']])
  assert.deepEqual([Library.albums().length, Library.artists().length, Library.search('one').songs.length], [1, 1, 0])
  assert.ok(Library.smart().every(l => !ids(l.songs).includes('1')))
  assert.deepEqual(ids(Library.playlistSongs(list.id)), ['1', '2'])

  // The same song has another number on another phone
  const other = await start(undefined, [song(1, 'Else', 'Z', 'L', 50), song(7, 'One', 'A', 'X')])
  await other.importBackup(Library.exportBackup())
  assert.deepEqual([ids(other.songs), ids(other.hiddenSongs())], [['1'], ['7']])
  other.setHidden(7, false)
  assert.equal(other.songs.length, 2)
})

test('a deleted song is forgotten, but not its listening time', async () => {
  const storage = fakeStorage(), rows = [song(1, 'Same', 'A'), song(2, 'Same', 'A')]
  const Library = await start(storage, rows)
  const list = Library.createPlaylist('Mix', [1, 2])
  Library.toggleFavourite(2)
  Library.setHidden(2, true)
  Library.setMix(2, {params: {speed: 1.5}})
  Library.notePlay(2, 60)
  Library.forget(2)
  assert.deepEqual([Library.songs.map(s => s.id), Library.hiddenSongs(), Library.byId(2)], [['1'], [], undefined])
  assert.deepEqual([list.songs, Library.isFavourite(2), Library.getMix(2), Library.stats(0).plays], [['1'], false, null, 1])
  globalThis.Host.rows = rows.slice(0, 1)
  await Library.scan(true)
  assert.deepEqual(Library.songs.map(s => s.id), ['1'])
})

// ---------------------------------------------------------------- storage

test('corrupt and hostile stored data', async () => {
  const storage = fakeStorage({
    'rt.playlists': '{broken', 'rt.presets': [null, 3, {id: 'a', name: 5, params: {speed: 'x', bass: 900, __proto__: 1, eq: [1]}}],
    'rt.mixes': {a: 1}, 'rt.plays': '{"totals":[[1,"x",null],5],"days":[["nope",[]],["2020-01-01",[[1,2,3],7]]]}', lists: 'no', custom: '[[', 'rt.lyrics': '7'
  })
  const Library = await start(storage, [song(1, 'a', 'b')])
  assert.deepEqual(Library.playlists, [{id: 'favourites', name: 'Favourites', songs: []}])
  assert.deepEqual(Library.presets, [{id: 'a', name: 'Preset', params: {bass: 24}}])
  assert.equal(storage.data.get('rt.playlists.bad'), '{broken')
  Library.stats(0)
  Library.stats(7)
  Library.smart()
})

test('a full or absent storage falls back to memory', async () => {
  const storage = fakeStorage({}, {quota: 30})
  let Library = await start(storage, [song(1, 'a', 'b')])
  let warnings = 0
  Library.on('storage', () => warnings++)
  Library.createPlaylist('A long enough name', [1])
  Library.flush()
  Library.setMix(1, {params: {speed: 1.25, bass: 3, treble: 4}})
  Library.flush()
  assert.equal(Library.storageOk, false)
  assert.equal(Library.playlists.length, 2)
  assert.equal(Library.getMix(1).params.speed, 1.25)
  storage.quota = Infinity
  Library.toggleFavourite(1)
  Library.flush()
  assert.equal(storage.json('rt.playlists').length, 2)
  assert.equal(Library.storageOk, true)

  Library = await start(null, [song(1, 'a', 'b')])
  assert.ok(Library.toggleFavourite(1))
  Library.flush()
  assert.ok(Library.isFavourite(1))
})

test('large stores are debounced, and flushed on leaving', async t => {
  const page = new EventTarget()
  globalThis.addEventListener = page.addEventListener.bind(page)
  t.after(() => delete globalThis.addEventListener)
  const storage = fakeStorage()
  const Library = await start(storage, [song(1, 'a', 'b')])
  Library.setMix(1, {params: {speed: 2}})
  assert.equal(storage.data.has('rt.mixes'), false)
  page.dispatchEvent(new Event('pagehide'))
  assert.equal(storage.json('rt.mixes')[0][1].params.speed, 2)
})

test('mixes and presets are validated copies', async () => {
  const Library = await start()
  let changes = 0
  Library.on('change', () => changes++)
  const mix = {
    params: {speed: 9, space: 'cathedral', eq: Array(10).fill(1), vinyl: 1, future: 3}, loop: {start: 4, end: 2}, bpm: 120, key: {name: 'A minor', root: 9},
    edit: {clips: [{start: 1, end: 3}, {start: 5, end: 4}]}, markers: [{t: 3, name: 'Drop'}, 7, () => 0]
  }
  Library.setMix('a', mix)
  assert.equal(changes, 0)
  assert.deepEqual(Library.getMix('a'), {
    params: {speed: 3, space: 'cathedral', eq: Array(10).fill(1), vinyl: true, future: 3}, loop: null, bpm: 120, key: {name: 'A minor', root: 9},
    edit: {clips: [{start: 1, end: 3, gain: 1, fadeIn: 0, fadeOut: 0, reverse: false}]}, markers: [{t: 3, name: 'Drop'}, 7]
  })
  Library.getMix('a').params.speed = 1
  assert.equal(Library.getMix('a').params.speed, 3)
  Library.setMix('a', null)
  assert.equal(Library.getMix('a'), null)
  const preset = Library.savePreset('Night', {bass: 4})
  assert.equal(Library.savePreset('night', {bass: 5}).id, preset.id)
  assert.equal(Library.presets.length, 1)
  assert.equal(Library.deletePreset(preset.id), true)
})

// ---------------------------------------------------------------- migration

test('migration from 1.0 and 1.1', async () => {
  const row = ['Club', 7, 15500, 23, 17, 8, 187, 21, 123, 6, 0, 0, 0, 0, 0, 0, 0, -3, 125, 0, 90]
  const storage = fakeStorage({
    lists: [['Favourites', [1, '2', null]], ['Gym', ['2', '2', 'x']], 'bad', [4, 5]],
    custom: [row, ['Short', 1], null, ['Both', ...row.slice(1)]],
    custom2: [{name: 'Both', profile: 'Cathedral', data: [0, 20000, 50, 55, 0, 280, 25, 100, ...Array(15).fill(2), 100, -3, 80, 0]}, {name: 'Bad', data: [1]}, 4]
  })
  let Library = await start(storage, [song(1, 'a', 'b')])
  assert.deepEqual(Library.playlists.map(l => [l.name, l.songs]), [['Favourites', ['1', '2']], ['Gym', ['2', 'x']]])
  assert.deepEqual(Library.presets.map(p => p.name), ['Both', 'Club'])
  const [both, club] = Library.presets.map(p => p.params)
  assert.deepEqual([club.bass, club.highcut, club.echo, club.echoTime, club.echoFeedback, club.width], [7, 15500, 8, 187, 21, 123])
  assert.deepEqual([club.speed, club.vinyl, club.volume, club.space], [1.25, true, 90, 'medium-room'])
  assert.equal(club.eq.length, 10)
  assert.equal(club.eq[0], 6)
  assert.ok(club.eq[1] > 5 && club.eq[1] < 6)
  assert.equal(club.eq[9], -3)
  assert.deepEqual([both.pitch, both.volume, both.space, both.eq], [-3, 80, 'big-room', Array(10).fill(2)])
  assert.ok(storage.data.has('lists') && storage.data.has('custom'))
  Library.deletePlaylist(Library.playlists[1].id)
  Library.flush()
  Library = await start(storage)
  assert.equal(Library.playlists.length, 1)
  assert.equal(Library.presets.length, 2)
})

// ---------------------------------------------------------------- statistics

test('statistics across days', async t => {
  const storage = fakeStorage()
  t.mock.timers.enable({apis: ['Date'], now: new Date(2026, 2, 28, 23, 59, 30)}) // the day before European clocks change
  let Library = await start(storage, [song(1, 'A', 'X feat. Q'), song(2, 'B', 'X'), song(3, 'C', 'Y')])
  Library.notePlay(1, 100)
  Library.notePlay('gone', 50)
  t.mock.timers.setTime(+new Date(2026, 2, 29, 0, 0, 30))
  Library.notePlay(2, 10)
  Library.notePlay(2, NaN)
  t.mock.timers.setTime(+new Date(2026, 2, 30, 12))
  Library.notePlay(3, 5)
  const today = Library.stats(1)
  assert.deepEqual([today.plays, today.seconds, today.byDay], [1, 5, [{date: '2026-03-30', seconds: 5}]])
  const two = Library.stats(2)
  assert.deepEqual(two.songs.map(r => [r.song.id, r.plays, r.seconds]), [['2', 2, 10], ['3', 1, 5]])
  const week = Library.stats(7)
  assert.deepEqual(week.byDay.map(d => d.seconds), [0, 0, 0, 0, 150, 10, 5])
  const all = Library.stats(0)
  assert.deepEqual([all.plays, all.seconds, all.songs.length], [5, 165, 3])
  assert.deepEqual(all.artists.find(a => a.name === 'X'), {name: 'X', plays: 3, seconds: 110})
  assert.deepEqual(all.artists.find(a => a.name === 'Unknown artist'), {name: 'Unknown artist', plays: 1, seconds: 50})
  assert.equal(all.byDay[0].date, '2026-03-28')
  assert.deepEqual(Library.smart().map(l => l.songs.map(s => s.id).join()), ['1,2,3', '3,2,1', '2,1,3', ''])

  t.mock.timers.setTime(+new Date(2028, 0, 1, 12))
  Library.notePlay(1, 1)
  Library.flush()
  assert.equal(storage.json('rt.plays').days.length, 1) // old detail folded away
  Library = await start(storage, [song(1, 'A', 'X'), song(2, 'B', 'X'), song(3, 'C', 'Y')])
  assert.deepEqual([Library.stats(0).plays, Library.stats(0).songs.length], [6, 3])
  assert.equal(Library.stats(30).byDay.length, 30)
})

// ---------------------------------------------------------------- backup and M3U

test('backup round trip, merge, replace and another phone', async () => {
  const rows = [song(1, 'A', 'X', 'L', 100), song(2, 'B', 'Y', 'L', 200)]
  const source = await start(undefined, rows)
  source.toggleFavourite(1)
  source.createPlaylist('Mix', [2, 1, 'gone'])
  source.savePreset('P', {bass: 2})
  source.setMix(2, {params: {speed: 1.5}})
  source.setLyrics(1, 'words')
  source.notePlay(1, 60)
  const backup = source.exportBackup()
  assert.equal(backup.type, 'application/json')

  const storage = fakeStorage()
  const target = await start(storage, rows)
  target.createPlaylist('Own', [2])
  await target.importBackup(backup)
  await target.importBackup(backup)
  assert.deepEqual(target.playlists.map(l => l.name), ['Favourites', 'Own', 'Mix'])
  assert.deepEqual([target.presets.length, target.stats(0).plays, target.getMix(2).params.speed], [1, 1, 1.5])
  assert.equal((await target.lyrics('1')).plain, 'words')
  assert.equal(storage.json('rt.playlists').length, 3)
  await target.importBackup(backup, {mode: 'replace'})
  assert.deepEqual(target.playlists.map(l => l.name), ['Favourites', 'Mix'])

  // Same songs, numbered differently; 1 is now something else and 'A' is 7
  const other = await start(undefined, [song(1, 'Else', 'Z', 'L', 50), song(7, 'A', 'X', 'L', 101), song(8, 'B', 'Y', 'L', 200)])
  await other.importBackup(backup)
  assert.ok(other.isFavourite(7) && !other.isFavourite(1))
  assert.deepEqual(other.playlists[1].songs, ['8', '7', 'gone'])
  assert.equal(other.stats(0).songs[0].song.id, '7')

  const before = JSON.stringify(other.playlists)
  for (const bad of ['', '{', '[]', '{"app":"other"}', '{"app":"roomtone","version":1}', '{"app":"roomtone","version":9,"playlists":[]}'])
    await assert.rejects(other.importBackup(new Blob([bad])), Error)
  await assert.rejects(other.importBackup(null), Error)
  await other.importBackup(new Blob(['{"app":"roomtone","playlists":[{"id":"__proto__","name":"<b>","songs":[{}]}],"mixes":[["1",{"__proto__":{"x":1}}]],"presets":5,"plays":[],"lyrics":{},"songs":"x"}']))
  assert.equal(JSON.stringify(other.playlists.slice(0, 2)), before)
  assert.equal({}.x, undefined)
})

test('M3U', async () => {
  const Library = await start(undefined, [
    song(1, 'One: Two', 'X', 'L', 100), song(2, 'B', 'Y', 'L', 200), song(3, 'Same', 'P', 'L', 100), song(4, 'Same', 'Q', 'L', 300)
  ])
  const list = Library.createPlaylist('Out', [2, 'gone', 1, 4])
  const text = await Library.exportM3U(list.id).text()
  assert.ok(text.startsWith('#EXTM3U\n#PLAYLIST:Out\n#EXTINF:200,Y - B\nY - B.mp3\n'))
  const back = await Library.importM3U(new File([text], 'x.m3u'))
  assert.deepEqual([back.name, back.matched, back.missing], ['Out', 3, 0])
  assert.deepEqual(Library.playlists.find(l => l.id === back.id).songs, ['2', '1', '4'])
  const paths = ['C:\\Music\\X\\01 One Two.mp3', '/sd/Y%20-%20B.mp3', '/music/Q/Album/07 - Same.flac', '#EXTINF:100,Same', 'whatever.mp3', '#EXTINF:500,Y - B', 'zzz.mp3', 'nope.ogg']
  const result = await Library.importM3U(new File([paths.join('\r\n')], 'Old list.m3u8'))
  assert.deepEqual([result.name, result.matched, result.missingNames], ['Old list', 4, ['Y - B', 'nope.ogg']])
  assert.deepEqual(Library.playlists.at(-1).songs, ['1', '2', '4', '3'])
  const lists = Library.playlists.length
  assert.equal((await Library.importM3U(new File(['nope.mp3'], 'a.m3u'))).matched, 0)
  assert.equal(Library.playlists.length, lists)
  await assert.rejects(Library.importM3U(new File([''], 'a.m3u')))
  assert.ok(Library.exportM3U('recently-added'))
})

// ---------------------------------------------------------------- speed

test('5000 songs', async t => {
  const words = 'love night river dancing blue Świat über heart fire rain golden shadow street summer'.split(' ')
  const pick = n => words[(n * 7919 >>> 3) % words.length]
  const rows = Array.from({length: 5000}, (_, i) => song(i, `${pick(i)} ${pick(i * 3)} ${i}`, `Artist ${i % 400}`, `Album ${i % 700}`, 100 + i % 300, 1e9 + i))
  const Library = await start(undefined, rows)
  const time = (label, limit, work) => {
    const began = performance.now()
    work()
    const took = performance.now() - began
    t.diagnostic(`${label}: ${took.toFixed(1)} ms`)
    assert.ok(took < limit, `${label} took ${took} ms`)
  }
  time('albums and artists', 600, () => { Library.albums(); Library.artists() })
  time('first search', 600, () => Library.search('love'))
  for (const q of ['l', 'swiat', 'artist 12 river', 'zzzz']) time(`search ${q}`, 200, () => Library.search(q))
  time('sort by title', 400, () => Library.sort(Library.songs, 'title'))
  time('smart lists', 600, () => Library.smart())
  time('1000 listens', 400, () => { for (let i = 0; i < 1000; i++) Library.notePlay(i, 100) })
  time('statistics', 200, () => Library.stats(0))
})
