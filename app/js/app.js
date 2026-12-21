'use strict'
// Screens, menus and start-up. Loaded last: ui.js, player.js and panels.js share this scope.

// ---------- Navigation ----------
let view = 'library'
const stack = []     // open collections inside the library
function go(name) {
  view = name
  document.body.dataset.view = name
  $('detail').hidden = name !== 'detail'
  for (const b of $('nav').children) {
    if (b.dataset.go === (name === 'detail' ? 'library' : name)) b.setAttribute('aria-current', 'page')
    else b.removeAttribute('aria-current')
  }
  if (name === 'stats') statsView()
  if (name === 'spaces') spacesView()
  if (name === 'ambience') ambienceView()
  wave.draw(true)
}
$('nav').onclick = e => {
  const to = e.target.closest('button')?.dataset.go
  if (to === 'library') stack.length = 0
  if (to) go(to)
}
window.roomtoneBack = () => {
  if (sheet.open) { closeSheet(); return true }
  if (view === 'detail') {
    stack.pop()
    if (stack.length) showDetail(stack[stack.length - 1])
    else go('library')
    return true
  }
  if (view === 'library') return false
  go(stack.length ? 'detail' : 'library')
  return true
}
$('detailBack').onclick = roomtoneBack
// The search buttons, and / on a keyboard, jump to the library's search box from any screen.
function openSearch() {
  stack.length = 0
  go('library')
  $('q').focus()
  $('q').select()
}
for (const b of document.querySelectorAll('.find')) b.onclick = openSearch

// Missing tags arrive as "Unknown artist" and the like. They are noise beside a title.
const tagged = text => /^unknown (artist|album)$/i.test(text || '') ? '' : text || ''

async function paintArt(node, song) {
  node.dataset.song = song?.id ?? ''
  node.style.backgroundImage = ''
  node.textContent = song ? (tagged(song.album) || song.title || '?').trim().charAt(0).toUpperCase() : ''
  if (!song) return
  const url = await Library.art(song).catch(() => null)
  if (url && node.dataset.song === song.id) { node.style.backgroundImage = `url("${url}")`; node.textContent = '' }
}

// ---------- Player ----------
const REPEATS = ['Repeat off', 'Repeat this song', 'Repeat the queue']
const NOTES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B']
let shownArt
function playerView() {
  const {song} = track, s = Engine.state, playing = !lazy && (s.playing || (s.loading && wantPlay))
  $('mini').hidden = !song
  $('title').textContent = $('miniTitle').textContent = song?.title || 'Nothing playing'
  $('artist').textContent = song ? [song.artist, tagged(song.album)].filter(Boolean).join(' · ') : 'Pick a song from your library'
  $('miniSub').textContent = song?.artist || ''
  if (shownArt !== song?.id) {
    shownArt = song?.id
    paintArt($('art'), song)
    paintArt($('miniArt'), song)
  }
  for (const b of [$('play'), $('miniPlay')]) {
    setIcon(b, playing ? 'pause' : 'play')
    b.setAttribute('aria-label', playing ? 'Pause' : 'Play')
  }
  $('play').classList.toggle('busy', playing && !s.playing)
  $('shuffle').setAttribute('aria-pressed', shuffle)
  $('repeat').setAttribute('aria-pressed', repeat > 0)
  $('repeat').setAttribute('aria-label', REPEATS[repeat])
  $('repeat').querySelector('b').textContent = repeat === 1 ? '1' : ''
  $('like').setAttribute('aria-pressed', !!song && Library.isFavourite(song.id))
  $('like').disabled = $('songMenu').disabled = !song
  factsView()
}
const vinylShift = () => params.vinyl ? 12 * Math.log2(params.speed) : 0
function factsView() {
  const {beats, key} = track
  $('bpm').textContent = beats ? Math.round(beats.bpm * params.speed) + ' BPM' : ''
  $('key').textContent = key ? NOTES[((key.root + Math.round(params.pitch + vinylShift())) % 12 + 12) % 12] + (/min/.test(key.mode + key.name) ? ' minor' : ' major') : ''
}
function refreshControls() {
  watchers.forEach(refresh => refresh())
  const space = Spaces.byId(params.space)
  if (document.documentElement.dataset.hue !== String(space.hue)) {
    document.documentElement.dataset.hue = space.hue
    document.documentElement.style.setProperty('--hue', space.hue)
    const probe = el('i', {style: 'color:var(--accent)'})
    document.body.append(probe)
    wave.colors(getComputedStyle(probe).color, '#f1f2f3', '#a3a9b1')
    probe.remove()
  }
  $('spaceChip').textContent = space.name
  factsView()
}
$('bpm').onclick = () => {
  const apply = change => () => { Object.assign(track.beats, change()); track.beats = {...track.beats}; bump(); saveMixSoon(); factsView(); panelRefresh() }
  openSheet('Tempo',
    el('p', {text: `${track.beats.bpm.toFixed(1)} BPM at normal speed. Beat lines, snapping and pads follow it.`}),
    choice('Half', apply(() => ({bpm: track.beats.bpm / 2}))),
    choice('Double', apply(() => ({bpm: track.beats.bpm * 2}))),
    choice('Type the tempo', async () => {
      const bpm = parseFloat(await ask('Tempo at normal speed', track.beats.bpm.toFixed(1)))
      if (bpm >= 30 && bpm <= 300) apply(() => ({bpm}))()
    }),
    track.edit && choice('First beat is here', apply(() => ({offset: Edits.toSource(track.edit, position())})), {note: 'Puts a bar line at the playhead'}))
}
$('key').onclick = () => {
  const {key} = track
  openSheet('Key', el('p', {text: `The song is in ${key.name}${key.camelot ? ' (' + key.camelot + ')' : ''}. Pick the key you want to hear it in.`}),
    el('div', {class: 'chips', style: 'flex-wrap:wrap'}, NOTES.map((name, i) => chip(name, $('key').textContent.split(' ')[0] === name, () => {
      closeSheet()
      let d = ((i - key.root - Math.round(vinylShift())) % 12 + 12) % 12
      if (d > 6) d -= 12
      set({pitch: d + tune()})
    }))))
}
$('spaceChip').onclick = () => go('spaces')
$('miniOpen').onclick = () => go('player')
$('miniPlay').onclick = $('play').onclick = toggle
$('miniNext').onclick = $('next').onclick = () => step(1)
$('prev').onclick = () => step(-1)
$('shuffle').onclick = toggleShuffle
$('repeat').onclick = () => { repeat = (repeat + 1) % 3; store.set('repeat', repeat); playerView(); toast(REPEATS[repeat]) }
$('like').onclick = () => { Library.toggleFavourite(track.song.id); playerView() }
$('seek').oninput = e => seek(e.target.value / 1000 * track.duration)

