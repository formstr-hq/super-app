package com.formstr.karm;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import androidx.core.app.NotificationManagerCompat;

/** "Decline" in the notification of a call: it stops ringing, also in Karm. */
public class KarmDeclineReceiver extends BroadcastReceiver {

    static final String EXTRA_ID = "id";
    static Runnable onDeclined;

    @Override
    public void onReceive(Context context, Intent intent) {
        NotificationManagerCompat.from(context).cancel(intent.getIntExtra(EXTRA_ID, 0));
        if (onDeclined != null) onDeclined.run();
    }
}
