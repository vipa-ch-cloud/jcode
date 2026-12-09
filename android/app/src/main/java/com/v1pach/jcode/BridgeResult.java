package com.v1pach.jcode;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;

/** Termux reports here when the bridge command ends, which for a running bridge means it failed. */
public class BridgeResult extends BroadcastReceiver {
    static volatile String lastError;

    @Override
    public void onReceive(Context context, Intent intent) {
        Bundle r = intent.getBundleExtra("result");
        if (r == null) return;
        String text = r.getString("stderr", "").trim();
        if (text.isEmpty()) text = r.getString("errmsg", "").trim();
        if (text.isEmpty()) text = "мост завершился с кодом " + r.getInt("exitCode", -1);
        lastError = text.length() > 600 ? text.substring(text.length() - 600) : text;
    }
}
