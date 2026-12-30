package io.github.askewmisins.cortex;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Build;
import android.os.Handler;
import android.os.Bundle;
import android.support.v4.media.MediaBrowserCompat;
import android.support.v4.media.MediaDescriptionCompat;
import android.os.Looper;
import android.support.v4.media.MediaMetadataCompat;
import android.support.v4.media.session.MediaSessionCompat;
import android.support.v4.media.session.PlaybackStateCompat;
import androidx.core.app.NotificationCompat;
import androidx.media.MediaBrowserServiceCompat;
import androidx.media.session.MediaButtonReceiver;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Foreground music service: keeps Cortex alive while it plays in the background, owns the Android media session
 * (notification with cover, lock screen, headphone/Bluetooth/car buttons) and forwards button presses to the web player.
 * The audio itself still plays in the WebView.
 */
/**
 * Also a MediaBrowserService: Android Auto (and other media browsers) list Cortex's content through it. The lists
 * come from the web player (CortexMedia "browse" event -> browseResult), so the app has to be running.
 */
public class MediaPlaybackService extends MediaBrowserServiceCompat {
    static MediaPlaybackService instance;
    private static final AtomicInteger reqIds = new AtomicInteger(1);
    private final Map<Integer, Result<List<MediaBrowserCompat.MediaItem>>> pending = new ConcurrentHashMap<>();
    private boolean foreground;
    static final String ACTION_UPDATE = "io.github.askewmisins.cortex.UPDATE";
    private static final String CHANNEL = "playback";
    private static final int NOTIF_ID = 1;

    private MediaSessionCompat session;
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private String title = "", artist = "", album = "", artworkUrl = "";
    private Bitmap artwork;
    private boolean playing;
    private double position, duration;
    private long positionAt;

    @Override
    public void onCreate() {
        super.onCreate();
        CortexReportPlugin.install(this); // crashes while playing in the background (car, screen off)
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Playback", NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            getSystemService(NotificationManager.class).createNotificationChannel(ch);
        }
        session = new MediaSessionCompat(this, "Cortex");
        session.setCallback(new MediaSessionCompat.Callback() {
            @Override public void onPlay() { CortexMediaPlugin.emit("play", null); }
            @Override public void onPause() { CortexMediaPlugin.emit("pause", null); }
            @Override public void onSkipToNext() { CortexMediaPlugin.emit("next", null); }
            @Override public void onSkipToPrevious() { CortexMediaPlugin.emit("previous", null); }
            @Override public void onSeekTo(long pos) { CortexMediaPlugin.emit("seekto", pos / 1000.0); }
            @Override public void onStop() { CortexMediaPlugin.emit("pause", null); }
            @Override public void onPlayFromMediaId(String mediaId, Bundle extras) { CortexMediaPlugin.emitText("playFromId", mediaId); }
            @Override public void onPlayFromSearch(String query, Bundle extras) { CortexMediaPlugin.emitText("search", query == null ? "" : query); }
        });
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        session.setSessionActivity(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        session.setActive(true);
        setSessionToken(session.getSessionToken());
        instance = this;
    }

    // ---------- browsing (Android Auto) ----------
    @Override
    public BrowserRoot onGetRoot(String clientPackageName, int clientUid, Bundle rootHints) {
        // only Android Auto, Google Assistant, the system and Cortex itself may list the user's music
        boolean ok = clientUid == android.os.Process.SYSTEM_UID || clientUid == android.os.Process.myUid()
            || java.util.Arrays.asList("com.google.android.projection.gearhead", "com.google.android.googlequicksearchbox",
                "com.google.android.carassistant", "com.android.systemui", "com.google.android.autosimulator",
                "com.google.android.apps.automotive.templates.host").contains(clientPackageName);
        return ok ? new BrowserRoot("root", null) : null;
    }

    @Override
    public void onLoadChildren(String parentId, Result<List<MediaBrowserCompat.MediaItem>> result) {
        if (CortexMediaPlugin.instance == null) {
            // the web player isn't running: nothing to list yet
            List<MediaBrowserCompat.MediaItem> one = new ArrayList<>();
            one.add(new MediaBrowserCompat.MediaItem(new MediaDescriptionCompat.Builder().setMediaId("open")
                .setTitle("Open Cortex on your phone first").setSubtitle("Then your music shows up here").build(), 0));
            result.sendResult(one);
            return;
        }
        result.detach();
        int id = reqIds.getAndIncrement();
        pending.put(id, result);
        CortexMediaPlugin.emitBrowse(id, parentId);
        main.postDelayed(() -> { Result<List<MediaBrowserCompat.MediaItem>> r = pending.remove(id); if (r != null) r.sendResult(new ArrayList<>()); }, 10000);
    }

