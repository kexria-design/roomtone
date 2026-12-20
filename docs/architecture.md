# Roomtone architecture

Everything in `app/` is plain HTML, CSS and classic scripts (no bundler, no ES modules, no CDN, no network). It must
run in three places: inside the Android WebView at `https://roomtone.invalid/`, from a static http server, and opened
directly as `file://` in desktop Chrome. Classic scripts attach one global each. Worklets and workers are therefore
loaded from Blob URLs built from source text held in the scripts, never from separate files.

Minimum runtime: Chrome / Android System WebView 111.

| File | Global | Job |
|---|---|---|
| `app/js/spaces.js` | `Spaces` | Space definitions and impulse response synthesis. Pure, no DOM, no AudioContext |
| `app/js/engine.js` | `Engine` | Playback, stretch, edits, effects, recording |
| `app/js/analysis.js` | `Analysis` | Waveform peaks, tempo, key |
| `app/js/export.js` | `Exporter` | Offline render, WAV and MP3 encoding |
| `app/js/host.js` | `Host` | Android bridge or browser fallback: library, permission, saving |
| `app/js/app.js` | none | Interface |
| `android/` | | Java shell: library, foreground playback service, file saving |

## Spaces

```
Spaces.groups   // [{name, items:[space]}]
Spaces.byId(id) // space or undefined
Spaces.defaults // {amount:100, size:100, distance:100, tone:0}
space = {
  id, name, note,        // note: one short sentence saying what you hear and why
  kind,                  // 'room' | 'open' | 'beyond' (heard through a wall/door/water) | 'device'
  dims:[w,h,l],          // metres, used for the IR and to draw the room. Open spaces: extent of the scene
  source:[x,y,z], listener:[x,y,z],
  hue,                   // 0-360, light colour used by the interface
  ...                    // anything else the synthesiser wants
}
Spaces.render(space, {size,distance,tone}, sampleRate) -> {
  channels:[LL,LR,RL,RR],   // Float32Array x4, true stereo: input L->ear L, L->R, R->L, R->R
  seconds, rt60
}
```

The IR contains the *whole* path, direct sound included, so `amount` crossfades between the untouched signal and the
space. At 100 nothing of the dry signal remains. `size` and `distance` are percent (50-200), `tone` is -100 dark to
100 bright. `Studio` (id `studio`) is the bypass: `render` returns null. Loudness: every IR is normalised so that
music-like (pink) input comes out within about 1.5 dB of its input level; "beyond" spaces may sit up to 4 dB lower.
IR onset is trimmed so the space never adds latency.

## Engine

```
Engine.init()                      // create/resume AudioContext, call from a user gesture. Promise
Engine.context
Engine.load({id,url}, {edit, autoplay}) // Promise. Resolves once playable. Starts on a media element at once, decodes in
                                   // the background, then hands over to the sample-accurate deck with a short crossfade.
                                   // Longer than Engine.DECK_LIMIT seconds: stays on the element.
Engine.play() pause() toggle()
Engine.seek(t)                     // t is always in *edited timeline* seconds at 1x
Engine.state   // live object: {playing, time, duration, sourceDuration, mode:'none'|'stream'|'deck', loading}
Engine.buffer  // {channels:[Int16Array,..], sampleRate, length} of the *source* once decoded, else null
Engine.on(name, fn)  // 'state' 'ended' 'buffer' 'error' 'recorded'

Engine.set(params)   // merge any subset, smoothed, live. Engine.params holds all current values
Engine.defaults

params = {
  speed:1,            // 0.25-3 tempo
  pitch:0,            // semitones, -12..12, fractional allowed (cents)
  vinyl:false,        // true: pitch follows speed; `pitch` still adds on top
  volume:100, balance:0,           // %, -100..100
  eq:[0 x10],         // dB, 31 62 125 250 500 1k 2k 4k 8k 16k
  bass:0, treble:0,   // shelves, dB
  lowcut:20, highcut:20000,
  width:100,          // 0 mono - 200
  vocals:0,           // -100 removes centre vocals (bass kept), 100 isolates centre
  drive:0, compress:0,// %
  chorus:0, flanger:0, phaser:0, tremolo:0, // % depth
  orbit:0,            // % "8D" rotation, orbitRate Hz default .12
  echo:0, echoTime:375, echoFeedback:35, echoPingpong:true,   // %, ms, %
  space:'studio', spaceAmount:100, spaceSize:100, spaceDistance:100, spaceTone:0,
}

Engine.loop = {start,end} | null    // timeline seconds, seamless in deck mode
Engine.setEdit(edit)                // swap edit list without stopping
edit = {clips:[{start,end,gain,fadeIn,fadeOut,reverse}]}  // source seconds, played in order. gain linear, fades in s.
                                    // null means the whole file. Joins get a ~5 ms crossfade so cuts never click.
                                    // Edits apply in deck mode only.

Engine.fx.roll(seconds|0)   // repeat the last n seconds while held; on 0 playback continues where it would have been
Engine.fx.brake(on)         // tape stop / spin back up
Engine.fx.filter(x|null)    // -1 low pass closed .. 0 open .. 1 high pass closed, resonant
Engine.fx.echoOut(on)       // freeze echo tail, mute dry
Engine.fx.reverse(on)       // play backwards while held, then continue where it would have been

Engine.meter(uint8Array)    // frequency data of the output; Engine.level() -> 0..1 smoothed loudness
Engine.startRecording() / stopRecording()  // capture the live output; 'recorded' event -> {channels:[Float32Array x2], sampleRate}
Engine.buildGraph(ctx, params) // shared by live and offline so an export sounds exactly like playback
```

