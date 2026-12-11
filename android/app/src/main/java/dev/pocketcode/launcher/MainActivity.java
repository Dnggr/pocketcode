package dev.pocketcode.launcher;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * PocketCode launcher.
 *
 * The IDE itself (code-server, Python, Node...) runs inside Termux. This app only:
 *   1. asks Termux to run "pocketcode start" when the IDE is not running yet,
 *   2. shows the IDE full screen in a WebView,
 *   3. sends every other address (Live Server previews, documentation links) to the phone's browser.
 */
public class MainActivity extends Activity {

    private static final String IDE_HOST = "127.0.0.1";
    private static final int IDE_PORT = 8080;
    private static final String IDE_URL = "http://" + IDE_HOST + ":" + IDE_PORT + "/";
    private static final String HEALTH_URL = IDE_URL + "healthz";

    private static final String TERMUX = "com.termux";
    private static final String TERMUX_PERMISSION = "com.termux.permission.RUN_COMMAND";
    private static final String TERMUX_SERVICE = "com.termux.app.RunCommandService";
    private static final String POCKETCODE_BIN = "/data/data/com.termux/files/usr/bin/pocketcode";
    private static final String TERMUX_HOME = "/data/data/com.termux/files/home";

    private static final int REQUEST_PERMISSION = 1;
    private static final int REQUEST_FILE = 2;
    private static final long POLL_MS = 1500;
    private static final long START_TIMEOUT_MS = 120_000;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    private WebView web;
    private LinearLayout statusView;
    private ProgressBar spinner;
    private TextView message;
    private Button retryButton;
    private Button termuxButton;

