package com.obsidiannotes.webapp;

import android.app.Activity;
import android.os.Bundle;
import android.util.Log;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebSettings;
import android.webkit.ConsoleMessage;
import android.widget.Toast;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.content.Intent;
import android.net.Uri;
import android.util.AtomicFile;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.json.JSONObject;
import org.json.JSONArray;

/**
 * Minimal WebView host for the Obsidian Notes Vue.js app.
 *
 * Loads the bundled assets/www/index.html (built Vue.js bundle) and lets it
 * handle everything: markdown editing, encryption, backup, sync.
 *
 * No AndroidX / Jetpack dependency on purpose — keeps the APK buildable with
 * just the SDK command-line tools (no AAPT2 9-patch issues from AndroidX).
 *
 * The two setAllow...FromFileURLs flags below are the critical workaround for
 * the "white screen" issue: Vite outputs <script type="module" crossorigin>,
 * and Android WebView treats ES module loads from file:// as cross-origin
 * requests, which silently fail without these flags enabled.
 */
public class MainActivity extends Activity {

    private WebView webView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);          // localStorage for the vault
        s.setDatabaseEnabled(true);

        // ---- CRITICAL flags for loading ES modules from file:// ----
        // Without these, <script type="module" crossorigin> fails silently
        // and the user sees a blank white page.
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);

        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);

        // Surface JS console errors so white-screen issues are diagnosable.
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                Log.w("ObsidianNotes", "JS " + cm.message() + " (" + cm.sourceId() + ":" + cm.lineNumber() + ")");
                return true;
            }
        });

        // Open links inside the app instead of jumping to the browser.
        webView.addJavascriptInterface(new ProfileBridge(), "NativeProfiles");
        webView.setWebViewClient(new WebViewClient() {
            private boolean navigate(String url) {
                if (url.startsWith("file:///android_asset/www/")) return false;
                if (url.startsWith("https://") || url.startsWith("http://")) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); }
                    catch (Exception ignored) { }
                }
                return true;
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, String url) { return navigate(url); }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return navigate(request.getUrl().toString());
            }
        });
        setContentView(webView);

        // assets/www/index.html -> file:///android_asset/www/index.html
        webView.loadUrl("file:///android_asset/www/index.html");
    }

    // Profiles live in real, app-private folders and survive application updates.
    public class ProfileBridge {
        private File folder(String id) throws Exception {
            if (id == null || !id.matches("default|[a-f0-9-]{36}")) throw new Exception("Invalid profile id");
            return new File(new File(getFilesDir(), "profiles"), id);
        }
        private String readText(File file) throws Exception {
            AtomicFile atomic = new AtomicFile(file);
            try (FileInputStream in = atomic.openRead(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192]; int count;
                while ((count = in.read(buffer)) != -1) out.write(buffer, 0, count);
                return new String(out.toByteArray(), StandardCharsets.UTF_8);
            }
        }
        private void writeText(File file, String text) throws Exception {
            AtomicFile atomic = new AtomicFile(file);
            FileOutputStream out = null;
            try { out = atomic.startWrite(); out.write(text.getBytes(StandardCharsets.UTF_8)); atomic.finishWrite(out); }
            catch (Exception e) { if (out != null) atomic.failWrite(out); throw e; }
        }
        private JSONObject item(String id, String name) throws Exception {
            return new JSONObject().put("id", id).put("name", name).put("path", folder(id).getAbsolutePath());
        }
        private String result(Object value) {
            try { return new JSONObject().put("value", value == null ? JSONObject.NULL : value).toString(); }
            catch (Exception e) { return error(e); }
        }
        private String error(Exception e) {
            try { return new JSONObject().put("error", e.toString()).toString(); }
            catch (Exception ignored) { return "{\"error\":\"Profile storage error\"}"; }
        }
        @JavascriptInterface public synchronized String list() {
            try {
                File primary = folder("default");
                if (!primary.exists() && !primary.mkdirs()) throw new Exception("Cannot create profile folder");
                File meta = new File(primary, "profile.json");
                if (!meta.exists()) writeText(meta, item("default", "Основной").toString());
                JSONArray items = new JSONArray();
                File[] folders = primary.getParentFile().listFiles();
                if (folders != null) for (File dir : folders) {
                    if (!dir.isDirectory()) continue;
                    JSONObject info = new JSONObject(readText(new File(dir, "profile.json")));
                    items.put(item(dir.getName(), info.getString("name")));
                }
                return result(items);
            } catch (Exception e) { return error(e); }
        }
        @JavascriptInterface public synchronized String create(String name) {
            try {
                if (name == null || name.trim().isEmpty() || name.length() > 80) throw new Exception("Invalid profile name");
                String id = UUID.randomUUID().toString();
                File dir = folder(id);
                if (!dir.mkdirs()) throw new Exception("Cannot create profile folder");
                JSONObject info = item(id, name.trim());
                writeText(new File(dir, "profile.json"), info.toString());
                return result(info);
            } catch (Exception e) { return error(e); }
        }
        @JavascriptInterface public synchronized String read(String id) {
            try {
                File file = new File(folder(id), "data.json");
                if (!file.exists() && !new File(file.getPath() + ".bak").exists()) return result(null);
                return result(new JSONObject(readText(file)));
            } catch (Exception e) { return error(e); }
        }
        @JavascriptInterface public synchronized String write(String id, String data) {
            try {
                File dir = folder(id);
                if (!new File(dir, "profile.json").exists()) throw new Exception("Unknown profile");
                new JSONObject(data);
                writeText(new File(dir, "data.json"), data);
                return result(true);
            } catch (Exception e) { return error(e); }
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }
}
