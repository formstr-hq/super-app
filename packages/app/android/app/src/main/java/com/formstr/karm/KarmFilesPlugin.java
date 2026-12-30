package com.formstr.karm;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.MimeTypeMap;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Saves downloaded files piece by piece (`src/karm/saveFile.ts`): in Downloads, which needs no
 * permission from Android 10 on. Before that, in Karm's own folder, for the same reason.
 */
@CapacitorPlugin(name = "KarmFiles")
public class KarmFilesPlugin extends Plugin {

    private static class Open {

        OutputStream out;
        Uri uri;
        File file;
    }

    private interface Work {
        void run() throws Exception;
    }

    /** One at a time, so pieces are written in order. */
    private final ExecutorService background = Executors.newSingleThreadExecutor();
    /** Only used on the background thread. */
    private final Map<String, Open> open = new HashMap<>();

    @Override
    protected void handleOnDestroy() {
        background.execute(() -> {
            for (Open one : open.values()) discard(one);
            open.clear();
        });
        background.shutdown();
    }

    @PluginMethod
    public void begin(PluginCall call) {
        run(call, () -> {
            String name = safeName(call.getString("name", ""));
            Open one = new Open();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                // Android picks another name if this one is taken.
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                values.put(MediaStore.MediaColumns.MIME_TYPE, typeOf(name));
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                one.uri = resolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (one.uri == null) throw new IOException("Android can't save in Downloads.");
                one.out = resolver().openOutputStream(one.uri);
            } else {
                File folder = getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                one.file = new File(folder, name);
                for (int n = 1; !one.file.createNewFile(); n++) one.file = new File(folder, n + " " + name);
                one.out = new FileOutputStream(one.file);
            }
            String id = UUID.randomUUID().toString();
            open.put(id, one);
            JSObject result = new JSObject();
            result.put("id", id);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void write(PluginCall call) {
        run(call, () -> {
            find(call).out.write(Base64.decode(call.getString("data", ""), Base64.DEFAULT));
            call.resolve();
        });
    }

    @PluginMethod
    public void finish(PluginCall call) {
        run(call, () -> {
            Open one = find(call);
            one.out.close();
            if (one.uri != null) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                resolver().update(one.uri, values, null, null);
            }
            open.remove(call.getString("id"));
            JSObject result = new JSObject();
            result.put("where", one.uri != null ? "Downloads" : one.file.getPath());
            call.resolve(result);
        });
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        run(call, () -> {
            Open one = open.remove(call.getString("id"));
            if (one != null) discard(one);
            call.resolve();
        });
    }

    private Open find(PluginCall call) throws IOException {
        Open one = open.get(call.getString("id"));
        if (one == null) throw new IOException("This download was stopped.");
        return one;
    }

    private void discard(Open one) {
        try {
            one.out.close();
        } catch (IOException ignored) {
            // It's deleted next.
        }
        if (one.uri != null) resolver().delete(one.uri, null, null);
        else one.file.delete();
    }

    /** The name comes from another computer: only ever a plain file name here. */
    private static String safeName(String name) {
        String clean = name.replaceAll("[\\p{Cntrl}/\\\\:*?\"<>|]", "_").replaceAll("^[.\\s]+", "");
        if (clean.length() > 120) clean = clean.substring(clean.length() - 120);
        return clean.isEmpty() ? "download" : clean;
    }

    /** With the right type, a second one is called "cv (1).txt" and not "cv.txt (1)". */
    private static String typeOf(String name) {
        String ending = name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        String type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ending);
        return type != null ? type : "application/octet-stream";
    }

    private ContentResolver resolver() {
        return getContext().getContentResolver();
    }

    private void run(PluginCall call, Work work) {
        background.execute(() -> {
            try {
                work.run();
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }
}
