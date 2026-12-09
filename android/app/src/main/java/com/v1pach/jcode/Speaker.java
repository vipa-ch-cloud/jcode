package com.v1pach.jcode;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.speech.tts.TextToSpeech;
import android.util.Log;

import com.k2fsa.sherpa.onnx.LibraryLoader;
import com.k2fsa.sherpa.onnx.OfflineTts;
import com.k2fsa.sherpa.onnx.OfflineTtsConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsVitsModelConfig;

import org.apache.commons.compress.archivers.tar.TarArchiveEntry;
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream;
import org.apache.commons.compress.compressors.bzip2.BZip2CompressorInputStream;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.URL;
import java.util.Locale;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;

/**
 * Speech out loud: a Russian Piper voice that runs on the phone (sherpa-onnx), the system voice until it is ready.
 * Sentences are synthesized one ahead of the one being played.
 */
final class Speaker {
    private static final String TAG = "JarvisSpeaker";
    private static final String MODEL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-ru_RU-dmitri-medium-int8.tar.bz2";

    private static final class Clip {
        final short[] pcm;
        final int rate;
        final int epoch;

        Clip(short[] pcm, int rate, int epoch) {
            this.pcm = pcm;
            this.rate = rate;
            this.epoch = epoch;
        }
    }

    private final Context app;
    private final ExecutorService synth = Executors.newSingleThreadExecutor();
    private final BlockingQueue<Clip> clips = new LinkedBlockingQueue<>(2);
    private final Thread player;
    private volatile OfflineTts piper;
    private volatile boolean closed;
    private volatile int epoch;
    private volatile AudioTrack track;
    private TextToSpeech system;
    private volatile boolean systemReady;

    private static Speaker shared;

    /** One voice for the whole process: the model is loaded once, whoever speaks. */
    static synchronized Speaker get(Context context) {
        if (shared == null) shared = new Speaker(context);
        return shared;
    }

    private Speaker(Context context) {
        app = context.getApplicationContext();
        system = new TextToSpeech(app, status -> {
            systemReady = status == TextToSpeech.SUCCESS;
            if (systemReady) system.setLanguage(new Locale("ru", "RU"));
        });
        synth.execute(this::prepare);
        player = new Thread(this::playLoop, "speaker");
        player.start();
    }

    void say(String text) {
        final int e = epoch;
        if (piper == null) { // the voice is still being fetched
            if (systemReady) {
                Wake.mute(20000);
                system.speak(text, TextToSpeech.QUEUE_ADD, null, "j");
            }
            return;
        }
        synth.execute(() -> {
            try {
                if (e != epoch) return;
                var audio = piper.generate(text, 0, 1.0f);
                float[] f = audio.getSamples();
                short[] s = new short[f.length];
                for (int i = 0; i < f.length; i++) s[i] = (short) Math.max(-32768, Math.min(32767, f[i] * 32767));
                if (e == epoch) clips.put(new Clip(s, audio.getSampleRate(), e));
            } catch (Throwable t) {
                Log.e(TAG, "synthesis failed", t);
            }
        });
    }

    void hush() {
        epoch++;
        clips.clear();
        if (systemReady) system.stop();
        AudioTrack t = track;
        if (t != null) {
            try {
                t.pause();
                t.flush();
            } catch (IllegalStateException ignored) {
            }
        }
        Wake.mute(0);
    }

    void close() {
        closed = true;
        hush();
        synth.shutdownNow();
        player.interrupt();
        if (system != null) system.shutdown();
        if (piper != null) piper.release();
    }

    private void playLoop() {
        while (!closed) {
            try {
                Clip c = clips.take();
                if (c.epoch != epoch) continue;
                Wake.mute(60000); // our own voice must not wake us
                AudioTrack t = new AudioTrack.Builder()
                    .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                    .setAudioFormat(new AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(c.rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                    .setTransferMode(AudioTrack.MODE_STREAM)
                    .setBufferSizeInBytes(Math.max(AudioTrack.getMinBufferSize(c.rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT), 8192))
                    .build();
                track = t;
                t.play();
                int at = 0;
                while (at < c.pcm.length && c.epoch == epoch) {
                    int n = t.write(c.pcm, at, Math.min(4096, c.pcm.length - at));
                    if (n <= 0) break;
                    at += n;
                }
                if (c.epoch == epoch) Thread.sleep(150); // let the tail drain
                t.release();
                track = null;
                if (clips.isEmpty()) Wake.mute(600);
            } catch (InterruptedException e) {
                return;
            } catch (Throwable t) {
                Log.e(TAG, "playback failed", t);
            }
        }
    }

    private void prepare() {
        try {
            File dir = new File(app.getFilesDir(), "piper"), done = new File(dir, ".complete");
            if (!done.exists()) {
                Log.i(TAG, "downloading the voice");
                String root = dir.getCanonicalPath() + File.separator;
                try (TarArchiveInputStream tar = new TarArchiveInputStream(new BZip2CompressorInputStream(new BufferedInputStream(new URL(MODEL).openStream())))) {
                    byte[] b = new byte[1 << 16];
                    for (TarArchiveEntry e; (e = tar.getNextEntry()) != null; ) {
                        String name = e.getName().replaceFirst("^\\./", "");
                        name = name.substring(name.indexOf('/') + 1); // drop the top folder
                        File to = new File(dir, name);
                        if (!(to.getCanonicalPath() + File.separator).startsWith(root)) throw new IOException("bad path in the archive");
                        if (e.isDirectory() || name.isEmpty()) continue;
                        File parent = to.getParentFile();
                        if (!parent.isDirectory() && !parent.mkdirs()) throw new IOException("mkdir " + parent);
                        try (OutputStream out = new FileOutputStream(to)) {
                            for (int n; (n = tar.read(b)) > 0; ) out.write(b, 0, n);
                        }
                    }
                }
                if (!done.createNewFile()) Log.w(TAG, "marker exists");
            }
            File model = null;
            for (File f : dir.listFiles()) if (f.getName().endsWith(".onnx")) model = f;
            if (model == null) throw new IOException("no .onnx in the voice archive");
            LibraryLoader.setAutoLoadEnabled(false);
            System.loadLibrary("sherpa-onnx-jni");
            OfflineTtsVitsModelConfig vits = OfflineTtsVitsModelConfig.builder().setModel(model.getAbsolutePath())
                .setTokens(new File(dir, "tokens.txt").getAbsolutePath()).setDataDir(new File(dir, "espeak-ng-data").getAbsolutePath()).build();
            OfflineTtsModelConfig mc = OfflineTtsModelConfig.builder().setVits(vits).setNumThreads(2).setProvider("cpu").build();
            piper = new OfflineTts(OfflineTtsConfig.builder().setModel(mc).setMaxNumSentences(1).build());
            Log.i(TAG, "voice ready, rate " + piper.getSampleRate());
        } catch (Throwable t) {
            Log.e(TAG, "the Piper voice is unavailable, the system voice stays", t);
        }
    }
}
