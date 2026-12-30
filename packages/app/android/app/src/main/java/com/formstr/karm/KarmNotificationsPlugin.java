package com.formstr.karm;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;

/**
 * System notifications for agent updates, and the switch for the foreground
 * service that keeps the connection alive in the background.
 * `src/karm/notifications.ts` decides what and when.
 */
@CapacitorPlugin(
    name = "KarmNotifications",
    permissions = {
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class KarmNotificationsPlugin extends Plugin {

    private static final String CHANNEL_ID = "karm_agent";
    private static final String CHANNEL_NAME = "Agent updates";
    private static final String EXTRA_SESSION = "karm_notification_session";
    private static final String EXTRA_AGENT = "karm_notification_agent";
    private static final String EXTRA_TAP = "karm_notification_tap";
    private static final String PREFS = "karm_notifications";
    private static final String HANDLED_TAPS = "handled_taps";
    private static final int MAX_HANDLED_TAPS = 50;

    @Override
    public void load() {
        Intent intent = getActivity() == null ? null : getActivity().getIntent();
        handleTapIntent(intent);
        KarmListeningService.onTurnedOff = () -> notifyListeners("listeningTurnedOff", new JSObject(), true);
    }

    @Override
    protected void handleOnDestroy() {
        KarmListeningService.onTurnedOff = null;
        getContext().stopService(new Intent(getContext(), KarmListeningService.class));
    }

    private JSObject status() {
        JSObject result = new JSObject();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            // No permission to ask for here, but the person can still block Karm in Android's settings.
            boolean allowed = NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
            result.put("granted", allowed);
            result.put("state", allowed ? "granted" : "denied");
            return result;
        }
        PermissionState state = getPermissionState("notifications");
        boolean granted = state == PermissionState.GRANTED;
        result.put("granted", granted);
        result.put("state", granted ? "granted" : state == PermissionState.DENIED ? "denied" : "prompt");
        return result;
    }

    @PluginMethod
    public void getPermission(PluginCall call) {
        call.resolve(status());
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || getPermissionState("notifications") == PermissionState.GRANTED) {
            call.resolve(status());
            return;
        }
        requestPermissionForAlias("notifications", call, "notificationPermissionCallback");
    }

    @PermissionCallback
    private void notificationPermissionCallback(PluginCall call) {
        call.resolve(status());
    }

    @PluginMethod
    public void notify(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && getPermissionState("notifications") != PermissionState.GRANTED) {
            call.reject("Notifications are not allowed on this device.");
            return;
        }
        String title = call.getString("title");
        if (title == null || title.trim().isEmpty()) {
            call.reject("A notification needs a title.");
            return;
        }
        String body = call.getString("body", "");
        if (body == null) body = "";
        String sessionId = call.getString("sessionId");
        String agent = call.getString("agent");
        int notificationId = call.getInt("id", title.hashCode());

        Context context = getContext();
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                CHANNEL_NAME,
                NotificationManager.IMPORTANCE_HIGH
            );
            channel.setDescription("Updates from your agents on your computer");
            manager.createNotificationChannel(channel);
        }

        Intent launch = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        if (launch == null) launch = new Intent();
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (sessionId != null && !sessionId.isEmpty()) launch.putExtra(EXTRA_SESSION, sessionId);
        if (agent != null && !agent.isEmpty()) launch.putExtra(EXTRA_AGENT, agent);
        launch.putExtra(EXTRA_TAP, UUID.randomUUID().toString());
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pending = PendingIntent.getActivity(context, notificationId, launch, flags);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pending);
        NotificationManagerCompat.from(context).notify(notificationId, builder.build());
        call.resolve();
    }

    @PluginMethod
    public void dismiss(PluginCall call) {
        int notificationId = call.getInt("id", 0);
        if (notificationId != 0) {
            NotificationManagerCompat.from(getContext()).cancel(notificationId);
        }
        call.resolve();
    }

    @PluginMethod
    public void setBackground(PluginCall call) {
        switchService(call, KarmBackgroundService.class);
    }

    /** The microphone also works out of sight while this service runs. */
    @PluginMethod
    public void setListening(PluginCall call) {
        switchService(call, KarmListeningService.class);
    }

    private void switchService(PluginCall call, Class<?> service) {
        boolean active = call.getBoolean("active", false);
        Context context = getContext();
        Intent intent = new Intent(context, service);
        boolean running = false;
        try {
            if (active) {
                ContextCompat.startForegroundService(context, intent);
                running = true;
            } else {
                context.stopService(intent);
            }
        } catch (Exception e) {
            // Android 12+ may refuse starting a foreground service from the background.
            running = false;
        }
        JSObject result = new JSObject();
        result.put("active", running);
        call.resolve(result);
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        handleTapIntent(intent);
    }

    /**
     * After killing Karm, Android starts it again with the intent that first
     * opened it, so an old tap comes back. Remember the ones already handled.
     */
    private boolean firstTime(String tap) {
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String saved = prefs.getString(HANDLED_TAPS, "");
        List<String> taps = new ArrayList<>(Arrays.asList(saved.split(",")));
        if (taps.contains(tap)) return false;
        taps.add(tap);
        if (taps.size() > MAX_HANDLED_TAPS) taps = taps.subList(taps.size() - MAX_HANDLED_TAPS, taps.size());
        prefs.edit().putString(HANDLED_TAPS, String.join(",", taps)).apply();
        return true;
    }

    private void handleTapIntent(Intent intent) {
        if (intent == null) return;
        String sessionId = intent.getStringExtra(EXTRA_SESSION);
        if (sessionId == null || sessionId.isEmpty()) return;
        String agent = intent.getStringExtra(EXTRA_AGENT);
        String tap = intent.getStringExtra(EXTRA_TAP);
        intent.removeExtra(EXTRA_SESSION);
        intent.removeExtra(EXTRA_AGENT);
        intent.removeExtra(EXTRA_TAP);
        if (tap != null && !firstTime(tap)) return;
        JSObject data = new JSObject();
        data.put("sessionId", sessionId);
        if (agent != null && !agent.isEmpty()) data.put("agent", agent);
        // Kept until the page listens: Android may deliver a tap while Karm is still starting.
        notifyListeners("notificationTap", data, true);
    }
}
