package app.aedo.voz;

import static org.junit.Assert.assertTrue;

import android.os.SystemClock;
import android.webkit.WebView;
import androidx.test.core.app.ActivityScenario;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** The page inside the app, driven from a test. */
class Page {

    void press(String text) {
        String b = "[...document.querySelectorAll('button')].find(x => x.innerText.trim() === '" + text + "')";
        until("!!" + b, 20);
        run(b + ".click()");
    }

    String run(String js) {
        CountDownLatch done = new CountDownLatch(1);
        String[] out = new String[1];
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> web.evaluateJavascript(js, v -> {
            out[0] = v;
            done.countDown();
        }));
        try {
            assertTrue("no answer: " + js, done.await(20, TimeUnit.SECONDS));
        } catch (InterruptedException e) {
            throw new AssertionError(e);
        }
        return out[0];
    }

    private WebView web;
    ActivityScenario<MainActivity> app;

    void until(String js, int seconds) {
        if (web == null) app.onActivity(a -> web = a.getBridge().getWebView());
        long end = SystemClock.elapsedRealtime() + seconds * 1000L;
        while (!"true".equals(run(js))) {
            assertTrue("never: " + js + "\n" + run("document.body.innerText.slice(0, 600)"), SystemClock.elapsedRealtime() < end);
            SystemClock.sleep(300);
        }
    }
}
