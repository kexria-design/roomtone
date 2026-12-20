package ie.roomtone.player;

import android.util.Base64;
import android.webkit.JavascriptInterface;

/**
 * `RoomtoneAndroid` in the page. Called on a WebView thread, never the main one.
 * Only our own page can reach it: Main refuses every other address, so nothing else is ever loaded.
 */
final class Bridge {
    private final Main main;
    private final Saver saver;

    Bridge(Main main, Saver saver) {
        this.main = main;
        this.saver = saver;
    }

    @JavascriptInterface
    public String version() {
        return Main.VERSION;
    }

    @JavascriptInterface
    public boolean hasAudio() {
        return main.hasAudio();
    }

    @JavascriptInterface
    public void requestAudio() {
        main.runOnUiThread(main::requestAudio);
    }

    @JavascriptInterface
    public String saveBegin(String name, String mime) {
        return saver.begin(name, mime);
    }

    @JavascriptInterface
    public boolean saveChunk(String id, String base64) {
        try {
            return saver.chunk(id, Base64.decode(base64, Base64.DEFAULT));
        } catch (IllegalArgumentException malformed) {
            saver.cancel(id);
            return false;
        }
    }

    @JavascriptInterface
    public String saveEnd(String id) {
        return saver.end(id);
    }

    @JavascriptInterface
    public void saveCancel(String id) {
        saver.cancel(id);
    }

    @JavascriptInterface
    public String savedPlace(String uri) {
        return saver.place(uri);
    }

    @JavascriptInterface
    public void share(String uri, String mime) {
        main.runOnUiThread(() -> main.share(uri, mime));
    }

    @JavascriptInterface
    public void deleteSong(String id) {
        main.runOnUiThread(() -> main.deleteSong(id));
    }

    @JavascriptInterface
    public void nowPlaying(String json) {
        main.runOnUiThread(() -> main.nowPlaying(json));
    }
}
