package com.v1pach.jcode;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.media.AudioManager;
import android.net.Uri;
import android.provider.AlarmClock;
import android.provider.MediaStore;
import android.view.KeyEvent;

import java.util.List;
import java.util.Locale;

/** What the assistant does on the phone itself, without spending a token: the usual things a voice assistant is asked. */
final class Actions {
    private Actions() { }

    /** The line to show, or null when the request is not for the phone (it then goes on to the bridge or to Claude). */
    static String run(Context c, String action, String arg) {
        try {
            switch (action) {
                case "timer": {
                    int seconds = Integer.parseInt(arg);
                    start(c, new Intent(AlarmClock.ACTION_SET_TIMER).putExtra(AlarmClock.EXTRA_LENGTH, seconds).putExtra(AlarmClock.EXTRA_SKIP_UI, true));
                    return seconds >= 120 ? "Таймер на " + seconds / 60 + " мин." : "Таймер на " + seconds + " с.";
                }
                case "alarm": {
                    String[] t = arg.split(":");
                    int h = Integer.parseInt(t[0]), m = Integer.parseInt(t[1]);
                    start(c, new Intent(AlarmClock.ACTION_SET_ALARM).putExtra(AlarmClock.EXTRA_HOUR, h).putExtra(AlarmClock.EXTRA_MINUTES, m).putExtra(AlarmClock.EXTRA_SKIP_UI, true));
                    return String.format(Locale.ROOT, "Будильник на %d:%02d.", h, m);
                }
                case "torch": return torch(c, "1".equals(arg));
                case "navigate":
                    start(c, new Intent(Intent.ACTION_VIEW, Uri.parse("google.navigation:q=" + Uri.encode(arg))));
                    return "Строю маршрут.";
                case "call":
                    start(c, new Intent(Intent.ACTION_DIAL, Uri.parse("tel:" + Uri.encode(arg.replaceAll("[^+\\d]", "")))));
                    return "Набираю номер.";
                case "camera":
                    start(c, new Intent(MediaStore.ACTION_IMAGE_CAPTURE));
                    return "Открываю камеру.";
                case "song": // Google's own sound and humming search, the only one that takes a hummed tune
                    try {
                        start(c, new Intent("com.google.android.googlequicksearchbox.MUSIC_SEARCH"));
                        return "Слушаю музыку. Включите песню или напойте её.";
                    } catch (Exception e) {
                        return "На телефоне нет поиска песен Google.";
                    }
                case "search":
                    start(c, new Intent(Intent.ACTION_WEB_SEARCH).putExtra("query", arg));
                    return "Ищу.";
                case "media": return media(c, arg);
                case "volume": {
                    AudioManager a = (AudioManager) c.getSystemService(Context.AUDIO_SERVICE);
                    a.adjustStreamVolume(AudioManager.STREAM_MUSIC, Integer.parseInt(arg) > 0 ? AudioManager.ADJUST_RAISE : AudioManager.ADJUST_LOWER, AudioManager.FLAG_SHOW_UI);
                    return Integer.parseInt(arg) > 0 ? "Сделал громче." : "Сделал тише.";
                }
                case "volumeSet": {
                    AudioManager a = (AudioManager) c.getSystemService(Context.AUDIO_SERVICE);
                    int max = a.getStreamMaxVolume(AudioManager.STREAM_MUSIC), pct = Math.max(0, Math.min(100, Integer.parseInt(arg)));
                    a.setStreamVolume(AudioManager.STREAM_MUSIC, Math.round(max * pct / 100f), AudioManager.FLAG_SHOW_UI);
                    return "Громкость " + pct + "%.";
                }
                case "mute": {
                    AudioManager a = (AudioManager) c.getSystemService(Context.AUDIO_SERVICE);
                    a.adjustStreamVolume(AudioManager.STREAM_MUSIC, "true".equals(arg) ? AudioManager.ADJUST_MUTE : AudioManager.ADJUST_UNMUTE, AudioManager.FLAG_SHOW_UI);
                    return "true".equals(arg) ? "Звук выключен." : "Звук включён.";
                }
                case "open": return open(c, arg);
                default: return null;
            }
        } catch (Exception e) {
            return "Не получилось: " + e.getMessage();
        }
    }

    private static void start(Context c, Intent i) {
        c.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    }

    private static String torch(Context c, boolean on) throws Exception {
        CameraManager cm = (CameraManager) c.getSystemService(Context.CAMERA_SERVICE);
        for (String id : cm.getCameraIdList()) {
            Boolean flash = cm.getCameraCharacteristics(id).get(CameraCharacteristics.FLASH_INFO_AVAILABLE);
            Integer facing = cm.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING);
            if (Boolean.TRUE.equals(flash) && facing != null && facing == CameraCharacteristics.LENS_FACING_BACK) {
                cm.setTorchMode(id, on);
                return on ? "Фонарик включён." : "Фонарик выключен.";
            }
        }
        return "На телефоне нет фонарика.";
    }

    private static String media(Context c, String key) {
        int code = "Next".equals(key) ? KeyEvent.KEYCODE_MEDIA_NEXT : "Previous".equals(key) ? KeyEvent.KEYCODE_MEDIA_PREVIOUS : KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE;
        AudioManager a = (AudioManager) c.getSystemService(Context.AUDIO_SERVICE);
        a.dispatchMediaKeyEvent(new KeyEvent(KeyEvent.ACTION_DOWN, code));
        a.dispatchMediaKeyEvent(new KeyEvent(KeyEvent.ACTION_UP, code));
        return "Готово.";
    }

    private static final String[][] ALIASES = {{"телеграм", "telegram"}, {"телегу", "telegram"}, {"ютуб", "youtube"}, {"хром", "chrome"}, {"камеру", "камера"},
        {"настройки", "настройки"}, {"карты", "карты"}, {"почту", "gmail"}, {"музыку", "музыка"}, {"калькулятор", "калькулятор"}, {"дискорд", "discord"}, {"стим", "steam"}};

    private static String open(Context c, String query) {
        String q = query.toLowerCase(Locale.ROOT).trim();
        for (String[] a : ALIASES) if (a[0].equals(q)) q = a[1];
        PackageManager pm = c.getPackageManager();
        List<ResolveInfo> apps = pm.queryIntentActivities(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0);
        ResolveInfo best = null;
        for (ResolveInfo r : apps) {
            String label = r.loadLabel(pm).toString().toLowerCase(Locale.ROOT);
            if (label.equals(q)) { best = r; break; }
            if (best == null && q.length() > 2 && label.startsWith(q)) best = r;
        }
        if (best == null) return null; // not an app: Claude may know what is meant
        start(c, pm.getLaunchIntentForPackage(best.activityInfo.packageName));
        return "Запускаю: " + best.loadLabel(pm);
    }
}
