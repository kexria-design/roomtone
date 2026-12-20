// node --test tests/host.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../app/js/host.js'), 'utf8');

class FileReader {
  async readAsDataURL(blob) {
    const bytes = Buffer.from(await blob.arrayBuffer());
    this.result = `data:;base64,${bytes.toString('base64')}`;
    this.onload();
  }
}

function load(extra) {
  const window = { ...extra };
  const context = vm.createContext({
    window, FileReader, Blob, URL, setTimeout: () => {}, MediaMetadata: class { constructor(m) { Object.assign(this, m); } },
    ...extra,
  });
  vm.runInContext(source, context);
  return window;
}

function phone(overrides = {}) {
  const log = { chunks: [], cancelled: [], shared: [], playing: [] };
  const android = {
    hasAudio: () => false,
    requestAudio: () => {},
    saveBegin: (name, mime) => { log.begin = [name, mime]; return '7'; },
    saveChunk: (id, data) => { log.chunks.push(Buffer.from(data, 'base64')); return true; },
    saveEnd: () => 'content://media/external/audio/media/5',
    saveCancel: id => log.cancelled.push(id),
    savedPlace: () => 'Music/Roomtone/mix (1).mp3',
    share: (...args) => log.shared.push(args),
    nowPlaying: json => log.playing.push(JSON.parse(json)),
    ...overrides,
  };
  return { android, log };
}

test('library rows become songs', async () => {
  const { android } = phone();
  const rows = [['12', 'Song', '', 61500, 1700, 'Album'], ['13', '', 'Artist', 0, 0, '']];
  const { Host } = load({ RoomtoneAndroid: android, fetch: async () => ({ ok: true, json: async () => rows }) });
  const songs = await Host.library();
  assert.deepEqual({ ...songs[0] }, {
    id: '12', name: 'Song', artist: '', album: 'Album', seconds: 61.5, added: 1700, url: '/music/12',
  });
  assert.equal(songs[1].name, 'Untitled');
});

test('saving sends every byte in bounded pieces', async () => {
  const { android, log } = phone();
  const { Host } = load({ RoomtoneAndroid: android });
  const data = Buffer.alloc(1200000, 0).map((_, i) => i % 251);
  const progress = [];
  const place = await Host.save(new Blob([data]), 'mix.mp3', p => progress.push(p));
  assert.equal(place, 'Music/Roomtone/mix (1).mp3');
  assert.deepEqual([...log.begin], ['mix.mp3', 'audio/mpeg']);
  assert.ok(log.chunks.every(c => c.length <= 512 * 1024));
  assert.ok(Buffer.concat(log.chunks).equals(data));
  assert.equal(progress.at(-1), 1);
  Host.share(place);
  assert.deepEqual([...log.shared[0]], ['content://media/external/audio/media/5', 'audio/mpeg']);
});

test('a failed chunk cancels and rejects', async () => {
  const { android, log } = phone({ saveChunk: () => false });
  const { Host } = load({ RoomtoneAndroid: android });
  await assert.rejects(Host.save(new Blob(['abc']), 'a.wav'), /out of space/);
  assert.deepEqual(log.cancelled, ['7']);
});

test('permission answers resolve the request', async () => {
  const { android } = phone();
  const window = load({ RoomtoneAndroid: android });
  let told;
  window.Host.onPermission = granted => { told = granted; };
  const asked = window.Host.requestAudio();
  window.roomtoneHost('permission', 'granted');
  assert.equal(await asked, true);
  assert.equal(told, true);
});

test('deleting waits for the answer from Android', async () => {
  const asked = [];
  const { android } = phone({ deleteSong: id => asked.push(id) });
  const window = load({ RoomtoneAndroid: android });
  assert.equal(await window.Host.deleteSong('song.mp3123'), 'failed');
  for (const outcome of ['cancelled', 'done']) {
    const answer = window.Host.deleteSong('12');
    assert.equal(await window.Host.deleteSong('13'), 'cancelled');
    window.roomtoneHost('deleted', outcome);
    assert.equal(await answer, outcome);
  }
  assert.deepEqual(asked, ['12', '12']);
  assert.equal(load({}).Host.canDelete('12'), false);
});

test('opened files wait for a listener', () => {
  const { android } = phone();
  const window = load({ RoomtoneAndroid: android });
  window.roomtoneHost('open', '{"id":"external-1"}');
  const seen = [];
  window.Host.onOpen = song => seen.push(song.id);
  window.roomtoneHost('open', '{"id":"external-2"}');
  assert.deepEqual(seen, ['external-1', 'external-2']);
});

test('mode changes reach Android and focus loss pauses only the deck', () => {
  const { android, log } = phone();
  const listeners = [];
  const Engine = { state: { mode: 'stream', playing: true, time: 4 }, on: (_, fn) => listeners.push(fn) };
  const window = load({ RoomtoneAndroid: android, Engine });
  const commands = [];
  window.Host.onCommand = c => commands.push(c);
  window.Host.nowPlaying({ title: 'A', playing: true, duration: NaN });
  assert.equal(log.playing[0].mode, 'stream');
  assert.equal(log.playing[0].duration, 0);

  window.roomtoneHost('focus', 'lost');
  assert.deepEqual(commands, []);

  Engine.state.mode = 'deck';
  listeners.forEach(fn => fn());
  assert.equal(log.playing.at(-1).mode, 'deck');
  assert.equal(log.playing.at(-1).position, 4);
  window.roomtoneHost('focus', 'lost');
  assert.deepEqual(commands, ['pause']);

  window.Host.nowPlaying(null);
  assert.equal(log.playing.at(-1), null);
});

test('browser: empty library, media session commands and position', async () => {
  const handlers = {};
  const mediaSession = {
    setActionHandler: (name, fn) => { handlers[name] = fn; },
    setPositionState: state => { mediaSession.position = state; },
  };
  const { Host } = load({ navigator: { mediaSession } });
  assert.equal(Host.native, false);
  assert.equal((await Host.library()).length, 0);
  assert.equal(await Host.requestAudio(), true);
  const commands = [];
  Host.onCommand = c => commands.push(c);
  handlers.nexttrack();
  handlers.seekto({ seekTime: 12.5 });
  assert.deepEqual(commands, ['next', 'seek:12.5']);
  Host.nowPlaying({ title: 'A', duration: 10, position: 99, playing: true, speed: 1.5 });
  assert.deepEqual({ ...mediaSession.position }, { duration: 10, position: 10, playbackRate: 1.5 });
});
