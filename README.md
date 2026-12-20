# Roomtone

Personal offline Android music player. Experimental build for Android 9+ with a current Android System WebView. No account, ads, analytics, Internet permission or audio uploads.

## Quick start

Open Roomtone.apk on Android and grant Music and audio access. If the library is empty, tap ↻ after granting permission. Android supplies tracks through MediaStore, including indexed Downloads. App-private files, protected streams and folders hidden from the media scanner are unavailable. The library refreshes on focus and every 15 seconds while visible. For desktop, open index.html in Chrome and select Files. Desktop files must be reselected after closing the page.

- Tap a track to play the displayed collection. Use ＋ to favourite, play next, queue or add to a playlist. Use ••• for the queue, sleep timer, preset removal and playlist management.
- Tap Off to cycle through repeat one, repeat all and off. For mixes over ten minutes use ＋ to resume from the last saved position.
- Spaces changes the sound while preserving playback speed, pitch mode and output. Studio clears tone and room effects. Mixer lets you adjust speed, pitch lock or vinyl speed, bass, width, low-pass cutoff, reverb, echo and nine EQ bands. Save preset stores the entire mix, including speed. Reset all restores defaults.
- Start at low volume. Bass, resonances and echo can make some combinations loud. The dynamics compressor can reduce peaks but does not guarantee a ceiling.

## Implementation and tests

The app embeds index.html in a framework Activity. build.py describes Android instructions, dex.py encodes them, manifest.py generates compiled XML, and sign.py signs the APK. The internal roomtone.invalid origin routes library and range requests to Android content streams. Audio uses a single media element and a Web Audio graph with smoothed parameters, stereo matrix, delay feedback and stereo convolution. Presets approximate spaces, without recorded crowd sounds. No track export or conversion is required.

Build on Windows with Python 3.12 and Git for Windows including OpenSSL. Run from this directory.

    python build.py
    python verify.py
    python sign.py

The signing key and certificate are generated in the sibling work directory. Keep both private and backed up to sign updates. A fresh key cannot update an existing installation. No key is in Git.

With Chrome and Node 26, run the playback test using two local MP3 paths. Set TEST_ADAPTER=1 to simulate the library and range streams on loopback. Use only trusted audio in tests.

    node test.cjs "first.mp3" "second.mp3"

Desktop tests exercise muted playback, signal levels, tempo, preset switching, seeking, playlist storage, track changes and repeat mode. Local packaging tests check structure and signing. No phone or emulator was available. Android installation, WebView media interception, device permissions, Bluetooth controls and screen-off behaviour need device testing. There is no foreground service, so background playback can stop. WebView support for extreme playback rates varies. App data holds playlists and presets. Clearing it or uninstalling loses them.

## Phone acceptance check

Install and open, grant access, play a long mix and seek halfway. Switch spaces at 1.5× and verify the position continues. Test repeat, relaunch to check lists, add an MP3 to Downloads and check for it after Android indexes it. Check screen lock, headphones and interruptions before relying on background playback.
