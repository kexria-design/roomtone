# Roomtone

An offline music player for Android that lets you change a song while it plays: tempo, pitch, tone, effects, cuts, and the place it sounds like it is playing in.

No account, no ads, no tracking. The app does not ask for Internet access at all.

## Install on your phone

1. On the phone, open this repository's **Releases** page and tap `Roomtone.apk` under the latest release. If the repository is private, sign in to GitHub first.
2. Open the download. Android asks once to allow installs from your browser.
3. Open Roomtone and allow access to music.

Needs Android 9 or newer with an up-to-date Android System WebView. New versions install over old ones and keep your playlists.

## What it does

- **Player:** tempo 25 to 300%, pitch in semitones, fine tuning, or vinyl mode where pitch follows tempo. A moving waveform with a beat grid, tempo and key detection, A/B loops that snap to the beat, markers, and a trainer that speeds up as you loop.
- **Tone and effects:** ten-band equaliser, bass, treble, low and high cut, stereo width, vocal removal, echo, orbit, drive, compressor, chorus, flanger, phaser and tremolo.
- **Edit:** cut, keep, repeat, reverse, fade, change level, undo. Your files are never changed. Export the result as MP3 or WAV.
- **Live:** hold pads for rolls, reverse, brake and echo out, a filter sweep, and recording of the whole performance.
- **Spaces:** hear a song in a cathedral, a car, the club next door or across a lake. Each one is calculated from the size, materials and distances of the place, and drawn to scale.
- **Ambience:** layer club crowds, cheering, rain, vinyl crackle or your own recordings under any song, or play them alone.
- **Library:** songs, albums, artists, playlists, search from any screen, queue, favourites, synced lyrics stored in your files, listening stats, hiding and deleting songs, sleep timer, backup, M3U import and export.

Songs longer than about 12 minutes play with every sound setting but cannot be cut or exported.

YouTube Music and other streaming apps cannot be connected: they do not give other apps access to the audio.

## Use it on a computer

Open `app/index.html` in Chrome and add files with the plus button. Files have to be added again after closing the page; playlists and settings stay.

Keys: space plays, arrows jump 5 seconds, A and B set the loop, M adds a marker, / searches your songs.

## Build

Windows with Python 3.12. No Android Studio needed.

    python android/build.py --setup    # once: downloads a JDK and Android build tools into toolchain/
    python android/build.py            # writes build/Roomtone.apk

The signing key lives outside this repository, in the sibling `work` folder. Keep a private backup: without it, new versions cannot update an installed app.

`tools/make_ambience.py` generates recorded crowd and place sounds with ElevenLabs. It reads the key from the `ELEVENLABS_API_KEY` environment variable and uses your credits.

Tests need Node 22 or newer and Chrome:

    node --test tests/edits.test.cjs tests/host.test.cjs tests/library.test.cjs tests/spaces.test.cjs
    node tests/engine.test.cjs
    node tests/app.test.cjs

`docs/architecture.md` describes how the parts fit together.

## Licences

The recorded ambience sounds were generated with ElevenLabs. The Archivo typeface is under the SIL Open Font License. MP3 encoding uses [lamejs](https://github.com/shijinyu/lamejs), based on [LAME](https://lame.sourceforge.io), under the LGPL.
