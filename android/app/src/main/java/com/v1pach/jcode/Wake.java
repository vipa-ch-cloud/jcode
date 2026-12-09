package com.v1pach.jcode;

import android.content.Context;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;
import org.vosk.Model;
import org.vosk.Recognizer;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.URL;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/** Offline wake word «Джарвис» (Vosk, nothing leaves the phone). One listener per process. */
final class Wake {
    private static final String TAG = "JarvisWake";
    private static final int RATE = 16000;
    // without similar words the grammar has nowhere to put similar speech except the name
    private static final String GRAMMAR = "[\"джарвис\",\"жар\",\"жарко\",\"сервис\",\"нервы\",\"джаз\",\"джинсы\",\"дарвин\",\"дерево\",\"дверь\","
        + "\"две\",\"вас\",\"раз\",\"харрис\",\"артист\",\"давай\",\"дальше\",\"сейчас\",\"здесь\",\"жаль\",\"держись\",\"[unk]\"]";
    private static volatile boolean running;
    private static volatile int generation; // a stopped listener must not outlive a restarted one
    private static volatile long mutedUntil;
    private static Thread thread;

    static synchronized void start(Context context, Runnable heard) {
        if (running) return;
        running = true;
        final int mine = ++generation;
        Context app = context.getApplicationContext();
        thread = new Thread(() -> loop(app, heard, mine), "wake");
        thread.start();
    }

    static synchronized void stop() {
        running = false;
        generation++;
        thread = null;
    }

    /** The app itself is talking or dictating: release the microphone for up to [ms]; 0 lets go at once. */
    static void mute(long ms) {
        mutedUntil = System.currentTimeMillis() + ms;
    }

    private static void loop(Context app, Runnable heard, int mine) {
        AudioRecord mic = null;
        try (Model model = new Model(unpack(app).getAbsolutePath());
             Recognizer rec = new Recognizer(model, RATE, GRAMMAR)) {
            rec.setWords(true);
            byte[] buf = new byte[4000];
            long chunks = 0, peak = 0;
            while (running && mine == generation) {
                if (System.currentTimeMillis() < mutedUntil) {
                    if (mic != null) {
                        mic.release();
                        mic = null;
                        rec.reset();
                    }
                    Thread.sleep(200);
                    continue;
                }
                if (mic == null) {
                    int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                    mic = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE,
                        AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(min, 16000));
                    mic.startRecording();
                    Log.i(TAG, "listening, state " + mic.getRecordingState());
                }
                int n = mic.read(buf, 0, buf.length);
                if (n <= 0) {
                    mic.release();
                    mic = null;
                    Thread.sleep(1000);
                    continue;
                }
                for (int i = 0; i + 1 < n; i += 2) peak = Math.max(peak, Math.abs((short) ((buf[i] & 255) | (buf[i + 1] << 8))));
                if (++chunks % 80 == 0) { // every ten seconds: zero here means Android is muting the microphone
                    Log.i(TAG, "peak " + peak);
                    peak = 0;
                }
                if (rec.acceptWaveForm(buf, n) && named(rec.getResult())) {
                    Log.i(TAG, "heard the name");
                    mute(8000);
                    heard.run();
                }
            }
        } catch (Throwable e) {
            Log.e(TAG, "wake word stopped", e);
        } finally {
            if (mic != null) mic.release();
            synchronized (Wake.class) {
                if (mine == generation) running = false;
            }
        }
    }

    private static boolean named(String json) {
        try {
            JSONArray words = new JSONObject(json).optJSONArray("result");
            for (int i = 0; words != null && i < words.length(); i++) {
                JSONObject w = words.getJSONObject(i);
                if ("джарвис".equals(w.getString("word")) && w.getDouble("conf") > 0.85) return true;
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    private static final String MODEL = "https://alphacephei.com/vosk/models/vosk-model-small-ru-0.22.zip";

    /** The 45 MB model is fetched once, so that the APK itself stays small enough to pass around. */
    private static File unpack(Context app) throws IOException {
        File dir = new File(app.getFilesDir(), "model"), done = new File(dir, ".complete");
        if (done.exists()) return dir;
        Log.i(TAG, "downloading the model");
        toast(app, "Jarvis: скачиваю голосовую модель (45 МБ)…");
        String root = dir.getCanonicalPath() + File.separator;
        try (ZipInputStream zip = new ZipInputStream(new URL(MODEL).openStream())) {
            byte[] b = new byte[1 << 16];
            for (ZipEntry e; (e = zip.getNextEntry()) != null; ) {
                String name = e.getName().substring(e.getName().indexOf('/') + 1); // drop the top folder
                File to = new File(dir, name);
                if (!(to.getCanonicalPath() + File.separator).startsWith(root)) throw new IOException("bad path in the archive");
                if (e.isDirectory()) continue;
                File parent = to.getParentFile();
                if (!parent.isDirectory() && !parent.mkdirs()) throw new IOException("mkdir " + parent);
                try (OutputStream out = new FileOutputStream(to)) {
                    for (int n; (n = zip.read(b)) > 0; ) out.write(b, 0, n);
                }
            }
        }
        if (!new File(dir, "am/final.mdl").exists() || !done.createNewFile()) throw new IOException("model incomplete");
        toast(app, "Jarvis: слово «Джарвис» готово");
        return dir;
    }

    private static void toast(Context app, String text) {
        new Handler(Looper.getMainLooper()).post(() -> Toast.makeText(app, text, Toast.LENGTH_LONG).show());
    }
}
