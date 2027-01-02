package com.vrishteacreates.velocityrush;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.res.AssetManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import com.chaquo.python.PyObject;
import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Velocity Rush for Android.
 *
 * <p>The activity is a thin native shell around the real game: it copies the web
 * client out of the APK assets, starts the embedded Python race server (the same
 * engine, SQLite database and {@code RoomManager} as the desktop app, served by
 * {@code mobile_server.py} through Chaquopy) and shows the game in a full-screen
 * hardware-accelerated WebView. The WebView uses 127.0.0.1; the server also
 * listens on the Wi-Fi interface so invite links shared with friends on the same
 * network open on their device and join the room.
 */
public class MainActivity extends Activity {
    private static final String TAG = "VelocityRush";
    private static final String WEB_TAG = "VelocityRushWeb";
    private static final String GAME_HOST = "127.0.0.1";
    private static final int PREFERRED_PORT = 47821; // keep in sync with mobile_server.DEFAULT_PORT
    private static final String STARTING_TEXT = "STARTING RACE SERVER...";
    private static final int BG = Color.rgb(5, 7, 15);
    private static final int ACCENT = Color.rgb(39, 230, 255);
    private static final int MUTED = Color.rgb(159, 179, 217);

    private FrameLayout root;
    private WebView webView;
    private LinearLayout splash;
    private TextView splashStatus;
    private AlertDialog exitDialog;
    private volatile boolean pageLoaded = false;
    private volatile int serverPort = PREFERRED_PORT;
    private boolean destroyed = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams attrs = window.getAttributes();
            attrs.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(attrs);
        }

        buildUi();
        hideSystemBars();

        // WebView remote debugging stays on: it costs nothing at runtime and lets
        // support / QA inspect the page over `adb forward` without a special build.
        WebView.setWebContentsDebuggingEnabled(true);

        startGameServer();
    }

    // ------------------------------------------------------------------
    // UI
    // ------------------------------------------------------------------

    @SuppressLint("SetJavaScriptEnabled")
    private void buildUi() {
        root = new FrameLayout(this);
        root.setBackgroundColor(BG);
        root.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        webView = new WebView(this);
        webView.setBackgroundColor(BG);
        webView.setVisibility(View.INVISIBLE);
        webView.setKeepScreenOn(true);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);
        webView.setLongClickable(false);
        webView.setHapticFeedbackEnabled(false);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setTextZoom(100);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setOffscreenPreRaster(true);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request != null ? request.getUrl() : null;
                if (uri == null) return false;
                String host = uri.getHost();
                // Keep the embedded server (loopback or its LAN invite link)
                // inside the WebView so clicking the invite link opens the game
                // and joins the room right here.
                boolean ownServer = "http".equals(uri.getScheme())
                        && (GAME_HOST.equals(host) || (serverPort > 0 && uri.getPort() == serverPort));
                if (ownServer) return false;
                // Any other link opens in the browser instead of being trapped.
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (ActivityNotFoundException ignored) {
                    // Nothing can handle the link; stay in the game.
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageLoaded = true;
                revealGame();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame() && !destroyed) {
                    CharSequence description = error != null ? error.getDescription() : "Unknown error";
                    Log.e(TAG, "Game page failed to load: " + description);
                    showSplashMessage("COULD NOT LOAD THE GAME\n" + description + "\n\nClose and reopen the app to try again.");
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage consoleMessage) {
                if (consoleMessage != null) {
                    Log.d(WEB_TAG, consoleMessage.messageLevel() + " " + consoleMessage.message()
                            + " (" + consoleMessage.sourceId() + ":" + consoleMessage.lineNumber() + ")");
                }
                return true;
            }
        });

        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        splash = new LinearLayout(this);
        splash.setOrientation(LinearLayout.VERTICAL);
        splash.setGravity(Gravity.CENTER);
        splash.setBackgroundColor(BG);
        splash.setClickable(true); // swallow taps while the game is starting

        TextView title = new TextView(this);
        title.setText("VELOCITY RUSH");
        title.setTextColor(ACCENT);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 30);
        title.setLetterSpacing(0.16f);
        title.setTypeface(Typeface.create("sans-serif-black", Typeface.BOLD));
        title.setGravity(Gravity.CENTER);
        splash.addView(title);

        splashStatus = new TextView(this);
        splashStatus.setText(STARTING_TEXT);
        splashStatus.setTextColor(MUTED);
        splashStatus.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        splashStatus.setLetterSpacing(0.22f);
        splashStatus.setGravity(Gravity.CENTER);
        splashStatus.setLineSpacing(dp(4), 1f);
        LinearLayout.LayoutParams statusLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        statusLp.topMargin = dp(18);
        splash.addView(splashStatus, statusLp);

        root.addView(splash, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        setContentView(root);
    }

    private int dp(int value) {
        return Math.round(getResources().getDisplayMetrics().density * value);
    }

    private void revealGame() {
        if (destroyed || !pageLoaded || webView == null) return;
        webView.setVisibility(View.VISIBLE);
        if (splash != null && splash.getVisibility() == View.VISIBLE) {
            splash.animate().alpha(0f).setDuration(260).withEndAction(() -> {
                if (splash != null) {
                    splash.setVisibility(View.GONE);
                    splash.setAlpha(1f);
                }
            }).start();
        }
    }

    private void showSplashMessage(String message) {
        if (destroyed || splash == null) return;
        pageLoaded = false;
        webView.setVisibility(View.INVISIBLE);
        splash.animate().cancel();
        splash.setAlpha(1f);
        splash.setVisibility(View.VISIBLE);
        splashStatus.setText(message);
    }

    @SuppressWarnings("deprecation")
    private void hideSystemBars() {
        if (root == null) return;
        root.setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    // ------------------------------------------------------------------
    // Embedded race server
    // ------------------------------------------------------------------

    private void startGameServer() {
        Thread thread = new Thread(() -> {
            try {
                File webRoot = new File(getFilesDir(), "web");
                File gameDir = new File(webRoot, "game");
                copyAssetTree("", gameDir);

                if (!Python.isStarted()) {
                    Python.start(new AndroidPlatform(getApplicationContext()));
                }
                PyObject server = Python.getInstance().getModule("mobile_server");
                int port = server.callAttr("start",
                        webRoot.getAbsolutePath(),
                        getFilesDir().getAbsolutePath(),
                        PREFERRED_PORT).toInt();
                serverPort = port;
                Log.i(TAG, "Embedded server ready on port " + port + " (web root " + gameDir + ")");

                runOnUiThread(() -> {
                    if (destroyed) return;
                    webView.loadUrl("http://" + GAME_HOST + ":" + port + "/game/");
                });
            } catch (Throwable error) {
                Log.e(TAG, "Could not start the embedded game server", error);
                final String detail = error.getMessage() != null
                        ? error.getMessage()
                        : error.getClass().getSimpleName();
                runOnUiThread(() -> showSplashMessage(
                        "COULD NOT START THE GAME SERVER\n" + detail + "\n\nClose and reopen the app to try again."));
            }
        }, "velocity-rush-start");
        thread.start();
    }

    private void stopGameServer() {
        if (!Python.isStarted()) return;
        try {
            Python.getInstance().getModule("mobile_server").callAttr("stop");
            Log.i(TAG, "Embedded server stopped");
        } catch (Throwable error) {
            Log.w(TAG, "Error while stopping the embedded server", error);
        }
    }

    /** Copies the APK's assets (the web game) into {@code target}; overwrites each launch. */
    private void copyAssetTree(String path, File target) throws IOException {
        AssetManager assets = getAssets();
        String[] children = assets.list(path);
        if (children == null || children.length == 0) {
            if (path.isEmpty()) return;
            File parent = target.getParentFile();
            if (parent != null && !parent.exists() && !parent.mkdirs()) {
                throw new IOException("Cannot create " + parent);
            }
            try (InputStream in = assets.open(path); OutputStream out = new FileOutputStream(target)) {
                byte[] buffer = new byte[32768];
                int read;
                while ((read = in.read(buffer)) > 0) {
                    out.write(buffer, 0, read);
                }
            }
            return;
        }
        if (!target.exists() && !target.mkdirs()) {
            throw new IOException("Cannot create " + target);
        }
        for (String child : children) {
            String childPath = path.isEmpty() ? child : path + "/" + child;
            copyAssetTree(childPath, new File(target, child));
        }
    }

    // ------------------------------------------------------------------
    // Lifecycle
    // ------------------------------------------------------------------

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
        hideSystemBars();
    }

    @Override
    protected void onPause() {
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        if (exitDialog != null && exitDialog.isShowing()) {
            exitDialog.dismiss();
            return;
        }
        exitDialog = new AlertDialog.Builder(this)
                .setTitle("Leave Velocity Rush?")
                .setMessage("The on-device race server stops and any race in progress is abandoned.")
                .setPositiveButton("Leave", (dialog, which) -> finish())
                .setNegativeButton("Stay", null)
                .show();
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        if (webView != null) {
            try {
                webView.stopLoading();
                webView.setWebChromeClient(null);
                webView.destroy();
            } catch (Throwable ignored) {
                // Nothing useful to do while tearing down.
            }
            webView = null;
        }
        if (isFinishing()) {
            stopGameServer();
        }
        super.onDestroy();
    }
}
