// Songs, playlists, statistics, lyrics, artwork and backups. Data only: the interface listens for 'change'.
globalThis.Library = (() => {
  'use strict'

  const UNKNOWN_ARTIST = 'Unknown artist', UNKNOWN_ALBUM = 'Unknown album'
  const FAVOURITES = 'favourites'
  const DAY = 86400000
  const SMART_LIMIT = 100
  const DETAIL_DAYS = 400, DETAIL_ENTRIES = 20000, SUM_DAYS = 4000, MAX_TOTALS = 20000
  const MAX_MIXES = 4000
  const MAX_LYRICS = 200000
  const MAX_PICTURE = 16 << 20
  const ART_SIZE = 480, ART_URLS = 400, ART_URL_MIN_AGE = 120000, ART_STORED = 2000, ANALYSIS_STORED = 200
  const ART_RETRY = 30 * DAY

  // ---------------------------------------------------------------- events

  const listeners = new Map()

  function on(name, fn) {
    if (!listeners.has(name)) listeners.set(name, new Set())
    listeners.get(name).add(fn)
    return () => listeners.get(name).delete(fn)
  }

  function emit(name, detail) {
    for (const fn of [...listeners.get(name) || []]) {
      try { fn(detail) } catch (error) { console.error(error) }
    }
  }

  // ---------------------------------------------------------------- small helpers

  const isObject = x => x !== null && typeof x === 'object' && !Array.isArray(x)
  const clamp = (x, low, high) => Math.min(high, Math.max(low, x))
  const isId = x => (typeof x === 'string' && x !== '' && x.length <= 1000) || (typeof x === 'number' && Number.isFinite(x))
  const positive = x => Number.isFinite(x) && x > 0 ? x : 0
  const count = x => Math.floor(positive(x))
  const newId = prefix => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  const unique = ids => [...new Set(ids.filter(isId).map(String))]

  function cleanName(name, fallback) {
    const text = typeof name === 'string' ? name.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 100) : ''
    return text || fallback
  }

  const SPECIAL = {ł: 'l', ø: 'o', đ: 'd', ð: 'd', þ: 'th', ß: 'ss', æ: 'ae', œ: 'oe', ı: 'i', ħ: 'h'}

  // Lower case, no accents, no punctuation: the form used for searching, grouping and matching.
  function fold(text) {
    const lower = String(text).toLowerCase()
    const plain = lower.normalize('NFD').replace(/\p{M}+/gu, '').replace(/[łøđðþßæœıħ]/g, c => SPECIAL[c])
      .replace(/['’`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    return plain || lower.trim()
  }

  let collator
  const compare = (a, b) => (collator ||= new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'})).compare(a, b)

  // "A feat. B" belongs with the rest of A.
  const mainArtist = artist =>
    artist.replace(/\s*[([]?\b(?:feat\.?|ft\.|featuring)\s.*$/i, '').replace(/\s*;.*$/, '').trim() || artist

  const withoutExtension = name => name.replace(/\.[^.\\/]{1,5}$/, '')

  // At most `limit` jobs at once. Newest first, so the rows on screen win over those already scrolled past.
  function pool(limit) {
    const waiting = []
    let active = 0
    function next() {
      while (active < limit && waiting.length) {
        const {job, resolve, reject} = waiting.pop()
        active++
        job().then(resolve, reject).finally(() => { active--; next() })
      }
    }
    return job => new Promise((resolve, reject) => {
      waiting.push({job, resolve, reject})
      next()
    })
  }

  // ---------------------------------------------------------------- storage

  const memory = new Map()
  let storageOk = true

  function disk() {
    try { return globalThis.localStorage || null } catch { return null }
  }

  function readRaw(key) {
    if (memory.has(key)) return memory.get(key)
    try { return disk()?.getItem(key) ?? null } catch { return null }
  }

  function readJSON(key) {
    const raw = readRaw(key)
    if (raw === null) return undefined
    try { return JSON.parse(raw) } catch {
      // Keep what could not be read, so that the next save does not destroy it for good.
      if (key.startsWith('rt.')) writeRaw(key + '.bad', raw)
      return undefined
    }
  }

  function writeRaw(key, text) {
    try {
      disk().setItem(key, text)
      memory.delete(key)
      storageOk = true
    } catch (error) {
      memory.set(key, text)
      const first = storageOk
      storageOk = false
      if (first) emit('storage', error)
    }
  }

  const stores = []

  // A value in localStorage. save() is debounced; flush() writes whatever is outstanding.
  function store(key, delay, parse, serialise = x => x) {
    let timer = null
    const self = {
      value: parse(undefined),
      load() { self.value = parse(readJSON(key)) },
      save() { timer ??= setTimeout(self.flush, delay) },
      flush() {
        if (timer === null) return
        clearTimeout(timer)
        timer = null
        writeRaw(key, JSON.stringify(serialise(self.value)))
      }
    }
    stores.push(self)
    return self
  }

  const flush = () => stores.forEach(s => s.flush())

  // IndexedDB holds the bulky things. Every failure reads as "not cached".
  let database

  function openDatabase() {
    return database ||= new Promise(resolve => {
      const timer = setTimeout(() => resolve(null), 4000)
      const finish = db => { clearTimeout(timer); resolve(db) }
      try {
        const request = globalThis.indexedDB.open('roomtone', 1)
        request.onupgradeneeded = () => {
          request.result.createObjectStore('art').createIndex('time', 'time')
          request.result.createObjectStore('analysis').createIndex('time', 'time')
          request.result.createObjectStore('lyrics')
        }
        request.onsuccess = () => {
          const db = request.result
          db.onversionchange = () => { db.close(); database = Promise.resolve(null) }
          db.onclose = () => { database = null }
          finish(db)
        }
        request.onerror = () => finish(null)
      } catch { finish(null) }
    })
  }

  // Resolves with the result of the request that `work` returns, or undefined after any failure.
  async function transact(name, mode, work) {
    const db = await openDatabase()
    if (!db) return undefined
    return new Promise(resolve => {
      try {
        const transaction = db.transaction(name, mode)
        const request = work(transaction.objectStore(name))
        transaction.oncomplete = () => resolve(request ? request.result : true)
        transaction.onerror = transaction.onabort = () => resolve(undefined)
      } catch { resolve(undefined) }
    })
  }

  const dbGet = (name, key) => transact(name, 'readonly', s => s.get(key))
  const dbPut = (name, key, value) => transact(name, 'readwrite', s => { s.put(value, key) })

  function prune(name, keep) {
    return transact(name, 'readwrite', s => {
      const total = s.count()
      total.onsuccess = () => {
        let excess = total.result - keep
        if (excess <= 0) return
        s.index('time').openKeyCursor().onsuccess = event => {
          const cursor = event.target.result
          if (!cursor || excess-- <= 0) return
          s.delete(cursor.primaryKey)
          cursor.continue()
        }
      }
    })
  }

  // ---------------------------------------------------------------- validation

  const PARAMS = {
    speed: [.25, 3], pitch: [-12, 12], volume: [0, 200], balance: [-100, 100],
    bass: [-24, 24], treble: [-24, 24], lowcut: [20, 20000], highcut: [20, 20000], width: [0, 200],
    vocals: [-100, 100], drive: [0, 100], compress: [0, 100],
    chorus: [0, 100], flanger: [0, 100], phaser: [0, 100], tremolo: [0, 100],
    orbit: [0, 100], orbitRate: [.01, 5], echo: [0, 100], echoTime: [1, 2000], echoFeedback: [0, 95],
    spaceAmount: [0, 100], spaceSize: [50, 200], spaceDistance: [50, 200], spaceTone: [-100, 100]
  }
  const SWITCHES = ['vinyl', 'echoPingpong']
  const safeKey = key => /^[a-zA-Z]\w{0,39}$/.test(key) && !(key in Object.prototype)

  // Plain bounded JSON data, for fields whose exact shape belongs to the interface.
  function plain(value, depth = 4) {
    if (value === null || typeof value === 'boolean') return value
    if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
    if (typeof value === 'string') return value.slice(0, 2000)
    if (depth === 0 || typeof value !== 'object') return undefined
    if (Array.isArray(value)) return value.slice(0, 2000).map(x => plain(x, depth - 1)).filter(x => x !== undefined)
    const result = {}
    for (const key of Object.keys(value).slice(0, 100)) {
      const item = safeKey(key) ? plain(value[key], depth - 1) : undefined
      if (item !== undefined) result[key] = item
    }
    return result
  }

  function cleanParams(params) {
    if (!isObject(params)) return null
    const result = {}
    for (const [key, value] of Object.entries(params)) {
      if (Object.hasOwn(PARAMS, key)) {
        if (Number.isFinite(value)) result[key] = clamp(value, ...PARAMS[key])
      } else if (SWITCHES.includes(key)) result[key] = Boolean(value)
      else if (key === 'eq') {
        if (Array.isArray(value) && value.length === 10) result.eq = value.map(x => Number.isFinite(x) ? clamp(x, -24, 24) : 0)
      } else if (key === 'space') {
        if (typeof value === 'string' && /^[a-z0-9-]{1,60}$/.test(value)) result.space = value
      } else if (safeKey(key) && typeof value !== 'object') {
        const extra = plain(value)
        if (extra !== undefined) result[key] = extra
      }
    }
    return result
  }

  function cleanEdit(edit) {
    if (!isObject(edit) || !Array.isArray(edit.clips)) return null
    const clips = edit.clips.slice(0, 5000)
      .filter(c => isObject(c) && Number.isFinite(c.start) && c.start >= 0 && Number.isFinite(c.end) && c.end > c.start)
      .map(c => ({
        start: c.start, end: c.end, gain: Number.isFinite(c.gain) ? clamp(c.gain, 0, 10) : 1,
        fadeIn: positive(c.fadeIn), fadeOut: positive(c.fadeOut), reverse: Boolean(c.reverse)
      }))
    return clips.length ? {clips} : null
  }

  function cleanLoop(loop) {
    const valid = isObject(loop) && Number.isFinite(loop.start) && loop.start >= 0 && Number.isFinite(loop.end) && loop.end > loop.start
    return valid ? {start: loop.start, end: loop.end} : null
  }

  function cleanMix(mix) {
    if (!isObject(mix)) return null
    const result = {}
    for (const [key, value] of Object.entries(mix)) {
      if (value === undefined) continue
      if (key === 'params') result.params = cleanParams(value)
      else if (key === 'edit') result.edit = cleanEdit(value)
      else if (key === 'loop') result.loop = cleanLoop(value)
      else if (key === 'markers') result.markers = Array.isArray(value) ? plain(value) : []
      else if (safeKey(key)) {
        const extra = plain(value)
        if (extra !== undefined) result[key] = extra
      }
    }
    return Object.keys(result).length ? result : null
  }

  function parsePlaylists(data) {
    const result = [{id: FAVOURITES, name: 'Favourites', songs: []}]
    const seen = new Set()
    for (const list of Array.isArray(data) ? data : []) {
      if (!isObject(list) || !isId(list.id) || !Array.isArray(list.songs) || seen.has(String(list.id))) continue
      const id = String(list.id), songs = unique(list.songs)
      seen.add(id)
      if (id === FAVOURITES) result[0].songs = songs
      else result.push({id, name: cleanName(list.name, 'Playlist'), songs})
    }
    return result
  }

  function parsePresets(data) {
    const result = [], seen = new Set()
    for (const preset of Array.isArray(data) ? data : []) {
      const params = isObject(preset) && isId(preset.id) && cleanParams(preset.params)
      if (!params || seen.has(String(preset.id))) continue
      seen.add(String(preset.id))
      result.push({id: String(preset.id), name: cleanName(preset.name, 'Preset'), params})
    }
    return result
  }

  const rows = data => Array.isArray(data) ? data.filter(Array.isArray) : []

  // Pairs rather than an object: numeric ids would lose their "oldest first" order as object keys.
  function parseMixes(data) {
    const result = new Map()
    for (const [id, value] of rows(data)) {
      const mix = isId(id) && cleanMix(value)
      if (mix) result.set(String(id), mix)
    }
    return result
  }

  function parseTexts(data) {
    const result = new Map()
    for (const [id, text] of rows(data))
      if (isId(id) && typeof text === 'string' && text.trim()) result.set(String(id), text.slice(0, MAX_LYRICS))
    return result
  }

  const isDate = x => typeof x === 'string' && /^\d{4}-\d\d-\d\d$/.test(x)

  // totals: id -> {plays, seconds, last, title, artist}, for ever
  // sums:   date -> [plays, seconds], for years
  // days:   date -> id -> [plays, seconds], for about a year
  function parsePlays(data) {
    const result = {totals: new Map(), sums: new Map(), days: new Map()}
    if (!isObject(data)) return result
    for (const [id, plays, seconds, last, title, artist] of rows(data.totals)) {
      if (isId(id)) result.totals.set(String(id), {
        plays: count(plays), seconds: positive(seconds), last: positive(last),
        title: cleanName(title, 'Unknown song'), artist: cleanName(artist, UNKNOWN_ARTIST)
      })
    }
    for (const [date, plays, seconds] of rows(data.sums))
      if (isDate(date)) result.sums.set(date, [count(plays), positive(seconds)])
    for (const [date, entries] of rows(data.days)) {
      if (!isDate(date)) continue
      const songs = rows(entries).filter(e => isId(e[0]))
      result.days.set(date, new Map(songs.map(([id, plays, seconds]) => [String(id), [count(plays), positive(seconds)]])))
    }
    return result
  }

  const tenths = x => Math.round(x * 10) / 10
  const serialisePlays = p => ({
    totals: [...p.totals].map(([id, t]) => [id, t.plays, tenths(t.seconds), t.last, t.title, t.artist]),
    sums: [...p.sums].map(([date, [plays, seconds]]) => [date, plays, tenths(seconds)]),
    days: [...p.days].map(([date, songs]) => [date, [...songs].map(([id, [plays, seconds]]) => [id, plays, tenths(seconds)])])
  })

  const playlists = store('rt.playlists', 100, parsePlaylists)
  const presets = store('rt.presets', 100, parsePresets)
  const hidden = store('rt.hidden', 100, data => new Set(unique(Array.isArray(data) ? data : [])), set => [...set])
  const mixes = store('rt.mixes', 800, parseMixes, map => [...map])
  const plays = store('rt.plays', 1500, parsePlays, serialisePlays)
  const lyricsFallback = store('rt.lyrics', 800, parseTexts, map => [...map]) // only used without IndexedDB
  let lyricsTexts = new Map()

  // ---------------------------------------------------------------- byte access

  const decoders = {}
  const decode = (bytes, encoding) => (decoders[encoding] ||= new TextDecoder(encoding)).decode(bytes)

  function decodeUtf8OrLatin(bytes) {
    try { return new TextDecoder('utf-8', {fatal: true}).decode(bytes) } catch { return decode(bytes, 'windows-1252') }
  }

  function decodeFile(bytes) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return decode(bytes, 'utf-16le')
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return decode(bytes, 'utf-16be')
    return decodeUtf8OrLatin(bytes)
  }

  const u16 = (b, i) => b[i] << 8 | b[i + 1]
  const u24 = (b, i) => b[i] << 16 | b[i + 1] << 8 | b[i + 2]
  const u32 = (b, i) => b[i] * 0x1000000 + u24(b, i + 1)
  const u32le = (b, i) => b[i + 3] * 0x1000000 + (b[i + 2] << 16 | b[i + 1] << 8 | b[i])
  const synchsafe = (b, i) => (b[i] & 127) << 21 | (b[i + 1] & 127) << 14 | (b[i + 2] & 127) << 7 | b[i + 3] & 127
  const ascii = (b, start, end) => String.fromCharCode(...b.subarray(start, end))

  // Reads part of a URL. The server may ignore the end of the range or the whole header, so the stream is cancelled
  // as soon as enough has arrived.
  async function fetchRange(url, start, length) {
    const control = new AbortController()
    const timer = setTimeout(() => control.abort(), 15000)
    try {
      const response = await fetch(url, {headers: {Range: `bytes=${start}-${start + length - 1}`}, signal: control.signal})
      const range = /^bytes (\d+)-\d+\/(\d+)/.exec(response.headers.get('Content-Range') || '')
      let skip = response.status === 200 ? start : 0
      if (!response.ok || !response.body || skip > 4 << 20 || (range && Number(range[1]) !== start)) {
        response.body?.cancel().catch(() => {})
        if (response.status === 416) return {bytes: new Uint8Array(0), total: start}
        throw Error('Cannot read this part of the song')
      }
      const total = range ? Number(range[2]) : response.status === 200 ? Number(response.headers.get('Content-Length')) : 0
      const reader = response.body.getReader(), bytes = new Uint8Array(length)
      let got = 0
      while (got < length) {
        const {done, value} = await reader.read()
        if (done) break
        const drop = Math.min(skip, value.length), part = value.subarray(drop, drop + length - got)
        skip -= drop
        bytes.set(part, got)
        got += part.length
      }
      reader.cancel().catch(() => {})
      return {bytes: bytes.subarray(0, got), total: total || (got < length ? start + got : 0)}
    } finally { clearTimeout(timer) }
  }

  // A source has `size` (Infinity until known) and at(offset, length), which gives up to `length` bytes. It reads in
  // windows, so that small steps through a file stay cheap.
  function windowed(size, read) {
    let start = 0, bytes = new Uint8Array(0), reads = 0, volume = 0
    const source = {
      size,
      async at(offset, length) {
        length = Math.min(length, source.size - offset)
        if (!(length > 0)) return new Uint8Array(0)
        if (offset < start || offset + length > start + bytes.length) {
          const wanted = Math.min(Math.max(length, 32768), source.size - offset)
          if (++reads > 600 || (volume += wanted) > 64 << 20) throw Object.assign(Error('Too much tag data'), {hopeless: true})
          bytes = await read(offset, wanted, source)
          start = offset
        }
        return bytes.subarray(offset - start, offset - start + length)
      }
    }
    return source
  }

  const blobSource = blob => windowed(blob.size, async (offset, length) =>
    new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer()))

  const urlSource = url => windowed(Infinity, async (offset, length, source) => {
    const {bytes, total} = await fetchRange(url, offset, length)
    if (total) source.size = total
    return bytes
  })

  const bytesSource = bytes => ({size: bytes.length, at: async (offset, length) => bytes.subarray(offset, offset + length)})

  const openSource = song => files.has(song.id) ? blobSource(files.get(song.id)) : urlSource(song.url)

  // ---------------------------------------------------------------- tags

  // want: {art, lyrics}. Malformed contents give whatever could be understood; only a failed read rejects.
  async function readTags(source, want = {}) {
    const tags = {
      title: '', artist: '', album: '', albumArtist: '', track: 0, seconds: 0,
      picture: null, pictureType: -1, synced: null, plain: ''
    }
    let failure = null
    const guarded = {
      get size() { return source.size },
      async at(offset, length) {
        try { return await source.at(offset, length) } catch (error) { failure = error; throw error }
      }
    }
    try { await readAny(guarded, {tags, want}) } catch { if (failure && !failure.hopeless) throw failure }
    return tags
  }

  async function readAny(source, context) {
    let head = (await source.at(0, 16)).slice(), start = 0
    if (head.length < 10) return
    if (ascii(head, 0, 3) === 'ID3') {
      const size = synchsafe(head, 6)
      start = 10 + size + (head[3] === 4 && head[5] & 0x10 ? 10 : 0)
      await readID3(source, head, size, context)
      head = (await source.at(start, 16)).slice()
    }
    if (ascii(head, 0, 4) === 'fLaC') await readFlac(source, start + 4, context)
    else if (start === 0 && ascii(head, 0, 4) === 'OggS') await readOgg(source, context)
    else if (start === 0 && ascii(head, 4, 8) === 'ftyp') await readMP4(source, context)
    else if (!context.tags.title && Number.isFinite(source.size) && source.size > 128) await readID3v1(source, context)
  }

  function setText(tags, key, value) {
    const text = value.replace(/\0+$/, '').replace(/\0+/g, ', ').trim().slice(0, 1000)
    if (text) tags[key] ||= text
  }

  function addLyrics(tags, text) {
    const {synced, plain} = parseLyrics(text.replace(/\0+$/, ''))
    if (synced) tags.synced ||= synced
    else tags.plain ||= plain || ''
  }

  // The front cover (type 3) wins over any other picture.
  function offerPicture(tags, type, data) {
    if (data.length < 16 || (tags.picture && (type !== 3 || tags.pictureType === 3))) return
    tags.picture = data.slice()
    tags.pictureType = type
  }

  function removeUnsynchronisation(bytes) {
    const result = new Uint8Array(bytes.length)
    let n = 0
    for (let i = 0; i < bytes.length; i++) {
      result[n++] = bytes[i]
      if (bytes[i] === 0xff && bytes[i + 1] === 0) i++
    }
    return result.subarray(0, n)
  }

  const FRAMES_22 = {TT2: 'TIT2', TP1: 'TPE1', TP2: 'TPE2', TAL: 'TALB', TRK: 'TRCK', TXX: 'TXXX', ULT: 'USLT', SLT: 'SYLT', PIC: 'APIC'}
  const ID3_TEXT = {TIT2: 'title', TPE1: 'artist', TPE2: 'albumArtist', TALB: 'album'}

  async function readID3(source, head, size, context) {
    const version = head[3], flags = head[5]
    if (version < 2 || version > 4) return
    let body = source, pos = 10, end = Math.min(10 + size, source.size)
    if (version < 4 && flags & 0x80) {
      // Frame headers are scrambled too, so there is no skipping over parts of the tag.
      if (size > MAX_PICTURE + (1 << 20)) return
      const bytes = removeUnsynchronisation(await source.at(10, size))
      body = bytesSource(bytes)
      pos = 0
      end = bytes.length
    }
    if (version > 2 && flags & 0x40) {
      const extended = await body.at(pos, 4)
      if (extended.length < 4) return
      pos += version === 4 ? Math.max(6, synchsafe(extended, 0)) : 4 + u32(extended, 0)
    }
    const idLength = version === 2 ? 3 : 4, headerSize = version === 2 ? 6 : 10
    const isFrame = b => b.length >= idLength && /^[A-Z][A-Z0-9]{2,3}$/.test(ascii(b, 0, idLength))

    for (let n = 0; n < 2000 && pos + headerSize <= end; n++) {
      const header = (await body.at(pos, headerSize)).slice()
      if (header.length < headerSize || !isFrame(header)) return
      const start = pos + headerSize
      let length = version === 2 ? u24(header, 3) : u32(header, 4)
      if (version === 4 && length > 127) {
        // Some writers store plain integers here. Believe whichever reading leads to another frame.
        const proper = synchsafe(header, 4)
        const leadsOn = async size => {
          if (start + size >= end) return start + size === end
          const next = await body.at(start + size, 4)
          return next[0] === 0 || isFrame(next)
        }
        if (header.subarray(4, 8).every(x => x < 128) && (await leadsOn(proper) || !await leadsOn(length))) length = proper
      }
      pos = start + length
      if (pos > end) return
      const id = ascii(header, 0, idLength)
      await readFrame(body, version, version === 2 ? FRAMES_22[id] : id, header, start, length, context)
    }
  }

  async function readFrame(body, version, id, header, start, length, {tags, want}) {
    const isText = id in ID3_TEXT || id === 'TRCK', isPicture = id === 'APIC'
    const isLyrics = id === 'USLT' || id === 'SYLT' || id === 'TXXX'
    if (!(isText || (isPicture && want.art) || (isLyrics && want.lyrics))) return
    if (length > (isPicture ? MAX_PICTURE : 1 << 20)) return

    const format = version > 2 ? header[9] : 0
    let skip = 0
    if (version === 3) {
      if (format & 0xc0) return // compressed or encrypted
      if (format & 0x20) skip = 1
    } else if (version === 4) {
      if (format & 0x0c) return
      skip = (format & 0x40 ? 1 : 0) + (format & 0x01 ? 4 : 0)
    }
    if (isPicture && tags.picture) {
      if (tags.pictureType === 3) return
      const peek = await body.at(start + skip, Math.min(128, length))
      if (peek[version === 2 ? 4 : peek.indexOf(0, 1) + 1] !== 3) return
    }
    let data = await body.at(start, length)
    if (data.length < length) return
    data = data.subarray(skip)
    if (version === 4 && format & 0x02) data = removeUnsynchronisation(data)
    if (data.length < 2) return

    const encoding = data[0], content = data.subarray(1)
    if (id in ID3_TEXT) setText(tags, ID3_TEXT[id], id3Text(content, encoding))
    else if (id === 'TRCK') tags.track ||= count(parseInt(id3Text(content, encoding)))
    else if (id === 'APIC') {
      const mimeEnd = version === 2 ? 3 : data.indexOf(0, 1), typeAt = mimeEnd + 1
      if (mimeEnd < 1 || ascii(data, 1, 4) === '-->') return // a link to a picture elsewhere
      offerPicture(tags, data[typeAt], data.subarray(textEnd(data, typeAt + 1, encoding).next))
    } else if (id === 'TXXX') {
      const {end, next} = textEnd(data, 1, encoding)
      if (/lyrics/i.test(id3Text(data.subarray(1, end), encoding))) addLyrics(tags, id3Text(data.subarray(next), encoding, content))
    } else if (id === 'USLT') {
      addLyrics(tags, id3Text(data.subarray(textEnd(data, 4, encoding).next), encoding, data.subarray(4)))
    } else readSYLT(data, encoding, tags)
  }

  function textEnd(data, start, encoding) {
    if (encoding === 1 || encoding === 2) {
      for (let i = start; i + 1 < data.length; i += 2) if (!data[i] && !data[i + 1]) return {end: i, next: i + 2}
    } else {
      const i = data.indexOf(0, start)
      if (i >= 0) return {end: i, next: i + 1}
    }
    return {end: data.length, next: data.length}
  }

  // `earlier`: an earlier string of the same frame, whose byte order applies where this one has no mark of its own.
  function id3Text(bytes, encoding, earlier) {
    if (encoding === 3) return decode(bytes, 'utf-8')
    if (encoding !== 1 && encoding !== 2) return decodeUtf8OrLatin(bytes)
    const order = b => b?.[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : b?.[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : null
    const even = bytes.subarray(0, bytes.length & ~1)
    // Each value of a 2.4 list may carry a mark of its own; the decoder only consumes the first.
    return decode(even, order(even) || order(earlier) || (encoding === 2 ? 'utf-16be' : 'utf-16le')).replace(/\ufeff/g, '')
  }

  function readSYLT(data, encoding, tags) {
    if (data.length < 7 || data[4] !== 2 || data[5] > 2) return // only millisecond stamps, only words
    const first = data.subarray(6), entries = []
    for (let pos = textEnd(data, 6, encoding).next; pos < data.length && entries.length < 20000;) {
      const {end, next} = textEnd(data, pos, encoding)
      if (next + 4 > data.length) break
      entries.push({t: u32(data, next) / 1000, text: id3Text(data.subarray(pos, end), encoding, first)})
      pos = next + 4
    }
    // Karaoke files stamp each syllable and start a line with a newline.
    const startsLine = entry => /^[\r\n]/.test(entry.text)
    const syllables = entries.filter(startsLine).length > 0 && !entries.slice(1).every(startsLine)
    const lines = []
    for (const entry of entries) {
      if (syllables && lines.length && !startsLine(entry)) lines[lines.length - 1].text += entry.text
      else lines.push({...entry})
    }
    for (const line of lines) line.text = line.text.replace(/\s+/g, ' ').trim()
    if (lines.some(l => l.text)) tags.synced = lines.sort((a, b) => a.t - b.t)
  }

  async function readID3v1(source, {tags}) {
    const data = await source.at(source.size - 128, 128)
    if (data.length < 128 || ascii(data, 0, 3) !== 'TAG') return
    const field = start => decodeUtf8OrLatin(data.subarray(start, start + 30)).replace(/\0.*$/s, '')
    setText(tags, 'title', field(3))
    setText(tags, 'artist', field(33))
    setText(tags, 'album', field(63))
  }

  async function readFlac(source, pos, context) {
    for (let n = 0; n < 200; n++) {
      const header = (await source.at(pos, 4)).slice()
      if (header.length < 4) return
      const type = header[0] & 127, length = u24(header, 1)
      pos += 4
      if (type === 0) readStreamInfo(await source.at(pos, length), context.tags)
      else if (type === 4) readVorbisComment(await source.at(pos, length), context)
      else if (type === 6 && context.want.art) readPictureBlock(await source.at(pos, length), context.tags)
      pos += length
      if (header[0] & 128) return
    }
  }

  function readStreamInfo(data, tags) {
    if (data.length < 18) return
    const rate = u24(data, 10) >> 4, samples = (data[13] & 15) * 2 ** 32 + u32(data, 14)
    if (rate) tags.seconds = samples / rate
  }

  function readPictureBlock(data, tags) {
    if (data.length < 32 || ascii(data, 8, 11) === '-->') return
    const description = 8 + u32(data, 4)
    if (description + 4 > data.length) return
    const lengthAt = description + 4 + u32(data, description) + 16
    if (lengthAt + 4 > data.length) return
    const start = lengthAt + 4, end = start + u32(data, lengthAt)
    if (end <= data.length) offerPicture(tags, u32(data, 0), data.subarray(start, end))
  }

  const VORBIS_TEXT = {TITLE: 'title', ARTIST: 'artist', ALBUM: 'album', ALBUMARTIST: 'albumArtist', 'ALBUM ARTIST': 'albumArtist'}

  function readVorbisComment(data, {tags, want}) {
    if (data.length < 8) return
    let pos = 4 + u32le(data, 0)
    if (pos + 4 > data.length) return
    const total = Math.min(u32le(data, pos), 10000), texts = {}
    pos += 4
    for (let n = 0; n < total && pos + 4 <= data.length; n++) {
      const start = pos + 4, end = start + u32le(data, pos)
      if (end > data.length) break
      pos = end
      const entry = data.subarray(start, end), equals = entry.subarray(0, 64).indexOf(61)
      if (equals < 1) continue
      const key = ascii(entry, 0, equals).toUpperCase(), value = () => decode(entry.subarray(equals + 1), 'utf-8')
      if (key in VORBIS_TEXT) (texts[VORBIS_TEXT[key]] ||= []).push(value())
      else if (key === 'TRACKNUMBER') tags.track ||= count(parseInt(value()))
      else if (want.lyrics && /^(UNSYNCED|SYNCED)?LYRICS$/.test(key)) addLyrics(tags, value())
      else if (want.art && key === 'METADATA_BLOCK_PICTURE') readPictureBlock(fromBase64(value()), tags)
      else if (want.art && key === 'COVERART') offerPicture(tags, 0, fromBase64(value()))
    }
    for (const key in texts) setText(tags, key, texts[key].join(', '))
  }

  function fromBase64(text) {
    try { return Uint8Array.from(atob(text.trim()), c => c.charCodeAt(0)) } catch { return new Uint8Array(0) }
  }

  async function readOgg(source, context) {
    let pos = 0, serial = null, kind = null, rate = 0, preskip = 0
    let wanted = 2, packets = 0, parts = [], size = 0

    for (let pages = 0; pages < 2000 && packets < wanted; pages++) {
      const head = (await source.at(pos, 282)).slice()
      if (head.length < 27 || ascii(head, 0, 4) !== 'OggS') return
      const segments = head.subarray(27, 27 + head[26]), stream = u32le(head, 14)
      const bodyStart = pos + 27 + head[26], bodySize = segments.reduce((a, b) => a + b, 0)
      pos = bodyStart + bodySize
      if (serial !== null && stream !== serial) continue
      const body = (await source.at(bodyStart, bodySize)).slice()
      if (body.length < bodySize) return
      if (serial === null) {
        if (ascii(body, 0, 8) === 'OpusHead') { kind = 'opus'; rate = 48000; preskip = body[10] | body[11] << 8 }
        else if (ascii(body, 1, 7) === 'vorbis') { kind = 'vorbis'; rate = u32le(body, 12) }
        else if (ascii(body, 1, 5) === 'FLAC') { kind = 'flac'; rate = u24(body, 27) >> 4; wanted = 1 + clamp(u16(body, 7), 1, 50) }
        else continue
        serial = stream
      }
      let start = 0, end = 0
      for (const length of segments) {
        end += length
        if (length === 255) continue
        parts.push(body.subarray(start, end))
        if (packets++ > 0) readOggPacket(joined(parts), kind, context)
        parts = []
        size = 0
        start = end
        if (packets === wanted) break
      }
      if (start < bodySize && packets < wanted) {
        parts.push(body.subarray(start))
        if ((size += bodySize - start) > MAX_PICTURE * 1.4) return
      }
    }

    // The last page tells the length. Only needed for picked files, which are read without art or lyrics.
    if (!rate || context.want.art || context.want.lyrics || !Number.isFinite(source.size)) return
    const tail = await source.at(Math.max(0, source.size - 65536), 65536)
    for (let i = tail.length - 27; i >= 0; i--) {
      if (tail[i] !== 79 || ascii(tail, i, i + 4) !== 'OggS' || u32le(tail, i + 14) !== serial) continue
      if (u32le(tail, i + 10) === 0xffffffff) continue // no packet ends on this page
      context.tags.seconds = positive((u32le(tail, i + 6) + u32le(tail, i + 10) * 2 ** 32 - preskip) / rate)
      return
    }
  }

  function joined(parts) {
    const result = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
    let offset = 0
    for (const part of parts) { result.set(part, offset); offset += part.length }
    return result
  }

  function readOggPacket(data, kind, context) {
    const block = data[0] & 127
    if (kind === 'opus' && ascii(data, 0, 8) === 'OpusTags') readVorbisComment(data.subarray(8), context)
    else if (kind === 'vorbis' && data[0] === 3) readVorbisComment(data.subarray(7), context)
    else if (kind === 'flac' && block === 4) readVorbisComment(data.subarray(4), context)
    else if (kind === 'flac' && block === 6 && context.want.art) readPictureBlock(data.subarray(4), context.tags)
  }

  const MP4_TEXT = {'\u00a9nam': 'title', '\u00a9ART': 'artist', '\u00a9alb': 'album', aART: 'albumArtist'}
  const MP4_CHILD = {file: 'moov', moov: 'udta', udta: 'meta', meta: 'ilst'}

  // Calls visit(type, start, length) for each box until it returns true.
  async function eachBox(source, pos, end, visit) {
    for (let n = 0; n < 4096 && pos + 8 <= end; n++) {
      const head = (await source.at(pos, 16)).slice()
      if (head.length < 8) return
      let size = u32(head, 0), header = 8
      if (size === 1) {
        if (head.length < 16) return
        size = u32(head, 8) * 2 ** 32 + u32(head, 12)
        header = 16
      } else if (size === 0) size = end - pos
      if (size < header || pos + size > end) return
      if (await visit(ascii(head, 4, 8), pos + header, size - header) === true) return
      pos += size
    }
  }

  async function readMP4(source, {tags, want}) {
    async function item(type, start, length) {
      const isArt = type === 'covr', isLyrics = type === '\u00a9lyr' || type === '----'
      if (!(type in MP4_TEXT || type === 'trkn' || (isArt && want.art) || (isLyrics && want.lyrics))) return
      if (length > (isArt ? MAX_PICTURE : 1 << 20)) return
      let name = ''
      await eachBox(source, start, start + length, async (kind, at, size) => {
        if (kind === 'name') name = ascii(await source.at(at, Math.min(size, 100)), 4, 100)
        if (kind !== 'data' || size < 8) return false
        if (type === '----' && !/lyrics/i.test(name)) return true
        const data = await source.at(at, size)
        if (data.length < size) return true
        const value = data.subarray(8), text = () => decode(value, data[3] === 2 ? 'utf-16be' : 'utf-8')
        if (isArt) offerPicture(tags, 3, value)
        else if (isLyrics) addLyrics(tags, text())
        else if (type === 'trkn') tags.track ||= value.length >= 4 ? u16(value, 2) : 0
        else setText(tags, MP4_TEXT[type], text())
        return true
      })
    }

    async function readHeader(at) {
      const data = await source.at(at, 32), long = data[0] === 1
      if (data.length < 32) return
      const scale = u32(data, long ? 20 : 12), length = long ? u32(data, 24) * 2 ** 32 + u32(data, 28) : u32(data, 16)
      if (scale && length !== 0xffffffff) tags.seconds = length / scale
    }

    const walk = (parent, start, end) => eachBox(source, start, end, async (type, at, size) => {
      if (parent === 'ilst') return item(type, at, size)
      if (parent === 'moov' && type === 'mvhd') return readHeader(at)
      if (type !== MP4_CHILD[parent]) return false
      // An ISO 'meta' box starts with four bytes of version and flags, a QuickTime one does not.
      const versioned = type === 'meta' && ascii(await source.at(at, 8), 4, 8) !== 'hdlr'
      await walk(type, versioned ? at + 4 : at, at + size)
      return true
    })
    await walk('file', 0, source.size)
  }

  // ---------------------------------------------------------------- lyrics

  const STAMP = /^\s*\[(?:(\d{1,2}):)?(\d{1,3}):(\d{1,2})(?:[.,](\d{1,3}))?\]/

  function stampSeconds([, first, second, third, fraction]) {
    // [mm:ss:xx] is far more common than [hh:mm:ss].
    if (first !== undefined && fraction === undefined) return first * 60 + Number(second) + Number('.' + third)
    return (first || 0) * 3600 + second * 60 + Number(third) + Number('.' + (fraction || 0))
  }

  const plainOf = synced => synced.map(l => l.text).join('\n').trim() || null

  // LRC or plain text -> {synced:[{t,text}]|null, plain:string|null}
  function parseLyrics(source) {
    const text = String(source).slice(0, MAX_LYRICS).replace(/^\ufeff/, '').replace(/\r\n?/g, '\n')
    const synced = []
    let offset = 0
    for (let line of text.split('\n')) {
      const shift = /^\s*\[offset:\s*([+-]?\d+)\s*\]/i.exec(line)
      if (shift) offset = Number(shift[1]) / 1000
      const times = []
      for (let match; (match = STAMP.exec(line));) {
        times.push(stampSeconds(match))
        line = line.slice(match[0].length)
      }
      if (!times.length) continue
      const words = line.replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, ' ').replace(/\s+/g, ' ').trim()
      for (const t of times) synced.push({t, text: words})
    }
    if (!synced.length) return {synced: null, plain: text.trim() || null}
    for (const line of synced) line.t = Math.max(0, Math.round((line.t - offset) * 1000) / 1000)
    synced.sort((a, b) => a.t - b.t)
    return {synced, plain: plainOf(synced)}
  }

  const embeddedLyrics = new Map()

  async function lyrics(song) {
    song = resolve(song)
    if (!song) return {synced: null, plain: null}
    if (lyricsTexts.has(song.id)) return parseLyrics(lyricsTexts.get(song.id))
    let found = embeddedLyrics.get(song.id)
    if (!found) {
      try {
        const {synced, plain} = await readTags(openSource(song), {lyrics: true})
        found = {synced, plain: plain || (synced && plainOf(synced)) || null}
      } catch { return {synced: null, plain: null} }
      embeddedLyrics.set(song.id, found)
      if (embeddedLyrics.size > 50) embeddedLyrics.delete(embeddedLyrics.keys().next().value)
    }
    return structuredClone(found)
  }

  async function storeLyrics(id, text) {
    if (text) lyricsTexts.set(id, text)
    else lyricsTexts.delete(id)
    if (await transact('lyrics', 'readwrite', s => { text ? s.put(text, id) : s.delete(id) })) return
    lyricsFallback.value = lyricsTexts
    lyricsFallback.save()
  }

  function setLyrics(id, text) {
    if (!isId(id)) return
    storeLyrics(String(id), typeof text === 'string' && text.trim() ? text.slice(0, MAX_LYRICS) : '')
    emit('change', 'lyrics')
  }

  async function loadLyrics() {
    const early = lyricsTexts, stored = new Map() // early: set while the database was still opening
    const opened = await transact('lyrics', 'readonly', s => {
      s.openCursor().onsuccess = event => {
        const cursor = event.target.result
        if (!cursor) return
        if (typeof cursor.value === 'string') stored.set(String(cursor.key), cursor.value)
        cursor.continue()
      }
    })
    lyricsTexts = new Map([...stored, ...early])
    const fallback = [...lyricsFallback.value].filter(([id]) => !lyricsTexts.has(id))
    if (opened) lyricsFallback.value = new Map()
    for (const [id, text] of fallback) opened ? storeLyrics(id, text) : lyricsTexts.set(id, text)
    if (opened && fallback.length) lyricsFallback.save()
  }

  // ---------------------------------------------------------------- songs

  let songs = [], scanned = [], picked = [], ids = new Map(), cache = {}
  let lastScan = null, scanning = null
  const files = new Map()        // id -> File, for this session
  const looseLyrics = new Map()  // .lrc files whose song has not been added yet

  const memo = (name, make) => cache[name] ??= make()
  const byId = id => ids.get(String(id))
  const resolve = song => isObject(song) ? song : byId(song)

  function rebuild() {
    ids = new Map()
    for (const song of [...scanned, ...picked]) if (!ids.has(song.id)) ids.set(song.id, song)
    songs = [...ids.values()].filter(song => !hidden.value.has(song.id))
    cache = {}
  }

  // Hidden songs leave the library and search, but still play from playlists and the queue.
  const isHidden = id => hidden.value.has(String(id))
  const hiddenSongs = () => sort([...ids.values()].filter(song => isHidden(song.id)), 'title')

  function setHidden(id, on) {
    if (!isId(id) || isHidden(id) === on) return
    on ? hidden.value.add(String(id)) : hidden.value.delete(String(id))
    hidden.save()
    rebuild()
    emit('change', 'hidden')
  }

  // For a song whose file has been deleted. Listening statistics stay.
  function forget(id) {
    id = String(id)
    for (const list of playlists.value) list.songs = list.songs.filter(s => s !== id)
    hidden.value.delete(id)
    mixes.value.delete(id)
    for (const s of [playlists, hidden, mixes]) s.save()
    if (lyricsTexts.has(id)) storeLyrics(id, '')
    scanned = scanned.filter(s => s.id !== id)
    picked = picked.filter(s => s.id !== id)
    files.delete(id)
    lastScan = null
    rebuild()
    emit('change', 'songs')
  }

  function known(text, fallback) {
    const value = typeof text === 'string' ? text.trim() : ''
    return value && value !== '<unknown>' ? value : fallback
  }

  function songOf(row) {
    const added = positive(Number(row.added))
    return {
      id: String(row.id), title: known(row.title ?? row.name, 'Untitled'),
      artist: known(row.artist, UNKNOWN_ARTIST), album: known(row.album, UNKNOWN_ALBUM), seconds: positive(Number(row.seconds)),
      added: added < 1e11 ? added * 1000 : added, // MediaStore counts seconds, files milliseconds
      url: String(row.url ?? '')
    }
  }

  async function readHost() {
    try {
      const found = await Host.library()
      if (!Array.isArray(found)) return false
      const next = found.filter(r => isObject(r) && isId(r.id)).map(songOf), signature = JSON.stringify(next)
      if (signature === (lastScan ?? '[]')) return false
      lastScan = signature
      // Update the known objects in place, so that a queue holding them stays current.
      const before = new Map(scanned.map(s => [s.id, s]))
      scanned = next.map(song => before.has(song.id) ? Object.assign(before.get(song.id), song) : song)
      rebuild()
      emit('change', 'songs')
      return true
    } catch (error) {
      console.warn('Library scan failed', error)
      return false
    }
  }

  async function scan(force = false) {
    if (scanning && !force) return scanning
    // A forced scan must not settle for one that began before the user asked.
    const run = (scanning || Promise.resolve()).then(readHost)
    scanning = run
    try { return await run } finally { if (scanning === run) scanning = null }
  }

  const AUDIO = /\.(mp3|m4a|m4b|mp4|aac|flac|ogg|oga|opus|wav|wave|weba|webm|mka|aif|aiff|3gp)$/i

  function titleFromFile(name) {
    const base = withoutExtension(name).replace(/_/g, ' ').replace(/^(?:\d{1,3}\s*[-.]\s*|0\d\s+)(?=\D)/, '').trim()
    const split = /^(.+?)\s+[-–—]\s+(.+)$/.exec(base)
    return split ? {artist: split[1], title: split[2]} : {artist: UNKNOWN_ARTIST, title: base || name}
  }

  function mediaDuration(url) {
    if (typeof Audio === 'undefined') return 0
    return new Promise(resolve => {
      const media = new Audio()
      const finish = () => {
        clearTimeout(timer)
        resolve(positive(media.duration))
        media.onloadedmetadata = media.onerror = null
        media.removeAttribute('src')
        media.load()
      }
      const timer = setTimeout(finish, 10000)
      media.preload = 'metadata'
      media.onloadedmetadata = media.onerror = finish
      media.src = url
    })
  }

  const fileWork = pool(3)

  async function describeFile(song, file) {
    const tags = await readTags(blobSource(file)).catch(() => ({}))
    for (const key of ['title', 'artist', 'album', 'albumArtist', 'track', 'seconds']) if (tags[key]) song[key] = tags[key]
    song.seconds ||= await mediaDuration(song.url)
  }

  // Songs appear at once under their file names; tags and lengths follow.
  async function addFiles(list) {
    const all = Array.from(list || []), result = new Set(), fresh = []
    const changed = () => {
      rebuild()
      emit('change', 'songs')
    }
    for (const file of all.filter(f => AUDIO.test(f.name) || /^audio\//.test(f.type))) {
      const id = file.name + file.size
      let song = byId(id)
      if (!song) {
        song = {
          id, ...titleFromFile(file.name), album: UNKNOWN_ALBUM, seconds: 0,
          added: file.lastModified || Date.now(), url: URL.createObjectURL(file), fileName: file.name
        }
        files.set(id, file)
        ids.set(id, song)
        picked.push(song)
        fresh.push({song, file})
      }
      result.add(song)
    }
    if (fresh.length) changed()

    let lastUpdate = Date.now()
    await Promise.all(fresh.map(({song, file}) => fileWork(async () => {
      await describeFile(song, file)
      if (Date.now() - lastUpdate < 1000) return
      lastUpdate = Date.now()
      changed()
    })))
    for (const file of all.filter(f => /\.lrc$/i.test(f.name))) {
      try {
        looseLyrics.set(withoutExtension(file.name).toLowerCase(), decodeFile(new Uint8Array(await file.slice(0, 1 << 20).arrayBuffer())))
      } catch {}
    }
    if (fresh.length) changed()
    attachLyrics()
    return [...result]
  }

  function attachLyrics() {
    if (!looseLyrics.size) return
    const used = new Set()
    for (const song of ids.values()) {
      const names = [song.fileName && withoutExtension(song.fileName), `${song.artist} - ${song.title}`, song.title]
      const name = names.map(n => n?.toLowerCase()).find(n => looseLyrics.has(n))
      if (!name) continue
      storeLyrics(song.id, looseLyrics.get(name))
      used.add(name)
    }
    if (!used.size) return
    for (const name of used) looseLyrics.delete(name)
    emit('change', 'lyrics')
  }

  // ---------------------------------------------------------------- albums, artists, sorting, search

  const albumArtist = song => song.albumArtist || mainArtist(song.artist)
  const albumKey = song => song.album === UNKNOWN_ALBUM ? 'unknown' : fold(song.album) + '|' + fold(albumArtist(song))

  function group(keyOf, describe) {
    const groups = new Map()
    for (const song of songs) {
      const key = keyOf(song)
      if (groups.has(key)) groups.get(key).songs.push(song)
      else groups.set(key, {key, ...describe(song), songs: [song]})
    }
    return [...groups.values()]
  }

  const unknownLast = (a, b, unknown) => (a.name === unknown) - (b.name === unknown)
  const byTrack = (a, b) => (a.track || 1e6) - (b.track || 1e6) || compare(a.title, b.title)

  const albums = () => memo('albums', () => {
    const list = group(albumKey, s => ({name: s.album, artist: s.album === UNKNOWN_ALBUM ? 'Various artists' : albumArtist(s)}))
    for (const album of list) album.songs.sort(byTrack)
    return list.sort((a, b) => unknownLast(a, b, UNKNOWN_ALBUM) || compare(a.name, b.name) || compare(a.artist, b.artist))
  })

  const artists = () => memo('artists', () => {
    const list = group(s => fold(mainArtist(s.artist)), s => ({name: mainArtist(s.artist)}))
    for (const artist of list) artist.songs.sort((a, b) => compare(a.album, b.album) || byTrack(a, b))
    return list.sort((a, b) => unknownLast(a, b, UNKNOWN_ARTIST) || compare(a.name, b.name))
  })

  const playsOf = id => plays.value.totals.get(id)?.plays || 0

  const ORDERS = {
    title: (a, b) => compare(a.title, b.title),
    artist: (a, b) => compare(a.artist, b.artist),
    album: (a, b) => compare(a.album, b.album),
    added: (a, b) => a.added - b.added,
    seconds: (a, b) => a.seconds - b.seconds,
    plays: (a, b) => playsOf(a.id) - playsOf(b.id)
  }

  // Equal songs are ordered by title, or by track within an album, whichever way the list runs.
  function sort(list, by, desc = false) {
    const order = ORDERS[by] || ORDERS.title, sign = desc ? -1 : 1, tie = by === 'album' ? byTrack : ORDERS.title
    return [...list].sort((a, b) => sign * order(a, b) || tie(a, b))
  }

  const searchIndex = () => memo('search', () => {
    const entry = (item, main, ...others) => {
      const name = fold(main), all = [name, ...others.map(fold)]
      return {item, main, name, all: ' ' + all.join(' '), squashed: all.map(t => t.replace(/ /g, '')).join(' ')}
    }
    return {
      songs: songs.map(s => entry(s, s.title, s.artist, s.album)),
      albums: albums().map(a => entry(a, a.name, a.artist)),
      artists: artists().map(a => entry(a, a.name))
    }
  })

  function rank({name, all, squashed}, query, words) {
    if (name === query) return 100
    if (name.startsWith(query)) return 80
    if (name.includes(' ' + query)) return 60
    let atStart = 0, inName = 0
    for (const word of words) {
      if (!all.includes(word)) {
        const run = words.join('') // "acdc" finds "AC/DC"
        return run.length > 2 && squashed.includes(run) ? 5 : 0
      }
      if (all.includes(' ' + word)) atStart++
      if (name.includes(word)) inName++
    }
    return 10 + (20 * inName + 10 * atStart) / words.length
  }

  function search(text) {
    const query = fold(text ?? '')
    if (!query) return {songs: [], albums: [], artists: []}
    const words = query.split(' '), index = searchIndex()
    const find = entries => entries.map(e => ({item: e.item, main: e.main, plays: playsOf(e.item.id), score: rank(e, query, words)}))
      .filter(e => e.score).sort((a, b) => b.score - a.score || b.plays - a.plays || compare(a.main, b.main)).map(e => e.item)
    return {songs: find(index.songs), albums: find(index.albums), artists: find(index.artists)}
  }

  // ---------------------------------------------------------------- playlists

  const listById = id => playlists.value.find(l => l.id === id)

  function saveLists() {
    playlists.save()
    emit('change', 'playlists')
  }

  function createPlaylist(name, songIds = []) {
    const list = {id: newId('l'), name: cleanName(name, 'New playlist'), songs: unique([songIds].flat())}
    playlists.value.push(list)
    saveLists()
    return list
  }

  function renamePlaylist(id, name) {
    const list = listById(id), clean = cleanName(name, '')
    if (!list || id === FAVOURITES || !clean) return false
    list.name = clean
    saveLists()
    return true
  }

  function deletePlaylist(id) {
    const index = playlists.value.findIndex(l => l.id === id)
    if (index < 1) return false // missing, or the favourites
    playlists.value.splice(index, 1)
    saveLists()
    return true
  }

  function addTo(id, songIds) {
    const list = listById(id)
    if (!list) return 0
    const before = list.songs.length, next = unique([...list.songs, ...[songIds].flat()])
    if (next.length === before) return 0
    list.songs = next
    saveLists()
    return next.length - before
  }

  function removeFrom(id, songId) {
    const list = listById(id), index = list ? list.songs.indexOf(String(songId)) : -1
    if (index < 0) return false
    list.songs.splice(index, 1)
    saveLists()
    return true
  }

  const playlistSongs = id => (listById(id)?.songs || []).map(byId).filter(Boolean)

  // Positions are those of the list on screen, which leaves out songs that are not on the device right now.
  function move(id, from, to) {
    const list = listById(id), shown = list ? list.songs.filter(s => ids.has(s)) : []
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= shown.length) return false
    to = clamp(to, 0, shown.length - 1)
    if (from === to) return false
    shown.splice(to, 0, ...shown.splice(from, 1))
    let next = 0
    list.songs = list.songs.map(s => ids.has(s) ? shown[next++] : s)
    saveLists()
    return true
  }

  const isFavourite = id => playlists.value[0].songs.includes(String(id))

  function toggleFavourite(id) {
    if (!removeFrom(FAVOURITES, id)) addTo(FAVOURITES, id)
    return isFavourite(id)
  }

  const smart = () => memo('smart', () => {
    const last = song => plays.value.totals.get(song.id)?.last || 0
    return [
      {id: 'recently-added', name: 'Recently added', songs: sort(songs, 'added', true).slice(0, SMART_LIMIT)},
      {id: 'recently-played', name: 'Recently played', songs: songs.filter(last).sort((a, b) => last(b) - last(a)).slice(0, SMART_LIMIT)},
      {id: 'most-played', name: 'Most played', songs: sort(songs.filter(s => playsOf(s.id)), 'plays', true).slice(0, SMART_LIMIT)},
      {id: 'never-played', name: 'Never played', songs: sort(songs.filter(s => !playsOf(s.id)), 'title')}
    ]
  })

  // ---------------------------------------------------------------- statistics

  const two = n => String(n).padStart(2, '0')
  const dateOf = d => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}` // local time

  function daysAgo(days) {
    const now = new Date()
    return dateOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days))
  }

  function addListen(map, key, seconds) {
    const [n, sum] = map.get(key) || [0, 0]
    map.set(key, [n + 1, sum + seconds])
  }

  function trimPlays() {
    const {totals, sums, days} = plays.value, oldest = daysAgo(DETAIL_DAYS)
    let entries = 0
    for (const songs of days.values()) entries += songs.size
    for (const date of [...days.keys()].sort()) {
      if (date >= oldest && entries <= DETAIL_ENTRIES) break
      entries -= days.get(date).size
      days.delete(date)
    }
    if (sums.size > SUM_DAYS) for (const date of [...sums.keys()].sort().slice(0, sums.size - SUM_DAYS)) sums.delete(date)
    if (totals.size > MAX_TOTALS) {
      const oldestFirst = [...totals].sort((a, b) => a[1].last - b[1].last)
      for (const [id] of oldestFirst.slice(0, totals.size - MAX_TOTALS)) totals.delete(id)
    }
  }

  function notePlay(id, seconds) {
    if (!isId(id)) return
    id = String(id)
    seconds = Math.min(positive(Number(seconds)), DAY / 1000)
    const {totals, sums, days} = plays.value, today = daysAgo(0), song = byId(id), old = totals.get(id)
    totals.set(id, {
      plays: (old?.plays || 0) + 1, seconds: (old?.seconds || 0) + seconds, last: Date.now(),
      title: song?.title || old?.title || 'Unknown song', artist: song?.artist || old?.artist || UNKNOWN_ARTIST
    })
    addListen(sums, today, seconds)
    if (!days.has(today)) {
      days.set(today, new Map())
      trimPlays()
    }
    addListen(days.get(today), id, seconds)
    plays.save()
    delete cache.smart
    emit('change', 'plays')
  }

  // Listening per song since `start`, or ever.
  function listening(start) {
    const {totals, days} = plays.value
    if (!start) return totals
    const result = new Map()
    for (const [date, songs] of days) {
      if (date < start) continue
      for (const [id, [n, seconds]] of songs) {
        const sum = result.get(id) || {plays: 0, seconds: 0}
        result.set(id, {plays: sum.plays + n, seconds: sum.seconds + seconds})
      }
    }
    return result
  }

  // Songs no longer on the device count towards the totals and their artist, but are not listed.
  function stats(span = 0) {
    const {totals, sums} = plays.value, today = daysAgo(0)
    const first = [...sums.keys()].reduce((a, b) => a < b ? a : b, today)
    let start = span > 0 ? daysAgo(Math.ceil(Math.min(span, SUM_DAYS)) - 1) : first
    const perSong = listening(span > 0 ? start : null)
    if (span > 366 && first > start) start = first // no long run of empty days before the first listen

    const listed = [], perArtist = new Map()
    for (const [id, {plays, seconds}] of perSong) {
      const song = byId(id), name = mainArtist(song?.artist || totals.get(id)?.artist || UNKNOWN_ARTIST), key = fold(name)
      if (song) listed.push({song, plays, seconds})
      const artist = perArtist.get(key) || {name, plays: 0, seconds: 0}
      perArtist.set(key, {name: artist.name, plays: artist.plays + plays, seconds: artist.seconds + seconds})
    }
    const mostPlayed = (a, b) => b.plays - a.plays || b.seconds - a.seconds
    const result = {seconds: 0, plays: 0, songs: listed.sort(mostPlayed), artists: [...perArtist.values()].sort(mostPlayed), byDay: []}

    const [year, month, day] = start.split('-').map(Number)
    for (let i = 0; i <= SUM_DAYS; i++) {
      const date = dateOf(new Date(year, month - 1, day + i))
      if (date > today) break
      const [n, seconds] = sums.get(date) || [0, 0]
      result.plays += n
      result.seconds += seconds
      result.byDay.push({date, seconds})
    }
    return result
  }

  // ---------------------------------------------------------------- artwork

  const artURLs = new Map()    // key -> {url, time}, least recently used first
  const noArt = new Map()      // song id -> time after which to look again
  const artPending = new Map() // song id -> promise
  const albumTurn = new Map()  // album key -> last lookup in its line, so that one success serves the whole album
  const artWork = pool(3)

  const ownArtKey = song => 'song:' + song.id
  const named = text => text && text !== UNKNOWN_ALBUM && text !== UNKNOWN_ARTIST // a song opened from another app may lack both
  const sharedArtKey = song => named(song.album) && named(song.artist) ? 'album:' + albumKey(song) : null

  function knownArt(key) {
    const entry = artURLs.get(key)
    if (!entry) return null
    artURLs.delete(key)
    artURLs.set(key, {url: entry.url, time: Date.now()})
    return entry.url
  }

  function keepArt(key, blob) {
    const existing = knownArt(key)
    if (existing) return existing
    const url = URL.createObjectURL(blob)
    artURLs.set(key, {url, time: Date.now()})
    for (const [old, entry] of artURLs) {
      if (artURLs.size <= ART_URLS || Date.now() - entry.time < ART_URL_MIN_AGE) break
      URL.revokeObjectURL(entry.url)
      artURLs.delete(old)
    }
    return url
  }

  // Always re-encoded: the contents of a tag are not to be trusted.
  async function shrink(data) {
    const bitmap = await createImageBitmap(new Blob([data]))
    try {
      const scale = Math.min(1, ART_SIZE / Math.max(bitmap.width, bitmap.height))
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)))
      const pen = canvas.getContext('2d')
      pen.imageSmoothingQuality = 'high'
      pen.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      return await canvas.convertToBlob({type: 'image/jpeg', quality: .85})
    } finally { bitmap.close() }
  }

  async function readArt(song, shared) {
    let tags
    try { tags = await readTags(openSource(song), {art: true}) } catch {
      noArt.set(song.id, Date.now() + 60000)
      return null
    }
    const blob = tags.picture && await shrink(tags.picture).catch(() => null)
    if (!blob) {
      noArt.set(song.id, Date.now() + ART_RETRY)
      dbPut('art', ownArtKey(song), {blob: null, time: Date.now()})
      return null
    }
    // MediaStore names the album after the folder when a file has no album tag. Such songs do not share a cover.
    const key = shared && fold(tags.album) === fold(song.album) ? shared : ownArtKey(song)
    dbPut('art', key, {blob, time: Date.now()})
    return keepArt(key, blob)
  }

  async function findArt(song) {
    const shared = sharedArtKey(song)
    for (const key of [ownArtKey(song), shared]) {
      const stored = key && await dbGet('art', key)
      if (!stored) continue
      if (stored.blob instanceof Blob) return keepArt(key, stored.blob)
      if (Date.now() - stored.time < ART_RETRY) noArt.set(song.id, stored.time + ART_RETRY)
    }
    if (noArt.get(song.id) > Date.now()) return null
    if (!shared) return artWork(() => readArt(song, null))

    const before = albumTurn.get(shared)
    const turn = (async () => {
      await before
      return knownArt(shared) || artWork(() => readArt(song, shared))
    })().catch(() => null)
    albumTurn.set(shared, turn)
    turn.then(() => { if (albumTurn.get(shared) === turn) albumTurn.delete(shared) })
    return turn
  }

  async function art(song) {
    song = resolve(song)
    if (!song) return null
    const ready = knownArt(ownArtKey(song)) || knownArt(sharedArtKey(song))
    if (ready) return ready
    if (noArt.get(song.id) > Date.now()) return null
    if (!artPending.has(song.id))
      artPending.set(song.id, findArt(song).catch(() => null).finally(() => artPending.delete(song.id)))
    return artPending.get(song.id)
  }

  const getAnalysis = async id => (await dbGet('analysis', String(id)))?.data ?? null

  async function setAnalysis(id, data) {
    await dbPut('analysis', String(id), {data, time: Date.now()})
    await prune('analysis', ANALYSIS_STORED)
  }

  // ---------------------------------------------------------------- mixes and presets

  const getMix = id => structuredClone(mixes.value.get(String(id)) ?? null)

  // Says nothing on 'change', since it is called for every turn of a knob.
  function setMix(id, mix) {
    if (!isId(id)) return
    id = String(id)
    const clean = cleanMix(mix)
    mixes.value.delete(id)
    if (clean) mixes.value.set(id, clean)
    if (mixes.value.size > MAX_MIXES) mixes.value.delete(mixes.value.keys().next().value)
    mixes.save()
  }

  function savePresets() {
    presets.save()
    emit('change', 'presets')
  }

  // Saving under an existing name replaces that preset.
  function savePreset(name, params) {
    const clean = cleanName(name, 'My sound')
    let preset = presets.value.find(p => p.name.toLowerCase() === clean.toLowerCase())
    if (!preset) presets.value.push(preset = {id: newId('p')})
    Object.assign(preset, {name: clean, params: structuredClone(cleanParams(params) || {})})
    savePresets()
    return preset
  }

  function deletePreset(id) {
    const index = presets.value.findIndex(p => p.id === id)
    if (index < 0) return false
    presets.value.splice(index, 1)
    savePresets()
    return true
  }

  // ---------------------------------------------------------------- backup

  function exportBackup() {
    const {totals} = plays.value
    const used = new Set([...playlists.value.flatMap(l => l.songs), ...mixes.value.keys(), ...lyricsTexts.keys(), ...totals.keys(), ...hidden.value])
    const names = []
    for (const id of used) {
      const song = byId(id) || totals.get(id)
      if (song) names.push([id, song.title, song.artist, byId(id)?.seconds || 0])
    }
    return new Blob([JSON.stringify({
      app: 'roomtone', version: 1, created: new Date().toISOString(), songs: names,
      playlists: playlists.value, presets: presets.value, mixes: [...mixes.value],
      plays: serialisePlays(plays.value), lyrics: [...lyricsTexts], hidden: [...hidden.value]
    })], {type: 'application/json'})
  }

  // Android numbers songs afresh on another phone, so a song in a backup is recognised by title, artist and length.
  function idTranslator(names) {
    const translation = new Map(), index = matchIndex()
    for (const [id, title, artist, length] of rows(names)) {
      if (!isId(id) || typeof title !== 'string' || typeof artist !== 'string') continue
      const here = byId(id), name = fold(`${artist} ${title}`), seconds = positive(length)
      if (here && (fold(`${here.artist} ${here.title}`) === name || (seconds && Math.abs(here.seconds - seconds) < .01))) continue
      const match = closest(index.full.get(name), seconds)
      if (match) translation.set(String(id), match.id)
      else if (here) translation.set(String(id), 'absent:' + id) // here this number means another song
    }
    return id => translation.get(id) ?? id
  }

  function readBackup(data) {
    const translate = idTranslator(data.songs)
    const translated = map => new Map([...map].map(([id, value]) => [translate(id), value]))
    const history = parsePlays(data.plays)
    history.totals = translated(history.totals)
    for (const [date, songs] of history.days) history.days.set(date, translated(songs))
    return {
      playlists: parsePlaylists(data.playlists).map(l => ({...l, songs: unique(l.songs.map(translate))})),
      presets: parsePresets(data.presets), mixes: translated(parseMixes(data.mixes)),
      plays: history, lyrics: translated(parseTexts(data.lyrics)),
      hidden: new Set(unique(Array.isArray(data.hidden) ? data.hidden : []).map(translate))
    }
  }

  // mode 'merge' (default) only adds: what is already here wins, and listening counts take the larger of the two, so
  // importing the same file twice changes nothing. 'replace' swaps everything for the contents of the backup.
  // The file is checked completely before anything is touched.
  async function importBackup(file, {mode = 'merge'} = {}) {
    let data
    try { data = file.size <= 64 << 20 && JSON.parse(await file.text()) } catch {}
    if (!isObject(data) || data.app !== 'roomtone' || !Array.isArray(data.playlists)) throw Error('This is not a Roomtone backup')
    if (Number(data.version) > 1) throw Error('This backup was made by a newer Roomtone')
    const backup = readBackup(data)

    if (mode === 'replace') {
      playlists.value = backup.playlists
      presets.value = backup.presets
      mixes.value = backup.mixes
      plays.value = backup.plays
      hidden.value = backup.hidden
      for (const id of [...lyricsTexts.keys()]) if (!backup.lyrics.has(id)) storeLyrics(id, '')
      for (const [id, text] of backup.lyrics) storeLyrics(id, text)
    } else mergeBackup(backup)

    trimPlays()
    for (const s of [playlists, presets, mixes, plays, hidden]) s.save()
    flush()
    rebuild()
    emit('change', 'backup')
    return {playlists: backup.playlists.length, presets: backup.presets.length, mixes: backup.mixes.size, lyrics: backup.lyrics.size}
  }

  function mergeBackup(backup) {
    for (const list of backup.playlists) {
      const here = listById(list.id) || playlists.value.find(l => l.name === list.name)
      if (here) here.songs = unique([...here.songs, ...list.songs])
      else playlists.value.push(list)
    }
    for (const preset of backup.presets) {
      const same = p => p.id === preset.id || (p.name === preset.name && JSON.stringify(p.params) === JSON.stringify(preset.params))
      if (!presets.value.some(same)) presets.value.push(preset)
    }
    for (const id of backup.hidden) hidden.value.add(id)
    for (const [id, mix] of backup.mixes) if (!mixes.value.has(id)) mixes.value.set(id, mix)
    for (const [id, text] of backup.lyrics) if (!lyricsTexts.has(id)) storeLyrics(id, text)

    const {totals, sums, days} = plays.value
    const mergeLarger = (map, entries) => {
      for (const [key, theirs] of entries) {
        const ours = map.get(key) || [0, 0]
        map.set(key, ours.map((x, i) => Math.max(x, theirs[i])))
      }
    }
    for (const [id, theirs] of backup.plays.totals) {
      const ours = totals.get(id) || theirs
      totals.set(id, {
        ...ours, plays: Math.max(ours.plays, theirs.plays), seconds: Math.max(ours.seconds, theirs.seconds), last: Math.max(ours.last, theirs.last)
      })
    }
    mergeLarger(sums, backup.plays.sums)
    for (const [date, songs] of backup.plays.days) {
      if (!days.has(date)) days.set(date, new Map())
      mergeLarger(days.get(date), songs)
    }
  }

  // ---------------------------------------------------------------- M3U

  const matchIndex = () => memo('match', () => {
    const index = {full: new Map(), file: new Map(), title: new Map()}
    const put = (map, key, song) => { map.has(key) ? map.get(key).push(song) : map.set(key, [song]) }
    for (const song of ids.values()) {
      put(index.full, fold(`${song.artist} ${song.title}`), song)
      put(index.title, fold(song.title), song)
      if (song.fileName) put(index.file, fold(withoutExtension(song.fileName)), song)
    }
    return index
  })

  // The candidate nearest in length, or null if every known length is clearly different.
  function closest(candidates, seconds) {
    if (!candidates?.length) return null
    const distance = s => seconds && s.seconds ? Math.abs(s.seconds - seconds) : 4
    const best = candidates.reduce((a, b) => distance(b) < distance(a) ? b : a)
    return distance(best) <= 5 ? best : null
  }

  function exportM3U(id) {
    const list = listById(id) || smart().find(l => l.id === id)
    if (!list) return null
    const line = text => String(text).replace(/[\r\n]+/g, ' ')
    const lines = ['#EXTM3U', '#PLAYLIST:' + line(list.name)]
    for (const song of list.songs.map(resolve).filter(Boolean)) {
      const name = line(`${song.artist} - ${song.title}`)
      lines.push(`#EXTINF:${Math.round(song.seconds) || -1},${name}`)
      lines.push(song.fileName || name.replace(/[\\/:*?"<>|]/g, '_').replace(/^#/, '_') + '.mp3')
    }
    return new Blob([lines.join('\n') + '\n'], {type: 'audio/x-mpegurl'})
  }

  function matchEntry(path, info, index) {
    const seconds = info ? positive(Number(info[1])) : 0, candidates = []
    if (info) candidates.push(index.full.get(fold(info[2])), index.title.get(fold(info[2])))
    try { path = decodeURIComponent(path) } catch {}
    const folders = path.split(/[\\/]/), base = withoutExtension(folders.pop()), where = ` ${fold(folders.join(' '))} `
    for (const name of [fold(base), fold(base.replace(/^\d{1,3}(?:\s*[-.]\s*|\s+)/, ''))]) {
      const titled = index.title.get(name) || []
      const inFolder = titled.filter(s => where.includes(` ${fold(mainArtist(s.artist))} `))
      candidates.push(index.file.get(name), index.full.get(name), inFolder.length ? inFolder : titled)
    }
    for (const list of candidates) {
      const song = closest(list, seconds)
      if (song) return song
    }
    return null
  }

  async function importM3U(file) {
    if (!file || file.size > 16 << 20) throw Error('This is not a playlist')
    const text = decodeFile(new Uint8Array(await file.arrayBuffer())).replace(/^\ufeff/, '')
    const index = matchIndex(), found = [], missing = []
    let name = withoutExtension(file.name || 'Playlist'), info = null
    for (let line of text.split(/\r\n?|\n/)) {
      line = line.trim()
      if (/^#PLAYLIST:/i.test(line)) name = line.slice(10)
      else if (/^#EXTINF:/i.test(line)) info = /^#EXTINF:\s*(-?[\d.]+)[^,]*,(.*)$/i.exec(line)
      else if (line && !line.startsWith('#')) {
        const song = matchEntry(line, info, index)
        if (song) found.push(song.id)
        else missing.push(info?.[2].trim() || line)
        info = null
      }
    }
    if (!found.length && !missing.length) throw Error('This playlist is empty')
    name = cleanName(name, 'Playlist')
    const list = found.length ? createPlaylist(name, found) : null
    return {name, matched: found.length, missing: missing.length, id: list?.id ?? null, missingNames: missing}
  }

  // ---------------------------------------------------------------- Roomtone 1.x

  const EQ = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
  const EQ_10 = [60, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
  const EQ_11 = [25, 40, 63, 100, 160, 250, 400, 630, 1000, 1600, 2500, 4000, 6300, 10000, 16000]

  function interpolateEQ(frequencies, gains) {
    return EQ.map(f => {
      const i = frequencies.findIndex(x => x >= f)
      if (i === 0) return gains[0]
      const share = Math.log(f / frequencies[i - 1]) / Math.log(frequencies[i] / frequencies[i - 1])
      return tenths(gains[i - 1] + share * (gains[i] - gains[i - 1]))
    })
  }

  function oldRoom([bass, highcut, mix, decay, echo, echoTime, echoFeedback, width]) {
    const space = mix < 2 ? 'studio' : decay <= 8 ? 'small-room' : decay <= 20 ? 'medium-room' : 'big-room'
    return {
      bass, highcut, echo, echoTime, echoFeedback, width, echoPingpong: false, space,
      // The old mix added reverb on top of the song; the new amount fades the song into the room.
      spaceAmount: space === 'studio' ? 100 : clamp(Math.round(mix * 1.6), 5, 100)
    }
  }

  const numbers = (row, length) => Array.isArray(row) && row.length >= length && row.slice(0, length).every(Number.isFinite)

  function presetFrom10(row) {
    const values = row.slice(1)
    if (values[18] === true || values[18] === false) values[18] = Number(values[18])
    return numbers(values, 20) ? {
      ...oldRoom(values), eq: interpolateEQ(EQ_10, values.slice(8, 17)),
      speed: values[17] / 100, pitch: 0, vinyl: !values[18], volume: values[19]
    } : null
  }

  function presetFrom11({data, profile}) {
    if (!numbers(data, 26)) return null
    const params = {
      ...oldRoom(data), eq: interpolateEQ(EQ_11, data.slice(8, 23)),
      speed: data[23] / 100, pitch: data[24], vinyl: false, volume: data[25]
    }
    const id = typeof profile === 'string' ? fold(profile).replace(/ /g, '-') : ''
    if (params.space !== 'studio' && id && typeof Spaces !== 'undefined' && Spaces.byId(id)) params.space = id
    return params
  }

  function migrate() {
    if (readRaw('rt.migrated') !== null) return
    rows(readJSON('lists')).forEach(([name, songs], i) => {
      if (!Array.isArray(songs)) return
      if (i === 0) playlists.value[0].songs = unique([...playlists.value[0].songs, ...songs])
      else playlists.value.push({id: newId('l'), name: cleanName(name, 'Playlist'), songs: unique(songs)})
    })
    const newer = readJSON('custom2'), names = new Set()
    const add = (name, params) => {
      if (params && !names.has(name)) presets.value.push({id: newId('p'), name: cleanName(name, 'Preset'), params: cleanParams(params)})
    }
    const items = Array.isArray(newer) ? newer.filter(isObject) : []
    for (const item of items) add(item.name, presetFrom11(item))
    for (const item of items) names.add(item.name) // 1.1 carried the older presets over itself
    for (const row of rows(readJSON('custom'))) add(row[0], presetFrom10(row))
    playlists.save()
    presets.save()
    flush()
    writeRaw('rt.migrated', '1')
  }

  // ---------------------------------------------------------------- start

  let started = null

  function init() {
    return started ||= (async () => {
      stores.forEach(s => s.load())
      migrate()
      globalThis.addEventListener?.('pagehide', flush)
      globalThis.document?.addEventListener('visibilitychange', () => { if (document.hidden) flush() })
      await Promise.all([loadLyrics(), scan()])
      prune('art', ART_STORED)
    })()
  }

  const api = {
    init, scan, addFiles, byId, albums, artists, search, sort,
    get songs() { return songs },
    get playlists() { return playlists.value },
    get presets() { return presets.value },
    get storageOk() { return storageOk },
    createPlaylist, renamePlaylist, deletePlaylist, addTo, removeFrom, move, playlistSongs, isFavourite, toggleFavourite,
    isHidden, setHidden, hiddenSongs, forget,
    smart, notePlay, stats, playCount: id => playsOf(String(id)),
    art, lyrics, setLyrics, parseLyrics, getAnalysis, setAnalysis,
    getMix, setMix, savePreset, deletePreset,
    exportBackup, importBackup, exportM3U, importM3U, on, flush
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = {Library: api, readTags, blobSource, urlSource, fold}
  return api
})()