let waveSong = null, waveKey = ''
const wave = Wave.create($('wave'), $('overview'), {
  getSong() {
    const key = track.version + '/' + track.duration
    if (key !== waveKey) { waveKey = key; waveSong = track.song && {...track, edit: track.edit || Edits.whole(track.duration)} }
    return waveSong
  },
  getTime: position,
  onSeek: seek,
  onLoop(which, t, done) {
    const loop = {...track.loop, [which]: clamp(done ? snapTime(t) : t, 0, track.duration)}
    if (loop.end - loop.start > .05) setLoop(loop, done)
    else if (done) setLoop(track.loop)
  },
  onMarker: markerMenu
})

// ---------- Menus ----------
const MIXES = [
  ['Slowed and reverb', 'Slower and deeper, in a big room', {speed: .84, vinyl: true, bass: 3, space: 'big-room', spaceAmount: 55}],
  ['Nightcore', 'Faster, with the pitch riding up', {speed: 1.25, vinyl: true, treble: 1.5}],
  ['Orbit', 'Circles your head. Use headphones', {orbit: 80, space: 'medium-room', spaceAmount: 35}],
  ['Karaoke', 'Centre vocals turned down', {vocals: -100}],
  ['Practice', 'Three quarter speed, same key', {speed: .75}],
  ['Late night', 'Even volume and a soft top end', {compress: 60, bass: 2, treble: -3}],
  ['Through the wall', 'The party next door', {space: 'next-door'}]
]
$('mixes').onclick = () => {
  const use = p => {
    const next = {...cleanSound(), ...p, volume: params.volume}
    if (!Spaces.byId(next.space)) next.space = 'studio'
    set(next)
    panelRefresh()
    spacesView()
  }
  openSheet('Mixes',
    el('div', {class: 'actions'}, button('Save current sound', async () => {
      closeSheet()
      const name = await ask('Name this mix', '')
      if (name) { Library.savePreset(name, structuredClone(params)); toast('Saved ' + name) }
    }, 'btn main')),
    choice('Clean', () => use({}), {note: 'Everything off'}),
    Library.presets.map(p => el('div', {class: 'item', style: 'padding-left:0'}, choice(p.name, () => use(p.params), {note: 'Saved by you'}),
      el('button', {class: 'icon', 'aria-label': 'Delete ' + p.name, onclick: async () => {
        closeSheet()
        if (await confirmSheet('Delete ' + p.name + '?', 'This removes the saved mix.', 'Delete')) Library.deletePreset(p.id)
      }}, icon('close')))),
    MIXES.map(([name, text, p]) => choice(name, () => use(p), {note: text})))
}

