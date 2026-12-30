package io.github.askewmisins.cortex;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.support.v4.media.session.PlaybackStateCompat;
import android.widget.RemoteViews;
import androidx.media.session.MediaButtonReceiver;
import java.io.File;
import java.io.FileOutputStream;

/**
 * Home-screen widget (kept minimal): cover, title, artist, play/pause, next.
 * The music service pushes every change here; the last state is saved so the widget survives restarts.
 */
public class CortexWidget extends AppWidgetProvider {
    private static final String PREFS = "cortex-widget";

    @Override
    public void onUpdate(Context ctx, AppWidgetManager mgr, int[] ids) {
        SharedPreferences p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        File cover = new File(ctx.getFilesDir(), "widget-cover.png");
        Bitmap art = cover.exists() ? BitmapFactory.decodeFile(cover.getAbsolutePath()) : null;
        push(ctx, mgr, ids, p.getString("title", "Cortex"), p.getString("artist", "Tap to open"), false, art);
    }

    // called by MediaPlaybackService.publish()
    static void update(Context ctx, String title, String artist, boolean playing, Bitmap art) {
        try {
            AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
            int[] ids = mgr.getAppWidgetIds(new ComponentName(ctx, CortexWidget.class));
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("title", title).putString("artist", artist).apply();
            if (art != null) {
                try (FileOutputStream out = new FileOutputStream(new File(ctx.getFilesDir(), "widget-cover.png"))) {
                    Bitmap small = Bitmap.createScaledBitmap(art, 256, 256 * art.getHeight() / Math.max(1, art.getWidth()), true);
                    small.compress(Bitmap.CompressFormat.PNG, 90, out);
                    art = small;
                } catch (Exception ignored) { }
            }
            if (ids.length > 0) push(ctx, mgr, ids, title, artist, playing, art);
        } catch (Exception ignored) { /* a widget must never break playback */ }
    }

    private static void push(Context ctx, AppWidgetManager mgr, int[] ids, String title, String artist, boolean playing, Bitmap art) {
        RemoteViews v = new RemoteViews(ctx.getPackageName(), R.layout.widget_player);
        v.setTextViewText(R.id.w_title, title == null || title.isEmpty() ? "Cortex" : title);
        v.setTextViewText(R.id.w_artist, artist == null ? "" : artist);
        if (art != null) v.setImageViewBitmap(R.id.w_cover, art); else v.setImageViewResource(R.id.w_cover, R.mipmap.ic_launcher);
        v.setImageViewResource(R.id.w_play, playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play);
        Intent open = new Intent(ctx, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent openPi = PendingIntent.getActivity(ctx, 1, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        v.setOnClickPendingIntent(R.id.w_cover, openPi);
        v.setOnClickPendingIntent(R.id.w_text, openPi);
        v.setOnClickPendingIntent(R.id.w_play, MediaButtonReceiver.buildMediaButtonPendingIntent(ctx, PlaybackStateCompat.ACTION_PLAY_PAUSE));
        v.setOnClickPendingIntent(R.id.w_next, MediaButtonReceiver.buildMediaButtonPendingIntent(ctx, PlaybackStateCompat.ACTION_SKIP_TO_NEXT));
        mgr.updateAppWidget(ids, v);
    }
}
