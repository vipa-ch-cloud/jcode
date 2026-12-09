package com.v1pach.jcode;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.IBinder;

/** Keeps the microphone alive with the screen off: Android mutes the recording of apps that are not in the foreground. */
public class WakeService extends Service {
    private static final String CHANNEL = "wake";

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Слово «Джарвис»", NotificationManager.IMPORTANCE_MIN));
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        Notification n = new Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.arc).setContentTitle("Jarvis слушает «Джарвис»")
            .setContentText("Выключить: ☰ → «Мост и разрешения»").setContentIntent(open).setOngoing(true).build();
        try {
            startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
        } catch (Exception e) { // not allowed to start from here: the listener still runs while the screen is on
            android.util.Log.w("JarvisWake", "foreground start refused", e);
        }
        Wake.start(this, () -> JarvisService.show());
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        Wake.stop();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