let sleepTimer, sleepAt = 0
function sleepSheet() {
  const start = min => {
    clearTimeout(sleepTimer)
    sleepAt = min && Date.now() + min * 60000
    if (!min) return toast('Sleep timer off')
    sleepTimer = setTimeout(() => { sleepAt = 0; pauseAll() }, min * 60000)
    toast(`Music stops in ${min} minutes`)
  }
  openSheet('Sleep timer',
    sleepAt > 0 && el('p', {text: `Stops in ${plural(Math.ceil((sleepAt - Date.now()) / 60000), 'minute')}.`}),
    [15, 30, 45, 60, 90].map(n => choice(n + ' minutes', () => start(n))),
    sleepAt > 0 && choice('Turn off', () => start(0)))
}
function playlistSheet(ids) {
  openSheet('Add to playlist',
    Library.playlists.map(p => choice(p.name, () => { Library.addTo(p.id, ids); toast('Added to ' + p.name); playerView() }, {note: plural(p.songs.length, 'song')})),
    choice('New playlist', async () => {
      const name = await ask('Playlist name', '')
      if (name) { Library.createPlaylist(name, ids); toast('Created ' + name) }
    }))
}
function enqueue(songs, next) {
  if (!queue.length) return playSongs(songs)
  if (next) queue.splice(index + 1, 0, ...songs)
  else queue.push(...songs)
  saveSession()
  toast(next ? 'Plays next' : songs.length > 1 ? `Added ${plural(songs.length, 'song')}` : 'Added to queue')
}
async function deleteSong(song) {
  const lists = Library.playlists.filter(p => p.songs.includes(song.id)).length
  const about = [song.artist, song.seconds && clock(song.seconds)].filter(Boolean).join(' · ')
  if (!await confirmSheet('Delete ' + song.title + '?', about + '. This deletes the file from your phone for good.'
    + (lists ? ` It also leaves ${plural(lists, 'playlist')}.` : ''), 'Delete')) return
  const outcome = await Host.deleteSong(song.id)
  if (outcome === 'done') {
    dropSong(song.id)
    Library.forget(song.id)
    Library.scan(true)
    toast('Deleted ' + song.title)
  } else if (outcome === 'refused') toast('Roomtone needs storage access to delete songs')
  else if (outcome === 'failed') toast('The song could not be deleted')
}
function songSheet(song, playlist) {
  const shown = playlist ? Library.playlistSongs(playlist.id) : [], at = shown.findIndex(s => s.id === song.id)
  const hidden = Library.isHidden(song.id)
  openSheet(song.title,
    choice('Play next', () => enqueue([song], true)),
    choice('Add to queue', () => enqueue([song])),
    choice(Library.isFavourite(song.id) ? 'Remove from favourites' : 'Add to favourites', () => { Library.toggleFavourite(song.id); playerView() }),
    choice('Add to playlist', () => playlistSheet([song.id])),
    !hidden && song.album && choice('Go to album', () => openSongGroup('album', song), {note: song.album}),
    !hidden && song.artist && choice('Go to artist', () => openSongGroup('artist', song), {note: song.artist}),
    choice(hidden ? 'Show in library' : 'Hide from library', () => {
      Library.setHidden(song.id, !hidden)
      toast(hidden ? 'Back in your library' : 'Hidden. Find it under Hidden songs in the main menu')
    }, {note: hidden ? null : 'Stays in your playlists. The file is not deleted'}),
    playlist && [
      at > 0 && choice('Move up', () => Library.move(playlist.id, at, at - 1)),
      at < shown.length - 1 && choice('Move down', () => Library.move(playlist.id, at, at + 1)),
      choice('Remove from this playlist', () => Library.removeFrom(playlist.id, song.id))],
    Host.canDelete(song.id) && choice('Delete from phone', () => deleteSong(song), {note: 'Deletes the file for good'}))
}
function queueSheet() {
  const rows = queue.slice(index, index + 100).map((s, i) => el('div', {class: 'item' + (i ? '' : ' live')},
    el('button', {onclick: () => { index += i; closeSheet(); load(s, true) }}, el('span', {class: 'grow'}, el('b', {text: s.title}), el('span', {text: s.artist}))),
    i > 0 && el('button', {class: 'icon', 'aria-label': 'Remove ' + s.title, onclick: () => { queue.splice(index + i, 1); saveSession(); queueSheet() }}, icon('close'))))
  openSheet('Up next', rows.length ? rows : el('p', {text: 'The queue is empty.'}))
}
$('songMenu').onclick = () => openSheet(track.song.title,
  choice('Export or share', () => exportSheet(), {note: 'MP3 or WAV, as you hear it'}),
  choice('Up next', queueSheet, {note: plural(Math.max(0, queue.length - index - 1), 'song')}),
  choice('Add to playlist', () => playlistSheet([track.song.id])),
  choice('Remember this sound for this song', () => {
    track.remember = !track.remember
    if (track.remember) track.before = params
    saveMix()
    toast(track.remember ? 'This song keeps its own sound' : 'This song uses your current sound')
  }, {pressed: track.remember, note: 'Loops, markers and edits are always remembered'}),
  choice('Sleep timer', sleepSheet),
  choice('Reset all sound settings', () => { set(cleanSound()); panelRefresh(); spacesView() }))

