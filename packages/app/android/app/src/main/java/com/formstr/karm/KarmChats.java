package com.formstr.karm;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * What the phone knows about the projects' chats while Karm is closed: their
 * names and where their messages are on the relays. Not their keys, so it can
 * tell that something was written, but not what.
 */
final class KarmChats {

    private static final String PREFS = "karm_chats";
    private static final String CHATS = "chats";
    private static final String SEEN = "seen";
    private static final int MAX_SEEN = 300;
    /** Relays may get a message a little after it was written. */
    static final long LATE_S = 120;

    /** One event from a relay, as far as it matters here. */
    static final class Found {

        final String id, author;
        final long at;

        Found(String id, String author, long at) {
            this.id = id;
            this.author = author;
            this.at = at;
        }
    }

    /** What to tell about one chat. */
    static final class News {

        final String key, name, path, text;

        News(String key, String name, String path, String text) {
            this.key = key;
            this.name = name;
            this.path = path;
            this.text = text;
        }
    }

    private KarmChats() {}

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static JSONArray array(SharedPreferences prefs, String name) {
        try {
            return new JSONArray(prefs.getString(name, "[]"));
        } catch (JSONException e) {
            return new JSONArray();
        }
    }

    static synchronized JSONArray read(Context context) {
        return array(prefs(context), CHATS);
    }

    /** From Karm, which has shown everything until now. */
    static synchronized void watch(Context context, JSONArray chats, long now) throws JSONException {
        JSONArray before = read(context);
        for (int i = 0; i < chats.length(); i++) {
            JSONObject chat = chats.getJSONObject(i);
            chat.put("since", now);
            for (int j = 0; j < before.length(); j++) {
                JSONObject old = before.getJSONObject(j);
                if (old.optString("key").equals(chat.getString("key"))) chat.put("since", old.optLong("since", now));
            }
        }
        prefs(context).edit().putString(CHATS, chats.toString()).apply();
    }

    /** Karm told about this chat itself; with null, about all of them. */
    static synchronized void told(Context context, String key, long now) {
        JSONArray chats = read(context);
        try {
            for (int i = 0; i < chats.length(); i++) {
                JSONObject chat = chats.getJSONObject(i);
                if (key == null || key.equals(chat.optString("key"))) chat.put("since", now);
            }
        } catch (JSONException e) {
            return;
        }
        prefs(context).edit().putString(CHATS, chats.toString()).apply();
    }

    /** What is new in what the relays gave, and remember it. */
    static synchronized List<News> take(Context context, Collection<Found> found, long started) {
        SharedPreferences prefs = prefs(context);
        JSONArray chats = array(prefs, CHATS);
        List<String> seen = new ArrayList<>();
        JSONArray saved = array(prefs, SEEN);
        for (int i = 0; i < saved.length(); i++) seen.add(saved.optString(i));
        List<News> news = newsIn(chats, found, seen, started);
        if (seen.size() > MAX_SEEN) seen = seen.subList(seen.size() - MAX_SEEN, seen.size());
        prefs.edit().putString(CHATS, chats.toString()).putString(SEEN, new JSONArray(seen).toString()).apply();
        return news;
    }

    /** Changes `chats` and `seen` to what is known afterwards. */
    static List<News> newsIn(JSONArray chats, Collection<Found> found, List<String> seen, long started) {
        List<News> news = new ArrayList<>();
        Set<String> known = new HashSet<>(seen);
        for (int i = 0; i < chats.length(); i++) {
            JSONObject chat = chats.optJSONObject(i);
            if (chat == null) continue;
            Set<String> authors = strings(chat.optJSONArray("authors"));
            long since = chat.optLong("since", started);
            int count = 0;
            boolean renewed = false;
            for (Found event : found) {
                if (event.at <= since || known.contains(event.id)) continue;
                boolean renews = event.author.equals(chat.optString("renewed"));
                if (!renews && !authors.contains(event.author)) continue;
                known.add(event.id);
                seen.add(event.id);
                if (renews) renewed = true;
                else count++;
            }
            try {
                chat.put("since", Math.max(since, started - LATE_S));
            } catch (JSONException e) {
                continue;
            }
            String text = count == 1 ? "1 new message" : count + " new messages";
            // From now on the messages are where only Karm can find them.
            if (renewed) text = (count > 0 ? text + ". " : "") + "Open Karm to keep getting this chat’s news.";
            if (count > 0 || renewed) news.add(
                new News(chat.optString("key"), chat.optString("name"), chat.optString("path"), text)
            );
        }
        return news;
    }

    static Set<String> strings(JSONArray array) {
        Set<String> all = new HashSet<>();
        for (int i = 0; array != null && i < array.length(); i++) {
            String one = array.optString(i);
            if (!one.isEmpty()) all.add(one);
        }
        return all;
    }
}
