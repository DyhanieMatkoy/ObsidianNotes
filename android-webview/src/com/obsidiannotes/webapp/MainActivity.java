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
        webView.setWebViewClient(new WebViewClient());
        setContentView(webView);

        // assets/www/index.html -> file:///android_asset/www/index.html
        webView.loadUrl("file:///android_asset/www/index.html");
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
