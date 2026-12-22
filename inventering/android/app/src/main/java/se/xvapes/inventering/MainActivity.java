package se.xvapes.inventering;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowInsets;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

/** Shows the bundled web app and gives it camera, files and direct contact with the shop. */
public class MainActivity extends Activity {
    /** Reserved by Google for apps' own files; never leaves the tablet. */
    static final String HOST = "appassets.androidplatform.net";
    private static final int REQ_CAMERA = 1, REQ_FILE = 2, REQ_STORAGE = 3, MIN_WEBVIEW = 100;

    private WebView web;
    private PermissionRequest pendingCamera;
    private ValueCallback<Uri[]> pendingFile;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        PackageInfo engine = WebView.getCurrentWebViewPackage();
        if (engine == null || major(engine.versionName) < MIN_WEBVIEW) {
            askForUpdate();
            return;
        }
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(20, 20, 20));
        setContentView(root);
        followInsets(root);
        start(root);
        maySave();
    }

    /** Android 8 and 9 need a permission to write to the Downloads folder. Asks for it when it is missing. */
    boolean maySave() {
        if (Build.VERSION.SDK_INT >= 29 || checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED) return true;
        runOnUiThread(() -> requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE));
        return false;
    }

    private static int major(String version) {
        try {
            return Integer.parseInt(version.split("\\.")[0]);
        } catch (RuntimeException e) {
            return MIN_WEBVIEW;
        }
    }

    private void askForUpdate() {
        new AlertDialog.Builder(this)
            .setTitle("Plattan behöver en uppdatering")
            .setMessage("Appen behöver en nyare version av Android System WebView. Uppdatera den i Play Butik och öppna sedan appen igen.")
            .setCancelable(false)
            .setPositiveButton("Öppna Play Butik", (d, w) -> {
                open(new Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=com.google.android.webview")));
                finish();
            })
            .setNegativeButton("Stäng", (d, w) -> finish())
            .show();
    }

    /** Keeps the page clear of system bars and shrinks it when the keyboard opens. */
    private void followInsets(FrameLayout root) {
        root.setOnApplyWindowInsetsListener((v, in) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            }
            v.setPadding(in.getSystemWindowInsetLeft(), in.getSystemWindowInsetTop(), in.getSystemWindowInsetRight(), in.getSystemWindowInsetBottom());
            return in.consumeSystemWindowInsets();
        });
    }

    private void start(FrameLayout root) {
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(20, 20, 20));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setTextZoom(100);
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        web.addJavascriptInterface(new Bridge(this), "XVNative");
        Assets assets = new Assets(this);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                return HOST.equals(r.getUrl().getHost()) ? assets.answer(r) : null;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                if (HOST.equals(r.getUrl().getHost())) return false;
                open(new Intent(Intent.ACTION_VIEW, r.getUrl()));
                return true;
            }

            /** Android may stop the page process when memory is low. Everything typed is saved, so just start again. */
            @Override
            public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
                root.removeAllViews();
                v.destroy();
                start(root);
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest r) {
                boolean camera = r.getResources().length == 1 && PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r.getResources()[0]);
                if (!camera || !HOST.equals(r.getOrigin().getHost())) {
                    r.deny();
                } else if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    r.grant(r.getResources());
                } else {
                    pendingCamera = r;
                    requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAMERA);
                }
            }

            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (pendingFile != null) pendingFile.onReceiveValue(null);
                pendingFile = cb;
                // File managers disagree about the type of CSV and JSON files, so let every file be chosen. The app checks the contents.
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
                try {
                    startActivityForResult(i, REQ_FILE);
                } catch (ActivityNotFoundException e) {
                    pendingFile = null;
                    cb.onReceiveValue(null);
                }
                return true;
            }
        });
        root.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        web.loadUrl("https://" + HOST + "/index.html");
    }

    void open(Intent i) {
        try {
            startActivity(i);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "Det finns ingen app på plattan som kan öppna den här filen. Välj Dela i stället.", Toast.LENGTH_LONG).show();
        }
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] names, int[] results) {
        if (req != REQ_CAMERA || pendingCamera == null) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) pendingCamera.grant(pendingCamera.getResources());
        else pendingCamera.deny();
        pendingCamera = null;
    }

    @Override
    protected void onActivityResult(int req, int result, Intent data) {
        if (req != REQ_FILE || pendingFile == null) return;
        pendingFile.onReceiveValue(result == RESULT_OK && data != null && data.getData() != null ? new Uri[]{data.getData()} : null);
        pendingFile = null;
    }

    @Override
    public void onBackPressed() {
        if (web == null) {
            super.onBackPressed();
            return;
        }
        web.evaluateJavascript("!!(window.xvBack&&window.xvBack())", done -> {
            if (!"true".equals(done)) moveTaskToBack(true);
        });
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (web != null) web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
