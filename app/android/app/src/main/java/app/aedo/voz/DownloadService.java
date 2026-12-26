package app.aedo.voz;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

/** The page collects the audio of a book from the server. This keeps it awake meanwhile, and shows how it goes. */
public class DownloadService extends Service {

    private static final String CHANNEL = "descargas";
    private static final int ID = 2;
    private static final int READY = 3;
    /** Without news from the page for this long, there is nothing to stay awake for. */
    private static final long SILENCE = 5 * 60 * 1000;

    private static final Handler main = new Handler(Looper.getMainLooper());
    private static DownloadService self;
    private static boolean wanted;
    private static String title = "Aedo";
    private static int percent;

    private final Runnable rest = this::stopSelf;
    private PowerManager.WakeLock cpu;
    private WifiManager.WifiLock wifi;

    static void update(Context c, String t, int p) {
        main.post(() -> {
            title = t;
            percent = p;
            wanted = true;
            if (self != null) self.show();
            else {
                try {
                    c.startForegroundService(new Intent(c, DownloadService.class));
                } catch (IllegalStateException e) {
                    // Started from the background: it goes on until Android puts the app to sleep.
                }
            }
        });
    }

    static void stop(Context c) {
        main.post(() -> {
            wanted = false;
            // One that is still starting has to show itself first, and stops then.
            if (self != null && self.shown) c.stopService(new Intent(c, DownloadService.class));
        });
    }

    /** With the app out of sight, that a book is ready is worth a notice. */
    static void ready(Context c, String title, String text) {
        channel(c);
        Notification n = new Notification.Builder(c, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(title)
            .setContentText(text)
            .setAutoCancel(true)
            .setContentIntent(open(c))
            .build();
        c.getSystemService(NotificationManager.class).notify(READY, n);
    }

    private static void channel(Context c) {
        NotificationChannel ch = new NotificationChannel(CHANNEL, c.getString(R.string.downloads), NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        c.getSystemService(NotificationManager.class).createNotificationChannel(ch);
    }

    private static PendingIntent open(Context c) {
        return PendingIntent.getActivity(c, 0, new Intent(c, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
    }

    private boolean shown;

    @Override
    public IBinder onBind(Intent i) {
        return null;
    }

    @Override
    public void onCreate() {
        self = this;
        channel(this);
        cpu = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "aedo:descarga");
        cpu.setReferenceCounted(false);
        wifi = ((WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE)).createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "aedo:descarga");
        wifi.setReferenceCounted(false);
    }

    @Override
    public int onStartCommand(Intent i, int flags, int id) {
        show();
        if (!wanted) stopSelf();
        return START_NOT_STICKY;
    }

    private void show() {
        Notification n = new Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(title)
            .setContentText(percent + " %")
            .setProgress(100, percent, false)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_PROGRESS)
            .setContentIntent(open(this))
            .build();
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            else startForeground(ID, n);
        } catch (IllegalStateException e) {
            // Android gives six hours a day of this. The server keeps the rest until the app is opened.
            stopSelf();
            return;
        }
        shown = true;
        cpu.acquire(SILENCE);
        wifi.acquire();
        main.removeCallbacks(rest);
        main.postDelayed(rest, SILENCE);
    }

    @Override
    public void onTimeout(int id, int type) {
        stopSelf();
    }

    /** Swiped away from recents: the page is gone. The server goes on alone. */
    @Override
    public void onTaskRemoved(Intent i) {
        stopSelf();
    }

    @Override
    public void onDestroy() {
        self = null;
        main.removeCallbacks(rest);
        if (cpu.isHeld()) cpu.release();
        if (wifi.isHeld()) wifi.release();
    }
}
