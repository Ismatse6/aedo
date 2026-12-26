package app.aedo.voz;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assume.assumeNotNull;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.Context;
import android.os.Build;
import android.os.SystemClock;
import android.util.Log;
import android.view.accessibility.AccessibilityNodeInfo;
import android.service.notification.StatusBarNotification;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Finding out that there is a new version, and changing to it. */
@RunWith(AndroidJUnit4.class)
public class UpdateTest extends Page {

    private final Context c = InstrumentationRegistry.getInstrumentation().getTargetContext();
    private final NotificationManager notices = c.getSystemService(NotificationManager.class);
    private final String real = Updates.site;
    private ServerSocket web;
    private volatile String body = "";

    @Before
    public void serve() throws IOException {
        if (Build.VERSION.SDK_INT >= 33) InstrumentationRegistry.getInstrumentation().getUiAutomation().grantRuntimePermission(c.getPackageName(), "android.permission.POST_NOTIFICATIONS");
        c.getSharedPreferences("versiones", 0).edit().clear().commit();
        notices.cancelAll();
        web = new ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"));
        Updates.site = "http://127.0.0.1:" + web.getLocalPort();
        new Thread(() -> {
            while (!web.isClosed()) try (Socket s = web.accept()) {
                BufferedReader in = new BufferedReader(new InputStreamReader(s.getInputStream()));
                while (!in.readLine().isEmpty()) continue;
                byte[] b = body.getBytes(StandardCharsets.UTF_8);
                s.getOutputStream().write(("HTTP/1.1 200 OK\r\nContent-Length: " + b.length + "\r\nConnection: close\r\n\r\n").getBytes());
                s.getOutputStream().write(b);
            } catch (IOException e) {
                return;
            }
        }).start();
    }

    @After
    public void restore() throws IOException {
        web.close();
        Updates.site = real;
        Updates.listener = null;
        notices.cancelAll();
    }

    @Test
    public void saysEachVersionOnce() throws Exception {
        body = "{\"version\":\"" + Updates.current(c) + "\"}";
        Updates.look(c);
        SystemClock.sleep(500);
        assertNull(notice());
        body = "{\"version\":\"99.1.0\",\"news\":{\"es\":[\"Algo\"]}}";
        Updates.look(c);
        SystemClock.sleep(500);
        assertNotNull(notice());
        assertEquals(c.getString(R.string.newer, "99.1.0"), notice().extras.getString(Notification.EXTRA_TITLE));
        notices.cancelAll();
        Updates.look(c);
        SystemClock.sleep(500);
        assertNull(notice());
    }

    @Test
    public void looksOnceADay() {
        JobScheduler jobs = c.getSystemService(JobScheduler.class);
        Updates.schedule(c, false);
        assertNull(jobs.getPendingJob(7));
        Updates.schedule(c, true);
        JobInfo job = jobs.getPendingJob(7);
        assertEquals(24 * 60 * 60 * 1000L, job.getIntervalMillis());
    }

    @Test
    public void refusesWhatIsNotTheApp() throws Exception {
        BlockingQueue<String> said = new ArrayBlockingQueue<>(9);
        Updates.listener = (percent, error) -> {
            if (error != null) said.add(error);
        };
        body = "otra cosa";
        Updates.install(c, Updates.site + "/dl/aedo.apk", "00");
        assertEquals("sum", said.poll(5, TimeUnit.SECONDS));
    }

    /** From the notice to the button. What is published is not what was announced, so in the end it is refused. */
    @Test
    public void theNoticeLeadsToTheButton() throws Exception {
        app = ActivityScenario.launch(MainActivity.class);
        until("!!(window.Capacitor && document.querySelector('#root button'))", 30);
        run("localStorage.setItem('aedo.settings', JSON.stringify({ uiLang: 'es', catalog: false })); location.reload()");
        SystemClock.sleep(3000);
        until("!!document.querySelector('#root button')", 30);
        run("window.fetch = async () => new Response(JSON.stringify({ version: '99.1.0', sha256: '00', size: 4900000, news: { es: ['Algo nuevo'] } }))");
        body = "{\"version\":\"99.1.0\"}";
        Updates.look(c);
        SystemClock.sleep(800);
        // What tapping the notice does.
        app.onActivity(a -> a.startActivity(new android.content.Intent(a, MainActivity.class).setAction(Updates.OPEN)));
        until("/Aedo 99.1.0[^]*Algo nuevo/.test(document.querySelector('dialog')?.innerText)", 10);
        run("[...document.querySelectorAll('dialog button')].find(b => /^Actualizar/.test(b.innerText)).click()");
        until("/Descargando|No se ha podido/.test(document.querySelector('dialog').innerText)", 10);
        until("/No se ha podido actualizar/.test(document.querySelector('dialog').innerText)", 60);
        app.close();
    }

    /** With .apk=address and .sum=SHA-256 of a newer one. Android closes the app to change it, and with it this test. */
    @Test
    public void changesToTheNewOne() throws Exception {
        String apk = InstrumentationRegistry.getArguments().getString("apk"), sum = InstrumentationRegistry.getArguments().getString("sum");
        assumeNotNull(apk, sum);
        BlockingQueue<String> said = new ArrayBlockingQueue<>(9);
        Updates.listener = (percent, error) -> {
            if (error != null) said.add(error);
        };
        Updates.install(c, apk, sum);
        // The screen of Android that asks, when it does.
        for (int i = 0; i < 40; i++) {
            AccessibilityNodeInfo root = InstrumentationRegistry.getInstrumentation().getUiAutomation().getRootInActiveWindow();
            if (root != null) for (AccessibilityNodeInfo b : root.findAccessibilityNodeInfosByViewId("android:id/button1")) {
                Log.i("UpdateTest", "asked");
                b.performAction(AccessibilityNodeInfo.ACTION_CLICK);
            }
            SystemClock.sleep(500);
        }
        assertEquals("closed", said.poll(5, TimeUnit.SECONDS));
    }

    private Notification notice() {
        for (StatusBarNotification n : notices.getActiveNotifications()) if (n.getId() == 4) return n.getNotification();
        return null;
    }
}
