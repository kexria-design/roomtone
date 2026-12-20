package ie.roomtone.player;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

/** Exists only to keep the process in the foreground while music plays. Playback decides when. Main thread only. */
public final class PlaybackService extends Service {
    private static PlaybackService live;
    private static boolean starting;

    static void hold(Context context) {
        if (live != null || starting) return;
        try {
            context.startForegroundService(new Intent(context, PlaybackService.class));
            starting = true;
        } catch (IllegalStateException refused) {
            // Android 12+ refuses some starts from the background. Playback goes on while the process lives.
            Log.w("Roomtone", "No foreground service", refused);
        }
    }

    static void release(boolean keepNotification) {
        // A start in flight must still reach startForeground; onStartCommand lets go afterwards.
        if (live == null) return;
        live.stopForeground(keepNotification ? STOP_FOREGROUND_DETACH : STOP_FOREGROUND_REMOVE);
        live.stopSelf();
        live = null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        starting = false;
        Playback playback = Playback.get(this);
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(Playback.NOTIFICATION, playback.notification(),
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(Playback.NOTIFICATION, playback.notification());
            }
            live = this;
        } catch (RuntimeException refused) {
            Log.w("Roomtone", "No foreground service", refused);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!playback.isHeld()) release(playback.isActive());
        return START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        Playback.get(this).command("stop");
    }

    @Override
    public void onDestroy() {
        if (live == this) live = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
