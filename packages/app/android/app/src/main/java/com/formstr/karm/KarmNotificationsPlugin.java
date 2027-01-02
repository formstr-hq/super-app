package com.formstr.karm;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.WebView;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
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
import org.json.JSONArray;
import org.json.JSONException;

/**
 * System notifications for agent updates and chats, and the switch for the foreground
 * service that keeps the connection alive in the background.
 * `src/karm/notifications.ts` decides what and when.
 */
@CapacitorPlugin(
    name = "KarmNotifications",
    permissions = {
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }),
        @Permission(alias = "localNetwork", strings = { KarmNotificationsPlugin.LOCAL_NETWORK })
    }
)
public class KarmNotificationsPlugin extends Plugin {

    static final String LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK";
    private static final int ANDROID_17 = 37;

    /** By then Android has told the page that it's out of sight. */
    private static final long HIDDEN_AFTER_MS = 1_000;

    private static final String PREFS = "karm_notifications";
    private static final String HANDLED_TAPS = "handled_taps";
    private static final int MAX_HANDLED_TAPS = 50;

    @Override
    public void load() {
        Intent intent = getActivity() == null ? null : getActivity().getIntent();
        handleTapIntent(intent);
        KarmListeningService.onTurnedOff = () -> notifyListeners("listeningTurnedOff", new JSObject(), true);
        KarmDeclineReceiver.onDeclined = () -> notifyListeners("callDeclined", new JSObject());
    }

    @Override
    protected void handleOnDestroy() {
        KarmListeningService.onTurnedOff = null;
        KarmDeclineReceiver.onDeclined = null;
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

    /**
     * From Android 17 on, an app may not reach anything on the same Wi-Fi without
     * asking. A call between two people there couldn't connect. Whatever the
     * answer, calls with people elsewhere work.
     */
    @PluginMethod
    public void allowLocalNetwork(PluginCall call) {
        if (Build.VERSION.SDK_INT < ANDROID_17 || getPermissionState("localNetwork") == PermissionState.GRANTED) call.resolve();
        else requestPermissionForAlias("localNetwork", call, "localNetworkCallback");
    }

    @PermissionCallback
    private void localNetworkCallback(PluginCall call) {
        call.resolve();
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

        String path = call.getString("path");
        String chat = call.getString("chat");
        Bundle opens = new Bundle();
        if (sessionId != null && !sessionId.isEmpty()) opens.putString(KarmAlerts.EXTRA_SESSION, sessionId);
        if (agent != null && !agent.isEmpty()) opens.putString(KarmAlerts.EXTRA_AGENT, agent);
        if (path != null && !path.isEmpty()) opens.putString(KarmAlerts.EXTRA_PATH, path);
        KarmAlerts.About about = KarmAlerts.About.AGENT;
        if (chat != null) about = KarmAlerts.About.CHAT;
        if (Boolean.TRUE.equals(call.getBoolean("ring", false))) about = KarmAlerts.About.CALL;
        KarmAlerts.show(getContext(), about, notificationId, title, body, opens);
        if (chat != null) KarmChats.told(getContext(), chat, KarmChatWorker.now());
        call.resolve();
    }

    /** The chats to look at while Karm is closed. An empty list: it stops looking. */
    @PluginMethod
    public void watchChats(PluginCall call) {
        try {
            KarmChatWorker.karmIsLive = Boolean.TRUE.equals(call.getBoolean("live", false));
            JSArray given = call.getArray("chats");
            if (given == null) {
                call.resolve();
                return;
            }
            JSONArray chats = new JSONArray(given.toString());
            KarmChats.watch(getContext(), chats, KarmChatWorker.now());
            KarmChatWorker.schedule(getContext(), chats.length() > 0);
            call.resolve();
        } catch (JSONException e) {
            call.reject("These aren't chats.");
        }
    }

    @Override
    protected void handleOnResume() {
        KarmChatWorker.karmIsOpen = true;
    }

    /**
     * A minute after a page goes out of sight, Android's web view stops it, and
     * then neither messages nor calls arrive. So it isn't told while Karm should
     * stay connected. The page hears the truth another way (realVisibility.ts).
     */
    @Override
    protected void handleOnStop() {
        if (!KarmBackgroundService.running) return;
        WebView page = getBridge().getWebView();
        page.postDelayed(
            () -> {
                if (!KarmChatWorker.karmIsOpen) page.dispatchWindowVisibilityChanged(View.VISIBLE);
            },
            HIDDEN_AFTER_MS
        );
    }

    /** Until now everything was shown in Karm. */
    @Override
    protected void handleOnPause() {
        KarmChatWorker.karmIsOpen = false;
        KarmChats.told(getContext(), null, KarmChatWorker.now());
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
        String sessionId = intent.getStringExtra(KarmAlerts.EXTRA_SESSION);
        String path = intent.getStringExtra(KarmAlerts.EXTRA_PATH);
        if ((sessionId == null || sessionId.isEmpty()) && path == null) return;
        String agent = intent.getStringExtra(KarmAlerts.EXTRA_AGENT);
        String tap = intent.getStringExtra(KarmAlerts.EXTRA_TAP);
        intent.removeExtra(KarmAlerts.EXTRA_SESSION);
        intent.removeExtra(KarmAlerts.EXTRA_AGENT);
        intent.removeExtra(KarmAlerts.EXTRA_PATH);
        intent.removeExtra(KarmAlerts.EXTRA_TAP);
        if (tap != null && !firstTime(tap)) return;
        JSObject data = new JSObject();
        if (sessionId != null) data.put("sessionId", sessionId);
        if (agent != null && !agent.isEmpty()) data.put("agent", agent);
        if (path != null) data.put("path", path);
        // Kept until the page listens: Android may deliver a tap while Karm is still starting.
        notifyListeners("notificationTap", data, true);
    }
}
