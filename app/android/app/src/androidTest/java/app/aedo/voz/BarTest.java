package app.aedo.voz;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import android.app.Instrumentation;
import android.os.SystemClock;
import android.view.MotionEvent;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.After;
import org.junit.Assume;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

/** The bar under a real finger, which never goes straight, and the phone's voice after a jump. */
@RunWith(AndroidJUnit4.class)
public class BarTest extends Page {

    private final Instrumentation ins = InstrumentationRegistry.getInstrumentation();

    @Before
    public void open() {
        app = ActivityScenario.launch(MainActivity.class);
        until("!!(window.Capacitor && Capacitor.Plugins.Aedo && document.querySelector('#root button'))", 30);
        run("window.before = true; localStorage.setItem('aedo.settings', JSON.stringify({ ...JSON.parse(localStorage.getItem('aedo.settings') || '{}'), uiLang: 'es', onboarded: true, catalog: false })); indexedDB.databases().then(() => location.reload())");
        until("!window.before && !!document.querySelector('#root button') && document.body.innerText.includes('Biblioteca')", 20);
    }

    @After
    public void close() {
        app.close();
    }

    @Test
    public void followsACrookedFinger() {
        press("Añadir");
        press("Pegar texto");
        until("!!document.querySelector('dialog textarea')", 10);
        run("(() => { const e = document.querySelector('dialog textarea'); const t = Array.from({ length: 400 }, (_, i) => `El día ${i} Ana salió muy temprano. No volvió hasta la noche ${i}.`).join('\\n\\n'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(e, t); e.dispatchEvent(new Event('input', { bubbles: true })); })()");
        run("[...document.querySelectorAll('dialog button')].filter(x => x.innerText.trim() === 'Añadir').pop().click()");
        until("!!document.querySelector('.sheet .s.on') && !document.querySelector('dialog[open]')", 20);
        // The keyboard takes a moment to leave.
        SystemClock.sleep(1500);
        double[][] ways = { { 0.6, 0 }, { 0.2, -25 }, { 0.9, 60 }, { 0.35, -200 }, { 0.75, 12 }, { 0.1, -40 } };
        for (double[] w : ways) {
            drag(w[0], w[1]);
            SystemClock.sleep(900);
            String r = run("(() => { const on = document.querySelector('.s.on'), g = on.getBoundingClientRect(), v = document.querySelector('.text').getBoundingClientRect(); return [Math.abs(document.querySelector('.rail input').value - " + w[0] + ") < 0.03, Math.abs(on.dataset.s / document.querySelectorAll('.s').length - " + w[0] + ") < 0.04, g.top >= v.top && g.bottom <= v.bottom].join() })()");
            assertEquals("to " + w[0] + " straying " + w[1], "\"true,true,true\"", r);
        }
    }

    /** Along the bar from where the needle is, straying up or down from the very first moment. */
    private void drag(double to, double stray) {
        String[] n = run("(() => { const e = document.querySelector('.rail input'), r = e.getBoundingClientRect(); return [r.x + 8, r.width - 16, r.y + r.height / 2, e.value, devicePixelRatio].join() })()").replace("\"", "").split(",");
        double left = Double.parseDouble(n[0]), width = Double.parseDouble(n[1]), y = Double.parseDouble(n[2]), from = Double.parseDouble(n[3]), px = Double.parseDouble(n[4]);
        int[] at = new int[2];
        app.onActivity(a -> a.getBridge().getWebView().getLocationOnScreen(at));
        long t = SystemClock.uptimeMillis();
        int steps = 12;
        for (int k = 0; k <= steps + 1; k++) {
            double x = left + width * (from + (to - from) * Math.max(0, k - 2) / (steps - 2.0));
            if (k > steps) x = left + width * to;
            double up = stray * Math.min(1, k / 2.0);
            int what = k == 0 ? MotionEvent.ACTION_DOWN : k > steps ? MotionEvent.ACTION_UP : MotionEvent.ACTION_MOVE;
            MotionEvent e = MotionEvent.obtain(t, SystemClock.uptimeMillis(), what, (float) (at[0] + x * px), (float) (at[1] + (y + up) * px), 0);
            e.setSource(android.view.InputDevice.SOURCE_TOUCHSCREEN);
            ins.sendPointerSync(e);
            e.recycle();
            SystemClock.sleep(16);
        }
    }

    @Test
    public void whatIsUrgentDoesNotWaitForWhatWasLeftBehind() {
        run("window.voice = null; Capacitor.Plugins.Aedo.voices().then(r => window.voice = r.voices.find(v => !v.network) || false)");
        until("window.voice !== null", 40);
        Assume.assumeTrue("no voices on this phone", !run("window.voice").equals("false"));
        run("window.out = {}; window.say = (n, now) => Capacitor.Plugins.Aedo.synthesize({ text: 'one two three four five six seven eight nine ten '.repeat(n === 'last' ? 1 : 30), voice: voice.id, lang: voice.lang, now }).then(() => out[n] = 'said', e => out[n] = e.message); for (let i = 0; i < 6; i++) say(i, false); say('last', true)");
        until("!!out.last", 40);
        assertEquals("\"said\"", run("out.last"));
        until("Object.keys(out).length === 7", 5);
        assertTrue(run("Object.values(out).filter(x => x === 'tts stopped').length >= 4").equals("true"));
    }
}
