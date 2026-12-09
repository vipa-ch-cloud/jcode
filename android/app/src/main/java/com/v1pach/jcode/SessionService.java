package com.v1pach.jcode;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Bundle;
import android.service.voice.VoiceInteractionSession;
import android.service.voice.VoiceInteractionSessionService;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;

/** Called by name, by the power button or by the gesture: the same hologram, drawn over whatever is on the screen. */
public class SessionService extends VoiceInteractionSessionService {
    @Override
    public VoiceInteractionSession onNewSession(Bundle args) {
        return new Overlay(this);
    }

    private static final class Overlay extends VoiceInteractionSession {
        private WebView web;
        private Voice voice;
        private boolean shown;
        private int turn; // grows with every show and hide: a late waiter must not touch a new sheet
        private String note;
        private boolean noteStuck;

        Overlay(Context context) {
            super(context);
        }

        @Override
        public void onCreate() {
            super.onCreate();
            Window w = getWindow().getWindow();
            if (w == null) return;
            w.setBackgroundDrawableResource(android.R.color.transparent);
            w.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
            w.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
            w.setGravity(Gravity.BOTTOM);
            w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }

        @Override
        public View onCreateContentView() {
            Context c = getContext();
            FrameLayout root = new FrameLayout(c);
            root.setBackgroundColor(Color.TRANSPARENT);
            // the sheet stays above the gesture bar and the keyboard
            root.setOnApplyWindowInsetsListener((v, in) -> {
                if (android.os.Build.VERSION.SDK_INT >= 30) {
                    android.graphics.Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime() | WindowInsets.Type.displayCutout());
                    v.setPadding(i.left, i.top, i.right, i.bottom);
                } else {
                    v.setPadding(in.getSystemWindowInsetLeft(), in.getSystemWindowInsetTop(), in.getSystemWindowInsetRight(), in.getSystemWindowInsetBottom());
                }
                return in;
            });
            web = new WebView(c);
            web.setBackgroundColor(Color.TRANSPARENT);
            web.getSettings().setJavaScriptEnabled(true);
            web.getSettings().setDomStorageEnabled(true);
            voice = new Voice(c, null, json -> web.post(() -> web.evaluateJavascript("window.jcodeVoice&&jcodeVoice(" + json + ")", null)));
            web.addJavascriptInterface(new JsBridge(c, () -> voice, this::hide, this::openApp, this::openApp, this::openApp), "JNative");
            web.setWebViewClient(new WebViewClient() {
                @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                    return !r.getUrl().toString().startsWith(Bridge.URL_BASE + "/");
                }

                @Override public void onPageFinished(WebView v, String url) {
                    if (note != null) tell(note, noteStuck);
                    // ready: listen at once, as an assistant does
                    if (shown && url.startsWith(Bridge.URL_BASE)) web.postDelayed(() -> voice.listen(), 700);
                }

                @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                    if (r.isForMainFrame()) openApp();
                }
            });
            root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            return root;
        }

        @Override
        public void onShow(Bundle args, int flags) {
            super.onShow(args, flags);
            shown = true;
            int mine = ++turn;
            new Thread(() -> bring(mine)).start();
        }

        /** Blocking: loads the hologram, starting the bridge first if it is not running. */
        private void bring(int mine) {
            Context c = getContext();
            Bridge.State state = Bridge.probe(c);
            if (state != Bridge.State.READY) {
                String why = null;
                web.post(() -> waitPage(mine));
                if (state == Bridge.State.FOREIGN) why = "Порт 8765 занят чужим процессом. Закройте Termux и повторите.";
                else if (!Bridge.termuxInstalled(c)) why = "Не установлен Termux.";
                else if (c.checkSelfPermission(Bridge.PERMISSION) != PackageManager.PERMISSION_GRANTED) why = "Нет разрешения управлять Termux: откройте приложение.";
                else {
                    try {
                        BridgeResult.lastError = null;
                        Bridge.start(c, c.getSharedPreferences("jcode", 0).getBoolean("allowAll", true));
                        Thread.sleep(2500);
                        for (int i = 0; i < 90 && turn == mine; i++) {
                            state = Bridge.probe(c);
                            if (state == Bridge.State.READY || BridgeResult.lastError != null) break;
                            Thread.sleep(1000);
                        }
                        why = BridgeResult.lastError;
                    } catch (Exception e) {
                        why = "Termux не принял команду: " + e.getMessage();
                    }
                }
                if (state != Bridge.State.READY) {
                    String text = why != null ? why : "Мост не отвечает. Первую настройку проще пройти в приложении.";
                    web.post(() -> { if (turn == mine) tell(text, true); });
                    return;
                }
            }
            web.post(() -> {
                if (turn != mine) return;
                note = null;
                web.loadUrl(Bridge.URL_BASE + "/?t=" + Bridge.token(c) + "&overlay=1");
            });
        }

        private void waitPage(int mine) {
            if (turn != mine) return;
            note = "Поднимаю мост в Termux…";
            noteStuck = false;
            try (InputStream in = getContext().getResources().openRawResource(R.raw.wait)) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[4096];
                for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
                web.loadDataWithBaseURL(null, out.toString("UTF-8"), "text/html", "utf-8", null);
            } catch (IOException e) {
                openApp();
            }
        }

        private void tell(String text, boolean stuck) {
            note = text;
            noteStuck = stuck;
            web.evaluateJavascript("window.tell&&tell(" + JSONObject.quote(text) + "," + stuck + ")", null);
        }

        @Override
        public void onHide() {
            shown = false;
            turn++;
            note = null;
            if (voice != null) voice.handle("{\"cmd\":\"hush\"}");
            if (voice != null) voice.handle("{\"cmd\":\"cancel\"}");
            if (web != null) web.loadUrl("about:blank");
            super.onHide();
        }

        @Override
        public void onDestroy() {
            if (voice != null) voice.close();
            if (web != null) web.destroy();
            super.onDestroy();
        }

        private void openApp() {
            startAssistantActivity(new Intent(getContext(), MainActivity.class).setAction(Intent.ACTION_ASSIST));
            hide();
        }
    }
}