const askForMusic = () => Host.native && !Host.hasAudio()
$('addFiles').onclick = () => $('files').click()
$('files').onchange = async e => {
  const files = [...e.target.files]
  e.target.value = ''
  if (files.length) await addFiles(files)
}
async function addFiles(files) {
  toast('Reading ' + plural(files.length, 'file'))
  const songs = await Library.addFiles(files)
  toast(songs.length ? 'Added ' + plural(songs.length, 'song') : 'No new songs in those files')
  return songs
}
$('appMenu').onclick = () => {
  const restoreBackup = async f => {
    try { await Library.importBackup(f); toast('Backup restored') } catch { toast('That is not a Roomtone backup') }
  }
  const importList = async f => {
    try {
      const r = await Library.importM3U(f)
      toast(`${r.name}: ${plural(r.matched, 'song')} found` + (r.missing ? `, ${r.missing} missing` : ''))
    } catch { toast('That is not a playlist file') }
  }
  openSheet('Roomtone',
    Host.native && choice('Scan for new music', async () => askForMusic() ? Host.requestAudio() : toast(await Library.scan(true) ? 'Library updated' : 'No changes')),
    choice('Hidden songs', () => openDetail({kind: 'hidden', key: 'hidden'}), {note: plural(Library.hiddenSongs().length, 'song')}),
    choice('Import playlist', () => pickFile('.m3u,.m3u8', importList), {note: 'M3U file'}),
    choice('Back up', async () => {
      try { toast('Saved to ' + await Host.save(await Library.exportBackup(), 'Roomtone backup.json')) } catch { toast('The backup could not be saved') }
    }, {note: 'Playlists, mixes, markers, edits, stats and hidden songs'}),
    choice('Restore a backup', () => pickFile('.json,application/json', restoreBackup)),
    choice('Sleep timer', sleepSheet),
    el('p', {style: 'padding-top:14px', text: 'Roomtone 2.1. Works offline, with no account, ads or tracking.'}))
}

// ---------- Library ----------
let libTab = store.get('libTab', 'Songs'), sortBy = store.get('sort', 'title')
const SORTS = [['title', 'Title'], ['added', 'Newest', true], ['artist', 'Artist'], ['plays', 'Most played', true], ['seconds', 'Longest', true]]
const ROW = 64
const known = ids => ids.map(id => Library.byId(id)).filter(Boolean)

function songRow(song, i, songs, playlist) {
  const art = el('span', {class: 'art'})
  paintArt(art, song)
  return el('div', {class: 'item' + (track.song?.id === song.id ? ' live' : ''), 'data-id': song.id},
    el('button', {onclick: () => playSongs(songs, i)}, art,
      el('span', {class: 'grow'}, el('b', {text: song.title}), el('span', {text: [song.artist, song.seconds && clock(song.seconds)].filter(Boolean).join(' · ')}))),
    el('button', {class: 'icon', 'aria-label': 'Options for ' + song.title, onclick: () => songSheet(song, playlist)}, icon('more')))
}
// Only rows near the viewport exist, so thousands of songs scroll smoothly.
function songWindow(scroller, songs, playlist) {
  const box = el('div', {class: 'window', style: `height:${songs.length * ROW}px`}), rows = new Map()
  const draw = () => {
    if (!box.isConnected) return watch.disconnect(), scroller.removeEventListener('scroll', draw)
    const top = scroller.scrollTop - (box.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop)
    const from = Math.max(0, Math.floor(top / ROW) - 6), to = Math.min(songs.length, Math.ceil((top + scroller.clientHeight) / ROW) + 6)
    for (const [i, row] of rows) if (i < from || i >= to) { row.remove(); rows.delete(i) }
    for (let i = from; i < to; i++) if (!rows.has(i)) {
      const row = songRow(songs[i], i, songs, playlist)
      row.style.top = i * ROW + 'px'
      rows.set(i, row)
      box.append(row)
    }
  }
  const watch = new ResizeObserver(draw)
  watch.observe(scroller)
  scroller.addEventListener('scroll', draw, {passive: true})
  return box
}
function markLive() {
  for (const row of document.querySelectorAll('.item[data-id]')) row.classList.toggle('live', row.dataset.id === track.song?.id)
}
const playActions = (songs, more) => el('div', {class: 'actions'},
  el('button', {class: 'btn main', onclick: () => playSongs(songs)}, icon('play'), 'Play'),
  el('button', {class: 'btn', onclick: () => playSongs(songs, 0, true)}, icon('shuffle'), 'Shuffle'), more)

