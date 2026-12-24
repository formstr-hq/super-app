package com.formstr.karm;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.content.ContextCompat;
import androidx.core.content.IntentCompat;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/**
 * Updates the phone app from Karm's GitHub releases. `src/karm/updates.ts` decides when.
 *
 * Android only installs an APK over this one if it's signed with the same key and has a higher
 * version code, so a tampered or older download is refused by the system. The first update asks
 * the person; after that Karm is its own installer and Android 12+ lets it update without asking.
 */
@CapacitorPlugin(name = "KarmUpdater")
public class KarmUpdaterPlugin extends Plugin {

    private static final String RELEASES = BuildConfig.KARM_RELEASES;
    private static final String FEED = RELEASES + "karm-updates/android.json";
    private static final String INSTALL_STATUS = "com.formstr.karm.INSTALL_STATUS";

    private final ExecutorService background = Executors.newSingleThreadExecutor();
    /** The newer version the feed told us about. Only used on the background thread. */
    private JSONObject found;
    private volatile PluginCall applying;
    private BroadcastReceiver statusReceiver;

    @Override
    public void load() {
        statusReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                onInstallStatus(intent);
            }
        };
        ContextCompat.registerReceiver(
            getContext(),
            statusReceiver,
            new IntentFilter(INSTALL_STATUS),
            ContextCompat.RECEIVER_NOT_EXPORTED
        );
        // The download this version came from has done its job.
        background.execute(() -> {
            if (versionCodeOf(apk()) <= BuildConfig.VERSION_CODE) apk().delete();
        });
    }

    @Override
    protected void handleOnDestroy() {
        getContext().unregisterReceiver(statusReceiver);
        background.shutdown();
    }

    @PluginMethod
    public void info(PluginCall call) {
        JSObject result = new JSObject();
        result.put("version", BuildConfig.VERSION_NAME);
        result.put("supported", BuildConfig.KARM_UPDATES);
        result.put("asksFirst", !canInstallQuietly());
        call.resolve(result);
    }

    @PluginMethod
    public void check(PluginCall call) {
        run(call, () -> {
            JSONObject latest = new JSONObject(new String(read(FEED), "UTF-8"));
            found = latest.getLong("versionCode") > BuildConfig.VERSION_CODE ? latest : null;
            JSObject result = new JSObject();
            result.put("version", found == null ? JSONObject.NULL : found.getString("version"));
            call.resolve(result);
        });
    }

    @PluginMethod
    public void download(PluginCall call) {
        run(call, () -> {
            fetchApk();
            call.resolve();
        });
    }

    /** Resolves when the person says no; after a successful install this app is gone. */
    @PluginMethod
    public void apply(PluginCall call) {
        run(call, () -> {
            fetchApk();
            applying = call;
            PackageInstaller installer = getContext().getPackageManager().getPackageInstaller();
            PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(
                PackageInstaller.SessionParams.MODE_FULL_INSTALL
            );
            params.setAppPackageName(getContext().getPackageName());
            params.setSize(apk().length());
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) params.setRequireUserAction(
                PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED
            );
            int id = installer.createSession(params);
            try (PackageInstaller.Session session = installer.openSession(id)) {
                try (InputStream in = new FileInputStream(apk()); OutputStream out = session.openWrite("karm", 0, apk().length())) {
                    copy(in, out);
                    session.fsync(out);
                }
                Intent status = new Intent(INSTALL_STATUS).setPackage(getContext().getPackageName());
                int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                // The system fills in the result.
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) flags |= PendingIntent.FLAG_MUTABLE;
                session.commit(PendingIntent.getBroadcast(getContext(), id, status, flags).getIntentSender());
            } catch (Exception e) {
                installer.abandonSession(id);
                throw e;
            }
        });
    }

    private void onInstallStatus(Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent question = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent.class);
            if (question != null && getActivity() != null) getActivity().startActivity(question);
            return;
        }
        PluginCall call = applying;
        applying = null;
        if (call == null) return;
        if (status == PackageInstaller.STATUS_SUCCESS || status == PackageInstaller.STATUS_FAILURE_ABORTED) {
            call.resolve();
        } else if (status == PackageInstaller.STATUS_FAILURE_CONFLICT || status == PackageInstaller.STATUS_FAILURE_INCOMPATIBLE) {
            call.reject("This copy was signed differently. Uninstall Karm and install the new version once.");
        } else {
            String why = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
            call.reject(why == null ? "Android refused the update" : why);
        }
    }

    /** Android 12+ lets an app update itself without asking once it's its own installer. */
    private boolean canInstallQuietly() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return false;
        PackageManager pm = getContext().getPackageManager();
        String self = getContext().getPackageName();
        try {
            return pm.canRequestPackageInstalls() && self.equals(pm.getInstallSourceInfo(self).getInstallingPackageName());
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }

    /** Not in the cache folder: Android empties that when the phone is nearly full. */
    private File apk() {
        return new File(getContext().getNoBackupFilesDir(), "update.apk");
    }

    /** Download the update that was found, unless it's already here. */
    private void fetchApk() throws Exception {
        if (found == null) throw new IOException("There is no update to download");
        String url = found.getString("url");
        if (!url.startsWith(RELEASES)) throw new IOException("Unexpected download address");
        if (versionCodeOf(apk()) != found.getLong("versionCode")) {
            File part = new File(getContext().getNoBackupFilesDir(), "update.apk.part");
            HttpURLConnection connection = open(url);
            try (InputStream in = connection.getInputStream(); OutputStream out = new FileOutputStream(part)) {
                copy(in, out);
            } finally {
                connection.disconnect();
            }
            if (versionCodeOf(part) != found.getLong("versionCode")) throw new IOException("The download is damaged");
            if (!part.renameTo(apk())) throw new IOException("Couldn't save the download");
        }
    }

    private long versionCodeOf(File file) {
        PackageInfo info = getContext().getPackageManager().getPackageArchiveInfo(file.getPath(), 0);
        return info == null ? -1 : PackageInfoCompat.getLongVersionCode(info);
    }

    private static HttpURLConnection open(String url) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setConnectTimeout(20_000);
        connection.setReadTimeout(30_000);
        if (connection.getResponseCode() != 200) throw new IOException("The update server answered " + connection.getResponseCode());
        return connection;
    }

    private static byte[] read(String url) throws IOException {
        HttpURLConnection connection = open(url);
        try (InputStream in = connection.getInputStream()) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            copy(in, out);
            return out.toByteArray();
        } finally {
            connection.disconnect();
        }
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        for (int n; (n = in.read(buffer)) > 0; ) out.write(buffer, 0, n);
    }

    private interface Work {
        void run() throws Exception;
    }

    private void run(PluginCall call, Work work) {
        background.execute(() -> {
            try {
                work.run();
            } catch (Exception e) {
                applying = null;
                call.reject(e.getMessage() == null ? e.toString() : e.getMessage());
            }
        });
    }
}
