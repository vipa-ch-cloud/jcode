package com.v1pach.jcode;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;

import java.util.function.Supplier;

/** window.JNative for the page, in the app and in the overlay alike. */
final class JsBridge {
    private final Context context;
    private final Supplier<Voice> voice;
    private final Runnable hide, settings, lost, openApp;
    private final Handler main = new Handler(Looper.getMainLooper());

    JsBridge(Context context, Supplier<Voice> voice, Runnable hide, Runnable settings, Runnable lost, Runnable openApp) {
        this.context = context;
        this.voice = voice;
        this.hide = hide;
        this.settings = settings;
        this.lost = lost;
        this.openApp = openApp;
    }

    @JavascriptInterface public void voice(String json) { main.post(() -> voice.get().handle(json)); }
    @JavascriptInterface public boolean voiceReady() { return true; }
    @JavascriptInterface public void hide() { main.post(hide); }
    @JavascriptInterface public void settings() { main.post(settings); }
    @JavascriptInterface public void lost() { main.post(lost); }
    @JavascriptInterface public void openApp() { main.post(openApp); }

    @JavascriptInterface public void open(String url) {
        if (!url.startsWith("http://") && !url.startsWith("https://")) return;
        main.post(() -> {
            try {
                context.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (Exception ignored) {
            }
        });
    }

    /** Phone actions; null means "not for the phone". */
    @JavascriptInterface public String action(String name, String arg) {
        return Actions.run(context, name, arg);
    }
}
