package app.aedo.voz;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import androidx.activity.OnBackPressedCallback;
import androidx.core.content.FileProvider;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/** What a web page cannot do by itself: keep talking with the screen off, receive files and save them. */
@CapacitorPlugin(name = "Aedo", permissions = {
    @Permission(alias = "files", strings = { Manifest.permission.READ_EXTERNAL_STORAGE }),
    @Permission(alias = "notifications", strings = { "android.permission.POST_NOTIFICATIONS" }),
})
public class AedoPlugin extends Plugin {

    private final List<JSObject> inbox = new ArrayList<>();

    @Override
    public void load() {
        PlaybackService.listener = (action, at) -> {
            JSObject o = new JSObject();
            o.put("type", action);
            o.put("at", at / 1000.0);
            notifyListeners("control", o);
        };
        Updates.listener = (percent, error) -> {
            JSObject o = new JSObject();
            o.put("percent", percent);
            if (error != null) o.put("error", error);
            notifyListeners("update", o);
        };
        // The colour of last time, so that starting does not flash another one.
        getBridge().executeOnMainThread(this::paint);
        getActivity().getOnBackPressedDispatcher().addCallback(getActivity(), new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                // Before the page is ready nobody would answer.
                if (hasListeners("back")) notifyListeners("back", new JSObject());
                else getActivity().moveTaskToBack(true);
            }
        });
        // After a rotation or a return from recents, the same intent arrives again.
        if (getActivity().getIntent() != null) receive(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        receive(intent);
    }

    @Override
    protected void handleOnDestroy() {
        if (tts != null) tts.shutdown();
        PlaybackService.listener = null;
        Updates.listener = null;
        getContext().stopService(new Intent(getContext(), PlaybackService.class));
        DownloadService.stop(getContext());
    }

    @Override
    protected void handleOnConfigurationChanged(Configuration c) {
        super.handleOnConfigurationChanged(c);
        // Capacitor repaints the bars when the system changes between light and dark.
        getBridge().getWebView().post(this::paint);
    }

    // Looks

    private SharedPreferences looks() {
        return getContext().getSharedPreferences("aspecto", 0);
    }

    private void paint() {
        int color = looks().getInt("fondo", 0);
        if (color == 0) return;
        boolean light = Color.luminance(color) > 0.4;
        Window w = getActivity().getWindow();
        View decor = w.getDecorView();
        decor.setBackgroundColor(color);
        getBridge().getWebView().setBackgroundColor(color);
        WindowInsetsControllerCompat c = WindowCompat.getInsetsController(w, decor);
        c.setAppearanceLightStatusBars(light);
        c.setAppearanceLightNavigationBars(light);
    }

    /** The page's background, which continues under the system bars. */
    @PluginMethod
    public void background(PluginCall call) {
        try {
            looks().edit().putInt("fondo", Color.parseColor(call.getString("color", ""))).apply();
        } catch (IllegalArgumentException e) {
            call.reject("color");
            return;
        }
        getActivity().runOnUiThread(this::paint);
        call.resolve();
    }

    /** Nothing left to close: out of sight, but the voice goes on. */
    @PluginMethod
    public void leave(PluginCall call) {
        getActivity().runOnUiThread(() -> getActivity().moveTaskToBack(true));
        call.resolve();
    }

    // Playback

    @PluginMethod
    public void session(PluginCall call) {
        PlaybackService.State s = new PlaybackService.State();
        s.title = call.getString("title", "Aedo");
        s.artist = call.getString("artist", "");
        s.playing = Boolean.TRUE.equals(call.getBoolean("playing", false));
        s.duration = Math.round(call.getDouble("duration", 0.0) * 1000);
        s.position = Math.round(call.getDouble("position", 0.0) * 1000);
        s.rate = call.getDouble("rate", 1.0).floatValue();
        if (call.getData().has("art")) {
            String art = call.getString("art");
            PlaybackService.setArt(art == null || art.isEmpty() ? null : Base64.decode(art, Base64.DEFAULT));
        }
        PlaybackService.update(getContext(), s);
        call.resolve();
    }

    /** Asked once, the first time something is heard: without it some phones do not show the controls outside the app. */
    @PluginMethod
    public void controls(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33 || looks().getBoolean("avisos", false) || getPermissionState("notifications") == PermissionState.GRANTED) {
            call.resolve();
            return;
        }
        looks().edit().putBoolean("avisos", true).apply();
        requestPermissionForAlias("notifications", call, "answered");
    }

    @PermissionCallback
    private void answered(PluginCall call) {
        PlaybackService.refresh();
        call.resolve();
    }

    @PluginMethod
    public void clear(PluginCall call) {
        PlaybackService.clear(getContext());
        call.resolve();
    }

    // Downloads

    /** The page is bringing audio from the server, or has finished. */
    @PluginMethod
    public void download(PluginCall call) {
        if (Boolean.TRUE.equals(call.getBoolean("on", false))) DownloadService.update(getContext(), call.getString("title", "Aedo"), call.getInt("percent", 0));
        else DownloadService.stop(getContext());
        call.resolve();
    }

    @PluginMethod
    public void downloaded(PluginCall call) {
        DownloadService.ready(getContext(), call.getString("title", "Aedo"), call.getString("text", ""));
        call.resolve();
    }

    // New versions

    @PluginMethod
    public void updateNotices(PluginCall call) {
        Updates.schedule(getContext(), Boolean.TRUE.equals(call.getBoolean("on", true)));
        call.resolve();
    }

    /** Brings the new version and installs it. The first time Android wants to know whether this app may do that. */
    @PluginMethod
    public void update(PluginCall call) {
        JSObject o = new JSObject();
        if (!getContext().getPackageManager().canRequestPackageInstalls()) {
            if (Boolean.TRUE.equals(call.getBoolean("ask", true))) try {
                getActivity().startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName())));
            } catch (ActivityNotFoundException e) {
                call.reject("settings");
                return;
            }
            o.put("allowed", false);
            call.resolve(o);
            return;
        }
        String url = call.getString("url", ""), sum = call.getString("sha256", "");
        new Thread(() -> Updates.install(getContext().getApplicationContext(), url, sum)).start();
        o.put("allowed", true);
        call.resolve(o);
    }

    // The phone's own voices

    private TextToSpeech tts;
    private boolean ttsReady;
    private final List<Runnable> ttsQueue = new ArrayList<>();
    private final Map<String, PluginCall> speaking = new ConcurrentHashMap<>();
    private final AtomicInteger spoken = new AtomicInteger();

    /** Runs something once Android's speech engine has started, which takes a moment the first time. */
    private void withTts(PluginCall call, Runnable work) {
        getActivity().runOnUiThread(() -> {
            if (ttsReady) {
                work.run();
                return;
            }
            ttsQueue.add(work);
            if (tts != null) return;
            tts = new TextToSpeech(getContext(), status -> getActivity().runOnUiThread(() -> {
                ttsReady = status == TextToSpeech.SUCCESS;
                if (ttsReady) tts.setOnUtteranceProgressListener(progress);
                List<Runnable> all = new ArrayList<>(ttsQueue);
                ttsQueue.clear();
                for (Runnable r : all) r.run();
                // Perhaps an engine is installed later.
                if (!ttsReady) tts = null;
            }));
        });
    }

    private final UtteranceProgressListener progress = new UtteranceProgressListener() {
        @Override
        public void onStart(String id) {}

        @Override
        public void onDone(String id) {
            PluginCall call = speaking.remove(id);
            if (call == null) {
                speechFile(id).delete();
                return;
            }
            JSObject o = new JSObject();
            o.put("path", speechFile(id).getAbsolutePath());
            call.resolve(o);
        }

        @Override
        public void onError(String id) {
            onError(id, TextToSpeech.ERROR);
        }

        @Override
        public void onError(String id, int code) {
            speechFile(id).delete();
            PluginCall call = speaking.remove(id);
            if (call != null) call.reject("tts " + code);
        }
    };

    private File speechFile(String id) {
        File dir = new File(getContext().getCacheDir(), "recibidos");
        dir.mkdirs();
        return new File(dir, id + ".wav");
    }

    @PluginMethod
    public void voices(PluginCall call) {
        withTts(call, () -> {
            JSArray list = new JSArray();
            Set<Voice> all = null;
            try {
                if (ttsReady) all = tts.getVoices();
            } catch (RuntimeException e) {
                // Some engines fail instead of saying that they have none.
            }
            if (all != null) for (Voice v : all) {
                if (v.getFeatures() != null && v.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) continue;
                JSObject o = new JSObject();
                o.put("id", v.getName());
                o.put("lang", v.getLocale().toLanguageTag());
                o.put("quality", v.getQuality());
                o.put("network", v.isNetworkConnectionRequired());
                list.put(o);
            }
            JSObject o = new JSObject();
            o.put("voices", list);
            call.resolve(o);
        });
    }

    /** Says a sentence into a file, so that the page plays it like any other audio. */
    @PluginMethod
    public void synthesize(PluginCall call) {
        withTts(call, () -> {
            if (!ttsReady) {
                call.reject("tts");
                return;
            }
            if (Boolean.TRUE.equals(call.getBoolean("now", false)) && !speaking.isEmpty()) {
                // The reading is somewhere else: this sentence does not wait for those of the previous place.
                tts.stop();
                for (String old : new ArrayList<>(speaking.keySet())) {
                    speechFile(old).delete();
                    PluginCall left = speaking.remove(old);
                    if (left != null) left.reject("tts stopped");
                }
            }
            String name = call.getString("voice", "");
            tts.setLanguage(Locale.forLanguageTag(call.getString("lang", "en")));
            Set<Voice> all = tts.getVoices();
            if (all != null) for (Voice v : all) if (v.getName().equals(name)) tts.setVoice(v);
            String id = "voz" + spoken.incrementAndGet();
            speaking.put(id, call);
            if (tts.synthesizeToFile(call.getString("text", ""), new Bundle(), speechFile(id), id) != TextToSpeech.SUCCESS) {
                speaking.remove(id);
                call.reject("tts");
            }
        });
    }

    @PluginMethod
    public void voiceSettings(PluginCall call) {
        try {
            getActivity().startActivity(new Intent("com.android.settings.TTS_SETTINGS"));
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("settings");
        }
    }

    // Finding books on the phone

    @PluginMethod
    public void storage(PluginCall call) {
        boolean ask = Boolean.TRUE.equals(call.getBoolean("ask", false));
        if (Build.VERSION.SDK_INT >= 30) {
            boolean granted = Environment.isExternalStorageManager();
            if (!granted && ask) {
                Uri app = Uri.parse("package:" + getContext().getPackageName());
                try {
                    getActivity().startActivity(new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, app));
                } catch (ActivityNotFoundException e) {
                    getActivity().startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION));
                }
            }
            answer(call, granted);
        } else if (getPermissionState("files") == PermissionState.GRANTED || !ask) {
            answer(call, getPermissionState("files") == PermissionState.GRANTED);
        } else requestPermissionForAlias("files", call, "asked");
    }

    @PermissionCallback
    private void asked(PluginCall call) {
        answer(call, getPermissionState("files") == PermissionState.GRANTED);
    }

    private static void answer(PluginCall call, boolean granted) {
        JSObject o = new JSObject();
        o.put("granted", granted);
        call.resolve(o);
    }

    /** Every PDF and EPUB outside the private folders of other apps. */
    @PluginMethod
    public void findBooks(PluginCall call) {
        new Thread(() -> {
            File root = Environment.getExternalStorageDirectory();
            JSArray files = new JSArray();
            ArrayDeque<File> pending = new ArrayDeque<>();
            pending.add(root);
            int seen = 0;
            while (!pending.isEmpty() && files.length() < 3000 && seen++ < 20000) {
                File dir = pending.poll();
                File[] all = dir.listFiles();
                if (all == null) continue;
                for (File f : all) {
                    String name = f.getName();
                    if (name.startsWith(".")) continue;
                    if (f.isDirectory()) {
                        if (!(dir.equals(root) && name.equals("Android"))) pending.add(f);
                        continue;
                    }
                    String low = name.toLowerCase(Locale.ROOT);
                    if (!low.endsWith(".pdf") && !low.endsWith(".epub")) continue;
                    JSObject o = new JSObject();
                    o.put("path", f.getAbsolutePath());
                    o.put("name", name);
                    o.put("folder", dir.getAbsolutePath().substring(root.getAbsolutePath().length()).replaceFirst("^/", ""));
                    o.put("size", f.length());
                    files.put(o);
                }
            }
            JSObject o = new JSObject();
            o.put("files", files);
            call.resolve(o);
        }).start();
    }

    // Files that arrive from other apps

    private void receive(Intent intent) {
        String action = intent.getAction();
        if (action == null || (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        if (Updates.OPEN.equals(action)) {
            intent.setAction(Intent.ACTION_MAIN);
            JSObject o = new JSObject();
            o.put("update", true);
            deliver(o);
            return;
        }
        List<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_VIEW.equals(action) && intent.getData() != null) {
            if ("pair".equals(intent.getData().getHost()) && !"content".equals(intent.getScheme())) {
                JSObject o = new JSObject();
                o.put("link", intent.getDataString());
                deliver(o);
            } else uris.add(intent.getData());
        }
        else if (Intent.ACTION_SEND.equals(action)) {
            Uri u = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (u != null) uris.add(u);
            else if (intent.getStringExtra(Intent.EXTRA_TEXT) != null) {
                JSObject o = new JSObject();
                o.put("text", intent.getStringExtra(Intent.EXTRA_TEXT));
                o.put("title", intent.getStringExtra(Intent.EXTRA_SUBJECT));
                deliver(o);
            }
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            List<Uri> many = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (many != null) uris.addAll(many);
        } else return;
        intent.setAction(Intent.ACTION_MAIN);
        if (uris.isEmpty()) return;
        // Copied right away: the permission to read them ends with this screen.
        // They are handed over together, so that several photos make one document.
        new Thread(() -> {
            List<JSObject> all = new ArrayList<>();
            for (Uri u : uris) {
                try {
                    all.add(copy(u));
                } catch (IOException | SecurityException e) {
                    JSObject o = new JSObject();
                    o.put("error", true);
                    all.add(o);
                }
            }
            deliver(all.toArray(new JSObject[0]));
        }).start();
    }

    private JSObject copy(Uri uri) throws IOException {
        ContentResolver r = getContext().getContentResolver();
        // Only other apps' documents: a file path could point inside this app.
        if (!ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) throw new IOException("scheme");
        String name = null;
        try (Cursor c = r.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst()) name = c.getString(0);
        }
        if (name == null) name = "documento";
        File dir = new File(getContext().getCacheDir(), "recibidos");
        dir.mkdirs();
        File f = File.createTempFile("doc", null, dir);
        try (InputStream in = r.openInputStream(uri); OutputStream out = new FileOutputStream(f)) {
            if (in == null) throw new IOException("empty");
            pump(in, out);
        }
        JSObject o = new JSObject();
        o.put("name", name);
        o.put("mime", r.getType(uri));
        o.put("path", f.getAbsolutePath());
        return o;
    }

    private void deliver(JSObject... all) {
        synchronized (inbox) {
            for (JSObject o : all) inbox.add(o);
        }
        notifyListeners("received", new JSObject());
    }

    /** Hands over what is waiting. The page calls this when it starts and each time it is told. */
    @PluginMethod
    public void take(PluginCall call) {
        JSArray list = new JSArray();
        synchronized (inbox) {
            for (JSObject o : inbox) list.put(o);
            inbox.clear();
        }
        JSObject o = new JSObject();
        o.put("items", list);
        call.resolve(o);
    }

    @PluginMethod
    public void discard(PluginCall call) {
        File dir = new File(getContext().getCacheDir(), "recibidos");
        File f = new File(call.getString("path", ""));
        if (dir.equals(f.getParentFile())) f.delete();
        call.resolve();
    }

    // Saving a file, in pieces so that a whole book does not have to fit in memory

    @PluginMethod
    public void append(PluginCall call) {
        File f = new File(getContext().getCacheDir(), "exportar.tmp");
        try (FileOutputStream out = new FileOutputStream(f, !Boolean.TRUE.equals(call.getBoolean("first", false)))) {
            out.write(Base64.decode(call.getString("data", ""), Base64.DEFAULT));
            call.resolve();
        } catch (IOException e) {
            call.reject(e.getMessage());
        }
    }

    @PluginMethod
    public void drop(PluginCall call) {
        new File(getContext().getCacheDir(), "exportar.tmp").delete();
        call.resolve();
    }

    @PluginMethod
    public void save(PluginCall call) {
        File f = new File(getContext().getCacheDir(), "exportar.tmp");
        String name = call.getString("name", "aedo.mp3").replaceAll("[\\\\/:*?\"<>|]", " ");
        String mime = call.getString("mime", "audio/mpeg");
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.DISPLAY_NAME, name);
                v.put(MediaStore.Downloads.MIME_TYPE, mime);
                v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Aedo");
                ContentResolver r = getContext().getContentResolver();
                Uri u = r.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (u == null) throw new IOException("MediaStore");
                try (InputStream in = new FileInputStream(f); OutputStream out = r.openOutputStream(u)) {
                    pump(in, out);
                } catch (IOException e) {
                    // What was left halfway would look like a good file.
                    r.delete(u, null, null);
                    throw e;
                }
                f.delete();
            } else {
                // Older versions need a storage permission: let the person choose where it goes instead.
                File named = new File(getContext().getCacheDir(), name);
                if (!f.renameTo(named)) throw new IOException("rename");
                Uri u = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", named);
                Intent i = new Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, u).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                getActivity().startActivity(Intent.createChooser(i, name));
            }
            call.resolve();
        } catch (IOException e) {
            call.reject(e.getMessage());
        }
    }

    private static void pump(InputStream in, OutputStream out) throws IOException {
        byte[] b = new byte[65536];
        for (int n; (n = in.read(b)) > 0; ) out.write(b, 0, n);
    }
}
