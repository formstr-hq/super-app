package com.formstr.karm;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Bundle;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import java.util.UUID;

/** Puts together Karm's system notifications, also while Karm itself isn't running. */
final class KarmAlerts {

    static final String EXTRA_SESSION = "karm_notification_session";
    static final String EXTRA_AGENT = "karm_notification_agent";
    static final String EXTRA_PATH = "karm_notification_path";
    static final String EXTRA_TAP = "karm_notification_tap";

    /** Each can be turned off by itself in Android's settings. */
    enum About {
        AGENT("karm_agent", "Agent updates", "Updates from your agents on your computer"),
        CHAT("karm_chat", "Chat messages", "New messages in your projects' chats"),
        CALL("karm_calls", "Calls", "Rings when someone starts a call in a project's chat");

        final String id, name, description;

        About(String id, String name, String description) {
            this.id = id;
            this.name = name;
            this.description = description;
        }
    }

    private static final long RING_MS = 30_000;

    private KarmAlerts() {}

    static void show(Context context, About about, int id, String title, String body, Bundle opens) {
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        NotificationChannel channel = new NotificationChannel(about.id, about.name, NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription(about.description);
        if (about == About.CALL) {
            channel.setSound(
                RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build()
            );
            channel.enableVibration(true);
        }
        manager.createNotificationChannel(channel);

        Intent launch = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        if (launch == null) launch = new Intent();
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        launch.putExtras(opens);
        launch.putExtra(EXTRA_TAP, UUID.randomUUID().toString());
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent open = PendingIntent.getActivity(context, id, launch, flags);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, about.id)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(open);
        if (about == About.CHAT) builder.setCategory(NotificationCompat.CATEGORY_MESSAGE);
        if (about == About.CALL) {
            Intent decline = new Intent(context, KarmDeclineReceiver.class).putExtra(KarmDeclineReceiver.EXTRA_ID, id);
            builder
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setTimeoutAfter(RING_MS)
                .addAction(0, "Decline", PendingIntent.getBroadcast(context, id, decline, flags))
                .addAction(0, "Join", open);
        }
        Notification notification = builder.build();
        // Rings until it's answered or goes away.
        if (about == About.CALL) notification.flags |= Notification.FLAG_INSISTENT;
        NotificationManagerCompat.from(context).notify(id, notification);
    }
}