const artWatcher = new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting) { artWatcher.unobserve(e.target); paintArt(e.target, e.target.song) }
}, {rootMargin: '300px'})
function tiles(kind, groups) {
  return el('div', {class: 'grid'}, groups.map(g => {
    const art = el('span', {class: 'art'})
    art.song = g.songs[0]
    artWatcher.observe(art)
    return el('button', {onclick: () => openDetail({kind, key: g.key})}, art, el('b', {class: 'clip', text: g.name}),
      el('span', {class: 'clip', text: kind === 'album' ? g.artist || '' : plural(g.songs.length, 'song')}))
  }))
}
function listLine(name, songs, page) {
  const art = el('span', {class: 'art'})
  paintArt(art, songs[0])
  return el('div', {class: 'item'}, el('button', {onclick: () => openDetail(page)}, art, el('span', {class: 'grow'}, el('b', {text: name}), el('span', {text: plural(songs.length, 'song')}))))
}

function libraryView() {
  tabs($('libTabs'), ['Songs', 'Albums', 'Artists', 'Playlists'], libTab, name => {
    libTab = name
    store.set('libTab', name)
    $('q').value = ''
    $('libList').scrollTop = 0
    libraryView()
  })
  const root = $('libList'), q = $('q').value.trim()
  root.replaceChildren(...(q ? searchResults(root, q) : libraryTab(root)).filter(Boolean))
}
function searchResults(root, q) {
  const {artists, albums, songs} = Library.search(q)
  if (!artists.length && !albums.length && !songs.length) return [el('div', {class: 'empty'}, el('h2', {text: 'No matches'}), el('p', {text: 'Try part of the title or the artist.'}))]
  return [
    artists.length && heading('Artists'), artists.length && tiles('artist', artists.slice(0, 4)),
    albums.length && heading('Albums'), albums.length && tiles('album', albums.slice(0, 4)),
    songs.length && heading('Songs'), songs.length && songWindow(root, songs)]
}
function libraryTab(root) {
  if (libTab === 'Playlists') return [
    ...Library.playlists.map(p => listLine(p.name, known(p.songs), {kind: 'playlist', key: p.id})),
    el('div', {class: 'actions', style: 'padding-top:12px'}, button('New playlist', async () => { const name = await ask('Playlist name', ''); if (name) Library.createPlaylist(name, []) })),
    heading('From your listening'),
    ...Library.smart().map(p => listLine(p.name, p.songs, {kind: 'smart', key: p.id}))]
  if (!Library.songs.length && Library.hiddenSongs().length) return [el('div', {class: 'empty'},
    el('h2', {text: 'Every song is hidden'}), button('See hidden songs', () => openDetail({kind: 'hidden', key: 'hidden'}), 'btn main'))]
  if (!Library.songs.length) {
    const locked = askForMusic()
    return [el('div', {class: 'empty'},
      el('h2', {text: locked ? 'Let Roomtone see your music' : 'No music here yet'}),
      el('p', {text: locked ? 'It plays the songs stored on this phone. Nothing leaves the device.'
        : Host.native ? 'Songs you download show up here by themselves. You can also open a file directly.' : 'Open songs from this computer to play and edit them.'}),
      button(locked ? 'Allow access' : 'Open files', () => locked ? Host.requestAudio() : $('files').click(), 'btn main'))]
  }
  if (libTab === 'Albums') return [tiles('album', Library.albums())]
  if (libTab === 'Artists') return [tiles('artist', Library.artists())]
  const [, label, desc] = SORTS.find(s => s[0] === sortBy) || SORTS[0], songs = Library.sort(Library.songs, sortBy, desc)
  const sorter = button(label, () => openSheet('Sort songs by', SORTS.map(([k, t]) => choice(t, () => { sortBy = k; store.set('sort', k); libraryView() }, {pressed: k === sortBy}))), 'btn', {'aria-label': 'Sorted by ' + label})
  return [playActions(songs, sorter), songWindow(root, songs)]
}

