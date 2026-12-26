package app.aedo.voz;

import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.database.Cursor;
import android.os.Build;
import android.provider.MediaStore;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.After;
import org.junit.Assume;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Notes in the web view of the phone, and the Word document they end up in. */
@RunWith(AndroidJUnit4.class)
public class NotesTest extends Page {

    private final Context c = InstrumentationRegistry.getInstrumentation().getTargetContext();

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
    public void writesANoteAndSavesItInWord() {
        Assume.assumeTrue(Build.VERSION.SDK_INT >= 29);
        int before = saved();
        press("Añadir");
        press("Pegar texto");
        until("!!document.querySelector('dialog textarea')", 10);
        fill("dialog textarea", "La nave salió al amanecer con el viento a favor.\\n\\nNadie miró atrás hasta la noche.");
        run("[...document.querySelectorAll('dialog button')].filter(x => x.innerText.trim() === 'Añadir').pop().click()");
        until("!!document.querySelector('.sheet .s.on')", 20);
        assertTrue(run("CSS.highlights.has('aedo-note')").equals("false"));
        run("document.querySelector('.jot').click()");
        until("!!document.querySelector('dialog blockquote')", 10);
        fill("dialog textarea", "Como el verano aquel");
        press("Guardar");
        until("CSS.highlights.has('aedo-note') && document.querySelectorAll('.sheet .pin').length === 1", 10);
        run("[...document.querySelectorAll('.bar [aria-haspopup=menu]')].pop().click()");
        press("Notas (1)");
        press("Pasar a Word");
        until("document.body.innerText.includes('Guardado en Descargas')", 20);
        assertTrue(saved() > before);
        // The back button closes one sheet at a time.
        run("document.querySelector('.slip .what').click()");
        until("document.querySelectorAll('dialog[open]').length === 2", 10);
        app.onActivity(a -> a.getOnBackPressedDispatcher().onBackPressed());
        until("document.querySelectorAll('dialog[open]').length === 1 && document.querySelector('dialog h2').innerText === 'Notas'", 10);
    }

    private void fill(String where, String text) {
        run("(() => { const e = [...document.querySelectorAll('" + where + "')].pop(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(e, '" + text + "'); e.dispatchEvent(new Event('input', { bubbles: true })); })()");
    }

    private int saved() {
        try (Cursor q = c.getContentResolver().query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, new String[] { "_size" }, "_display_name like 'Notas de %.docx' and _size > 1000 and relative_path like '%Aedo%'", null, null)) {
            return q.getCount();
        }
    }
}
