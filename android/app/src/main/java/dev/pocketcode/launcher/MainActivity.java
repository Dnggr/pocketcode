package dev.pocketcode.launcher;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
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

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * PocketCode launcher.
 *
 * The editor itself (PocketCode Lite, Python, Node...) runs inside Termux. This app only:
 *   1. asks Termux to run "pocketcode lite" (the same as "pocketcode start") when the editor is not running yet,
 *   2. shows it full screen in a WebView,
 *   3. sends every other address (web page previews, documentation links) to the phone's browser.
 *
 * The editor needs a key. This app cannot read Termux's files, so it makes its own key once, keeps
 * it in its private storage, and registers it with "pocketcode lite --app-token KEY" through Termux.
 * Before the app sends the key or gives a page its bridges (clipboard, share), the server on 8081
 * must prove it knows the key (an HMAC of a fresh challenge in /healthz): another app that grabbed
 * port 8081 gets neither.
 */
public class MainActivity extends Activity {

    private static final String IDE_HOST = "127.0.0.1";
    /** PocketCode Lite: what the app opens. */
    private static final int IDE_PORT = 8081;
    /** Lite serves the user's own web pages here; they belong in the browser, not in this app. */
    private static final String PREVIEW_PATH = "/view/";
    private static final String IDE_URL = "http://" + IDE_HOST + ":" + IDE_PORT + "/";
    private static final String HEALTH_URL = IDE_URL + "healthz";

    private static final String TERMUX = "com.termux";
    private static final String TERMUX_PERMISSION = "com.termux.permission.RUN_COMMAND";
    private static final String TERMUX_SERVICE = "com.termux.app.RunCommandService";
    private static final String POCKETCODE_BIN = "/data/data/com.termux/files/usr/bin/pocketcode";
    private static final String TERMUX_HOME = "/data/data/com.termux/files/home";

    private static final String PREFS = "pocketcode";
    private static final String PREF_TOKEN = "app-token";
    /** Added to the WebView's user agent, so the editor's sign-in page can tell this app from older ones. */
    private static final String APP_AGENT = " PocketCodeApp/2";

    /** What answers on 8081, as far as this app can tell. */
    private static final int NOT_RUNNING = 0;   // nothing, or something that is not PocketCode
    private static final int OLD_SERVER = 1;    // PocketCode from before the key (needs none)
    private static final int SIGNED_IN = 2;     // PocketCode that proved it knows this app's key
    private static final int NEEDS_KEY = 3;     // PocketCode with a key, but not this app's yet

    private static final int REQUEST_PERMISSION = 1;
    private static final int REQUEST_FILE = 2;
    private static final long POLL_MS = 1500;
    private static final long START_TIMEOUT_MS = 120_000;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final SecureRandom random = new SecureRandom();

    private FrameLayout root;
    private WebView web;
    private LinearLayout statusView;
    private ProgressBar spinner;
    private TextView message;
    private Button retryButton;
    private Button termuxButton;