const GROUPS = {
  album: () => Library.albums(),
  artist: () => Library.artists(),
  hidden: () => [{key: 'hidden', name: 'Hidden songs', songs: Library.hiddenSongs()}],
  smart: () => Library.smart().map(s => ({...s, key: s.id})),
  playlist: () => Library.playlists.map(p => ({...p, key: p.id, songs: known(p.songs)}))
}
function openDetail(page) { stack.push(page); showDetail(page); $('detailList').scrollTop = 0 }
function openSongGroup(kind, song) {
  const g = GROUPS[kind]().find(x => x.songs.some(s => s.id === song.id))
  if (g) openDetail({kind, key: g.key})
}
function showDetail(page) {
  const g = GROUPS[page.kind]().find(x => x.key === page.key)
  if (!g) return roomtoneBack()
  const root = $('detailList'), {songs} = g
  const playlist = page.kind === 'playlist' && Library.playlists.find(p => p.id === page.key)
  const total = songs.reduce((sum, s) => sum + (s.seconds || 0), 0)
  $('detailTitle').textContent = g.name
  go('detail')
  root.replaceChildren(
    el('p', {style: 'padding:0 var(--pad) 10px', text: [g.artist, plural(songs.length, 'song'), total && clock(total)].filter(Boolean).join(' · ')}),
    songs.length ? playActions(songs) : el('div', {class: 'empty'}, el('p', {text: playlist ? 'Use the menu beside any song to add it here.' : page.kind === 'hidden' ? 'No hidden songs. Use the menu beside any song to hide it from your library.' : 'Nothing here yet. Play some music and check back.'})),
    songWindow(root, songs, playlist || null))
  $('detailMenu').hidden = !playlist && !songs.length
  $('detailMenu').onclick = () => openSheet(g.name,
    songs.length > 0 && choice('Add all to queue', () => enqueue(songs)),
    songs.length > 0 && choice('Add all to playlist', () => playlistSheet(songs.map(s => s.id))),
    playlist && choice('Export as M3U', async () => {
      try { toast('Saved to ' + await Host.save(Library.exportM3U(playlist.id), fileName(playlist.name) + '.m3u8')) } catch { toast('The playlist could not be saved') }
    }),
    playlist && playlist.id !== 'favourites' && [
      choice('Rename', async () => { const name = await ask('Playlist name', playlist.name); if (name) Library.renamePlaylist(playlist.id, name) }),
      choice('Delete playlist', async () => { if (await confirmSheet('Delete ' + playlist.name + '?', 'The songs themselves stay on your device.', 'Delete')) Library.deletePlaylist(playlist.id) })])
}
let searchTimer
$('q').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { $('libList').scrollTop = 0; libraryView() }, 90) }
$('q').onkeydown = e => {
  if (e.key !== 'Escape') return
  e.preventDefault()
  if ($('q').value) { $('q').value = ''; $('q').oninput() } else $('q').blur()
}

Library.on('storage', () => toast('Storage is full, so changes may not be kept'))
let changeQueued = false
Library.on('change', () => {
  if (changeQueued) return
  changeQueued = true
  queueMicrotask(() => {
    changeQueued = false
    const lists = [$('libList'), $('detailList')], tops = lists.map(l => l.scrollTop)
    libraryView()
    if (view === 'detail' && stack.length) showDetail(stack[stack.length - 1])
    lists.forEach((l, i) => l.scrollTop = tops[i])
    if (view === 'stats') statsView()
    playerView()
  })
})

// ---------- Spaces ----------
let places = []
const placeWatcher = new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting && e.target.clientWidth) {
    Room.draw(e.target, e.target.space, {small: true, level: .3})
    placeWatcher.unobserve(e.target)
  }
}, {rootMargin: '200px'})
function buildSpaces() {
  $('spaceControls').replaceChildren(
    param('spaceAmount', 'Amount'),
    param('spaceDistance', 'Distance', {min: 50, max: 200, centre: 100}),
    param('spaceSize', 'Size', {min: 50, max: 200, centre: 100}),
    param('spaceTone', 'Tone', {min: -100, centre: 0, fmt: v => v ? (v < 0 ? 'Darker ' : 'Brighter ') + Math.abs(v) : 'Natural'}))
  $('spaceGroups').replaceChildren(...Spaces.groups.flatMap(group => [heading(group.name), el('div', {class: 'places'}, group.items.map(space => {
    const canvas = el('canvas', {'aria-hidden': 'true'})
    const b = el('button', {onclick: () => { set({space: space.id}); spacesView(); $('spaces').firstElementChild.scrollTo({top: 0, behavior: 'smooth'}) }}, canvas, el('b', {text: space.name}))
    canvas.space = space
    placeWatcher.observe(canvas)
    places.push({id: space.id, b, canvas})
    return b
  }))]))
}
// The current space with the size and distance sliders applied to its geometry.
function shownSpace() {
  const space = Spaces.byId(params.space)
  return {...space, ...Spaces.layout(space, {size: params.spaceSize, distance: params.spaceDistance})}
}
function spacesView() {
  const s = shownSpace()
  const [w, h, l] = s.dims.map(d => d >= 10 ? Math.round(d) : +d.toFixed(1))
  $('spaceName').textContent = s.name
  $('spaceNote').textContent = s.note
  $('spaceSize').textContent = s.id === 'studio' || s.kind === 'device' ? '' : `${w} by ${l} metres` + (s.kind === 'open' ? '' : `, ${h} high`)
  $('spaceControls').hidden = $('compare').hidden = s.id === 'studio'
  for (const p of places) p.b.setAttribute('aria-pressed', String(p.id === params.space))
}
{
  const b = $('compare')
  let held = false
  const dry = () => { if (!held) { held = true; b.setAttribute('aria-pressed', 'true'); Engine.set({spaceAmount: 0}) } }
  const wet = () => { if (held) { held = false; b.removeAttribute('aria-pressed'); Engine.set({spaceAmount: params.spaceAmount}) } }
  b.onpointerdown = e => { b.setPointerCapture(e.pointerId); dry() }
  b.onpointerup = b.onpointercancel = b.onlostpointercapture = b.onblur = b.onkeyup = wet
  b.onkeydown = e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); dry() } }
  b.oncontextmenu = e => e.preventDefault()
}

