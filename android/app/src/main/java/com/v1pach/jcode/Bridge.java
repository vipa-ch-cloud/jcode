package com.v1pach.jcode;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.util.Base64;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/** Starts the Node bridge inside Termux and checks that the port really belongs to it. */
final class Bridge {
    static final String PERMISSION = "com.termux.permission.RUN_COMMAND";
    static final String URL_BASE = "http://127.0.0.1:8765";
    private static final String TERMUX = "com.termux";
    private static final String PREFIX = "/data/data/com.termux/files/usr";
    private static final String HOME = "/data/data/com.termux/files/home";

    // $1 token, $2 version, $3 permission mode; the payload arrives on stdin as base64
    private static final String SCRIPT =
        "export PREFIX=" + PREFIX + " HOME=" + HOME + " PATH=" + PREFIX + "/bin:$PATH TMPDIR=" + PREFIX + "/tmp\n"
        + "for l in libtermux-exec-ld-preload.so libtermux-exec.so; do [ -e $PREFIX/lib/$l ] && { export LD_PRELOAD=$PREFIX/lib/$l; break; }; done\n"
        + "cd $HOME || exit 1\n"
        + "d=$HOME/.jcode; mkdir -p $d/app $d/data && chmod 700 $d\n"
        + "log=$d/bootstrap.log; : > $log\n"
        + "have() { command -v \"$1\" >/dev/null 2>&1; }\n"
        + "if ! have node; then echo 'JCODE: ставлю Node.js…'; (pkg update -y >/dev/null 2>&1 || true); pkg install -y nodejs >>$log 2>&1 || { echo 'Не удалось установить Node.js: проверьте интернет и разрешения Termux.' >&2; exit 20; }; fi\n"
        + "if ! have claude; then echo 'JCODE: ставлю Claude Code…'; npm install -g @anthropic-ai/claude-code@2.1.112 >>$log 2>&1 || { echo 'Не удалось установить Claude Code (npm).' >&2; exit 21; }; fi\n"
        + "if ! have opencode; then echo 'JCODE: ставлю OpenCode…'; npm install -g opencode-ai >>$log 2>&1 || echo 'OpenCode не установился — не критично.' >&2; fi\n"
        + "c=$(command -v claude) || { echo 'Нет claude после установки.' >&2; exit 21; }\n"
        + "oc=$(command -v opencode || true)\n"
        + "base64 -d | tar xz -C $d/app || exit 22\n"
        + "old=$(cat $d/pid 2>/dev/null); [ -n \"$old\" ] && grep -q bridge/server.js /proc/$old/cmdline 2>/dev/null && { kill $old; sleep 1; }\n"
        + "echo $$ > $d/pid\n"
        + "termux-wake-lock >/dev/null 2>&1\n"
        + "export JCODE_TOKEN=\"$1\" JCODE_VERSION=\"$2\" JCODE_PERMISSION=\"$3\" JCODE_CLAUDE=\"$c\" JCODE_OPENCODE=\"$oc\"\n"
        + "exec node $d/app/bridge/server.js\n";

    static String token(Context c) {
        String t = c.getSharedPreferences("jcode", 0).getString("token", null);
        if (t == null) {
            byte[] b = new byte[32];
            new SecureRandom().nextBytes(b);
            t = hex(b);
            c.getSharedPreferences("jcode", 0).edit().putString("token", t).apply();
        }
        return t;
    }

    private static String hex(byte[] b) {
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format("%02x", x & 255));
        return s.toString();
    }

    private static byte[] read(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
        in.close();
        return out.toByteArray();
    }

    enum State { READY, OUTDATED, FOREIGN, DOWN }

    /** Blocking. The token is sent only to a server that proves it already knows it. */
    static State probe(Context c) {
        try {
            byte[] b = new byte[16];
            new SecureRandom().nextBytes(b);
            String nonce = hex(b);
            HttpURLConnection h = (HttpURLConnection) new URL(URL_BASE + "/hello?n=" + nonce).openConnection();
            h.setConnectTimeout(1500);
            h.setReadTimeout(3000);
            JSONObject r = new JSONObject(new String(read(h.getInputStream()), StandardCharsets.UTF_8));
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(token(c).getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            if (!hex(mac.doFinal(nonce.getBytes(StandardCharsets.UTF_8))).equals(r.getString("mac"))) return State.FOREIGN;
            return BuildConfig.VERSION_NAME.equals(r.getString("version")) ? State.READY : State.OUTDATED;
        } catch (Exception e) {
            return State.DOWN;
        }
    }

    static boolean termuxInstalled(Context c) {
        try {
            c.getPackageManager().getPackageInfo(TERMUX, 0);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    static void start(Context c, boolean allowAll) throws Exception {
        String payload = Base64.encodeToString(read(c.getAssets().open("payload.tgz")), Base64.NO_WRAP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
        PendingIntent result = PendingIntent.getBroadcast(c, 1, new Intent(c, BridgeResult.class), flags);
        Intent i = new Intent("com.termux.RUN_COMMAND")
            .setClassName(TERMUX, "com.termux.app.RunCommandService")
            .putExtra("com.termux.RUN_COMMAND_PATH", PREFIX + "/bin/bash")
            .putExtra("com.termux.RUN_COMMAND_ARGUMENTS",
                new String[]{"-c", SCRIPT, "jcode", token(c), BuildConfig.VERSION_NAME, allowAll ? "bypassPermissions" : ""})
            .putExtra("com.termux.RUN_COMMAND_STDIN", payload)
            .putExtra("com.termux.RUN_COMMAND_WORKDIR", HOME)
            .putExtra("com.termux.RUN_COMMAND_BACKGROUND", true)
            .putExtra("com.termux.RUN_COMMAND_COMMAND_LABEL", "JCode bridge")
            .putExtra("com.termux.RUN_COMMAND_PENDING_INTENT", result);
        if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i);
        else c.startService(i);
    }
}
