package se.xvapes.inventering;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.media.AudioManager;
import android.media.ToneGenerator;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;

/** What the page may ask the tablet to do. Mirrors XVNative in src/lib/shop.ts. */
final class Bridge {
    private final MainActivity app;
    private ToneGenerator tone;

    Bridge(MainActivity app) {
        this.app = app;
    }

    /** Saves to the Downloads folder. Returns the file's address, or an empty string if it failed. */
    @JavascriptInterface
    public String saveFile(String name, String mime, String base64) {
        if (!app.maySave()) return "";
        String safe = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_");
        ContentResolver r = app.getContentResolver();
        Uri uri = null;
        try {
            byte[] data = Base64.decode(base64, Base64.DEFAULT);
            ContentValues v = new ContentValues();
            if (Build.VERSION.SDK_INT >= 29) {
                v.put(MediaStore.MediaColumns.DISPLAY_NAME, safe);
                v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                v.put(MediaStore.MediaColumns.IS_PENDING, 1);
                uri = r.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (uri == null) return "";
                try (OutputStream out = r.openOutputStream(uri)) {
                    if (out == null) throw new IOException();
                    out.write(data);
                }
                v.clear();
                v.put(MediaStore.MediaColumns.IS_PENDING, 0);
                r.update(uri, v, null, null);
                return uri.toString();
            }
            File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
            if (!dir.isDirectory() && !dir.mkdirs()) return "";
            int dot = safe.lastIndexOf('.');
            File f = new File(dir, safe);
            for (int n = 1; f.exists(); n++) f = new File(dir, safe.substring(0, dot) + " (" + n + ")" + safe.substring(dot));
            try (OutputStream out = new FileOutputStream(f)) {
                out.write(data);
            }
            v.put(MediaStore.MediaColumns.DATA, f.getAbsolutePath());
            v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            Uri old = r.insert(MediaStore.Files.getContentUri("external"), v);
            return old == null ? "" : old.toString();
        } catch (IOException | RuntimeException e) {
            if (uri != null) r.delete(uri, null, null);
            return "";
        }
    }

    @JavascriptInterface
    public void openFile(String uri, String mime) {
        Uri u = Uri.parse(uri);
        if (!"content".equals(u.getScheme())) return;
        Intent i = new Intent(Intent.ACTION_VIEW).setDataAndType(u, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        app.runOnUiThread(() -> app.open(i));
    }

    @JavascriptInterface
    public void shareFile(String uri, String mime) {
        Uri u = Uri.parse(uri);
        if (!"content".equals(u.getScheme())) return;
        Intent i = new Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, u).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        i.setClipData(android.content.ClipData.newRawUri("", u));
        app.runOnUiThread(() -> app.open(Intent.createChooser(i, "Dela filen")));
    }

    /** Where "show the on-screen keyboard" is switched on. Android hides it while a scanner is connected as a keyboard. */
    @JavascriptInterface
    public void keyboardSettings() {
        app.runOnUiThread(() -> {
            try {
                app.startActivity(new Intent(Settings.ACTION_HARD_KEYBOARD_SETTINGS));
            } catch (RuntimeException e) {
                app.open(new Intent(Settings.ACTION_INPUT_METHOD_SETTINGS));
            }
        });
    }

    @JavascriptInterface
    public synchronized void beep(boolean ok) {
        try {
            if (tone == null) tone = new ToneGenerator(AudioManager.STREAM_MUSIC, 80);
            tone.startTone(ok ? ToneGenerator.TONE_PROP_BEEP : ToneGenerator.TONE_SUP_ERROR, ok ? 120 : 350);
        } catch (RuntimeException e) {
            tone = null;
        }
    }
}
