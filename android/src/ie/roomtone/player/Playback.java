package ie.roomtone.player;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.ContentUris;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Bitmap;
import android.graphics.drawable.Icon;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.util.Size;
import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/**
 * Mirrors what the page is playing to the rest of the phone: media session, notification, audio focus, wake lock.
 * The page owns the sound. This class only sends it commands. Main thread only.
 *
 * WebView asks for audio focus by itself while a media element plays ("stream" mode) and would pause the element if
 * we took focus from it, so focus is ours only in "deck" mode, where Web Audio plays alone.
 */
final class Playback {
    interface Page {
        void send(String type, String value);
    }

    static final int NOTIFICATION = 1;

    private static final String CHANNEL = "playback";
    /** Time between a pause and giving up the foreground, so gaps between songs do not cost us the service. */
    private static final long LINGER = 5000;
    /** Time for the crossfade from element to deck to finish before focus moves. */
    private static final long HANDOVER = 1000;
    /** Time for the page to report that it paused. If it is still playing after this, focus is taken again. */
    private static final long AFTER_LOSS = 1500;

    private static Playback instance;

    static Playback get(Context context) {
        if (instance == null) instance = new Playback(context.getApplicationContext());
        return instance;
    }

    private final Context context;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService background = Executors.newSingleThreadExecutor();
    private final AudioManager audio;
    private final NotificationManager notifications;
    private final PowerManager.WakeLock wakeLock;
    private final AudioFocusRequest focusRequest;
    private final Runnable takeFocus = this::takeFocus;
    private final Runnable letGo = this::letGo;

    private Page page;
    private MediaSession session;
    private boolean held;

    private String id = "";
    private String title = "";
    private String artist = "";
    private String album = "";
    private long duration;
    private boolean playing;
    private boolean deck;
    private Bitmap art;
    private String artId = "";

    private boolean focused;
    private boolean focusPending;
    private boolean resumeOnGain;
    private boolean listeningForUnplug;

