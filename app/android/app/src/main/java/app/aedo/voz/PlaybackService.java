package app.aedo.voz;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.drawable.Icon;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

/**
 * The voice plays inside the page. This service tells Android that it is a player, so that it keeps
 * going with the screen off, and shows the controls on the lock screen and headphones.
 */
public class PlaybackService extends Service {

    interface Listener {
        void on(String action, long at);
    }

    static class State {
        String title;
        String artist;
        boolean playing;
        long duration;
        long position;
        float rate;
    }

    private static final String CHANNEL = "lectura";
    private static final int ID = 1;
    private static final long IDLE = 10 * 60 * 1000;

    static volatile Listener listener;
    private static PlaybackService self;
    private static State state;
    private static Bitmap art;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable rest = this::stopSelf;
    private MediaSession session;
    private PowerManager.WakeLock cpu;
    private WifiManager.WifiLock wifi;
    private boolean noisy;

    private final BroadcastReceiver unplugged = new BroadcastReceiver() {
        @Override
        public void onReceive(Context c, Intent i) {
            send("pause");
        }
    };

    static void setArt(byte[] data) {
        art = data == null ? null : BitmapFactory.decodeByteArray(data, 0, data.length);
    }

    static void update(Context c, State s) {
        new Handler(Looper.getMainLooper()).post(() -> {
            state = s;
            if (self != null) self.show();
            else if (s.playing) {
                try {
                    c.startForegroundService(new Intent(c, PlaybackService.class));
                } catch (IllegalStateException e) {
                    // Started from the background: the voice still plays, only without controls.
                }
            }
        });
    }

    static void refresh() {
        if (self != null && state != null) self.show();
    }

    static void clear(Context c) {
        state = null;
        c.stopService(new Intent(c, PlaybackService.class));
    }

    private static void send(String action) {
        send(action, 0);
    }

    private static void send(String action, long at) {
        Listener l = listener;
        if (l != null) l.on(action, at);
    }

    @Override
    public IBinder onBind(Intent i) {
        return null;
    }

    @Override
    public void onCreate() {
        self = this;
        NotificationChannel ch = new NotificationChannel(CHANNEL, getString(R.string.channel), NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        getSystemService(NotificationManager.class).createNotificationChannel(ch);
        session = new MediaSession(this, "Aedo");
        session.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                send("play");
            }

            @Override
            public void onPause() {
                send("pause");
            }

            @Override
            public void onStop() {
                send("pause");
            }

            @Override
            public void onSkipToNext() {
                send("next");
            }

            @Override
            public void onSkipToPrevious() {
                send("previous");
            }

            @Override
            public void onSeekTo(long at) {
                send("seek", at);
            }

            @Override
            public void onFastForward() {
                send("forward");
            }

            @Override
            public void onRewind() {
                send("back");
            }
        });
        session.setSessionActivity(open());
        session.setActive(true);
        cpu = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "aedo:voz");
        cpu.setReferenceCounted(false);
        int mode = Build.VERSION.SDK_INT >= 29 ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
        wifi = ((WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE)).createWifiLock(mode, "aedo:voz");
        wifi.setReferenceCounted(false);
    }

    @Override
    public int onStartCommand(Intent i, int flags, int id) {
        String action = i == null ? null : i.getAction();
        if (action != null) send(action);
        show();
        return START_NOT_STICKY;
    }

    private void show() {
        State s = state;
        if (s == null) {
            // A service started for the foreground must show itself before stopping.
            s = new State();
            s.title = "Aedo";
        }
        session.setMetadata(
            new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, s.title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, s.artist)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, s.duration)
                .putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, art)
                .build()
        );
        session.setPlaybackState(
            new PlaybackState.Builder()
                .setActions(
                    PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_STOP |
                    PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_FAST_FORWARD | PlaybackState.ACTION_REWIND |
                    PlaybackState.ACTION_SEEK_TO
                )
                .setState(s.playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, s.position, s.rate)
                .build()
        );
        Notification n = new Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(s.title)
            .setContentText(s.artist)
            .setLargeIcon(art)
            .setOngoing(s.playing)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setCategory(Notification.CATEGORY_TRANSPORT)
            .setContentIntent(open())
            .addAction(button("previous", R.drawable.ic_previous, R.string.previous))
            .addAction(s.playing ? button("pause", R.drawable.ic_pause, R.string.pause) : button("play", R.drawable.ic_play, R.string.play))
            .addAction(button("next", R.drawable.ic_next, R.string.next))
            .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(0, 1, 2))
            .build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        else startForeground(ID, n);
        hold(s.playing);
    }

    private void hold(boolean playing) {
        main.removeCallbacks(rest);
        if (playing) {
            // Renewed with every sentence; the limit is only a safeguard.
            cpu.acquire(IDLE);
            wifi.acquire();
            if (!noisy) registerReceiver(unplugged, new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY));
            noisy = true;
        } else {
            release();
            main.postDelayed(rest, IDLE);
        }
    }

    private void release() {
        if (cpu.isHeld()) cpu.release();
        if (wifi.isHeld()) wifi.release();
        if (noisy) unregisterReceiver(unplugged);
        noisy = false;
    }

    private PendingIntent open() {
        return PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
    }

    private Notification.Action button(String action, int icon, int text) {
        Intent i = new Intent(this, PlaybackService.class).setAction(action);
        PendingIntent p = PendingIntent.getService(this, 0, i, PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Action.Builder(Icon.createWithResource(this, icon), getString(text), p).build();
    }

    /** Swiped away from recents: the page is gone and so is the voice. */
    @Override
    public void onTaskRemoved(Intent i) {
        stopSelf();
    }

    @Override
    public void onDestroy() {
        self = null;
        main.removeCallbacks(rest);
        release();
        session.release();
    }
}