    private boolean ideShown;
    /** Bumped whenever a new start attempt begins, so older polling loops stop. */
    private int attempt;
    private ValueCallback<Uri[]> fileCallback;
    private ClipboardBridge clipboardBridge;
    private AppBridge appBridge;
    /** Whether the current WebView has the bridges: only for a server that proved it knows the key. */
    private boolean bridgesAdded;
    private String appToken;
    /** A lab id from a pocketcode://lab/<id> link, waiting until the editor is showing. */
    private String pendingLab;
    private String clipboardScript = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        clipboardScript = readAsset("clipboard.js");
        appToken = loadAppToken();
        pendingLab = labFrom(getIntent());
        buildLayout();
        start();
    }

    /** The app is already open (singleTask) and a lab link arrives. */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String lab = labFrom(intent);
        if (lab == null) {
            return;
        }
        pendingLab = lab;
        if (ideShown) {
            openPendingLab();
        }
    }

    /**
     * The lab id of a pocketcode://lab/<id> link, or null. Any web page can send this link, so only
     * a plain id is accepted; the editor downloads the lab itself from PocketLearn. The address the
     * WebView loads is built here, never taken from the link.
     */
    private static String labFrom(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) {
            return null;
        }
        Uri data = intent.getData();
        if (data == null || !"pocketcode".equals(data.getScheme()) || !"lab".equals(data.getHost())) {
            return null;
        }
        String path = data.getPath();
        String id = path == null ? "" : path.replaceAll("^/+|/+$", "");
        return id.matches("[a-z0-9][a-z0-9-]{0,59}") ? id : null;
    }

    private void openPendingLab() {
        if (pendingLab == null) {
            return;
        }
        // Same page, new hash: the editor's hashchange handler opens the lab without a reload.
        web.loadUrl(IDE_URL + "#lab=" + pendingLab);
        pendingLab = null;
    }

    @Override
    protected void onResume() {
        super.onResume();
        // The clipboard may have changed while another app was in front.
        if (clipboardBridge != null) {
            clipboardBridge.invalidate();
        }
        // Coming back to the app: if the IDE was killed in the background, start it again.
        if (ideShown) {
            final int mine = attempt;
            io.execute(() -> {
                // One missed answer on a busy phone is not a dead server: ask three times.
                boolean healthy = false;
                for (int i = 0; i < 3 && !healthy; i++) {
                    healthy = usable(serverState());
                    if (!healthy && i < 2) {
                        try {
                            Thread.sleep(700);
                        } catch (InterruptedException e) {
                            return;
                        }
                    }
                }
                if (!healthy) {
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
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        // Android only allows clipboard reads while this window has focus.
        if (hasFocus && clipboardBridge != null) {
            clipboardBridge.invalidate();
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

    /**
     * Back never closes the editor by accident: it first closes whatever is open in the editor
     * (menu, dialog, files, settings, find, output), and only then sends the app to the background.
     */
    @Override
    public void onBackPressed() {
        String current = web != null && ideShown ? web.getUrl() : null;
        if (current != null && Uri.parse(current).getPort() == IDE_PORT) {
            web.evaluateJavascript(
                    "(function(){try{if(typeof window.pocketcodeBack!=='function')return 2;"
                            + "return window.pocketcodeBack()?1:0}catch(e){return 0}})()",
                    value -> {
                        if ("2".equals(value)) {
                            // Not the editor page (an error or sign-in page): check and load the editor again.
                            start();
                        } else if (!"1".equals(value)) {
                            moveTaskToBack(true);
                        }
                    });
            return;
        }
        moveTaskToBack(true);
    }

    // ---------------------------------------------------------------- layout

    private void buildLayout() {
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.background));
        root.setFitsSystemWindows(true);

        addWebView();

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

    /** Create the WebView and put it behind the status screen. */
    private void addWebView() {
        web = new WebView(this);
        bridgesAdded = false;   // a new WebView starts without them; loadIde adds them when allowed
        web.setBackgroundColor(getColor(R.color.background));
        web.setVisibility(View.INVISIBLE);
        configureWebView();
        root.addView(web, 0, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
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
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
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
            final int state = serverState();
            main.post(() -> {
                if (mine != attempt) {
                    return;
                }
                if (usable(state)) {
                    loadIde(state);
                } else {
                    // Not running, or running without this app's key: the same Termux command
                    // registers the key and starts the editor if needed.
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
            // The answer arrives in onRequestPermissionsResult. A refusal ends there, so
            // "Try again" asks again instead of repeating the same message.
            requestPermissions(new String[] {TERMUX_PERMISSION}, REQUEST_PERMISSION);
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

    /**
     * Ask Termux to run "pocketcode lite --app-token KEY" in the background. An older pocketcode
     * ignores the key and just starts; an older server does not need one.
     */
    private boolean sendStartCommand() {
        Intent intent = new Intent();
        intent.setClassName(TERMUX, TERMUX_SERVICE);
        intent.setAction("com.termux.RUN_COMMAND");
        intent.putExtra("com.termux.RUN_COMMAND_PATH", POCKETCODE_BIN);
        intent.putExtra("com.termux.RUN_COMMAND_ARGUMENTS", new String[] {"lite", "--app-token", appToken});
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
            final int state = serverState();
            main.post(() -> {
                if (mine != attempt) {
                    return;
                }
                if (usable(state)) {
                    loadIde(state);
                } else if (System.currentTimeMillis() > deadline) {
                    showProblem(state == NEEDS_KEY ? R.string.key_refused : R.string.not_started, true);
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

    private static boolean usable(int state) {
        return state == SIGNED_IN || state == OLD_SERVER;
    }

    /**
     * What answers on 8081. Runs on the background thread. Only an answer that names
     * pocketcode-lite counts as the editor (another program on the port is "not running"), and
     * the key is never sent here: the server proves it knows it instead.
     */
    private int serverState() {
        String challenge = randomKey(24);
        String body = httpGet(HEALTH_URL + "?challenge=" + challenge);
        if (body == null) {
            return NOT_RUNNING;
        }
        try {
            JSONObject health = new JSONObject(body);
            if (!"pocketcode-lite".equals(health.optString("app", ""))) {
                return NOT_RUNNING;
            }
            if (!health.optBoolean("auth", false)) {
                return OLD_SERVER;
            }
            byte[] expected = hmacHex(appToken, challenge).getBytes(StandardCharsets.US_ASCII);
            JSONArray proofs = health.optJSONArray("proofs");
            if (proofs != null) {
                for (int i = 0; i < proofs.length(); i++) {
                    byte[] proof = proofs.optString(i, "").getBytes(StandardCharsets.US_ASCII);
                    if (MessageDigest.isEqual(expected, proof)) {
                        return SIGNED_IN;
                    }
                }
            }
            return NEEDS_KEY;
        } catch (Exception e) {
            // Not JSON (not PocketCode), or no HMAC on this phone.
            return NOT_RUNNING;
        }
    }

    /** The body of a 200 answer from this device, or null. At most 64 KB. */
    private static String httpGet(String address) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(address).openConnection(java.net.Proxy.NO_PROXY);
            connection.setConnectTimeout(1500);
            connection.setReadTimeout(1500);
            connection.setUseCaches(false);
            connection.setInstanceFollowRedirects(false);
            if (connection.getResponseCode() != 200) {
                return null;
            }
            try (InputStream in = connection.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buffer = new byte[4096];
                int read;
                while ((read = in.read(buffer)) != -1) {
                    out.write(buffer, 0, read);
                    if (out.size() > 65536) {
                        return null;
                    }
                }
                return new String(out.toByteArray(), StandardCharsets.UTF_8);
            }
        } catch (Exception e) {
            return null;
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
    }

    private static String hmacHex(String key, String message) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        byte[] digest = mac.doFinal(message.getBytes(StandardCharsets.UTF_8));
        StringBuilder hex = new StringBuilder(digest.length * 2);
        for (byte b : digest) {
            hex.append(Character.forDigit((b >> 4) & 0xf, 16)).append(Character.forDigit(b & 0xf, 16));
        }
        return hex.toString();
    }

    /** URL-safe random text: letters, digits, - and _. */
    private String randomKey(int bytes) {
        byte[] data = new byte[bytes];
        random.nextBytes(data);
        return Base64.encodeToString(data, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
    }

    /** This app's key for the editor: made once, kept in the app's private storage (no backup). */
    private String loadAppToken() {
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        String token = prefs.getString(PREF_TOKEN, null);
        if (token == null || !token.matches("[A-Za-z0-9_-]{32,128}")) {
            token = randomKey(32);
            prefs.edit().putString(PREF_TOKEN, token).apply();
        }
        return token;
    }

    private void openTermux() {
        Intent intent = getPackageManager().getLaunchIntentForPackage(TERMUX);
        if (intent != null) {
            startActivity(intent);
        }
    }

    // -------------------------------------------------------------- WebView

    /**
     * Show the editor. A server that proved it knows the key gets it in the address: its answer
     * stores the key in the page's own storage (DOM storage, see configureWebView) and replaces
     * the address with "/", keeping #lab=.... The page then gets the bridges. An older
     * server needs no key; its page gets no bridges, because nothing proves it is PocketCode.
     */
    private void loadIde(int state) {
        boolean trusted = state == SIGNED_IN;
        showIde();
        setBridges(trusted);
        StringBuilder address = new StringBuilder(IDE_URL);
        if (trusted) {
            address.append("?token=").append(appToken);
        }
        if (pendingLab != null) {
            address.append("#lab=").append(pendingLab);
            pendingLab = null;
        }
        web.loadUrl(address.toString());
    }

    /** Takes effect with the next page load, which loadIde starts right after. */
    private void setBridges(boolean on) {
        if (on == bridgesAdded) {
            return;
        }
        if (on) {
            web.addJavascriptInterface(clipboardBridge, "PocketCodeClipboard");
            web.addJavascriptInterface(appBridge, "PocketCodeApp");
        } else {
            web.removeJavascriptInterface("PocketCodeClipboard");
            web.removeJavascriptInterface("PocketCodeApp");
        }
        bridgesAdded = on;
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
        settings.setUserAgentString(settings.getUserAgentString() + APP_AGENT);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);

        // The bridges are added by loadIde, and only for a server that proved it knows this app's
        // key. Only the IDE on this device is ever loaded in this WebView (see isIde), so outside
        // web pages never see them.
        if (clipboardBridge == null) {
            clipboardBridge = new ClipboardBridge((ClipboardManager) getSystemService(CLIPBOARD_SERVICE));
        }
        if (appBridge == null) {
            appBridge = new AppBridge();
        }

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
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                injectClipboard(view);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                // Again, in case the page replaced its global objects while loading. The script is idempotent.
                injectClipboard(view);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                // The IDE page itself failed to load: the server is gone. Start it again.
                if (request.isForMainFrame() && isIde(request.getUrl())) {
                    start();
                }
            }

            @Override
            public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                // Android reclaimed the page's memory (common on low-RAM phones) or the page crashed.
                // Unhandled, this closes the whole app. Replace the dead WebView and load the IDE again.
                if (view == web) {
                    root.removeView(web);
                    web.destroy();
                    addWebView();
                    start();
                } else {
                    view.destroy();
                }
                return true;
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
                        // Not from inside its own callback: that crashes some WebView versions.
                        main.post(v::destroy);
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

        // Downloads ("Download to phone", "Back up all files") are handled by the browser.
        // Only real web addresses: a blob: address made by the page means nothing to another app.
        web.setDownloadListener((url, userAgent, disposition, mimeType, length) -> {
            if (url != null && (url.startsWith("http://") || url.startsWith("https://"))) {
                openInBrowser(Uri.parse(url));
            }
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_FILE && fileCallback != null) {
            fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
            fileCallback = null;
        }
    }

    private void injectClipboard(WebView view) {
        if (!clipboardScript.isEmpty()) {
            view.evaluateJavascript(clipboardScript, null);
        }
    }

    private String readAsset(String name) {
        try (InputStream in = getAssets().open(name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int read;
            while ((read = in.read(buffer)) != -1) {
                out.write(buffer, 0, read);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return "";
        }
    }

    /**
     * Android's clipboard, exposed to the IDE page as window.PocketCodeClipboard.
     *
     * A WebView cannot grant a page clipboard-read permission, so the page's own
     * navigator.clipboard.readText() always fails. assets/clipboard.js routes it here.
     * The text is cached and only re-read after the clipboard changes, because the page may ask
     * many times a minute and Android shows a "pasted from clipboard" notice on every real read.
     */
    private static final class ClipboardBridge {
        private final ClipboardManager manager;
        private volatile String cached = "";
        private volatile boolean stale = true;

        ClipboardBridge(ClipboardManager manager) {
            this.manager = manager;
            manager.addPrimaryClipChangedListener(this::invalidate);
        }

        void invalidate() {
            stale = true;
        }

        @JavascriptInterface
        public String readText() {
            if (stale) {
                try {
                    ClipData clip = manager.getPrimaryClip();
                    // null: the clipboard is empty, or Android refused because the app does not
                    // have focus right now. Keep "stale" so the next call reads again.
                    if (clip != null) {
                        String text = "";
                        if (clip.getItemCount() > 0) {
                            CharSequence value = clip.getItemAt(0).getText();
                            if (value != null) {
                                text = value.toString();
                            }
                        }
                        cached = text;
                        stale = false;
                    } else {
                        cached = "";
                    }
                } catch (RuntimeException e) {
                    // Android refuses clipboard access while the app is not in front.
                }
            }
            return cached;
        }

        @JavascriptInterface
        public void writeText(String text) {
            String value = text == null ? "" : text;
            try {
                manager.setPrimaryClip(ClipData.newPlainText("PocketCode", value));
                cached = value;
                stale = false;
            } catch (RuntimeException e) {
                // Nothing useful to do: the page's write simply has no effect.
            }
        }
    }

    /**
     * Things a WebView page cannot do by itself, exposed as window.PocketCodeApp:
     * the phone's share sheet (no navigator.share in a WebView) and keeping the screen on
     * while a program runs (no wake lock in a WebView).
     */
    private final class AppBridge {
        /** A share bigger than this would crash Android's binder; nobody shares more by hand. */
        private static final int MAX_SHARE_CHARS = 200_000;

        @JavascriptInterface
        public void share(String title, String text) {
            String value = text == null ? "" : text;
            if (value.length() > MAX_SHARE_CHARS) {
                value = value.substring(0, MAX_SHARE_CHARS);
            }
            final Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("text/plain");
            send.putExtra(Intent.EXTRA_TEXT, value);
            if (title != null && !title.isEmpty()) {
                send.putExtra(Intent.EXTRA_SUBJECT, title);
            }
            main.post(() -> {
                try {
                    startActivity(Intent.createChooser(send, title == null ? "Share" : title));
                } catch (RuntimeException e) {
                    // No app can receive text, or the text was still too big: nothing to do.
                }
            });
        }

        @JavascriptInterface
        public void keepScreenOn(boolean on) {
            main.post(() -> {
                if (on) {
                    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                } else {
                    getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
            });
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
        boolean ours = uri.getPort() == IDE_PORT;
        String path = uri.getPath();
        boolean preview = uri.getPort() == IDE_PORT && path != null && path.startsWith(PREVIEW_PATH);
        return web && local && ours && !preview;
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
