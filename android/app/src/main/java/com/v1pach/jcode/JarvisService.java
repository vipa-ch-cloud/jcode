package com.v1pach.jcode;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.service.voice.VoiceInteractionService;

/** The system assistant: Android keeps it bound while JCode is selected, so it can wait for its name. */
public class JarvisService extends VoiceInteractionService {
    private static JarvisService active;

    static boolean wakeWanted(Context c) {
        return c.getSharedPreferences("jcode", 0).getBoolean("wake", true);
    }

    /** Applies the switch or a freshly granted permission. */
    static void refresh() {
        if (active != null) active.listen();
    }

    @Override
    public void onReady() {
        super.onReady();
        active = this;
        listen();
    }

    /** Opens the assistant sheet; called by the wake word from its own thread. */
    static void show() {
        if (active != null) active.showSession(new Bundle(), 0);
    }

    private void listen() {
        Intent service = new Intent(this, WakeService.class);
        if (wakeWanted(this) && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            try {
                startForegroundService(service);
            } catch (Exception e) {
                Wake.start(this, JarvisService::show); // no foreground service allowed: listen while the screen is on
            }
        } else {
            stopService(service);
            Wake.stop();
        }
    }

    @Override
    public void onShutdown() {
        active = null;
        Wake.stop();
        super.onShutdown();
    }
}
