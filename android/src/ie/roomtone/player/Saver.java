package ie.roomtone.player;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Log;
import android.webkit.MimeTypeMap;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/** Writes files in pieces: audio to Music/Roomtone, everything else to Download/Roomtone. */
final class Saver {
    private static final String FOLDER = "Roomtone";

    private static final class Job {
        OutputStream out;
        Uri uri;
        File file; // Android 9 only
        ContentValues values;
        boolean audio;
    }

    private final Context context;
    private final Map<String, Job> jobs = new HashMap<>();
    private int nextId = 1;

    Saver(Context context) {
        this.context = context;
    }

    /** Returns an id for the other calls, or "" if the file cannot be created. */
    synchronized String begin(String name, String mime) {
        Job job = new Job();
        try {
            String safe = safeName(name);
            String type = mimeType(safe, mime);
            job.audio = type.startsWith("audio/") && !type.contains("mpegurl");
            job.values = new ContentValues();
            job.values.put(MediaStore.MediaColumns.DISPLAY_NAME, safe);
            job.values.put(MediaStore.MediaColumns.MIME_TYPE, type);
            if (Build.VERSION.SDK_INT >= 29) create(job);
            else createFile(job, safe);
            String id = String.valueOf(nextId++);
            jobs.put(id, job);
            return id;
        } catch (IOException | RuntimeException failure) {
            Log.w("Roomtone", "Could not start saving", failure);
            discard(job);
            return "";
        }
    }

    private void create(Job job) throws IOException {
        Uri collection = job.audio
                ? MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                : MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        job.values.put(MediaStore.MediaColumns.RELATIVE_PATH, directory(job.audio) + "/" + FOLDER);
        job.values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        job.uri = resolver().insert(collection, job.values);
        if (job.uri == null) throw new IOException("MediaStore refused the file");
        job.out = resolver().openOutputStream(job.uri, "w");
        if (job.out == null) throw new FileNotFoundException(job.uri.toString());
    }

    private void createFile(Job job, String name) throws IOException {
        if (context.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                != PackageManager.PERMISSION_GRANTED) {
            throw new IOException("No storage permission");
        }
        File folder = new File(Environment.getExternalStoragePublicDirectory(directory(job.audio)), FOLDER);
        if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException("Cannot create " + folder);
        int dot = name.lastIndexOf('.');
        String stem = dot > 0 ? name.substring(0, dot) : name;
        String extension = dot > 0 ? name.substring(dot) : "";
        File file = new File(folder, name);
        for (int i = 1; !file.createNewFile(); i++) file = new File(folder, stem + " (" + i + ")" + extension);
        job.file = file;
        job.out = new FileOutputStream(file);
        job.values.put(MediaStore.MediaColumns.DISPLAY_NAME, file.getName());
        job.values.put(MediaStore.MediaColumns.DATA, file.getPath());
    }

    synchronized boolean chunk(String id, byte[] data) {
        Job job = jobs.get(id);
        if (job == null) return false;
        try {
            job.out.write(data);
            return true;
        } catch (IOException failure) {
            Log.w("Roomtone", "Could not save", failure);
            cancel(id);
            return false;
        }
    }

    /** Returns the address of the finished file, or "". */
    synchronized String end(String id) {
        Job job = jobs.remove(id);
        if (job == null) return "";
        try {
            job.out.close();
            if (job.file == null) {
                ContentValues done = new ContentValues();
                done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                resolver().update(job.uri, done, null, null);
            } else {
                job.uri = resolver().insert(job.audio ? MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
                        : MediaStore.Files.getContentUri("external"), job.values);
                if (job.uri == null) throw new IOException("MediaStore refused the file");
                MediaScannerConnection.scanFile(context, new String[] {job.file.getPath()}, null, null);
            }
            return job.uri.toString();
        } catch (IOException | RuntimeException failure) {
            Log.w("Roomtone", "Could not finish saving", failure);
            discard(job);
            return "";
        }
    }

    synchronized void cancel(String id) {
        Job job = jobs.remove(id);
        if (job != null) discard(job);
    }

    synchronized void cancelAll() {
        for (Job job : jobs.values()) discard(job);
        jobs.clear();
    }

    private void discard(Job job) {
        try {
            if (job.out != null) job.out.close();
        } catch (IOException ignored) {
            // The file is deleted next.
        }
        if (job.file != null) job.file.delete();
        if (job.uri != null) {
            try {
                resolver().delete(job.uri, null, null);
            } catch (RuntimeException ignored) {
                // Pending files expire on their own.
            }
        }
    }

    /** Where a saved file is, in words. MediaStore may have changed the name to keep it unique. */
    String place(String uri) {
        try (Cursor row = resolver().query(Uri.parse(uri),
                new String[] {MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.MIME_TYPE},
                null, null, null)) {
            if (row == null || !row.moveToFirst()) return "";
            String type = row.getString(1);
            boolean audio = type != null && type.startsWith("audio/") && !type.contains("mpegurl");
            return directory(audio) + "/" + FOLDER + "/" + row.getString(0);
        } catch (RuntimeException failure) {
            return "";
        }
    }

    private ContentResolver resolver() {
        return context.getContentResolver();
    }

    private static String directory(boolean audio) {
        return audio ? Environment.DIRECTORY_MUSIC : Environment.DIRECTORY_DOWNLOADS;
    }

    /** MediaStore appends an extension when name and type disagree, so the name decides where it can. */
    private static String mimeType(String name, String offered) {
        String extension = name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        String type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension);
        if (type != null) return type;
        boolean audio = offered != null && offered.startsWith("audio/") && !offered.contains("mpegurl");
        return audio ? offered : "application/octet-stream";
    }

    static String safeName(String name) {
        String safe = name == null ? "" : name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", " ")
                .replaceAll("\\s+", " ").trim().replaceAll("^\\.+", "").trim();
        if (safe.isEmpty()) return "Roomtone";
        int dot = safe.lastIndexOf('.');
        String extension = dot > 0 && safe.length() - dot <= 6 ? safe.substring(dot) : "";
        String stem = safe.substring(0, safe.length() - extension.length());
        // File systems allow 255 bytes and some letters take four.
        int end = Math.min(stem.length(), stem.offsetByCodePoints(0, Math.min(56, stem.codePointCount(0, stem.length()))));
        return stem.substring(0, end).trim() + extension;
    }
}
