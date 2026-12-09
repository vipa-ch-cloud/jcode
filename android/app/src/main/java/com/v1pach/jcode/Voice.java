package com.v1pach.jcode;

import android.Manifest;
import android.app.Activity;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.function.Consumer;

/** The phone's recognizer and the Piper voice, speaking the desktop voice sidecar's protocol. Main thread only. */
final class Voice {
    private final Context context;
    private final Activity activity; // null in the overlay: it cannot ask for permissions
    private final Consumer<String> emit;
    private final Speaker speaker;
    private SpeechRecognizer recognizer;

    Voice(Context context, Activity activity, Consumer<String> emit) {
        this.context = context;
        this.activity = activity;
        this.emit = emit;
        speaker = Speaker.get(context);
    }

    private void event(String name, String key, String value) {
        try {
            JSONObject o = new JSONObject().put("ev", name);
            if (key != null) o.put(key, value);
            emit.accept(o.toString());
        } catch (JSONException ignored) {
        }
    }

    void handle(String json) {
        JSONObject m;
        try {
            m = new JSONObject(json);
        } catch (JSONException e) {
            return;
        }
        switch (m.optString("cmd")) {
            case "say":
                speaker.say(m.optString("text"));
                break;
            case "hush":
                speaker.hush();
                break;
            case "listen":
                listen();
                break;
            case "cancel":
                if (recognizer != null) recognizer.cancel();
                Wake.mute(0);
                event("idle", null, null);
                break;
            default:
                break;
        }
    }

    void listen() {
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            if (activity != null) activity.requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, 2);
            else event("error", "text", "нет доступа к микрофону: откройте JCode и разрешите его");
            return;
        }
        ComponentName engine = Recognition.realEngine(context);
        if (engine == null) {
            event("error", "text", "на телефоне нет службы распознавания речи");
            return;
        }
        speaker.hush();
        Wake.mute(30000);
        if (recognizer == null) {
            recognizer = SpeechRecognizer.createSpeechRecognizer(context, engine);
            recognizer.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle p) { event("listening", null, null); }
                @Override public void onEndOfSpeech() { event("processing", null, null); }
                @Override public void onError(int error) { Wake.mute(0); event("idle", null, null); }

                @Override public void onResults(Bundle results) {
                    Wake.mute(500);
                    ArrayList<String> all = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (all == null || all.isEmpty() || all.get(0).isEmpty()) event("idle", null, null);
                    else event("final", "text", all.get(0).substring(0, 1).toUpperCase() + all.get(0).substring(1));
                }

                @Override public void onBeginningOfSpeech() { }
                @Override public void onRmsChanged(float db) { }
                @Override public void onBufferReceived(byte[] buffer) { }
                @Override public void onPartialResults(Bundle partial) { }
                @Override public void onEvent(int type, Bundle params) { }
            });
        }
        recognizer.startListening(new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ru-RU"));
    }

    void close() {
        speaker.hush();
        if (recognizer != null) recognizer.destroy();
    }
}