    private boolean ideShown;
    private boolean askedPermission;
    /** Bumped whenever a new start attempt begins, so older polling loops stop. */
    private int attempt;
    private ValueCallback<Uri[]> fileCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        buildLayout();
        start();
    }

    @Override
    protected void onResume() {
        super.onResume();
        // Coming back to the app: if the IDE was killed in the background, start it again.
        if (ideShown) {
            final int mine = attempt;
            io.execute(() -> {
                if (!isHealthy()) {
                    main.post(() -> {
                        if (mine == attempt) {
                            start();
                        }
                    });
                }
            });
        }
    }

    @Override
    protected void onDestroy() {
        attempt++;
        io.shutdownNow();
        if (web != null) {
            web.destroy();
        }
        super.onDestroy();
    }

    /** Back never closes the IDE by accident: it only sends the app to the background. */
    @Override
    public void onBackPressed() {
        moveTaskToBack(true);
    }

    // ---------------------------------------------------------------- layout

    private void buildLayout() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.background));
        root.setFitsSystemWindows(true);

        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.background));
        web.setVisibility(View.INVISIBLE);
        configureWebView();
        root.addView(web, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        int pad = dp(24);
        statusView = new LinearLayout(this);
        statusView.setOrientation(LinearLayout.VERTICAL);
        statusView.setGravity(Gravity.CENTER);
        statusView.setPadding(pad, pad, pad, pad);
        statusView.setBackgroundColor(getColor(R.color.background));

        spinner = new ProgressBar(this);
        statusView.addView(spinner, wrap());

        message = new TextView(this);
        message.setTextColor(getColor(R.color.text));
        message.setTextSize(16);
        message.setPadding(0, dp(16), 0, dp(16));
        statusView.addView(message, wrap());

        retryButton = new Button(this);
        retryButton.setText(R.string.retry);
        retryButton.setOnClickListener(v -> start());
        statusView.addView(retryButton, wrap());

        termuxButton = new Button(this);
        termuxButton.setText(R.string.open_termux);
        termuxButton.setOnClickListener(v -> openTermux());
        statusView.addView(termuxButton, wrap());

        root.addView(statusView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
    }

    private LinearLayout.LayoutParams wrap() {
        return new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void showWorking() {
        ideShown = false;
        web.setVisibility(View.INVISIBLE);
        statusView.setVisibility(View.VISIBLE);
        spinner.setVisibility(View.VISIBLE);
        message.setText(R.string.starting);
        retryButton.setVisibility(View.GONE);
        termuxButton.setVisibility(View.GONE);
    }

    private void showProblem(int textId, boolean offerTermux) {
        ideShown = false;
        web.setVisibility(View.INVISIBLE);
        statusView.setVisibility(View.VISIBLE);
        spinner.setVisibility(View.GONE);
        message.setText(textId);
        retryButton.setVisibility(View.VISIBLE);
        termuxButton.setVisibility(offerTermux ? View.VISIBLE : View.GONE);
    }

    private void showIde() {
        ideShown = true;
        statusView.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
        web.requestFocus();
    }

    // ------------------------------------------------------------- start-up

    /** Show the IDE if it is already running; otherwise ask Termux to start it and wait. */
    private void start() {
        final int mine = ++attempt;
        showWorking();
        io.execute(() -> {
            final boolean healthy = isHealthy();
            main.post(() -> {
                if (mine != attempt) {
                    return;
                }
                if (healthy) {
                    loadIde();
                } else {
                    startThroughTermux(mine);
                }
            });
        });
    }

    private void startThroughTermux(int mine) {
        if (!isTermuxInstalled()) {
            showProblem(R.string.no_termux, false);
            return;
        }
        if (checkSelfPermission(TERMUX_PERMISSION) != PackageManager.PERMISSION_GRANTED) {
            if (askedPermission) {
                showProblem(R.string.no_permission, false);
            } else {
                askedPermission = true;
                requestPermissions(new String[] {TERMUX_PERMISSION}, REQUEST_PERMISSION);
            }
            return;
        }
        if (!sendStartCommand()) {
            showProblem(R.string.cannot_ask_termux, true);
            return;
        }
        waitUntilHealthy(mine, System.currentTimeMillis() + START_TIMEOUT_MS);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode != REQUEST_PERMISSION) {
            return;
        }
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
            askedPermission = false;
            start();
        } else {
            showProblem(R.string.no_permission, false);
        }
    }

    private boolean isTermuxInstalled() {
        try {
            getPackageManager().getPackageInfo(TERMUX, 0);
            return true;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }

    /** Ask Termux to run "pocketcode start" in the background. */
    private boolean sendStartCommand() {
        Intent intent = new Intent();
        intent.setClassName(TERMUX, TERMUX_SERVICE);
        intent.setAction("com.termux.RUN_COMMAND");
        intent.putExtra("com.termux.RUN_COMMAND_PATH", POCKETCODE_BIN);
        intent.putExtra("com.termux.RUN_COMMAND_ARGUMENTS", new String[] {"start"});
        intent.putExtra("com.termux.RUN_COMMAND_WORKDIR", TERMUX_HOME);
        intent.putExtra("com.termux.RUN_COMMAND_BACKGROUND", true);
        try {
            startForegroundService(intent);
            return true;
        } catch (RuntimeException e) {
            // SecurityException: permission missing. IllegalStateException: Android refused the start.
            return false;
        }
    }

    private void waitUntilHealthy(int mine, long deadline) {
        io.execute(() -> {
            final boolean healthy = isHealthy();
            main.post(() -> {
                if (mine != attempt) {
                    return;
                }
                if (healthy) {
                    loadIde();
                } else if (System.currentTimeMillis() > deadline) {
                    showProblem(R.string.not_started, true);
                } else {
                    main.postDelayed(() -> {
                        if (mine == attempt) {
                            waitUntilHealthy(mine, deadline);
                        }
                    }, POLL_MS);
                }
            });
        });
    }

    /** True when the IDE answers on this device. Runs on the background thread. */
    private boolean isHealthy() {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(HEALTH_URL).openConnection();
            connection.setConnectTimeout(1500);
            connection.setReadTimeout(1500);
            connection.setUseCaches(false);
            return connection.getResponseCode() == 200;
        } catch (Exception e) {
            return false;
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
    }

    private void openTermux() {
        Intent intent = getPackageManager().getLaunchIntentForPackage(TERMUX);
        if (intent != null) {
            startActivity(intent);
        }
    }

    // -------------------------------------------------------------- WebView

    private void loadIde() {
        showIde();
        web.loadUrl(IDE_URL);
    }

    private void configureWebView() {
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setTextZoom(100);
        settings.setSupportZoom(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        // window.open() goes through onCreateWindow below, which hands the address to the browser.
        settings.setSupportMultipleWindows(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (isIde(uri)) {
                    return false;
                }
                openInBrowser(uri);
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                // The IDE page itself failed to load: the server is gone. Start it again.
                if (request.isForMainFrame() && isIde(request.getUrl())) {
                    start();
                }
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                // A throwaway WebView receives the new window's address; we forward it and discard the view.
                final WebView catcher = new WebView(MainActivity.this);
                catcher.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                        Uri uri = request.getUrl();
                        if (isIde(uri)) {
                            web.loadUrl(uri.toString());
                        } else {
                            openInBrowser(uri);
                        }
                        v.destroy();
                        return true;
                    }
                });
                WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                transport.setWebView(catcher);
                resultMsg.sendToTarget();
                return true;
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) {
                    fileCallback.onReceiveValue(null);
                }
                fileCallback = callback;
                try {
                    startActivityForResult(params.createIntent(), REQUEST_FILE);
                    return true;
                } catch (ActivityNotFoundException e) {
                    fileCallback = null;
                    return false;
                }
            }
        });

        // Downloads (for example "Download..." in the Explorer) are handled by the browser.
        web.setDownloadListener((url, userAgent, disposition, mimeType, length) -> openInBrowser(Uri.parse(url)));
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_FILE && fileCallback != null) {
            fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
            fileCallback = null;
        }
    }

    /** Only the IDE's own address stays inside the app. */
    private static boolean isIde(Uri uri) {
        if (uri == null || uri.getHost() == null) {
            return false;
        }
        String scheme = uri.getScheme();
        boolean web = "http".equals(scheme) || "ws".equals(scheme);
        boolean local = IDE_HOST.equals(uri.getHost()) || "localhost".equals(uri.getHost());
        return web && local && uri.getPort() == IDE_PORT;
    }

    private void openInBrowser(Uri uri) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (ActivityNotFoundException e) {
            // No app can open this address; nothing useful to do.
        }
    }
}
