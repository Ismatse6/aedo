package app.aedo.voz;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assume.assumeNotNull;

import android.app.ActivityManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import android.os.Build;
import android.os.SystemClock;
import android.service.notification.StatusBarNotification;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * Audio on its way to the phone with the app out of sight.
 * Against a real server: -Pandroid.testInstrumentationRunnerArguments.server=http://10.0.2.2:7333 and .token=…
 */
@RunWith(AndroidJUnit4.class)
public class DownloadTest extends Page {

    private final Context c = InstrumentationRegistry.getInstrumentation().getTargetContext();

    @Before
    public void open() {
        if (Build.VERSION.SDK_INT >= 33) InstrumentationRegistry.getInstrumentation().getUiAutomation().grantRuntimePermission(c.getPackageName(), "android.permission.POST_NOTIFICATIONS");
        app = ActivityScenario.launch(MainActivity.class);
        until("!!(window.Capacitor && Capacitor.Plugins.Aedo && document.querySelector('#root button'))", 30);
    }

    @After
    public void close() {
        app.close();
    }

    @Test
    public void keepsGoingOutOfSight() {
        run("window.n = 0; (async () => { for (;;) { await fetch('/index.html', { cache: 'no-store' }).then(r => r.text()); n++; await new Promise(r => setTimeout(r, 200)); } })(); Capacitor.Plugins.Aedo.download({ on: true, title: 'Descargando «El viaje»', percent: 7 })");
        assertNotNull(wait(2, true));
        assertTrue(foreground());
        run("Capacitor.Plugins.Aedo.download({ on: true, title: 'Descargando «El viaje»', percent: 42 })");
        SystemClock.sleep(800);
        assertEquals("42 %", notice(2).extras.getString(Notification.EXTRA_TEXT));

        app.onActivity(a -> a.moveTaskToBack(true));
        SystemClock.sleep(3000);
        int before = Integer.parseInt(run("n"));
        SystemClock.sleep(8000);
        assertTrue(Integer.parseInt(run("n")) > before + 4);
        assertTrue(foreground());

        run("Capacitor.Plugins.Aedo.download({ on: false }); Capacitor.Plugins.Aedo.downloaded({ title: 'El viaje', text: 'Listo' })");
        assertNotNull(wait(3, true));
        wait(2, false);
        assertFalse(foreground());
    }

    /** Started and stopped at once, Android would close the app if the service never showed itself. */
    @Test
    public void stopsBeforeStarting() {
        for (int i = 0; i < 5; i++) run("Capacitor.Plugins.Aedo.download({ on: true, title: 'a', percent: 1 }); Capacitor.Plugins.Aedo.download({ on: false })");
        SystemClock.sleep(6000);
        assertFalse(foreground());
        assertEquals("2", run("1 + 1"));
    }

    @Test
    public void bringsARealBook() {
        String server = InstrumentationRegistry.getArguments().getString("server"), token = InstrumentationRegistry.getArguments().getString("token");
        assumeNotNull(server, token);
        run("localStorage.setItem('aedo.settings', JSON.stringify({ uiLang: 'es', catalog: false, onboarded: true, activeServer: 's', voices: { es: { source: 's', engine: 'kokoro', id: 'ef_dora', name: 'Dora', lang: 'es' } }, servers: [{ id: 's', name: 'Banco', kind: 'aedo', url: '" + server + "', token: '" + token + "', addedAt: 1 }] })); location.reload()");
        SystemClock.sleep(3000);
        press("Probar con un texto de ejemplo");
        until("!!document.querySelector('.sheet .s')", 15);
        run("document.querySelector('.bar [aria-label=\"Más opciones\"]').click()");
        press("Descargar audio");
        until("!!document.querySelector('dialog .sticky .btn.main:not(:disabled)')", 15);
        run("document.querySelector('dialog .sticky .btn.main').click()");
        until("/Descargando/.test(document.querySelector('.saving')?.innerText)", 20);
        app.onActivity(a -> a.moveTaskToBack(true));
        assertNotNull(wait(2, true));
        // It ends while out of sight, and says so.
        until("document.querySelector('.saving [role=status]')?.innerText === 'Descargado'", 150);
        assertNotNull(wait(3, true));
        wait(2, false);
    }

    private Notification notice(int id) {
        for (StatusBarNotification n : c.getSystemService(NotificationManager.class).getActiveNotifications()) if (n.getId() == id) return n.getNotification();
        return null;
    }

    private Notification wait(int id, boolean there) {
        for (int i = 0; i < 40; i++) {
            Notification n = notice(id);
            if ((n != null) == there) return n;
            SystemClock.sleep(250);
        }
        throw new AssertionError("notice " + id + (there ? " missing" : " still there"));
    }

    @SuppressWarnings("deprecation")
    private boolean foreground() {
        for (ActivityManager.RunningServiceInfo s : c.getSystemService(ActivityManager.class).getRunningServices(50)) if (s.service.getClassName().equals(DownloadService.class.getName())) return s.foreground;
        return false;
    }
}
