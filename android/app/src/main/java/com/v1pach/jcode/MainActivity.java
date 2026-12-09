package com.v1pach.jcode;

import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.animation.LinearInterpolator;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;

public class MainActivity extends Activity {
    private static final String SETUP =
        "mkdir -p ~/.termux && echo \"allow-external-apps=true\" >> ~/.termux/termux.properties && termux-reload-settings\n"
        + "pkg upgrade -y && pkg install -y libc++ nodejs && npm install -g @anthropic-ai/claude-code@2.1.112 opencode-ai\n"
        + "claude";
    // the desktop's default palette (style.css, cappuccino)
    private static final int ACCENT = Color.rgb(232, 188, 147), TEXT = Color.rgb(251, 238, 230), SURFACE = Color.rgb(33, 25, 21);

    private WebView web;
    private View setup;
    private TextView status;
    private Voice voice;
    private boolean loaded, connecting, assist;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        Bridge.token(this);
        FrameLayout root = new FrameLayout(this);
        root.setBackground(backdrop());
        // keep clear of the system bars and the keyboard
        root.setOnApplyWindowInsetsListener((v, in) -> {
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime() | WindowInsets.Type.displayCutout());
                v.setPadding(i.left, i.top, i.right, i.bottom);
            } else {
                v.setPadding(in.getSystemWindowInsetLeft(), in.getSystemWindowInsetTop(), in.getSystemWindowInsetRight(), in.getSystemWindowInsetBottom());
            }
            return in;
        });
        web = new WebView(this);
        web.setBackgroundColor(Color.TRANSPARENT);
        web.setVisibility(View.INVISIBLE);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        web.addJavascriptInterface(new JsBridge(this, () -> voice, () -> moveTaskToBack(true), this::showSettings, this::lost, () -> { }), "JNative");
        web.setWebViewClient(new WebViewClient() {
            // the page with JNative never leaves the bridge
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                if (r.getUrl().toString().startsWith(Bridge.URL_BASE + "/")) return false;
                browse(r.getUrl().toString());
                return true;
            }

            @Override public void onPageFinished(WebView v, String url) {
                if (!loaded) return;
                setup.setVisibility(View.GONE);
                web.setVisibility(View.VISIBLE);
                if (assist) {
                    assist = false;
                    web.postDelayed(() -> voice.listen(), 800);
                }
            }

            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) lost();
            }
        });
        voice = new Voice(this, this, json -> web.post(() -> web.evaluateJavascript("window.jcodeVoice&&jcodeVoice(" + json + ")", null)));
        root.addView(web);
        setup = buildSetup();
        root.addView(setup);
        setContentView(root);
        // Android 16 no longer calls onBackPressed
        if (android.os.Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBack);
        }
        assist = Intent.ACTION_ASSIST.equals(getIntent().getAction());
        if (Bridge.termuxInstalled(this) && checkSelfPermission(Bridge.PERMISSION) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Bridge.PERMISSION}, 1);
        } else {
            connect();
        }
    }

    private View buildSetup() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        int pad = (int) (24 * getResources().getDisplayMetrics().density);
        box.setPadding(pad, pad, pad, pad);
        ImageView reactor = new ImageView(this);
        reactor.setImageResource(R.drawable.arc);
        ObjectAnimator spin = ObjectAnimator.ofFloat(reactor, View.ROTATION, 0f, 360f);
        spin.setDuration(40000);
        spin.setRepeatCount(ValueAnimator.INFINITE);
        spin.setInterpolator(new LinearInterpolator());
        spin.start();
        box.addView(reactor, new LinearLayout.LayoutParams(dp(150), dp(150)));
        TextView title = new TextView(this);
        title.setText("J.A.R.V.I.S.");
        title.setTextColor(ACCENT);
        title.setShadowLayer(dp(10), 0, 0, ACCENT);
        title.setPadding(0, dp(10), 0, 0);
        title.setTextSize(28);
        title.setLetterSpacing(0.3f);
        title.setGravity(Gravity.CENTER);
        status = new TextView(this);
        status.setTextColor(TEXT);
        status.setTextSize(15);
        status.setPadding(0, pad, 0, pad);
        status.setTextIsSelectable(true);
        Switch allow = new Switch(this);
        allow.setText("Разрешать Claude все действия без вопросов (включая root, если он выдан Termux)");
        allow.setTextColor(TEXT);
        allow.setChecked(allowAll());
        allow.setOnCheckedChangeListener((v, on) -> getSharedPreferences("jcode", 0).edit().putBoolean("allowAll", on).apply());
        allow.setPadding(0, 0, 0, pad);
        box.addView(title);
        box.addView(status);
        box.addView(allow);
        Switch wake = new Switch(this);
        wake.setText("Слушать слово «Джарвис» в фоне (нужен выбор JCode цифровым ассистентом)");
        wake.setTextColor(TEXT);
        wake.setChecked(JarvisService.wakeWanted(this));
        wake.setOnCheckedChangeListener((v, on) -> {
            getSharedPreferences("jcode", 0).edit().putBoolean("wake", on).apply();
            if (on && checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{android.Manifest.permission.RECORD_AUDIO}, 3);
            }
            JarvisService.refresh();
        });
        wake.setPadding(0, 0, 0, pad);
        box.addView(wake);
        box.addView(button("Выбрать JCode цифровым ассистентом", v -> {
            try {
                startActivity(new Intent(android.provider.Settings.ACTION_VOICE_INPUT_SETTINGS));
            } catch (Exception e) {
                startActivity(new Intent(android.provider.Settings.ACTION_SETTINGS));
            }
        }));
        box.addView(button("Подключиться / перезапустить мост", v -> { loaded = false; restart = true; connect(); }));
        back = button("Вернуться к чату", v -> showChat());
        back.setVisibility(View.GONE);
        box.addView(back);
        box.addView(button("Скопировать команды настройки Termux", v -> {
            getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("JCode", SETUP));
            Toast.makeText(this, "Скопировано. Вставьте в Termux.", Toast.LENGTH_LONG).show();
        }));
        // everything below the reactor sits on one glass panel, as the cards do
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(dp(18), dp(8), dp(18), dp(18));
        panel.setBackground(glass(22, 190));
        panel.setElevation(dp(8));
        while (box.getChildCount() > 2) {
            View child = box.getChildAt(2);
            box.removeViewAt(2);
            panel.addView(child);
        }
        LinearLayout.LayoutParams below = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        below.topMargin = dp(16);
        box.addView(panel, below);
        ScrollView scroll = new ScrollView(this);
        scroll.addView(box);
        return scroll;
    }

    private Button button(String text, View.OnClickListener click) {
        Button b = new Button(this);
        b.setText(text);
        b.setTextColor(ACCENT);
        b.setBackground(glass(14, 235));
        LinearLayout.LayoutParams gap = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        gap.topMargin = dp(8);
        b.setLayoutParams(gap);
        b.setOnClickListener(click);
        return b;
    }

    private int dp(int v) {
        return (int) (v * getResources().getDisplayMetrics().density);
    }

    private GradientDrawable glass(int radius, int alpha) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(Color.argb(alpha, Color.red(SURFACE), Color.green(SURFACE), Color.blue(SURFACE)));
        d.setCornerRadius(dp(radius));
        d.setStroke(dp(1), Color.argb(130, Color.red(ACCENT), Color.green(ACCENT), Color.blue(ACCENT)));
        return d;
    }

    private GradientDrawable backdrop() {
        GradientDrawable d = new GradientDrawable();
        d.setGradientType(GradientDrawable.RADIAL_GRADIENT);
        d.setColors(new int[]{Color.rgb(74, 52, 38), Color.rgb(22, 15, 12), Color.rgb(4, 7, 11)});
        d.setGradientCenter(0.5f, 0.2f);
        d.setGradientRadius(dp(520));
        return d;
    }

    private volatile boolean restart;
    private Button back;

    // on by default, as on the desktop: headless Claude cannot ask, so without this it may not run anything
    private boolean allowAll() {
        return getSharedPreferences("jcode", 0).getBoolean("allowAll", true);
    }

    private void showChat() {
        setup.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
    }

    private void showSettings() {
        status.setText("Мост подключён. Смена переключателя действует после перезапуска моста.");
        back.setVisibility(View.VISIBLE);
        web.setVisibility(View.INVISIBLE);
        setup.setVisibility(View.VISIBLE);
    }

    private void goBack() {
        if (!loaded) moveTaskToBack(true);
        else if (setup.getVisibility() == View.VISIBLE) showChat();
        else web.evaluateJavascript("window.jcodeBack&&jcodeBack()", r -> {
            if (!"true".equals(r)) moveTaskToBack(true);
        });
    }

    // the bridge may have been killed while we were away
    @Override
    protected void onResume() {
        super.onResume();
        if (!loaded) return;
        new Thread(() -> {
            if (Bridge.probe(this) == Bridge.State.DOWN) runOnUiThread(this::lost);
        }).start();
    }

    private void say(String text) {
        runOnUiThread(() -> status.setText(text));
    }

    private void connect() {
        if (connecting || loaded) return;
        connecting = true;
        boolean force = restart;
        restart = false;
        boolean allowAll = allowAll();
        status.setText("Подключаюсь…");
        new Thread(() -> {
            Bridge.State state = Bridge.probe(this);
            String error = null;
            if (force || state != Bridge.State.READY) {
                if (!Bridge.termuxInstalled(this)) {
                    error = "Не установлен Termux. Поставьте его с F-Droid или GitHub (версия из Play не подойдёт).";
                } else if (checkSelfPermission(Bridge.PERMISSION) != PackageManager.PERMISSION_GRANTED) {
                    error = "Нет разрешения управлять Termux: Настройки → Приложения → JCode → Разрешения → Дополнительные.";
                } else {
                    try {
                        say("Запускаю мост в Termux…");
                        BridgeResult.lastError = null;
                        say("Первый запуск: ставлю Node.js, Claude Code и OpenCode…");
                        Bridge.start(this, allowAll);
                        Thread.sleep(2500); // the old bridge, if any, is being replaced
                        for (int i = 0; i < 180; i++) { // установка зависимостей при первом запуске идёт долго
                            state = Bridge.probe(this);
                            if (state == Bridge.State.READY || BridgeResult.lastError != null) break;
                            if (i > 0 && i % 15 == 0) say("Готовлю Termux и ставлю зависимости… " + i + " с");
                            Thread.sleep(1000);
                        }
                        error = BridgeResult.lastError;
                    } catch (Exception e) {
                        error = "Termux не принял команду: " + e.getMessage();
                    }
                }
            }
            Bridge.State end = state;
            String why = error;
            runOnUiThread(() -> {
                connecting = false;
                if (end == Bridge.State.READY) {
                    loaded = true;
                    web.loadUrl(Bridge.URL_BASE + "/?t=" + Bridge.token(this));
                } else if (end == Bridge.State.FOREIGN) {
                    status.setText("Порт 8765 занят чужим процессом или старым мостом после переустановки. Закройте Termux (exit в уведомлении) и повторите.");
                } else {
                    status.setText((why != null ? why : "Мост не отвечает.") + "\n\nПервый запуск ставит Node.js, Claude Code и OpenCode автоматически (нужен интернет). Если не успело — нажмите «Подключиться» ещё раз.");
                }
            });
        }).start();
    }

    private void lost() {
        loaded = false;
        back.setVisibility(View.GONE);
        web.setVisibility(View.INVISIBLE);
        setup.setVisibility(View.VISIBLE);
        status.setText("Связь с мостом потеряна. Отключите для Termux и JCode экономию батареи.");
    }

    private void browse(String url) {
        if (!url.startsWith("http://") && !url.startsWith("https://")) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
        } catch (Exception ignored) {
        }
    }


    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        JarvisService.refresh();
        if (code == 1) connect();
        else if (code == 2 && results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) voice.listen();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (!Intent.ACTION_ASSIST.equals(intent.getAction())) return;
        if (loaded) voice.listen();
        else assist = true;
    }

    @Override
    public void onBackPressed() {
        goBack();
    }

    @Override
    protected void onDestroy() {
        voice.close();
        web.destroy();
        super.onDestroy();
    }
}