// ---------- Ambience ----------
function ambienceView() {
  const sounds = Ambience.all(), groups = [...new Set(sounds.map(s => s.group))], body = $('ambienceBody'), top = body.scrollTop
  const tile = s => {
    const on = Ambience.isOn(s.id), loop = s.kind === 'loop'
    const fader = el('input', {type: 'range', min: 0, max: 100, value: Ambience.level(s.id), 'aria-label': s.name + ' level'})
    const fill = () => fader.style.setProperty('--to', fader.value + '%')
    fader.oninput = () => { Ambience.setLevel(s.id, +fader.value); fill() }
    fill()
    return el('div', {class: 'sound' + (on ? ' on' : '')},
      el('button', {'aria-pressed': loop ? String(on) : null, onclick: () => loop ? Ambience.turn(s.id, !on) : Ambience.hit(s.id)}, el('b', {text: s.name}), el('span', {text: s.note})),
      s.own && el('button', {class: 'icon', 'aria-label': 'Delete ' + s.name, onclick: async () => {
        if (await confirmSheet('Delete ' + s.name + '?', 'It is removed from Roomtone only.', 'Delete')) Ambience.remove(s.id)
      }}, icon('close')),
      fader)
  }
  body.replaceChildren(
    control('Ambience level', () => Ambience.master, v => { Ambience.setMaster(v); body.firstElementChild.refresh() }, {min: 0, max: 100, fmt: percent, reset: 100}),
    el('div', {class: 'actions', style: 'padding-top:14px'},
      button(Ambience.playing ? 'Pause ambience' : 'Play ambience', () => Ambience.playing ? Ambience.pause() : Ambience.hasSelection() ? Ambience.resume() : toast('Pick a sound first'), 'btn main'),
      button('Space: ' + Spaces.byId(params.space).name, () => go('spaces'))),
    ...groups.flatMap(g => [heading(g), el('div', {class: 'sounds'}, sounds.filter(s => s.group === g).map(tile))]),
    note('Ambience keeps its own level, so song effects and spaces do not change it. Use the plus button to add your own recordings.'))
  body.scrollTop = top
}
Ambience.onChange = () => { if (view === 'ambience') ambienceView(); tellHost() }
$('addSound').onclick = () => pickFile('audio/*', file => {
  const save = kind => async () => {
    const name = await ask('Name this sound', file.name.replace(/\.[^.]+$/, ''), {ok: 'Add'})
    if (!name) return
    try { await Ambience.add(file, name.slice(0, 40), kind) } catch { toast('That sound could not be added. It has to be audio under 3 minutes.') }
  }
  openSheet('Add a sound', choice('Loop it', save('loop'), {note: 'Crowds, rain, rooms'}), choice('Play it once per tap', save('hit'), {note: 'Cheers, shouts, drops'}))
})

