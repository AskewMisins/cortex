package io.github.askewmisins.cortex;

import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.os.StatFs;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

// "Report a problem": phone facts, the last crash, and opening Cortex's GitHub page in the browser.
// Everything stays on the phone (one small file in the app's own storage). The app's JavaScript cleans every text
// before it is shown (report-core.mjs), so nothing here needs to be private-safe on its own.
@CapacitorPlugin(name = "CortexReport")
public class CortexReportPlugin extends Plugin {
    private static final String GITHUB = "https://github.com/AskewMisins/cortex";
    private static volatile boolean installed = false;

    private static File crashFile(Context c) { return new File(c.getFilesDir(), "last-crash.json"); }

    private static void save(Context c, JSONObject o) {
        try (FileOutputStream out = new FileOutputStream(crashFile(c))) {
            out.write(o.toString().getBytes(StandardCharsets.UTF_8));
        } catch (Exception ignored) { }
    }

    // Write down an app crash, then let Android handle it as usual. Called from MainActivity and the playback service.
    public static void install(Context context) {
        if (installed) return;
        installed = true;
        final Context app = context.getApplicationContext();
        final Thread.UncaughtExceptionHandler before = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((thread, e) -> {
            try {
                JSONObject o = new JSONObject();
                o.put("kind", "java");
                o.put("t", System.currentTimeMillis());
                o.put("type", e.getClass().getName());
                o.put("msg", String.valueOf(e.getMessage()));
                JSONArray frames = new JSONArray();
                StackTraceElement[] st = e.getStackTrace();
                for (int i = 0; i < Math.min(8, st.length); i++) {
                    frames.put(st[i].getClassName() + "." + st[i].getMethodName() + " (line " + st[i].getLineNumber() + ")");
                }
                o.put("frames", frames);
                Throwable cause = e.getCause();
                if (cause != null) o.put("cause", cause.getClass().getName() + ": " + cause.getMessage());
                save(app, o);
            } catch (Exception ignored) { }
            if (before != null) before.uncaughtException(thread, e);
        });
    }

    @Override
    public void load() {
        install(getContext());
        // the page engine (WebView) died: out of memory or a crash inside it.
        // Added a moment later: Capacitor replaces its listener list after it has loaded the plugins (Bridge.Builder.create),
        // so a listener added straight away in load() is thrown away and never called.
        bridge.getWebView().post(() -> bridge.addWebViewListener(gone));
    }

    private final WebViewListener gone = new WebViewListener() {
        @Override
        public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
            try {
                JSONObject o = new JSONObject();
                o.put("kind", "webview");
                o.put("t", System.currentTimeMillis());
                o.put("didCrash", detail.didCrash());
                save(getContext(), o);
            } catch (Exception ignored) { }
            return false;
        }
    };

    @PluginMethod
    public void getInfo(PluginCall call) {
        Context c = getContext();
        JSObject o = new JSObject();
        o.put("model", Build.MANUFACTURER + " " + Build.MODEL);
        o.put("android", Build.VERSION.RELEASE);
        o.put("sdk", Build.VERSION.SDK_INT);
        try {
            PackageInfo wv = WebView.getCurrentWebViewPackage();
            if (wv != null) o.put("webview", wv.versionName);
        } catch (Exception ignored) { }
        try {
            PackageInfo pi = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            o.put("appVersion", pi.versionName);
        } catch (Exception ignored) { }
        ActivityManager am = (ActivityManager) c.getSystemService(Context.ACTIVITY_SERVICE);
        try {
            ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
            am.getMemoryInfo(mi);
            o.put("memFree", mi.availMem);
            o.put("memTotal", mi.totalMem);
            o.put("lowMemory", mi.lowMemory);
        } catch (Exception ignored) { }
        try {
            StatFs fs = new StatFs(c.getFilesDir().getPath());
            o.put("storageFree", fs.getAvailableBytes());
            o.put("storageTotal", fs.getTotalBytes());
        } catch (Exception ignored) { }
        try {
            File f = crashFile(c);
            if (f.exists()) o.put("crash", new JSObject(new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8)));
        } catch (Exception ignored) { }
        JSArray exits = new JSArray();
        if (Build.VERSION.SDK_INT >= 30) {
            try {
                List<ApplicationExitInfo> list = am.getHistoricalProcessExitReasons(c.getPackageName(), 0, 15);
                String own = c.getApplicationInfo().processName;
                for (ApplicationExitInfo e : list) {
                    // Android also lists its own WebView helper processes here: keep only Cortex's own.
                    if (own != null && !own.equals(e.getProcessName())) continue;
                    JSObject x = new JSObject();
                    x.put("t", e.getTimestamp());
                    x.put("reason", reason(e.getReason()));
                    if (e.getDescription() != null) x.put("desc", e.getDescription());
                    exits.put(x);
                    if (exits.length() >= 5) break;
                }
            } catch (Exception ignored) { }
        }
        o.put("exits", exits);
        call.resolve(o);
    }

    private static String reason(int r) {
        switch (r) {
            case ApplicationExitInfo.REASON_CRASH: return "crash";
            case ApplicationExitInfo.REASON_CRASH_NATIVE: return "native crash";
            case ApplicationExitInfo.REASON_ANR: return "not responding";
            case ApplicationExitInfo.REASON_LOW_MEMORY: return "closed by the phone (low memory)";
            case ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE: return "closed by the phone (used too much)";
            case ApplicationExitInfo.REASON_EXIT_SELF: return "closed itself";
            case ApplicationExitInfo.REASON_SIGNALED: return "stopped by the system";
            case ApplicationExitInfo.REASON_USER_REQUESTED: return "closed by the user";
            case ApplicationExitInfo.REASON_USER_STOPPED: return "force-stopped by the user";
            case ApplicationExitInfo.REASON_PERMISSION_CHANGE: return "closed after a permission change";
            case ApplicationExitInfo.REASON_DEPENDENCY_DIED: return "closed because something it needs stopped";
            case ApplicationExitInfo.REASON_INITIALIZATION_FAILURE: return "failed to start";
            case ApplicationExitInfo.REASON_FREEZER: return "frozen by the system";
            case 15: return "closed because the app was switched off or changed";
            case 16: return "closed for an app update";
            default: return "other";
        }
    }

    @PluginMethod
    public void clearCrash(PluginCall call) {
        //noinspection ResultOfMethodCallIgnored
        crashFile(getContext()).delete();
        call.resolve();
    }

    // Only Cortex's own GitHub pages: the app never opens any other address from here.
    @PluginMethod
    public void openUrl(PluginCall call) {
        String url = call.getString("url", "");
        if (!(url.equals(GITHUB) || url.startsWith(GITHUB + "/"))) { call.reject("Not a Cortex page"); return; }
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception e) {
            call.reject("No browser");
        }
    }
}