## Analysis

```
Analysis.peaks(buffer, perSecond=100) -> Promise<{min:Int8Array,max:Int8Array,low:Uint8Array,perSecond}> // low: bass share, for colouring
Analysis.tempo(buffer) -> Promise<{bpm, offset, confidence}>   // offset: first beat in seconds
Analysis.key(buffer)   -> Promise<{name:'A minor', root:0-11, mode, camelot:'8A', confidence}>
```
Run in a worker; accept the Engine.buffer shape (structured-cloned or chunked, never detach the engine's copy).

## Exporter

```
Exporter.render({buffer, params, edit, range:{start,end}|null, tail:true, onProgress}) -> {channels, sampleRate}
Exporter.encode({channels, sampleRate}, {format:'wav'|'mp3', kbps:320, onProgress}) -> Blob
```
`range` is in edited timeline seconds. Peak is limited to -1 dBFS.

## Host

```
Host.native                        // true inside the Android app
Host.library() -> Promise<[{id,name,artist,album,seconds,added,url}]>
Host.requestAudio() / Host.hasAudio()
Host.save(blob, filename, onProgress) -> Promise<string>  // human-readable place it was saved
Host.share(savedName)              // native only
Host.nowPlaying({title,artist,duration,position,playing,speed})  // feeds the Android notification / lock screen
Host.onCommand = cmd => {}         // 'play' 'pause' 'next' 'previous' 'seek:<seconds>' 'stop'
```

Android side: JavaScript interface object `RoomtoneAndroid` with
`hasAudio()`, `requestAudio()`, `saveBegin(name,mime) -> id`, `saveChunk(id,base64)`, `saveEnd(id) -> uri or ""`,
`saveCancel(id)`, `share(uri,mime)`, `nowPlaying(json)`, `version()`. Java calls back through
`window.roomtoneHost(type, value)` with types `permission` (`"granted"|"denied"`) and `command`.
Library and audio stay on `https://roomtone.invalid/library` and `/music/<id>`, with range support. `/library` returns
JSON rows `[id,title,artist,durationMs,dateAddedSeconds,album]`.

## Library

`app/js/library.js` -> global `Library`. Data only, no DOM. Storage in localStorage (`rt.*` keys) with an in-memory
fallback; artwork and analysis caches in IndexedDB `roomtone`.

```
Library.init() -> Promise            // loads stores, migrates 1.x data, first scan
Library.scan(force) -> Promise<bool> // via Host.library(); true if changed
Library.addFiles(FileList) -> Promise<[song]>   // desktop / picked files, reads tags (ID3v2, MP4, FLAC) and duration
Library.songs                        // [{id,title,artist,album,seconds,added,url}]
Library.byId(id)
Library.albums() artists()           // [{key,name,artist?,songs:[song]}]
Library.search(q) -> {songs,albums,artists}     // accent-insensitive, ranked
Library.sort(songs, 'title'|'artist'|'album'|'added'|'seconds'|'plays', desc)
Library.playlists                    // [{id,name,songs:[id]}], 'favourites' is always first
Library.createPlaylist(name,ids) renamePlaylist(id,name) deletePlaylist(id) addTo(id,ids) removeFrom(id,songId) move(id,from,to)
Library.isFavourite(id) toggleFavourite(id)
Library.isHidden(id) setHidden(id, on) hiddenSongs()   // hidden songs leave songs, albums, artists, smart and search; byId and playlists keep them
Library.forget(id)                   // after its file was deleted: leaves playlists, mixes and lyrics, stats stay
Library.smart()                      // [{id,name,songs}] Recently added, Recently played, Most played, Never played
Library.notePlay(id, seconds)        // call when a listen counts; feeds stats
Library.stats(days|0)                // {seconds, plays, songs:[{song,plays,seconds}], artists:[{name,plays,seconds}], byDay:[{date,seconds}]}
Library.art(song) -> Promise<url|null>          // embedded artwork object URL, cached, small
Library.lyrics(song) -> Promise<{synced:[{t,text}]|null, plain:string|null}>  // embedded USLT/SYLT/LYRICS or attached
Library.setLyrics(id, text)          // LRC or plain text
Library.getMix(id) setMix(id, {params,edit,loop,markers,bpm,key}) // per-song remembered sound, null clears
Library.presets savePreset(name,params) deletePreset(id)          // user presets [{id,name,params}]
Library.exportBackup() -> Blob ; Library.importBackup(file) -> Promise
Library.exportM3U(id) -> Blob ; Library.importM3U(file) -> Promise<{name,matched,missing}>
Library.on('change', fn)
```

## Host additions

`Host.onOpen = song => {}` receives files opened from other apps; early arrivals are held until it is set.
`Host.onPermission = granted => {}`. `Host.nowPlaying` also takes `id`, `album` and an optional `mode`; `null` clears the notification.
`RoomtoneAndroid.saveChunk` returns a boolean and `savedPlace(uri)` gives the readable location. `roomtoneHost` also
receives `open` and `focus`. Opened files have ids like `external-<uuid>`.

Audio focus: WebView owns it while a media element plays and pauses the element if the app takes it, so the app holds
focus only in deck mode. The engine must therefore keep `state.mode` accurate, fire `state` when the mode changes, treat
element pause/play it did not cause as real state changes in stream mode, and ignore the old element in deck mode.

`Host.canDelete(id)` is true for songs from MediaStore on the phone. `Host.deleteSong(id)` resolves to `done`, `cancelled`,
`refused` or `failed`, through `RoomtoneAndroid.deleteSong(id)` and the `roomtoneHost` type `deleted`. Android asks the user
for each file (`createDeleteRequest` from 11, `RecoverableSecurityException` on 10, storage permission on 9).

## Engine additions

- `Engine.aux` (GainNode, null before init) and `Engine.auxActive`: the ambience input, after song effects, before the limiter. `Exporter.render` takes `ambience: [{buffer, gain}]` with loop-ready buffers.
- `Engine.load` rejects with `AbortError` when a newer load replaces it. The context suspends 15 s after a pause unless recording or ambience is active.
- `Engine.buffer.scale` must travel with the buffer, so pass it whole to the exporter. Exports ignore `params.volume`.
- Roll and reverse need deck mode. `buildGraph` needs `await Engine.addWorklets(ctx)` first.

## Spaces additions

`Spaces.layout(space, {size, distance})` returns scaled geometry for drawing. Origin is the front left floor corner; x right, y up, z towards the listener. In `beyond` spaces `source` is where sound comes through, and `space.from` is the room the music plays in.

## Ambience

`app/js/ambience.js` -> `Ambience`. Recorded files are listed in `app/ambience/index.js`, written by `tools/make_ambience.py`. User sounds live in IndexedDB `roomtone-ambience`.
