package ie.roomtone.player;

import android.content.Context;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.json.JSONException;
import org.json.JSONObject;

/** Audio handed over by other apps. Each file gets a key under /music/external/ that is stable for its address. */
final class Opened {
    static final String PREFIX = "external-";
    private static final Map<String, Uri> FILES = new ConcurrentHashMap<>();

    private Opened() {}

    static Uri find(String key) {
        return FILES.get(key);
    }

    /** Registers the file and returns what the page needs to play it. Slow, call in the background. */
    static String add(Context context, Uri source) throws IOException, JSONException {
        String key = UUID.nameUUIDFromBytes(source.toString().getBytes("UTF-8")).toString();
        FILES.put(key, seekable(context, source, key));

        String title = null;
        String artist = null;
        long millis = 0;
        MediaMetadataRetriever tags = new MediaMetadataRetriever();
        try {
            tags.setDataSource(context, FILES.get(key));
            title = tags.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE);
            artist = tags.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST);
            String duration = tags.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            if (duration != null) millis = Long.parseLong(duration);
        } catch (RuntimeException unreadableTags) {
            // The page can still try to play it.
        } finally {
            tags.release();
        }
        if (title == null || title.trim().isEmpty()) title = fileName(context, source);
        return new JSONObject()
                .put("id", PREFIX + key)
                .put("title", title)
                .put("artist", artist == null ? "" : artist)
                .put("seconds", millis / 1000.0)
                .put("url", Content.ORIGIN + "/music/external/" + key)
                .toString();
    }

    /** Seeking needs a real file. Some providers only offer a pipe, so those are copied first. */
    private static Uri seekable(Context context, Uri source, String key) throws IOException {
        try (AssetFileDescriptor file = context.getContentResolver().openAssetFileDescriptor(source, "r")) {
            if (file == null) throw new IOException("Cannot open " + source);
            if (file.getParcelFileDescriptor().getStatSize() >= 0) return source;
        }
        File folder = new File(context.getCacheDir(), "opened");
        if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException("No cache folder");
        File[] old = folder.listFiles();
        if (old != null && FILES.isEmpty()) {
            for (File file : old) file.delete();
        }
        File copy = new File(folder, key);
        try (InputStream in = context.getContentResolver().openInputStream(source);
                FileOutputStream out = new FileOutputStream(copy)) {
            byte[] buffer = new byte[1 << 16];
            for (int count; (count = in.read(buffer)) >= 0; ) out.write(buffer, 0, count);
        }
        return Uri.fromFile(copy);
    }

    private static String fileName(Context context, Uri source) {
        try (Cursor row = context.getContentResolver().query(
                source, new String[] {OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (row != null && row.moveToFirst() && row.getString(0) != null) {
                return row.getString(0).replaceFirst("\\.[A-Za-z0-9]{2,4}$", "");
            }
        } catch (RuntimeException noName) {
            // Fall through to the address.
        }
        String last = source.getLastPathSegment();
        return last == null ? "Opened file" : last;
    }

    /** Artwork stored inside an audio file, reduced to roughly 512 pixels, or null. */
    static Bitmap embeddedArt(Context context, Uri source) {
        MediaMetadataRetriever tags = new MediaMetadataRetriever();
        try {
            tags.setDataSource(context, source);
            byte[] picture = tags.getEmbeddedPicture();
            if (picture == null) return null;
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(picture, 0, picture.length, options);
            options.inJustDecodeBounds = false;
            options.inSampleSize = Math.max(1, Math.min(options.outWidth, options.outHeight) / 512);
            return BitmapFactory.decodeByteArray(picture, 0, picture.length, options);
        } catch (RuntimeException unreadable) {
            return null;
        } finally {
            try {
                tags.release();
            } catch (IOException ignored) {
                // Nothing left to release.
            }
        }
    }
}