// ---------- Stats ----------
let statDays = 7
function statsView() {
  const ranges = {'This week': 7, 'This month': 30, 'All time': 0}
  tabs($('statRange'), Object.keys(ranges), Object.keys(ranges).find(n => ranges[n] === statDays), n => { statDays = ranges[n]; statsView() })
  const s = Library.stats(statDays)
  if (!s.plays) return $('statBody').replaceChildren(el('div', {class: 'empty'}, el('h2', {text: 'Nothing played yet'}), el('p', {text: 'Your listening time and most played songs add up here. They stay on this device.'})))
  const hours = s.seconds / 3600, peak = Math.max(1, ...s.byDay.map(d => d.seconds))
  const day = d => new Date(d + 'T12:00').toLocaleDateString(undefined, {day: 'numeric', month: 'short'})
  const figure = (n, word) => el('div', {}, el('b', {text: n}), word)
  const rank = (rows, name) => rows.slice(0, 10).map(r => el('div', {class: 'rank'}, el('span', {class: 'clip', text: name(r)}), el('span', {text: plural(r.plays, 'play')}),
    el('i', {style: `width:${Math.max(3, r.plays / rows[0].plays * 100)}%`})))
  const songs = s.songs.filter(r => r.song)
  $('statBody').replaceChildren(...[
    el('div', {class: 'big'}, hours >= 1 ? figure(hours.toFixed(1), 'hours') : figure(Math.round(s.seconds / 60), 'minutes'), figure(s.plays.toLocaleString(), s.plays === 1 ? 'play' : 'plays')),
    s.byDay.length > 1 && [
      el('div', {class: 'days', role: 'img', 'aria-label': 'Listening time per day'}, s.byDay.map(d => el('i', {style: `height:${d.seconds / peak * 100}%`, title: `${day(d.date)}: ${Math.round(d.seconds / 60)} min`}))),
      el('div', {class: 'axis'}, el('span', {text: day(s.byDay[0].date)}), el('span', {text: day(s.byDay[s.byDay.length - 1].date)}))],
    songs.length > 0 && [heading('Top songs'), rank(songs, r => r.song.title)],
    s.artists.length > 0 && [heading('Top artists'), rank(s.artists, r => r.name)]].flat(2).filter(Boolean))
}

// ---------- Frame loop ----------
const wide = matchMedia('(min-width:900px)')
let slowAt = 0, roomAt = 0
function frame(now) {
  requestAnimationFrame(frame)
  const t = position()
  if (view === 'player' || wide.matches) wave.draw()
  if (view === 'spaces' && now - roomAt > 40) {
    roomAt = now
    Room.draw($('room'), shownSpace(), {level: Engine.state.playing ? Engine.level() : .25, amount: .35 + params.spaceAmount / 155})
  }
  if (now - slowAt < 100) return
  slowAt = now
  $('now').textContent = clock(t)
  $('total').textContent = clock(track.duration)
  if (track.duration) {
    if (document.activeElement !== $('seek')) $('seek').value = t / track.duration * 1000
    $('miniBar').style.transform = `scaleX(${clamp(t / track.duration, 0, 1)})`
  }
  panelTick?.(t)
  if (recording && $('recTime')) $('recTime').textContent = clock((now - recordStart) / 1000)
}
// Animation frames stop in the background, so these run on timers.
setInterval(watchLoop, 100)
setInterval(() => { tally(); if (Engine.state.playing) saveSession(); if (Engine.state.playing || Ambience.playing) tellHost() }, 4000)
function saveAll() { tally(); saveSession(); saveMix(); saveParams() }
document.addEventListener('visibilitychange', () => {
  if (document.hidden) saveAll()
  else if (Host.native && Host.hasAudio()) Library.scan()
})
addEventListener('pagehide', () => { saveAll(); flushListen() })
let resizeTimer
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { wave.draw(true); for (const p of places) placeWatcher.observe(p.canvas) }, 150) })

addEventListener('keydown', e => {
  if (sheet.open || e.ctrlKey || e.metaKey || e.altKey || /INPUT|TEXTAREA/.test(e.target.tagName) || e.target.getAttribute?.('role') === 'slider') return
  const key = e.key.toLowerCase()
  if (key === ' ' && e.target.tagName === 'BUTTON') return
  const act = {' ': toggle, a: markA, b: markB, m: addMarker, '/': openSearch, arrowleft: () => seek(position() - 5), arrowright: () => seek(position() + 5)}[key]
  if (act) { e.preventDefault(); act() }
})
addEventListener('dragover', e => e.preventDefault())
addEventListener('drop', async e => {
  e.preventDefault()
  const songs = e.dataTransfer.files.length ? await addFiles([...e.dataTransfer.files]) : []
  if (songs.length) playSongs(songs)
})

// ---------- Start ----------
async function start() {
  Engine.set(params)
  Host.onPermission = async () => { await Library.scan(true); libraryView() }
  Host.onOpen = song => { playSongs([{album: '', artist: '', added: 0, ...song}]); go('player') }
  go('library')
  buildSpaces(); spacesView(); showPanel('Speed'); refreshControls(); playerView()
  requestAnimationFrame(frame)
  Ambience.init()
  await Library.init()
  libraryView()
  const session = store.get('session', null)
  if (!session || track.song) return
  const songs = known(session.queue || []), song = Library.byId(session.queue?.[session.at])
  if (song) { queue = songs; index = songs.indexOf(song); load(song, false, session.t || 0) }
}
start()
