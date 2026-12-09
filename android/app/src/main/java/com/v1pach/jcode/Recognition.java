package com.v1pach.jcode;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ResolveInfo;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognitionService;
import android.speech.SpeechRecognizer;

/**
 * A voice interaction service has to name a recognition service, and Android then makes it the phone's default.
 * Ours passes the work to the real engine so that other apps keep their voice input.
 */
public class Recognition extends RecognitionService {
    private SpeechRecognizer engine;

    /** The best engine on the phone that is not this class; null when there is none. */
    static ComponentName realEngine(Context c) {
        ComponentName first = null;
        for (ResolveInfo r : c.getPackageManager().queryIntentServices(new Intent(RecognitionService.SERVICE_INTERFACE), 0)) {
            if (r.serviceInfo.packageName.equals(c.getPackageName())) continue;
            ComponentName n = new ComponentName(r.serviceInfo.packageName, r.serviceInfo.name);
            if (r.serviceInfo.packageName.equals("com.google.android.tts")) return n;
            if (first == null) first = n;
        }
        return first;
    }

    @Override
    protected void onStartListening(Intent intent, Callback out) {
        close();
        ComponentName real = realEngine(this);
        if (real == null) {
            report(() -> out.error(SpeechRecognizer.ERROR_CLIENT));
            return;
        }
        engine = SpeechRecognizer.createSpeechRecognizer(this, real);
        engine.setRecognitionListener(new RecognitionListener() {
            @Override public void onReadyForSpeech(Bundle b) { report(() -> out.readyForSpeech(b)); }
            @Override public void onBeginningOfSpeech() { report(out::beginningOfSpeech); }
            @Override public void onRmsChanged(float v) { report(() -> out.rmsChanged(v)); }
            @Override public void onBufferReceived(byte[] b) { report(() -> out.bufferReceived(b)); }
            @Override public void onEndOfSpeech() { report(out::endOfSpeech); }
            @Override public void onError(int e) { report(() -> out.error(e)); }
            @Override public void onResults(Bundle b) { report(() -> out.results(b)); }
            @Override public void onPartialResults(Bundle b) { report(() -> out.partialResults(b)); }
            @Override public void onEvent(int t, Bundle b) { }
        });
        Wake.mute(15000);
        engine.startListening(intent);
    }

    private interface Report {
        void run() throws android.os.RemoteException;
    }

    private static void report(Report r) {
        try {
            r.run();
        } catch (android.os.RemoteException ignored) {
        }
    }

    @Override
    protected void onStopListening(Callback c) {
        if (engine != null) engine.stopListening();
    }

    @Override
    protected void onCancel(Callback c) {
        close();
        Wake.mute(0);
    }

    private void close() {
        if (engine != null) engine.destroy();
        engine = null;
    }

    @Override
    public void onDestroy() {
        close();
        super.onDestroy();
    }
}
