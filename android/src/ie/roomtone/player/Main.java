package ie.roomtone.player;

import android.Manifest;
import android.app.Activity;
import android.app.PendingIntent;
import android.app.RecoverableSecurityException;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentUris;
import android.content.Intent;
import android.content.IntentSender;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Insets;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Log;
import android.view.DisplayCutout;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.MimeTypeMap;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

/** Holds the WebView that is the app, and connects it to the phone. */
public final class Main extends Activity implements Playback.Page {
    static final String VERSION = "2.1";

    private static final int ASK_AUDIO = 1;
    private static final int ASK_NOTIFICATIONS = 2;
    private static final int PICK_FILES = 3;
    private static final int ASK_DELETE = 4;

    private final ExecutorService background = Executors.newSingleThreadExecutor();
    private final List<String[]> waiting = new ArrayList<>();
    private Content content;
    private Saver saver;
    private Playback playback;
    private SharedPreferences memory;
    private FrameLayout root;
    private WebView web;
    private boolean pageReady;
    private boolean started;
    private boolean resumed;
    private boolean asking;
    private boolean inSettings;
    private long lastCrash = -60_000;
    private ValueCallback<Uri[]> picking;
    private Uri deleting;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        content = new Content(getApplicationContext());
        saver = new Saver(getApplicationContext());
        playback = Playback.get(this);
        playback.attach(this);
        memory = getSharedPreferences("shell", MODE_PRIVATE);
        setVolumeControlStream(AudioManager.STREAM_MUSIC);

        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.background));
        drawBehindBars();
        setContentView(root);
        openPage();
        if (state == null) openFiles(getIntent());
    }

    /** The window covers the whole screen; the page gets the part free of bars, cutouts and keyboard. */
    private void drawBehindBars() {
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
        } else {
            root.setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets edge = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(edge.left, edge.top, edge.right, edge.bottom);
                return WindowInsets.CONSUMED;
            }
            DisplayCutout cutout = insets.getDisplayCutout();
            view.setPadding(
                    Math.max(insets.getSystemWindowInsetLeft(), cutout == null ? 0 : cutout.getSafeInsetLeft()),
                    Math.max(insets.getSystemWindowInsetTop(), cutout == null ? 0 : cutout.getSafeInsetTop()),
                    Math.max(insets.getSystemWindowInsetRight(), cutout == null ? 0 : cutout.getSafeInsetRight()),
                    Math.max(insets.getSystemWindowInsetBottom(), cutout == null ? 0 : cutout.getSafeInsetBottom()));
            return insets.consumeSystemWindowInsets().consumeDisplayCutout();
        });
    }

    private void openPage() {
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.background));
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setVerticalScrollBarEnabled(false);
        web.setHorizontalScrollBarEnabled(false);
        // Without this Android may kill the renderer, and the music with it, while the screen is off.
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setGeolocationEnabled(false);
        settings.setSafeBrowsingEnabled(false);
        settings.setSupportZoom(false);

        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        web.addJavascriptInterface(new Bridge(this, saver), "RoomtoneAndroid");
        root.addView(web, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        web.loadUrl(Content.ORIGIN + "/index.html");
    }

    private void closePage() {
        pageReady = false;
        saver.cancelAll();
        if (picking != null) {
            picking.onReceiveValue(null);
            picking = null;
        }
        if (web == null) return;
        root.removeView(web);
        web.destroy();
        web = null;
    }

    private final class Client extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            return content.answer(request);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return !Content.isOurs(request.getUrl());
        }

        @Override
        public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
            if (view != web) return;
            pageReady = false;
            saver.cancelAll();
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (view != web) return;
            pageReady = true;
            for (String[] message : waiting) send(message[0], message[1]);
            waiting.clear();
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            Log.e("Roomtone", "The page process ended, crashed: " + detail.didCrash());
            if (view != web) return true;
            playback.stop();
            closePage();
            long now = SystemClock.elapsedRealtime();
            boolean again = now - lastCrash < 10_000;
            lastCrash = now;
            if (again) finish();
            else if (started) openPage();
            // Otherwise onStart opens it when the user comes back.
            return true;
        }
    }

    private final class Chrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (picking != null) picking.onReceiveValue(null);
            picking = callback;
            String[] types = mimeTypes(params.getAcceptTypes());
            Intent intent = new Intent(Intent.ACTION_GET_CONTENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(types.length == 1 ? types[0] : "*/*")
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            if (types.length > 1) intent.putExtra(Intent.EXTRA_MIME_TYPES, types);
            try {
                startActivityForResult(intent, PICK_FILES);
            } catch (ActivityNotFoundException noPicker) {
                picking = null;
                return false;
            }
            return true;
        }
    }

    /** Turns an accept attribute into MIME types. Empty when anything goes. */
    private static String[] mimeTypes(String[] accepted) {
        Set<String> types = new LinkedHashSet<>();
        for (String entry : accepted) {
            for (String part : entry.split(",")) {
                String type = part.trim().toLowerCase(Locale.ROOT);
                if (type.isEmpty()) continue;
                if (type.startsWith(".")) type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(type.substring(1));
                // Phones disagree about the types of lists and backups, so an unknown one must not hide them.
                if (type == null || type.equals("application/json") || type.contains("mpegurl")) return new String[0];
                types.add(type);
            }
        }
        return types.toArray(new String[0]);
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request == ASK_DELETE) {
            // From Android 11 the system has deleted the file by now. Android 10 only gives permission to do so.
            if (result != RESULT_OK) deleted("cancelled");
            else if (Build.VERSION.SDK_INT >= 30) deleted("done");
            else deleteFile();
            return;
        }
        if (request != PICK_FILES || picking == null) return;
        List<Uri> files = result == RESULT_OK && data != null ? files(data) : new ArrayList<>();
        picking.onReceiveValue(files.isEmpty() ? null : files.toArray(new Uri[0]));
        picking = null;
    }

    private static List<Uri> files(Intent intent) {
        Set<Uri> files = new LinkedHashSet<>();
        ClipData clip = intent.getClipData();
        for (int i = 0; clip != null && i < clip.getItemCount(); i++) files.add(clip.getItemAt(i).getUri());
        files.add(intent.getData());
        files.remove(null);
        // Other schemes could point into our own private files.
        files.removeIf(uri -> !"content".equals(uri.getScheme()));
        return new ArrayList<>(files);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        openFiles(intent);
    }

    /** Files that another app asked us to play. */
    private void openFiles(Intent intent) {
        String action = intent.getAction();
        boolean shared = Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action);
        if (!shared && !Intent.ACTION_VIEW.equals(action)) return;
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        List<Uri> files = files(intent);
        if (shared && files.isEmpty()) files = streams(intent);
        for (Uri file : files) {
            background.execute(() -> {
                try {
                    String song = Opened.add(getApplicationContext(), file);
                    runOnUiThread(() -> send("open", song));
                } catch (IOException | JSONException | RuntimeException failure) {
                    Log.w("Roomtone", "Could not open a file from another app", failure);
                }
            });
        }
    }

    private static List<Uri> streams(Intent intent) {
        List<Uri> found = new ArrayList<>();
        if (Intent.ACTION_SEND.equals(intent.getAction())) {
            Uri single = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (single != null) found.add(single);
        } else {
            List<Uri> several = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (several != null) found.addAll(several);
        }
        found.removeIf(uri -> uri == null || !"content".equals(uri.getScheme()));
        return found;
    }

    /** Calls window.roomtoneHost(type, value), once the page is there. */
    @Override
    public void send(String type, String value) {
        if (isDestroyed()) return;
        if (web == null || !pageReady) {
            waiting.add(new String[] {type, value});
            return;
        }
        web.evaluateJavascript("window.roomtoneHost&&roomtoneHost("
                + JSONObject.quote(type) + "," + JSONObject.quote(value) + ")", null);
    }

    void nowPlaying(String json) {
        if (isDestroyed() || web == null) return;
        if (json == null || json.equals("null")) {
            playback.stop();
            return;
        }
        try {
            playback.update(new JSONObject(json));
        } catch (JSONException malformed) {
            Log.w("Roomtone", "Bad nowPlaying", malformed);
            return;
        }
        if (playback.isPlaying()) askNotifications();
    }

    void share(String uri, String mime) {
        // Only files in the shared collections, never anything else the page might name.
        if (uri == null || !uri.startsWith("content://media/")) return;
        Uri file = Uri.parse(uri);
        Intent intent = new Intent(Intent.ACTION_SEND)
                .setType(mime == null || mime.isEmpty() ? "application/octet-stream" : mime)
                .putExtra(Intent.EXTRA_STREAM, file)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        intent.setClipData(ClipData.newRawUri(null, file));
        startActivity(Intent.createChooser(intent, null));
    }

    /** Deletes a song from the phone, after Android has asked the user. The page hears "deleted" either way. */
    void deleteSong(String id) {
        if (deleting != null) return; // its answer is still to come
        try {
            deleting = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, Long.parseLong(id));
            if (Build.VERSION.SDK_INT >= 30) {
                PendingIntent question =
                        MediaStore.createDeleteRequest(getContentResolver(), Collections.singletonList(deleting));
                askDelete(question.getIntentSender());
            } else if (Build.VERSION.SDK_INT == 28 && !mayWrite()) {
                requestPermissions(new String[] {Manifest.permission.WRITE_EXTERNAL_STORAGE}, ASK_DELETE);
            } else {
                deleteFile();
            }
        } catch (RuntimeException failure) {
            Log.w("Roomtone", "Could not delete a song", failure);
            deleted("failed");
        }
    }

    private void askDelete(IntentSender question) {
        try {
            startIntentSenderForResult(question, ASK_DELETE, null, 0, 0, 0);
        } catch (IntentSender.SendIntentException failure) {
            Log.w("Roomtone", "Could not ask to delete a song", failure);
            deleted("failed");
        }
    }

    /** Android 9 and 10. */
    private void deleteFile() {
        Uri song = deleting;
        if (song == null) return;
        background.execute(() -> {
            String outcome = "failed";
            try {
                if (Build.VERSION.SDK_INT == 28 && !deletePath(song)) throw new IOException("The file is still there");
                if (getContentResolver().delete(song, null, null) > 0) outcome = "done";
            } catch (SecurityException refused) {
                if (Build.VERSION.SDK_INT == 29 && refused instanceof RecoverableSecurityException) {
                    IntentSender question = ((RecoverableSecurityException) refused)
                            .getUserAction().getActionIntent().getIntentSender();
                    runOnUiThread(() -> askDelete(question));
                    return;
                }
                Log.w("Roomtone", "Not allowed to delete a song", refused);
            } catch (IOException | RuntimeException failure) {
                Log.w("Roomtone", "Could not delete a song", failure);
            }
            String answer = outcome;
            runOnUiThread(() -> deleted(answer));
        });
    }

    /** On Android 9 MediaStore forgets an audio file without deleting it. */
    private boolean deletePath(Uri song) {
        try (Cursor cursor = getContentResolver().query(song,
                new String[] {MediaStore.MediaColumns.DATA}, null, null, null)) {
            if (cursor == null || !cursor.moveToFirst() || cursor.getString(0) == null) return false;
            File file = new File(cursor.getString(0));
            return file.delete() || !file.exists();
        }
    }

    private boolean mayWrite() {
        return checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
    }

    private void deleted(String outcome) {
        deleting = null;
        send("deleted", outcome);
    }

    private static String audioPermission() {
        return Build.VERSION.SDK_INT >= 33
                ? Manifest.permission.READ_MEDIA_AUDIO : Manifest.permission.READ_EXTERNAL_STORAGE;
    }

    boolean hasAudio() {
        return checkSelfPermission(audioPermission()) == PackageManager.PERMISSION_GRANTED;
    }

    void requestAudio() {
        if (hasAudio()) {
            reportPermission();
            return;
        }
        if (asking) return;
        if (memory.getBoolean("askedAudio", false) && !shouldShowRequestPermissionRationale(audioPermission())) {
            // Android no longer shows the question, so go to the switch itself.
            inSettings = true;
            startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.fromParts("package", getPackageName(), null)));
            return;
        }
        asking = true;
        requestPermissions(Build.VERSION.SDK_INT == 28
                ? new String[] {audioPermission(), Manifest.permission.WRITE_EXTERNAL_STORAGE}
                : new String[] {audioPermission()}, ASK_AUDIO);
    }

    /** Asked once. Playback works the same if refused. */
    private void askNotifications() {
        if (Build.VERSION.SDK_INT < 33 || asking || !resumed || memory.getBoolean("askedNotifications", false)) return;
        memory.edit().putBoolean("askedNotifications", true).apply();
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return;
        asking = true;
        requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, ASK_NOTIFICATIONS);
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        if (request == ASK_DELETE) {
            if (mayWrite()) deleteFile();
            else deleted("refused");
            return;
        }
        asking = false;
        if (request != ASK_AUDIO) return;
        // Empty results mean the question was interrupted, not answered.
        if (results.length > 0) memory.edit().putBoolean("askedAudio", true).apply();
        reportPermission();
    }

    private void reportPermission() {
        send("permission", hasAudio() ? "granted" : "denied");
    }

    @Override
    protected void onStart() {
        super.onStart();
        started = true;
        if (web == null) openPage();
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        if (inSettings) {
            inSettings = false;
            reportPermission();
        }
    }

    @Override
    protected void onPause() {
        resumed = false;
        super.onPause();
    }

    @Override
    protected void onStop() {
        // The WebView is deliberately not paused: that would stop the music.
        started = false;
        super.onStop();
    }

    @Override
    public void onBackPressed() {
        if (web == null || !pageReady) {
            moveTaskToBack(true);
            return;
        }
        web.evaluateJavascript("!!(window.roomtoneBack&&roomtoneBack())", handled -> {
            if (!"true".equals(handled)) moveTaskToBack(true);
        });
    }

    @Override
    protected void onDestroy() {
        playback.detach(this);
        closePage();
        background.shutdown();
        super.onDestroy();
    }
}
