package app.aedo.voz;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.os.Build;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import org.json.JSONException;
import org.json.JSONObject;

/** The app does not come from a store: once a day it looks by itself for a newer version, and it installs it when asked. */
public class Updates extends JobService {

    interface Listener {
        /** From 0 to 100 while it arrives. An error is null while all goes well, and empty if the person said no. */
        void on(int percent, String error);
    }

    static final String OPEN = "app.aedo.voz.UPDATE";
    static String site = "https://aedo.fyi";
    static volatile Listener listener;

    private static final String CHANNEL = "versiones";
    private static final int JOB = 7;
    private static final int NEWER = 4;
    private static final int DONE = 5;
    private static final long DAY = 24 * 60 * 60 * 1000L;

    // Looking once a day

    static void schedule(Context c, boolean on) {
        JobScheduler jobs = c.getSystemService(JobScheduler.class);
        if (!on) {
            jobs.cancel(JOB);
            c.getSystemService(NotificationManager.class).cancel(NEWER);
        } else if (jobs.getPendingJob(JOB) == null) {
            jobs.schedule(
                new JobInfo.Builder(JOB, new ComponentName(c, Updates.class)).setPeriodic(DAY).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true).build()
            );
        }
    }

    @Override
    public boolean onStartJob(JobParameters p) {
        new Thread(() -> {
            try {
                look(this);
            } catch (IOException | JSONException e) {
                // Tomorrow will do.
            }
            jobFinished(p, false);
        }).start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters p) {
        return false;
    }

    private static SharedPreferences memory(Context c) {
        return c.getSharedPreferences("versiones", 0);
    }

    /** Each version is announced once. */
    static void look(Context c) throws IOException, JSONException {
        String version;
        HttpURLConnection h = connect(site + "/dl/app.json");
        try (InputStream in = h.getInputStream()) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            pump(in, out, 0, null);
            version = new JSONObject(out.toString("UTF-8")).getString("version");
        } finally {
            h.disconnect();
        }
        if (rank(version) <= rank(current(c)) || version.equals(memory(c).getString("avisada", ""))) return;
        memory(c).edit().putString("avisada", version).apply();
        notify(c, NEWER, c.getString(R.string.newer, version), c.getString(R.string.newer_text), new Intent(c, MainActivity.class).setAction(OPEN));
    }

    static long rank(String version) {
        long n = 0;
        for (String x : version.split("\\.")) n = n * 1000 + (x.matches("\\d{1,3}") ? Integer.parseInt(x) : 0);
        return n;
    }

    static String current(Context c) {
        try {
            return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException e) {
            return "0";
        }
    }

    private static void notify(Context c, int id, String title, String text, Intent to) {
        NotificationManager m = c.getSystemService(NotificationManager.class);
        m.createNotificationChannel(new NotificationChannel(CHANNEL, c.getString(R.string.versions), NotificationManager.IMPORTANCE_DEFAULT));
        m.notify(
            id,
            new Notification.Builder(c, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(title)
                .setContentText(text)
                .setAutoCancel(true)
                .setContentIntent(PendingIntent.getActivity(c, id, to.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
                .build()
        );
    }

    // Installing it

    static void install(Context c, String url, String sum) {
        File f = new File(c.getCacheDir(), "aedo.apk");
        try {
            HttpURLConnection h = connect(url);
            MessageDigest hash = MessageDigest.getInstance("SHA-256");
            try (InputStream in = h.getInputStream(); OutputStream out = new FileOutputStream(f)) {
                pump(in, out, h.getContentLengthLong(), hash);
            } finally {
                h.disconnect();
            }
            StringBuilder got = new StringBuilder();
            for (byte b : hash.digest()) got.append(String.format("%02x", b));
            // Cut halfway, or changed on its way. Android checks besides that the signature is ours.
            if (!got.toString().equals(sum)) throw new IOException("sum");
            hand(c, f);
        } catch (IOException | NoSuchAlgorithmException | RuntimeException e) {
            tell(0, String.valueOf(e.getMessage()));
        } finally {
            f.delete();
        }
    }

    private static void hand(Context c, File f) throws IOException {
        PackageInstaller p = c.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams o = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        o.setAppPackageName(c.getPackageName());
        o.setSize(f.length());
        // It has just been asked for in the app: where Android allows it, asking again is not needed.
        if (Build.VERSION.SDK_INT >= 31) o.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        int id = p.createSession(o);
        try (PackageInstaller.Session s = p.openSession(id)) {
            try (InputStream in = new FileInputStream(f); OutputStream out = s.openWrite("aedo", 0, f.length())) {
                pump(in, out, 0, null);
                s.fsync(out);
            }
            memory(c).edit().putBoolean("instalando", true).apply();
            // Android writes the result in it.
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            s.commit(PendingIntent.getBroadcast(c, id, new Intent(c, Result.class), flags).getIntentSender());
        }
    }

    /** What Android says of the installation, and the first moment of the new version. */
    public static class Result extends BroadcastReceiver {

        @Override
        public void onReceive(Context c, Intent i) {
            if (Intent.ACTION_MY_PACKAGE_REPLACED.equals(i.getAction())) {
                c.getSystemService(NotificationManager.class).cancel(NEWER);
                // The app was closed to change it: this is the way back.
                if (memory(c).getBoolean("instalando", false)) Updates.notify(c, DONE, c.getString(R.string.updated, current(c)), c.getString(R.string.updated_text), new Intent(c, MainActivity.class));
                memory(c).edit().remove("instalando").apply();
                return;
            }
            int status = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            if (status == PackageInstaller.STATUS_SUCCESS) return;
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                Intent ask = i.getParcelableExtra(Intent.EXTRA_INTENT);
                if (ask != null) c.startActivity(ask.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                return;
            }
            memory(c).edit().remove("instalando").apply();
            tell(0, status == PackageInstaller.STATUS_FAILURE_ABORTED ? "" : String.valueOf(i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)));
        }
    }

    private static void tell(int percent, String error) {
        Listener l = listener;
        if (l != null) l.on(percent, error);
    }

    private static HttpURLConnection connect(String url) throws IOException {
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
        h.setConnectTimeout(15000);
        h.setReadTimeout(30000);
        h.setUseCaches(false);
        // Nothing about the phone.
        h.setRequestProperty("User-Agent", "Aedo");
        if (h.getResponseCode() != 200) throw new IOException("HTTP " + h.getResponseCode());
        return h;
    }

    private static void pump(InputStream in, OutputStream out, long total, MessageDigest hash) throws IOException {
        byte[] b = new byte[65536];
        long done = 0;
        int last = -1;
        for (int n = in.read(b); n > 0; n = in.read(b)) {
            out.write(b, 0, n);
            if (hash != null) hash.update(b, 0, n);
            done += n;
            int percent = total > 0 ? (int) ((100 * done) / total) : 0;
            if (percent != last && total > 0) tell(last = percent, null);
        }
    }
}
