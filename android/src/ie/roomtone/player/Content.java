package ie.roomtone.player;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Context;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.net.Uri;
import android.provider.MediaStore;
import android.util.Log;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import org.json.JSONArray;

/** Answers every request the page makes: its own files, the library and the music. Runs on WebView's threads. */
final class Content {
    static final String HOST = "roomtone.invalid";
    static final String ORIGIN = "https://" + HOST;

    private static final Map<String, String> TYPES = new HashMap<>();

    static {
        TYPES.put("html", "text/html");
        TYPES.put("css", "text/css");
        TYPES.put("js", "text/javascript");
        TYPES.put("json", "application/json");
        TYPES.put("svg", "image/svg+xml");
        TYPES.put("png", "image/png");
        TYPES.put("jpg", "image/jpeg");
        TYPES.put("webp", "image/webp");
        TYPES.put("ico", "image/x-icon");
        TYPES.put("woff2", "font/woff2");
        TYPES.put("mp3", "audio/mpeg");
        TYPES.put("wasm", "application/wasm");
        TYPES.put("webmanifest", "application/manifest+json");
    }

    private final Context context;

    Content(Context context) {
        this.context = context;
    }

    static boolean isOurs(Uri uri) {
        return "https".equals(uri.getScheme()) && HOST.equals(uri.getAuthority());
    }

    WebResourceResponse answer(WebResourceRequest request) {
        Uri uri = request.getUrl();
        if (!isOurs(uri)) return error(403, "Forbidden");
        String path = uri.getPath() == null ? "/" : uri.getPath();
        try {
            if (path.equals("/library")) return library();
            if (path.startsWith("/music/")) return music(path.substring(7), request.getRequestHeaders());
            return asset(path.equals("/") ? "index.html" : path.substring(1));
        } catch (FileNotFoundException | NumberFormatException missing) {
            return error(404, "Not Found");
        } catch (IOException | RuntimeException failure) {
            Log.w("Roomtone", "Could not serve " + path, failure);
            return error(500, "Internal Error");
        }
    }

    private WebResourceResponse asset(String path) throws IOException {
        InputStream stream = context.getAssets().open(path);
        String extension = path.substring(path.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        String type = TYPES.containsKey(extension) ? TYPES.get(extension) : "application/octet-stream";
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-cache");
        if (extension.equals("html")) headers.put("Content-Security-Policy", "frame-src 'none'; object-src 'none'");
        boolean text = type.startsWith("text/") || type.equals("application/json");
        return new WebResourceResponse(type, text ? "UTF-8" : null, 200, "OK", headers, stream);
    }

    private WebResourceResponse library() {
        JSONArray rows = new JSONArray();
        String[] columns = {
            MediaStore.Audio.Media._ID, MediaStore.Audio.Media.TITLE, MediaStore.Audio.Media.ARTIST,
            MediaStore.Audio.Media.DURATION, MediaStore.Audio.Media.DATE_ADDED, MediaStore.Audio.Media.ALBUM,
        };
        try (Cursor cursor = context.getContentResolver().query(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                columns, MediaStore.Audio.Media.IS_MUSIC + " != 0", null, null)) {
            while (cursor != null && cursor.moveToNext()) {
                rows.put(new JSONArray()
                        .put(cursor.getString(0))
                        .put(known(cursor.getString(1)))
                        .put(known(cursor.getString(2)))
                        .put(cursor.getLong(3))
                        .put(cursor.getLong(4))
                        .put(known(cursor.getString(5))));
            }
        } catch (SecurityException notAllowed) {
            rows = new JSONArray();
        }
        InputStream body = new ByteArrayInputStream(rows.toString().getBytes(StandardCharsets.UTF_8));
        return new WebResourceResponse("application/json", "UTF-8", 200, "OK", noStore(), body);
    }

    private static String known(String value) {
        return value == null || value.equals(MediaStore.UNKNOWN_STRING) ? "" : value;
    }

    static Uri musicUri(String id) throws FileNotFoundException {
        if (!id.startsWith("external/")) {
            return ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, Long.parseLong(id));
        }
        Uri opened = Opened.find(id.substring(9));
        if (opened == null) throw new FileNotFoundException(id);
        return opened;
    }

    private WebResourceResponse music(String id, Map<String, String> asked) throws IOException {
        Uri uri = musicUri(id);
        ContentResolver resolver = context.getContentResolver();
        AssetFileDescriptor file;
        try {
            file = resolver.openAssetFileDescriptor(uri, "r");
        } catch (SecurityException notAllowed) {
            return error(403, "Forbidden");
        }
        if (file == null) throw new FileNotFoundException(id);
        try {
            long length = file.getLength();
            if (length < 0) throw new IOException("Unknown size");
            Range range = Range.parse(header(asked, "Range"), length);
            Map<String, String> headers = noStore();
            headers.put("Accept-Ranges", "bytes");
            if (range.contentRange() != null) headers.put("Content-Range", range.contentRange());
            String type = resolver.getType(uri);
            // Content-Length is left to WebView, which works it out from the stream.
            InputStream body = new RangeStream(new java.io.FileInputStream(file.getFileDescriptor()).getChannel(),
                    file.getStartOffset(), length, range, file);
            return new WebResourceResponse(type == null ? "audio/mpeg" : type, null, range.status, range.reason(),
                    headers, body);
        } catch (IOException | RuntimeException failure) {
            file.close();
            throw failure;
        }
    }

    private static String header(Map<String, String> headers, String name) {
        for (Map.Entry<String, String> entry : headers.entrySet()) {
            if (name.equalsIgnoreCase(entry.getKey())) return entry.getValue();
        }
        return null;
    }

    private static Map<String, String> noStore() {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        return headers;
    }

    private static WebResourceResponse error(int status, String reason) {
        return new WebResourceResponse("text/plain", "UTF-8", status, reason, noStore(),
                new ByteArrayInputStream(new byte[0]));
    }
}
