/* Host: the phone (through RoomtoneAndroid) or a plain browser. See docs/architecture.md. */
(function (root) {
  'use strict';

  const android = root.RoomtoneAndroid || null;
  const SLICE = 512 * 1024;
  const TYPES = {
    mp3: 'audio/mpeg', wav: 'audio/wav', json: 'application/json',
    m3u: 'audio/x-mpegurl', m3u8: 'audio/x-mpegurl', lrc: 'text/plain', txt: 'text/plain',
  };

  const saved = new Map();      // place -> {uri, type}, for share()
  const unopened = [];          // files that arrived before onOpen was set
  const permissionWaits = [];
  let deleteWait = null;
  let songs = [];
  let onOpen = null;
  let latest = null;            // last nowPlaying info
  let watchedEngine = null;

  const text = value => (value === null || value === undefined ? '' : String(value));
  const number = (value, fallback = 0) => (Number.isFinite(value) ? value : fallback);
  const typeOf = (blob, name) =>
    TYPES[name.split('.').pop().toLowerCase()] || (blob.type || '').split(';')[0] || 'application/octet-stream';

  const Host = {
    native: !!android,
    onCommand: () => {},
    onPermission: () => {},     // (granted) whenever Android reports an answer

    /** Called with {id,title,artist,seconds,url} for each audio file opened from another app. */
    get onOpen() { return onOpen; },
    set onOpen(fn) {
      onOpen = fn;
      while (onOpen && unopened.length) onOpen(unopened.shift());
    },

    async library() {
      if (!android) return [];
      const reply = await fetch('/library', { cache: 'no-store' });
      if (!reply.ok) throw new Error(`The music library could not be read (${reply.status})`);
      songs = (await reply.json()).map(([id, title, artist, millis, added, album]) => ({
        id: text(id),
        name: text(title) || 'Untitled',
        artist: text(artist),
        album: text(album),
        seconds: (Number(millis) || 0) / 1000,
        added: Number(added) || 0,
        url: `${root.location?.origin || ""}/music/${id}`,
      }));
      return songs;
    },

    hasAudio: () => (android ? android.hasAudio() : true),

    /** Resolves to true if music may be read. */
    requestAudio() {
      if (!android || android.hasAudio()) return Promise.resolve(true);
      return new Promise(resolve => {
        permissionWaits.push(resolve);
        android.requestAudio();
      });
    },

    save: (blob, filename, onProgress = () => {}) =>
      (android ? saveNative : saveBrowser)(blob, filename, onProgress),

    share(place) {
      const file = saved.get(place);
      if (android && file) android.share(file.uri, file.type);
    },

    /** Only songs Android listed itself can be deleted, not files that were picked or opened. */
    canDelete: id => !!android && /^\d+$/.test(id),

    /** Android asks the user first. Resolves to 'done', 'cancelled', 'refused' or 'failed'. */
    deleteSong(id) {
      if (!Host.canDelete(id)) return Promise.resolve('failed');
      if (deleteWait) return Promise.resolve('cancelled');
      return new Promise(resolve => {
        deleteWait = resolve;
        android.deleteSong(id);
      });
    },

    /** info: {id,title,artist,album,duration,position,playing,speed}, or null when nothing is loaded. */
    nowPlaying(info) {
      latest = info ? { ...info } : null;
      if (!android) return browserSession(latest);
      watchEngine();
      tellAndroid();
    },
  };

  // ---- saving

  async function saveNative(blob, filename, onProgress) {
    const type = typeOf(blob, filename);
    const id = android.saveBegin(filename, type);
    if (!id) throw new Error('The phone did not allow the file to be created');
    try {
      for (let at = 0; at < blob.size; at += SLICE) {
        const part = await base64(blob.slice(at, at + SLICE));
        if (!android.saveChunk(id, part)) throw new Error('Saving stopped. Is the phone out of space?');
        onProgress(Math.min(1, (at + SLICE) / blob.size));
      }
    } catch (error) {
      android.saveCancel(id);
      throw error;
    }
    const uri = android.saveEnd(id);
    if (!uri) throw new Error('The file could not be finished');
    const place = android.savedPlace(uri) || filename;
    saved.set(place, { uri, type });
    return place;
  }

  function base64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  async function saveBrowser(blob, filename, onProgress) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    onProgress(1);
    return `Downloads/${filename}`;
  }

  // ---- what is playing

  const engineState = () => root.Engine?.state || engineGlobal()?.state || null;

  // `const Engine` in a classic script is visible by name but is not a property of window.
  function engineGlobal() {
    try { return typeof Engine === 'undefined' ? null : Engine; } catch { return null; }
  }

  const mode = () => latest?.mode || engineState()?.mode || 'deck';

  function songId(info) {
    if (info.id) return text(info.id);
    return songs.find(s => s.name === info.title && s.artist === text(info.artist))?.id || '';
  }

  function tellAndroid() {
    if (!latest) return android.nowPlaying('null');
    android.nowPlaying(JSON.stringify({
      id: songId(latest),
      title: text(latest.title),
      artist: text(latest.artist),
      album: text(latest.album),
      duration: number(latest.duration),
      position: number(latest.position),
      speed: number(latest.speed, 1),
      playing: !!latest.playing,
      mode: mode(),
    }));
  }

  /** Android must hear about the change from media element to deck even if the interface says nothing. */
  function watchEngine() {
    const engine = root.Engine || engineGlobal();
    if (!engine?.on || watchedEngine === engine) return;
    watchedEngine = engine;
    let last = engine.state?.mode;
    engine.on('state', () => {
      const now = engine.state?.mode;
      if (now === last) return;
      last = now;
      if (latest?.playing && engine.state.playing) {
        latest.position = number(engine.state.time, latest.position);
        tellAndroid();
      }
    });
  }

  function browserSession(info) {
    const session = root.navigator?.mediaSession;
    if (!session) return;
    if (!info) {
      session.metadata = null;
      session.playbackState = 'none';
      return;
    }
    session.metadata = new MediaMetadata({
      title: text(info.title), artist: text(info.artist), album: text(info.album),
    });
    session.playbackState = info.playing ? 'playing' : 'paused';
    const duration = number(info.duration);
    if (duration > 0) {
      session.setPositionState({
        duration,
        position: Math.min(duration, Math.max(0, number(info.position))),
        playbackRate: number(info.speed, 1) || 1,
      });
    }
  }

  if (!android && root.navigator?.mediaSession) {
    const actions = {
      play: 'play', pause: 'pause', stop: 'stop', nexttrack: 'next', previoustrack: 'previous',
    };
    for (const [action, command] of Object.entries(actions)) {
      root.navigator.mediaSession.setActionHandler(action, () => Host.onCommand(command));
    }
    root.navigator.mediaSession.setActionHandler('seekto', e => Host.onCommand(`seek:${e.seekTime}`));
  }

  // ---- calls from Android

  root.roomtoneHost = (type, value) => {
    if (type === 'command') {
      Host.onCommand(value);
    } else if (type === 'permission') {
      for (const resolve of permissionWaits.splice(0)) resolve(value === 'granted');
      Host.onPermission(value === 'granted');
    } else if (type === 'deleted') {
      deleteWait?.(value);
      deleteWait = null;
    } else if (type === 'open') {
      const song = JSON.parse(value);
      if (onOpen) onOpen(song);
      else unopened.push(song);
    } else if (type === 'focus') {
      // In stream mode WebView itself took the audio focus for the media element, so nothing was lost.
      if (mode() === 'stream') tellAndroid();
      else Host.onCommand('pause');
    }
  };

  root.Host = Host;
})(typeof window === 'undefined' ? globalThis : window);
