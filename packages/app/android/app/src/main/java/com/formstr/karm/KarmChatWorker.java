package com.formstr.karm;

import android.content.Context;
import android.os.Bundle;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationManagerCompat;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Looks for new chat messages while Karm is closed, about every 15 minutes: the
 * most often Android allows. No server is needed for it, and no open connection.
 * Formstr's mail, polls and calendar apps do the same.
 */
public class KarmChatWorker extends Worker {

    private static final String WORK = "karm_chats";
    private static final int GIFT_WRAP = 1059;
    private static final int MAX_RELAYS = 6;
    private static final int MAX_EVENTS = 100;
    private static final long WAIT_S = 20;
    /** Karm is on the screen, and tells about them itself. */
    static volatile boolean karmIsOpen;
    /** Karm is unlocked, and tells about them for as long as it's kept running. */
    static volatile boolean karmIsLive;

    public KarmChatWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    static void schedule(Context context, boolean on) {
        WorkManager work = WorkManager.getInstance(context);
        if (!on) {
            work.cancelUniqueWork(WORK);
            return;
        }
        Constraints online = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
        work.enqueueUniquePeriodicWork(
            WORK,
            ExistingPeriodicWorkPolicy.KEEP,
            new PeriodicWorkRequest.Builder(KarmChatWorker.class, 15, TimeUnit.MINUTES).setConstraints(online).build()
        );
    }

    static long now() {
        return System.currentTimeMillis() / 1000;
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        if (karmIsOpen || (karmIsLive && KarmBackgroundService.running)) return Result.success();
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return Result.success();
        long started = now();
        JSONArray chats = KarmChats.read(context);
        Set<String> relays = new HashSet<>();
        Set<String> authors = new HashSet<>();
        long since = started;
        for (int i = 0; i < chats.length(); i++) {
            JSONObject chat = chats.optJSONObject(i);
            if (chat == null) continue;
            relays.addAll(KarmChats.strings(chat.optJSONArray("relays")));
            authors.addAll(KarmChats.strings(chat.optJSONArray("authors")));
            if (!chat.optString("renewed").isEmpty()) authors.add(chat.optString("renewed"));
            since = Math.min(since, chat.optLong("since", started));
        }
        if (authors.isEmpty() || relays.isEmpty()) return Result.success();

        Map<String, KarmChats.Found> found = new ConcurrentHashMap<>();
        if (!ask(relays, authors, since, found)) return Result.success();
        // It may have been opened meanwhile.
        if (karmIsOpen) return Result.success();
        List<KarmChats.News> all = KarmChats.take(context, found.values(), started);
        for (KarmChats.News news : all) {
            Bundle opens = new Bundle();
            opens.putString(KarmAlerts.EXTRA_PATH, news.path);
            // The same number as notifications.ts gives it, so that they replace each other.
            KarmAlerts.show(context, KarmAlerts.About.CHAT, news.key.hashCode(), news.name, news.text, opens);
        }
        return Result.success();
    }

    /** All relays at once. Whether any of them answered. */
    private boolean ask(Set<String> relays, Set<String> authors, long since, Map<String, KarmChats.Found> found) {
        String request;
        try {
            JSONObject filter = new JSONObject()
                .put("kinds", new JSONArray().put(GIFT_WRAP))
                .put("authors", new JSONArray(authors))
                .put("since", since)
                .put("limit", MAX_EVENTS);
            request = new JSONArray().put("REQ").put("karm").put(filter).toString();
        } catch (JSONException e) {
            return false;
        }
        OkHttpClient client = new OkHttpClient.Builder().connectTimeout(10, TimeUnit.SECONDS).build();
        int count = Math.min(relays.size(), MAX_RELAYS);
        CountDownLatch waiting = new CountDownLatch(count);
        Set<String> answered = ConcurrentHashMap.newKeySet();
        int asked = 0;
        for (String relay : relays) {
            if (asked++ == count) break;
            CountDownLatch once = new CountDownLatch(1);
            Runnable done = () -> {
                synchronized (once) {
                    if (once.getCount() == 0) return;
                    once.countDown();
                }
                waiting.countDown();
            };
            WebSocketListener listener = new WebSocketListener() {
                @Override
                public void onOpen(@NonNull WebSocket socket, @NonNull Response response) {
                    socket.send(request);
                }

                @Override
                public void onMessage(@NonNull WebSocket socket, @NonNull String text) {
                    try {
                        JSONArray message = new JSONArray(text);
                        String type = message.optString(0);
                        if (type.equals("EVENT")) {
                            JSONObject event = message.getJSONObject(2);
                            String id = event.getString("id");
                            found.put(id, new KarmChats.Found(id, event.getString("pubkey"), event.getLong("created_at")));
                        } else if (type.equals("EOSE") || type.equals("CLOSED")) {
                            if (type.equals("EOSE")) answered.add(relay);
                            socket.close(1000, null);
                            done.run();
                        }
                    } catch (JSONException e) {
                        // Not something a relay should send.
                    }
                }

                @Override
                public void onClosed(@NonNull WebSocket socket, int code, @NonNull String reason) {
                    done.run();
                }

                @Override
                public void onFailure(@NonNull WebSocket socket, @NonNull Throwable problem, Response response) {
                    done.run();
                }
            };
            try {
                client.newWebSocket(new Request.Builder().url(relay).build(), listener);
            } catch (IllegalArgumentException e) {
                done.run();
            }
        }
        try {
            waiting.await(WAIT_S, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        client.dispatcher().cancelAll();
        client.dispatcher().executorService().shutdown();
        return !answered.isEmpty();
    }
}
