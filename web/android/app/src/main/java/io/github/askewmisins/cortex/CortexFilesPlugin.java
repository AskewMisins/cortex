package io.github.askewmisins.cortex;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.provider.DocumentsContract;
import androidx.activity.result.ActivityResult;
import androidx.documentfile.provider.DocumentFile;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Downloads for offline listening, into a folder the user picks (Android's folder picker; the app keeps permission to it).
 * pickFolder / getFolder / download / downloadInternal (covers, app-private) / remove / exists / list
 */
@CapacitorPlugin(name = "CortexFiles")
public class CortexFilesPlugin extends Plugin {
    private static final String PREFS = "cortex-files";
    private final ExecutorService io = Executors.newFixedThreadPool(2);

    private SharedPreferences prefs() { return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    private DocumentFile folder() {
        String u = prefs().getString("folder", null);
        if (u == null) return null;
        DocumentFile d = DocumentFile.fromTreeUri(getContext(), Uri.parse(u));
        return d != null && d.canWrite() ? d : null;
    }

    private JSObject folderInfo() {
        JSObject o = new JSObject();
        DocumentFile d = folder();
        if (d != null) { o.put("uri", d.getUri().toString()); o.put("name", d.getName()); }
        return o;
    }

    @PluginMethod
    public void getFolder(PluginCall call) { call.resolve(folderInfo()); }

    @PluginMethod
    public void pickFolder(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
        startActivityForResult(call, i, "folderPicked");
    }

    @ActivityCallback
    private void folderPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            call.resolve(folderInfo()); // cancelled: keep the old folder
            return;
        }
        Uri tree = result.getData().getData();
        getContext().getContentResolver().takePersistableUriPermission(tree,
            Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        prefs().edit().putString("folder", tree.toString()).apply();
        call.resolve(folderInfo());
    }

    // Stream a URL into a new file in the picked folder. Emits "progress" {key, done, total}.
    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url");
        String name = call.getString("fileName");
        String mime = call.getString("mime", "audio/mpeg");
        String key = call.getString("key", name);
        DocumentFile dir = folder();
        if (dir == null) { call.reject("NO_FOLDER"); return; }
        io.execute(() -> {
            DocumentFile out = null;
            try {
                // never overwrite: a file with this name may belong to another app (Android adds " (1)" itself)
                out = dir.createFile(mime, name);
                if (out == null) throw new Exception("Couldn't create the file");
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(15000); c.setReadTimeout(60000);
                int code = c.getResponseCode();
                if (code >= 400) throw new Exception("HTTP " + code);
                long total = c.getContentLengthLong(), done = 0, lastEmit = 0;
                try (InputStream in = c.getInputStream(); OutputStream os = getContext().getContentResolver().openOutputStream(out.getUri(), "w")) {
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        os.write(buf, 0, n);
                        done += n;
                        if (done - lastEmit > 512 * 1024) {
                            lastEmit = done;
                            JSObject p = new JSObject(); p.put("key", key); p.put("done", done); p.put("total", total);
                            notifyListeners("progress", p);
                        }
                    }
                }
                JSObject r = new JSObject();
                r.put("uri", out.getUri().toString());
                r.put("size", done);
                r.put("name", out.getName());
                call.resolve(r);
            } catch (Exception e) {
                if (out != null) out.delete();
                call.reject(e.getMessage() == null ? "Download failed" : e.getMessage());
            }
        });
    }

    // Small files (covers) into app-private storage. Returns {path}.
    @PluginMethod
    public void downloadInternal(PluginCall call) {
        String url = call.getString("url");
        String name = call.getString("name");
        io.execute(() -> {
            try {
                File dir = new File(getContext().getFilesDir(), "covers");
                dir.mkdirs();
                File f = new File(dir, name);
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(15000); c.setReadTimeout(30000);
                if (c.getResponseCode() >= 400) throw new Exception("HTTP " + c.getResponseCode());
                try (InputStream in = c.getInputStream(); OutputStream os = new FileOutputStream(f)) {
                    byte[] buf = new byte[32 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
                }
                JSObject r = new JSObject(); r.put("path", f.getAbsolutePath());
                call.resolve(r);
            } catch (Exception e) { call.reject(e.getMessage() == null ? "Download failed" : e.getMessage()); }
        });
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String uri = call.getString("uri");
        try {
            if (uri != null && uri.startsWith("/")) new File(uri).delete();
            else if (uri != null) DocumentsContract.deleteDocument(getContext().getContentResolver(), Uri.parse(uri));
        } catch (Exception ignored) { /* already gone */ }
        call.resolve();
    }

    @PluginMethod
    public void exists(PluginCall call) {
        String uri = call.getString("uri");
        boolean ok = false;
        try { DocumentFile f = DocumentFile.fromSingleUri(getContext(), Uri.parse(uri)); ok = f != null && f.exists(); } catch (Exception ignored) { }
        JSObject r = new JSObject(); r.put("exists", ok);
        call.resolve(r);
    }

    // Audio files in the folder (also ones not downloaded by Cortex): [{uri, name, size}]
    @PluginMethod
    public void list(PluginCall call) {
        DocumentFile dir = folder();
        JSArray arr = new JSArray();
        if (dir != null) io.execute(() -> {
            for (DocumentFile f : dir.listFiles()) {
                String n = f.getName();
                if (f.isFile() && n != null && n.matches("(?i).*\\.(mp3|m4a|aac|flac|ogg|opus|wav)$")) {
                    JSObject o = new JSObject();
                    o.put("uri", f.getUri().toString()); o.put("name", n); o.put("size", f.length());
                    arr.put(o);
                }
            }
            JSObject r = new JSObject(); r.put("files", arr);
            call.resolve(r);
        });
        else { JSObject r = new JSObject(); r.put("files", arr); call.resolve(r); }
    }
}
