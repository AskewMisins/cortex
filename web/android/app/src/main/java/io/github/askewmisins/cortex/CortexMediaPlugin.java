package io.github.askewmisins.cortex;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Bridge between the web player (player.js) and the Android music service.
 * JS -> update({title, artist, album, artwork, playing, position, duration}) / stop()
 * native -> "action" events {action: play|pause|next|previous|seekto|stop, seekTime}
 */
@CapacitorPlugin(name = "CortexMedia")
public class CortexMediaPlugin extends Plugin {
    static CortexMediaPlugin instance;

    private final Handler main = new Handler(Looper.getMainLooper());
    private Runnable watcher;

    // Headphones unplugged / Bluetooth gone: treat as the user's pause (never resume out of the phone speaker).
    private final BroadcastReceiver noisy = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) { stopWatch(); emit("noisy", null); }
    };

    @Override
    public void load() {
        instance = this;
        getContext().registerReceiver(noisy, new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY));
    }

    /**
     * Another app's sound paused us (e.g. a voice assistant or a video). Wait until we've seen that other sound play and then
     * go quiet, then tell the web player to resume. Gives up after 20 s if no other sound shows up, or after 20 min.
     */
    @PluginMethod
    public void watchResume(PluginCall call) {
        stopWatch();
        AudioManager am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        final long start = android.os.SystemClock.elapsedRealtime();
        final boolean[] seenOther = { false };
        final int[] quiet = { 0 };
        watcher = new Runnable() {
            @Override public void run() {
                long t = android.os.SystemClock.elapsedRealtime() - start;
                boolean active = Build.VERSION.SDK_INT >= 26 ? !am.getActivePlaybackConfigurations().isEmpty() : am.isMusicActive();
                if (active) { seenOther[0] = true; quiet[0] = 0; }
                else if (seenOther[0] && ++quiet[0] >= 2) { watcher = null; emit("resume", null); return; }
                if ((!seenOther[0] && t > 20_000) || t > 20 * 60_000) { watcher = null; return; }
                main.postDelayed(this, 1000);
            }
        };
        main.postDelayed(watcher, 1000);
        call.resolve();
    }

    @PluginMethod
    public void cancelResume(PluginCall call) { stopWatch(); call.resolve(); }

    private void stopWatch() { if (watcher != null) { main.removeCallbacks(watcher); watcher = null; } }

    static void emit(String action, Double seekTime) {
        if (instance == null) return;
        JSObject o = new JSObject();
        o.put("action", action);
        if (seekTime != null) o.put("seekTime", seekTime);
        instance.notifyListeners("action", o);
    }

    static void emitText(String action, String text) {
        if (instance == null) return;
        JSObject o = new JSObject();
        o.put("action", action);
        o.put("text", text);
        instance.notifyListeners("action", o);
    }

    // Android Auto asks for a list: the web player answers with browseResult(requestId, items)
    static void emitBrowse(int requestId, String parentId) {
        if (instance == null) return;
        JSObject o = new JSObject();
        o.put("requestId", requestId);
        o.put("parentId", parentId);
        instance.notifyListeners("browse", o);
    }

    @PluginMethod
    public void browseResult(PluginCall call) {
        Integer id = call.getInt("requestId");
        com.getcapacitor.JSArray items = call.getArray("items");
        if (id != null) MediaPlaybackService.deliverBrowse(id, items == null ? "[]" : items.toString());
        call.resolve();
    }

    @PluginMethod
    public void update(PluginCall call) {
        Intent i = new Intent(getContext(), MediaPlaybackService.class);
        i.setAction(MediaPlaybackService.ACTION_UPDATE);
        i.putExtra("title", call.getString("title", ""));
        i.putExtra("artist", call.getString("artist", ""));
        i.putExtra("album", call.getString("album", ""));
        i.putExtra("artwork", call.getString("artwork", ""));
        i.putExtra("playing", call.getBoolean("playing", false));
        i.putExtra("position", call.getDouble("position", 0.0));
        i.putExtra("duration", call.getDouble("duration", 0.0));
        try {
            if (Build.VERSION.SDK_INT >= 26) getContext().startForegroundService(i); else getContext().startService(i);
            call.resolve();
        } catch (Exception e) {
            // Android won't start a foreground service from the background in some cases; the next update retries.
            call.reject(e.getMessage());
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getContext().stopService(new Intent(getContext(), MediaPlaybackService.class));
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        stopWatch();
        try { getContext().unregisterReceiver(noisy); } catch (Exception ignored) { }
        getContext().stopService(new Intent(getContext(), MediaPlaybackService.class));
        instance = null;
    }
}
