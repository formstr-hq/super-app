package com.formstr.karm;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

public class KarmChatsTest {

    private static final long NOW = 10_000;
    private final List<String> seen = new ArrayList<>();

    private static JSONObject chat(String name) throws Exception {
        return new JSONObject()
            .put("key", name)
            .put("name", name)
            .put("path", "/projects/" + name)
            .put("authors", new JSONArray().put("at-" + name))
            .put("renewed", "new-" + name)
            .put("since", 9_000);
    }

    private static KarmChats.Found event(String id, String author, long at) {
        return new KarmChats.Found(id, author, at);
    }

    @Test
    public void countsWhatIsNewInEachChat() throws Exception {
        JSONArray chats = new JSONArray().put(chat("Launch")).put(chat("Design"));
        List<KarmChats.News> news = KarmChats.newsIn(
            chats,
            List.of(
                event("1", "at-Launch", 9_500),
                event("2", "at-Launch", 9_600),
                event("3", "at-Launch", 9_000), // shown in Karm already
                event("4", "someone else", 9_700)
            ),
            seen,
            NOW
        );
        assertEquals(1, news.size());
        assertEquals("Launch", news.get(0).name);
        assertEquals("/projects/Launch", news.get(0).path);
        assertEquals("2 new messages", news.get(0).text);
    }

    @Test
    public void tellsAboutEachMessageOnce() throws Exception {
        JSONArray chats = new JSONArray().put(chat("Launch"));
        KarmChats.Found recent = event("1", "at-Launch", NOW - 5);
        assertEquals("1 new message", KarmChats.newsIn(chats, List.of(recent), seen, NOW).get(0).text);
        // The next look goes back a little, for what reached the relays late.
        KarmChats.Found late = event("2", "at-Launch", NOW - 60);
        assertEquals("1 new message", KarmChats.newsIn(chats, List.of(recent, late), seen, NOW + 900).get(0).text);
        assertTrue(KarmChats.newsIn(chats, List.of(recent, late), seen, NOW + 1_800).isEmpty());
    }

    @Test
    public void saysWhenItCanNoLongerFollowAChat() throws Exception {
        JSONArray chats = new JSONArray().put(chat("Launch"));
        List<KarmChats.News> news = KarmChats.newsIn(chats, List.of(event("1", "new-Launch", 9_500)), seen, NOW);
        assertTrue(news.get(0).text.startsWith("Open Karm"));
    }
}