    // items: JSON [{id, title, subtitle, playable, browsable}]
    static void deliverBrowse(int requestId, String itemsJson) {
        MediaPlaybackService svc = instance;
        if (svc == null) return;
        Result<List<MediaBrowserCompat.MediaItem>> r = svc.pending.remove(requestId);
        if (r == null) return;
        List<MediaBrowserCompat.MediaItem> list = new ArrayList<>();
        try {
            JSONArray a = new JSONArray(itemsJson);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.getJSONObject(i);
                MediaDescriptionCompat d = new MediaDescriptionCompat.Builder().setMediaId(o.optString("id"))
                    .setTitle(o.optString("title")).setSubtitle(o.optString("subtitle", null)).build();
                int flags = (o.optBoolean("browsable") ? MediaBrowserCompat.MediaItem.FLAG_BROWSABLE : 0)
                    | (o.optBoolean("playable", !o.optBoolean("browsable")) ? MediaBrowserCompat.MediaItem.FLAG_PLAYABLE : 0);
                list.add(new MediaBrowserCompat.MediaItem(d, flags));
            }
        } catch (Exception ignored) { }
        r.sendResult(list);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // headset / notification buttons arrive here as MEDIA_BUTTON intents
        if (intent != null && Intent.ACTION_MEDIA_BUTTON.equals(intent.getAction())) {
            // Started by a headset/widget button while Cortex was closed: Android requires the notification within
            // seconds or it kills the app. Show it, pass the button on, and stop again if there's no player to obey.
            if (!foreground) publish();
            MediaButtonReceiver.handleIntent(session, intent);
            if (CortexMediaPlugin.instance == null) { stopForeground(true); foreground = false; stopSelf(); }
            return START_NOT_STICKY;
        }
        if (intent != null && ACTION_UPDATE.equals(intent.getAction())) {
            String newArt = intent.getStringExtra("artwork");
            title = nz(intent.getStringExtra("title"));
            artist = nz(intent.getStringExtra("artist"));
            album = nz(intent.getStringExtra("album"));
            playing = intent.getBooleanExtra("playing", false);
            position = intent.getDoubleExtra("position", 0);
            duration = intent.getDoubleExtra("duration", 0);
            positionAt = android.os.SystemClock.elapsedRealtime();
            if (newArt != null && !newArt.equals(artworkUrl)) { artworkUrl = newArt; artwork = null; loadArtwork(newArt); }
        }
        publish();
        return START_NOT_STICKY;
    }

    private static String nz(String s) { return s == null ? "" : s; }

    private void loadArtwork(String url) {
        if (url.isEmpty()) return;
        io.execute(() -> {
            try {
                Bitmap b;
                if (url.startsWith("/")) b = BitmapFactory.decodeFile(url); // downloaded song: cover saved on the phone
                else {
                    HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                    c.setConnectTimeout(8000); c.setReadTimeout(8000);
                    try (InputStream in = c.getInputStream()) { b = BitmapFactory.decodeStream(in); }
                }
                main.post(() -> { if (url.equals(artworkUrl)) { artwork = b; publish(); } });
            } catch (Exception ignored) { }
        });
    }

    private void publish() {
        MediaMetadataCompat.Builder md = new MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, title)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, artist)
            .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, album)
            .putLong(MediaMetadataCompat.METADATA_KEY_DURATION, (long) (duration * 1000));
        if (artwork != null) md.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, artwork);
        session.setMetadata(md.build());
        session.setPlaybackState(new PlaybackStateCompat.Builder()
            .setActions(PlaybackStateCompat.ACTION_PLAY | PlaybackStateCompat.ACTION_PAUSE | PlaybackStateCompat.ACTION_PLAY_PAUSE
                | PlaybackStateCompat.ACTION_SKIP_TO_NEXT | PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS | PlaybackStateCompat.ACTION_SEEK_TO
                | PlaybackStateCompat.ACTION_STOP)
            .setState(playing ? PlaybackStateCompat.STATE_PLAYING : PlaybackStateCompat.STATE_PAUSED,
                (long) (position * 1000), playing ? 1f : 0f, positionAt)
            .build());

        NotificationCompat.Builder n = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_cortex)
            .setContentTitle(title)
            .setContentText(artist)
            .setSubText(album)
            .setLargeIcon(artwork)
            .setContentIntent(session.getController().getSessionActivity())
            .setDeleteIntent(MediaButtonReceiver.buildMediaButtonPendingIntent(this, PlaybackStateCompat.ACTION_STOP))
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOnlyAlertOnce(true)
            .setOngoing(playing)
            .addAction(android.R.drawable.ic_media_previous, "Previous",
                MediaButtonReceiver.buildMediaButtonPendingIntent(this, PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS))
            .addAction(playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play, playing ? "Pause" : "Play",
                MediaButtonReceiver.buildMediaButtonPendingIntent(this, PlaybackStateCompat.ACTION_PLAY_PAUSE))
            .addAction(android.R.drawable.ic_media_next, "Next",
                MediaButtonReceiver.buildMediaButtonPendingIntent(this, PlaybackStateCompat.ACTION_SKIP_TO_NEXT))
            .setStyle(new androidx.media.app.NotificationCompat.MediaStyle()
                .setMediaSession(session.getSessionToken())
                .setShowActionsInCompactView(0, 1, 2));
        Notification notif = n.build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        else startForeground(NOTIF_ID, notif);
        foreground = true;
        CortexWidget.update(this, title, artist, playing, artwork);
    }

    // App swiped away from recents: the WebView (and the audio) is gone, so stop.
    @Override
    public void onTaskRemoved(Intent rootIntent) {
        stopForeground(true);
        foreground = false;
        CortexWidget.update(this, title, artist, false, artwork);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        instance = null;
        for (Result<List<MediaBrowserCompat.MediaItem>> r : pending.values()) r.sendResult(new ArrayList<>());
        pending.clear();
        session.setActive(false);
        session.release();
        io.shutdownNow();
        super.onDestroy();
    }

}