    private final BroadcastReceiver unplugged = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (playing) command("pause");
        }
    };

    private Playback(Context context) {
        this.context = context;
        audio = context.getSystemService(AudioManager.class);
        notifications = context.getSystemService(NotificationManager.class);
        wakeLock = context.getSystemService(PowerManager.class)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Roomtone:playback");
        wakeLock.setReferenceCounted(false);
        focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                        .build())
                // Android lowers our volume itself for short interruptions.
                .setWillPauseWhenDucked(false)
                .setOnAudioFocusChangeListener(this::onFocusChange, handler)
                .build();
        NotificationChannel channel =
                new NotificationChannel(CHANNEL, "Playback", NotificationManager.IMPORTANCE_LOW);
        channel.setShowBadge(false);
        notifications.createNotificationChannel(channel);
    }

    void attach(Page page) {
        if (this.page != null) stop();
        this.page = page;
    }

    void detach(Page page) {
        if (this.page != page) return;
        stop();
        this.page = null;
    }

    boolean isHeld() {
        return held;
    }

    boolean isActive() {
        return session != null;
    }

    boolean isPlaying() {
        return playing;
    }

    /** The page's latest state. */
    void update(JSONObject info) {
        boolean wasPlaying = playing;
        boolean wasDeck = deck;
        String oldLabel = label();

        id = info.optString("id");
        title = info.optString("title");
        artist = info.optString("artist");
        album = info.optString("album");
        duration = millis(info.optDouble("duration", 0));
        playing = info.optBoolean("playing");
        deck = !"stream".equals(info.optString("mode"));
        double speed = info.optDouble("speed", 1);

        boolean fresh = session == null;
        if (fresh && !playing) return;
        if (fresh) openSession();
        session.setPlaybackState(new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
                        | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                        | PlaybackState.ACTION_SEEK_TO | PlaybackState.ACTION_STOP)
                .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                        millis(info.optDouble("position", 0)), playing ? (float) speed : 0)
                .build());

        boolean relabelled = fresh || !oldLabel.equals(label());
        if (!id.equals(artId)) {
            artId = id;
            art = null;
            relabelled = true;
            loadArt(id);
        }
        if (relabelled) updateMetadata();

        if (playing) {
            if (!wasPlaying) resumeOnGain = false;
            keepAwake();
            if (deck && !focused && !focusPending) scheduleFocus(wasPlaying && !wasDeck ? HANDOVER : 0);
        } else if (held && wasPlaying) {
            handler.removeCallbacks(letGo);
            handler.postDelayed(letGo, LINGER);
        }
        if (relabelled || playing != wasPlaying) notifications.notify(NOTIFICATION, notification());
    }

    private String label() {
        return title + "\n" + artist + "\n" + album + "\n" + duration;
    }

    private static long millis(double seconds) {
        return Double.isNaN(seconds) || Double.isInfinite(seconds) ? 0 : Math.max(0, Math.round(seconds * 1000));
    }

    void command(String command) {
        if (page == null || session == null) {
            notifications.cancel(NOTIFICATION);
            return;
        }
        resumeOnGain = false;
        page.send("command", command);
        if (command.equals("stop")) stop();
    }

    /** Ends the session and removes the notification. */
    void stop() {
        handler.removeCallbacks(letGo);
        handler.removeCallbacks(takeFocus);
        focusPending = false;
        playing = false;
        resumeOnGain = false;
        dropFocus();
        sleep();
        if (session != null) {
            session.setActive(false);
            session.release();
            session = null;
        }
        artId = "";
        art = null;
        held = false;
        PlaybackService.release(false);
        notifications.cancel(NOTIFICATION);
    }

    private void keepAwake() {
        handler.removeCallbacks(letGo);
        if (!wakeLock.isHeld()) wakeLock.acquire();
        if (!listeningForUnplug) {
            IntentFilter filter = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
            if (Build.VERSION.SDK_INT >= 33) {
                context.registerReceiver(unplugged, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                context.registerReceiver(unplugged, filter);
            }
            listeningForUnplug = true;
        }
        held = true;
        PlaybackService.hold(context);
    }

    private void sleep() {
        if (wakeLock.isHeld()) wakeLock.release();
        if (listeningForUnplug) {
            context.unregisterReceiver(unplugged);
            listeningForUnplug = false;
        }
    }

    /** Leaves the foreground after a pause, unless a call or other interruption is about to hand playback back. */
    private void letGo() {
        sleep();
        if (resumeOnGain || audio.getMode() != AudioManager.MODE_NORMAL) {
            handler.postDelayed(letGo, LINGER);
            return;
        }
        dropFocus();
        held = false;
        PlaybackService.release(true);
        notifications.notify(NOTIFICATION, notification());
    }

    private void scheduleFocus(long delay) {
        handler.removeCallbacks(takeFocus);
        handler.postDelayed(takeFocus, delay);
        focusPending = true;
    }

    private void takeFocus() {
        focusPending = false;
        if (!playing || !deck || focused) return;
        focused = audio.requestAudioFocus(focusRequest) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
        if (!focused) command("pause");
    }

    private void dropFocus() {
        audio.abandonAudioFocusRequest(focusRequest);
        focused = false;
    }

    private void onFocusChange(int change) {
        switch (change) {
            case AudioManager.AUDIOFOCUS_GAIN:
                focused = true;
                if (resumeOnGain) command("play");
                break;
            case AudioManager.AUDIOFOCUS_LOSS_TRANSIENT:
                focused = false;
                if (playing && deck) {
                    command("pause");
                    resumeOnGain = true;
                    scheduleFocus(AFTER_LOSS);
                }
                break;
            case AudioManager.AUDIOFOCUS_LOSS:
                focused = false;
                resumeOnGain = false;
                // Either another app, or our own WebView starting the next song on a media element. The page knows.
                if (playing && page != null) page.send("focus", "lost");
                scheduleFocus(AFTER_LOSS);
                break;
            default:
                break;
        }
    }

    private void openSession() {
        session = new MediaSession(context, "Roomtone");
        session.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                command("play");
            }

            @Override
            public void onPause() {
                command("pause");
            }

            @Override
            public void onSkipToNext() {
                command("next");
            }

            @Override
            public void onSkipToPrevious() {
                command("previous");
            }

            @Override
            public void onSeekTo(long position) {
                command("seek:" + position / 1000.0);
            }

            @Override
            public void onStop() {
                command("stop");
            }
        }, handler);
        session.setSessionActivity(openApp());
        session.setActive(true);
    }

    private void updateMetadata() {
        MediaMetadata.Builder data = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
                .putString(MediaMetadata.METADATA_KEY_ALBUM, album)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, duration);
        if (art != null) data.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, art);
        session.setMetadata(data.build());
    }

    private void loadArt(String wanted) {
        if (wanted.isEmpty()) return;
        background.execute(() -> {
            Bitmap found = findArt(wanted);
            if (found == null) return;
            handler.post(() -> {
                if (session == null || !wanted.equals(artId)) return;
                art = found;
                updateMetadata();
                notifications.notify(NOTIFICATION, notification());
            });
        });
    }

    private Bitmap findArt(String song) {
        try {
            if (song.startsWith(Opened.PREFIX)) {
                Uri opened = Opened.find(song.substring(Opened.PREFIX.length()));
                return opened == null ? null : Opened.embeddedArt(context, opened);
            }
            Uri uri = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, Long.parseLong(song));
            if (Build.VERSION.SDK_INT < 29) return Opened.embeddedArt(context, uri);
            return context.getContentResolver().loadThumbnail(uri, new Size(512, 512), null);
        } catch (IOException | RuntimeException none) {
            return null;
        }
    }

    Notification notification() {
        Notification.MediaStyle style = new Notification.MediaStyle().setShowActionsInCompactView(0, 1, 2);
        if (session != null) style.setMediaSession(session.getSessionToken());
        Notification.Builder builder = new Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setColor(context.getColor(R.color.background))
                .setContentTitle(title)
                .setContentText(artist)
                .setLargeIcon(art)
                .setContentIntent(openApp())
                .setDeleteIntent(button("stop"))
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setCategory(Notification.CATEGORY_TRANSPORT)
                .setShowWhen(false)
                .setOnlyAlertOnce(true)
                .setOngoing(playing)
                .addAction(action(R.drawable.ic_previous, "Previous", "previous"))
                .addAction(playing ? action(R.drawable.ic_pause, "Pause", "pause")
                        : action(R.drawable.ic_play, "Play", "play"))
                .addAction(action(R.drawable.ic_next, "Next", "next"))
                .setStyle(style);
        if (Build.VERSION.SDK_INT >= 31) {
            builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        }
        return builder.build();
    }

    private Notification.Action action(int icon, String label, String command) {
        return new Notification.Action.Builder(
                Icon.createWithResource(context, icon), label, button(command)).build();
    }

    private PendingIntent button(String command) {
        Intent intent = new Intent(command, null, context, ButtonReceiver.class);
        return PendingIntent.getBroadcast(context, 0, intent,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private PendingIntent openApp() {
        Intent intent = new Intent(context, Main.class)
                .setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE);
    }
}
