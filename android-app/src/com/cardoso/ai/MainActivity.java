package com.cardoso.ai;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlarmManager;
import android.app.DownloadManager;
import android.app.NotificationManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.ConnectivityManager;
import android.net.NetworkInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;

public class MainActivity extends Activity {

    private static final String APP_URL = "https://abaarso-ai.onrender.com/app";
    private static final String APP_HOST = "abaarso-ai.onrender.com";
    private static final String APP_VERSION_NAME = "1.0.3";
    private static final int FILE_CHOOSER_REQ_CODE = 1001;
    private static final int MEDIA_PERM_REQ_CODE = 1002;
    private static final int NOTIF_PERM_REQ_CODE = 1003;
    private static final long LOAD_TIMEOUT_MS = 22000L;
    private static final long OFFLINE_CACHE_TIMEOUT_MS = 3500L;

    private WebView webView;
    private ProgressBar topProgressBar;
    private LinearLayout splashOverlay;
    private TextView splashStatusText;
    private ScrollView errorOverlay;
    private TextView errorSubText;
    private TextView offlineTimesText;
    private TextView offlineAthanStatusText;
    private Button offlineToggleBtn;
    private Button offlinePermBtn;

    private ValueCallback<Uri[]> filePathCallback;
    private PermissionRequest pendingWebPermissionRequest;
    private boolean pageLoadedOnce = false;
    private long lastBackPressedAt = 0L;

    private final Handler uiHandler = new Handler(Looper.getMainLooper());
    private final Runnable loadTimeoutRunnable = new Runnable() {
        @Override
        public void run() {
            if (!pageLoadedOnce) {
                showErrorOverlay("Internet ma shidna ama server-ku wuu daahay — Eedanka Salaadda ee Offline-ka ah hoos ka tijaabi ama ka maamul!");
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Pre-create notification channels & arm built-in offline Somaliland prayer alarms on EVERY boot/install
        AthanPlaybackService.ensureNotificationChannel(getApplicationContext());
        PrayerAlarmReceiver.ensureBackupChannels(getApplicationContext());
        PrayerAlarmReceiver.ensureDefaultAlarmsScheduled(getApplicationContext());

        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        window.setStatusBarColor(Color.parseColor("#090C12"));
        window.setNavigationBarColor(Color.parseColor("#090C12"));

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#090C12"));
        root.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        // 1. Main WebView
        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#090C12"));
        webView.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
        configureWebView(webView);
        root.addView(webView);

        // 2. Slim top progress bar
        topProgressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        topProgressBar.setMax(100);
        topProgressBar.setProgress(10);
        topProgressBar.setIndeterminate(false);
        FrameLayout.LayoutParams progLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(3));
        progLp.gravity = Gravity.TOP;
        topProgressBar.setLayoutParams(progLp);
        root.addView(topProgressBar);

        // 3. Native Branded Splash Overlay
        splashOverlay = buildSplashOverlay();
        root.addView(splashOverlay);

        // 4. Native Somali Offline Prayer & Retry Overlay
        errorOverlay = buildErrorOverlay();
        errorOverlay.setVisibility(View.GONE);
        root.addView(errorOverlay);

        setContentView(root);

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            loadAppUrl();
        }
        requestPostNotificationPermissionIfNeeded();
    }

    @Override
    protected void onResume() {
        super.onResume();
        PrayerAlarmReceiver.ensureDefaultAlarmsScheduled(getApplicationContext());
        refreshOfflineOverlayState();
        notifyWebViewNativeStatusChanged();
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()));
    }

    private LinearLayout buildSplashOverlay() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(Color.parseColor("#090C12"));
        box.setPadding(dp(32), dp(32), dp(32), dp(32));
        box.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        ImageView logo = new ImageView(this);
        logo.setImageResource(R.mipmap.ic_launcher);
        LinearLayout.LayoutParams logoLp = new LinearLayout.LayoutParams(dp(84), dp(84));
        logoLp.bottomMargin = dp(18);
        logo.setLayoutParams(logoLp);
        box.addView(logo);

        TextView title = new TextView(this);
        title.setText("CARDOSO AI");
        title.setTextColor(Color.parseColor("#F3F6FB"));
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setGravity(Gravity.CENTER);
        box.addView(title);

        splashStatusText = new TextView(this);
        splashStatusText.setText("Waa la furayaa App-ka...");
        splashStatusText.setTextColor(Color.parseColor("#94A3B8"));
        splashStatusText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        splashStatusText.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams stLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        stLp.topMargin = dp(8);
        stLp.bottomMargin = dp(24);
        splashStatusText.setLayoutParams(stLp);
        box.addView(splashStatusText);

        ProgressBar spinner = new ProgressBar(this);
        spinner.setIndeterminate(true);
        LinearLayout.LayoutParams spLp = new LinearLayout.LayoutParams(dp(34), dp(34));
        spinner.setLayoutParams(spLp);
        box.addView(spinner);

        return box;
    }

    private Button makeStyledButton(String label, int startColor, int endColor, int textColor, boolean strokeOnly) {
        Button btn = new Button(this);
        btn.setText(label);
        btn.setAllCaps(false);
        btn.setTextColor(textColor);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        btn.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable bg;
        if (strokeOnly) {
            bg = new GradientDrawable();
            bg.setColor(startColor);
            bg.setStroke(dp(1), endColor);
        } else {
            bg = new GradientDrawable(GradientDrawable.Orientation.TL_BR, new int[]{startColor, endColor});
        }
        bg.setCornerRadius(dp(12));
        btn.setBackground(bg);
        btn.setPadding(dp(18), dp(12), dp(18), dp(12));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(10);
        btn.setLayoutParams(lp);
        return btn;
    }

    private ScrollView buildErrorOverlay() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(Color.parseColor("#090C12"));
        scroll.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        box.setPadding(dp(22), dp(34), dp(22), dp(34));
        box.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT));

        ImageView logo = new ImageView(this);
        logo.setImageResource(R.mipmap.ic_launcher);
        LinearLayout.LayoutParams logoLp = new LinearLayout.LayoutParams(dp(60), dp(60));
        logoLp.bottomMargin = dp(12);
        logo.setLayoutParams(logoLp);
        box.addView(logo);

        TextView heading = new TextView(this);
        heading.setText("CARDOSO AI — Offline Mode");
        heading.setTextColor(Color.parseColor("#F8FAFC"));
        heading.setTextSize(TypedValue.COMPLEX_UNIT_SP, 19);
        heading.setTypeface(Typeface.DEFAULT_BOLD);
        heading.setGravity(Gravity.CENTER);
        box.addView(heading);

        errorSubText = new TextView(this);
        errorSubText.setText("Internet ma shidna, laakiin Eedanka Salaadda & Notifications-ka Offline-ka ah way shaqeynayaan!");
        errorSubText.setTextColor(Color.parseColor("#94A3B8"));
        errorSubText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        errorSubText.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        subLp.topMargin = dp(6);
        subLp.bottomMargin = dp(16);
        errorSubText.setLayoutParams(subLp);
        box.addView(errorSubText);

        // Native Offline Prayer Card
        LinearLayout prayerCard = new LinearLayout(this);
        prayerCard.setOrientation(LinearLayout.VERTICAL);
        prayerCard.setPadding(dp(16), dp(16), dp(16), dp(14));
        GradientDrawable cardBg = new GradientDrawable();
        cardBg.setColor(Color.parseColor("#11192C"));
        cardBg.setStroke(dp(1), Color.parseColor("#10B981"));
        cardBg.setCornerRadius(dp(16));
        prayerCard.setBackground(cardBg);
        LinearLayout.LayoutParams cardLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        cardLp.bottomMargin = dp(16);
        prayerCard.setLayoutParams(cardLp);

        TextView cardTitle = new TextView(this);
        cardTitle.setText("Waqtiga Salaadda & Eedanka (Offline · EAT)");
        cardTitle.setTextColor(Color.parseColor("#34D399"));
        cardTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        cardTitle.setTypeface(Typeface.DEFAULT_BOLD);
        prayerCard.addView(cardTitle);

        offlineAthanStatusText = new TextView(this);
        offlineAthanStatusText.setTextColor(Color.parseColor("#CBD5E1"));
        offlineAthanStatusText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        LinearLayout.LayoutParams stLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        stLp.topMargin = dp(4);
        stLp.bottomMargin = dp(10);
        offlineAthanStatusText.setLayoutParams(stLp);
        prayerCard.addView(offlineAthanStatusText);

        offlineTimesText = new TextView(this);
        offlineTimesText.setTextColor(Color.parseColor("#F8FAFC"));
        offlineTimesText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        offlineTimesText.setTypeface(Typeface.MONOSPACE);
        LinearLayout.LayoutParams tmLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tmLp.bottomMargin = dp(12);
        offlineTimesText.setLayoutParams(tmLp);
        prayerCard.addView(offlineTimesText);

        offlinePermBtn = makeStyledButton(
                "Ogolow Notifications-ka Android",
                Color.parseColor("#D97706"), Color.parseColor("#B45309"), Color.WHITE, false);
        offlinePermBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                openAppNotificationSettings();
            }
        });
        prayerCard.addView(offlinePermBtn);

        offlineToggleBtn = makeStyledButton(
                "Eedanka Offline: SHIDAN",
                Color.parseColor("#10B981"), Color.parseColor("#059669"), Color.WHITE, false);
        offlineToggleBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (PrayerAlarmReceiver.isNativeAthanEnabled(getApplicationContext())) {
                    PrayerAlarmReceiver.cancelAll(getApplicationContext(), true);
                    stopNativeAthanNow();
                    Toast.makeText(MainActivity.this, "Eedanka Offline waa la damiyay", Toast.LENGTH_SHORT).show();
                } else {
                    requestPostNotificationPermissionIfNeeded();
                    String defJson = PrayerAlarmReceiver.buildDefaultOfflineScheduleJson();
                    PrayerAlarmReceiver.scheduleAllFromJson(getApplicationContext(), defJson);
                    Toast.makeText(MainActivity.this, "Eedanka 5-ta salaadood (Offline) waa la shiday!", Toast.LENGTH_SHORT).show();
                }
                refreshOfflineOverlayState();
            }
        });
        prayerCard.addView(offlineToggleBtn);

        Button testNowBtn = makeStyledButton(
                "Tijaabi Eedanka & Notification (Hadda)",
                Color.parseColor("#06B6D4"), Color.parseColor("#2563EB"), Color.WHITE, false);
        testNowBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                requestPostNotificationPermissionIfNeeded();
                PrayerAlarmReceiver.triggerInstantTestAthan(getApplicationContext(), "dhuhr", true);
                Toast.makeText(MainActivity.this, "Tijaabada Eedanka & Notification-ka hadda way bilaabatay!", Toast.LENGTH_SHORT).show();
            }
        });
        prayerCard.addView(testNowBtn);

        Button test5sBtn = makeStyledButton(
                "Tijaabi 5s (Xidh Shaashadda / Background)",
                Color.parseColor("#1E293B"), Color.parseColor("#38BDF8"), Color.parseColor("#E0F2FE"), true);
        test5sBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                requestPostNotificationPermissionIfNeeded();
                scheduleReliableNativeTest("dhuhr", 5);
                Toast.makeText(MainActivity.this, "5 ilbiriqsi kadib Eedanka & Notification-ku way soo dhacayaan — shaashadda xidh si aad u aragto!", Toast.LENGTH_LONG).show();
            }
        });
        prayerCard.addView(test5sBtn);

        Button stopBtn = makeStyledButton(
                "Jooji Eedanka",
                Color.parseColor("#3B1219"), Color.parseColor("#EF4444"), Color.parseColor("#FCA5A5"), true);
        stopBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                stopNativeAthanNow();
                Toast.makeText(MainActivity.this, "Eedanka waa la joojiyay", Toast.LENGTH_SHORT).show();
            }
        });
        prayerCard.addView(stopBtn);

        box.addView(prayerCard);

        Button retryBtn = makeStyledButton(
                "Isku Day Mar Kale (Online)",
                Color.parseColor("#06B6D4"), Color.parseColor("#2563EB"), Color.WHITE, false);
        retryBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                loadAppUrl();
            }
        });
        box.addView(retryBtn);

        Button browserBtn = makeStyledButton(
                "Ku Fur Browser-ka (Chrome)",
                Color.parseColor("#131926"), Color.parseColor("#334155"), Color.parseColor("#CBD5E1"), true);
        browserBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(APP_URL)));
                } catch (Exception ignored) {
                }
            }
        });
        box.addView(browserBtn);

        scroll.addView(box);
        refreshOfflineOverlayState();
        return scroll;
    }

    private void refreshOfflineOverlayState() {
        try {
            if (offlineTimesText == null || offlineAthanStatusText == null || offlineToggleBtn == null) return;
            TimeZone eatTz = TimeZone.getTimeZone("GMT+03:00");
            Calendar nowEat = Calendar.getInstance(eatTz);
            int month = nowEat.get(Calendar.MONTH);
            if (month < 0 || month >= PrayerAlarmReceiver.MONTHLY_TIMES.length) month = 0;

            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < PrayerAlarmReceiver.PRAYER_KEYS.length; i++) {
                String k = PrayerAlarmReceiver.PRAYER_KEYS[i];
                int h = PrayerAlarmReceiver.MONTHLY_TIMES[month][i][0];
                int m = PrayerAlarmReceiver.MONTHLY_TIMES[month][i][1];
                if (i > 0) sb.append("\n");
                sb.append(String.format(Locale.US, "%-8s : %02d:%02d EAT", PrayerAlarmReceiver.somaliNameFor(k), h, m));
            }
            offlineTimesText.setText(sb.toString());

            boolean enabled = PrayerAlarmReceiver.isNativeAthanEnabled(getApplicationContext());
            boolean hasNotif = hasNotificationPermission();
            int count = PrayerAlarmReceiver.getScheduledAlarmCount(getApplicationContext());
            offlineAthanStatusText.setText(
                    (enabled ? ("Shidan (" + Math.max(count, 5) + " salaadood · Offline MP3 Diyaar)") : "Dansan")
                            + (hasNotif ? " · Notifications OK" : " · Ogolow Notifications!"));

            if (offlinePermBtn != null) {
                offlinePermBtn.setVisibility(hasNotif ? View.GONE : View.VISIBLE);
            }
            offlineToggleBtn.setText(enabled ? "Dami Eedanka Offline" : "Daar Eedanka Offline (5 Salaadood)");
        } catch (Exception ignored) {
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebView(WebView wv) {
        WebSettings settings = wv.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        String ua = settings.getUserAgentString();
        if (ua != null) {
            ua = ua.replace("; wv)", ")");
        } else {
            ua = "Mozilla/5.0";
        }
        settings.setUserAgentString(ua + " CardosoAIApp/" + APP_VERSION_NAME);

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            cm.setAcceptThirdPartyCookies(wv, true);
        }

        wv.addJavascriptInterface(new CardosoAndroidBridge(), "CardosoAndroid");

        wv.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                topProgressBar.setVisibility(View.VISIBLE);
                errorOverlay.setVisibility(View.GONE);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                pageLoadedOnce = true;
                uiHandler.removeCallbacks(loadTimeoutRunnable);
                topProgressBar.setVisibility(View.GONE);
                splashOverlay.setVisibility(View.GONE);
                errorOverlay.setVisibility(View.GONE);
                injectBlobDownloadHook(view);
                notifyWebViewNativeStatusChanged();
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                return handleCustomUri(uri);
            }

            @SuppressWarnings("deprecation")
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleCustomUri(Uri.parse(url));
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request != null && request.isForMainFrame()) {
                    showErrorOverlay("Internet ma shidna — Eedanka Salaadda & Tijaabada Offline-ka ah hoos ka isticmaal!");
                }
            }

            @SuppressWarnings("deprecation")
            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                super.onReceivedError(view, errorCode, description, failingUrl);
                if (failingUrl != null && failingUrl.contains(APP_HOST)) {
                    showErrorOverlay("Internet ma shidna — Eedanka Salaadda & Tijaabada Offline-ka ah hoos ka isticmaal!");
                }
            }
        });

        wv.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                topProgressBar.setProgress(newProgress);
                if (newProgress >= 55 && splashOverlay.getVisibility() == View.VISIBLE) {
                    pageLoadedOnce = true;
                    uiHandler.removeCallbacks(loadTimeoutRunnable);
                    splashOverlay.setVisibility(View.GONE);
                }
                if (newProgress >= 100) {
                    topProgressBar.setVisibility(View.GONE);
                }
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        handleWebRtcPermissionRequest(request);
                    }
                });
            }

            @Override
            public boolean onShowFileChooser(
                    WebView webView,
                    ValueCallback<Uri[]> filePathCallbackArg,
                    FileChooserParams fileChooserParams) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = filePathCallbackArg;
                try {
                    Intent intent = fileChooserParams.createIntent();
                    startActivityForResult(intent, FILE_CHOOSER_REQ_CODE);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    Toast.makeText(MainActivity.this, "Fayl lama furi karin", Toast.LENGTH_SHORT).show();
                    return false;
                }
            }
        });

        wv.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(
                    String url,
                    String userAgent,
                    String contentDisposition,
                    String mimeType,
                    long contentLength) {
                if (url == null) return;
                if (url.startsWith("blob:") || url.startsWith("data:")) {
                    String fname = URLUtil.guessFileName(url, contentDisposition, mimeType);
                    convertBlobAndSave(url, fname, mimeType != null ? mimeType : "application/octet-stream");
                    return;
                }
                try {
                    DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                    req.setMimeType(mimeType);
                    String cookies = CookieManager.getInstance().getCookie(url);
                    if (cookies != null) req.addRequestHeader("cookie", cookies);
                    req.addRequestHeader("User-Agent", userAgent);
                    String filename = URLUtil.guessFileName(url, contentDisposition, mimeType);
                    req.setTitle(filename);
                    req.setDescription("CARDOSO AI Download");
                    req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename);
                    DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
                    if (dm != null) {
                        dm.enqueue(req);
                        Toast.makeText(MainActivity.this, "Waa la soo dejinayaa: " + filename, Toast.LENGTH_SHORT).show();
                    }
                } catch (Exception e) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                    } catch (Exception ignored) {
                    }
                }
            }
        });
    }

    private boolean handleCustomUri(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase() : "";
        String host = uri.getHost() != null ? uri.getHost().toLowerCase() : "";

        if (("https".equals(scheme) || "http".equals(scheme)) && host.equals(APP_HOST)) {
            if (uri.getPath() != null && uri.getPath().endsWith(".apk")) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    return true;
                } catch (Exception ignored) {
                }
            }
            return false;
        }

        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            startActivity(intent);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private void handleWebRtcPermissionRequest(PermissionRequest request) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            request.grant(request.getResources());
            return;
        }

        List<String> needed = new ArrayList<>();
        for (String res : request.getResources()) {
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)
                    && checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                needed.add(Manifest.permission.CAMERA);
            }
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)
                    && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                needed.add(Manifest.permission.RECORD_AUDIO);
            }
        }

        if (needed.isEmpty()) {
            request.grant(request.getResources());
        } else {
            pendingWebPermissionRequest = request;
            requestPermissions(needed.toArray(new String[0]), MEDIA_PERM_REQ_CODE);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == MEDIA_PERM_REQ_CODE && pendingWebPermissionRequest != null) {
            PermissionRequest req = pendingWebPermissionRequest;
            pendingWebPermissionRequest = null;

            List<String> granted = new ArrayList<>();
            for (String res : req.getResources()) {
                if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) {
                    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M
                            || checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                        granted.add(res);
                    }
                } else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) {
                    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M
                            || checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        granted.add(res);
                    }
                } else {
                    granted.add(res);
                }
            }

            if (!granted.isEmpty()) {
                req.grant(granted.toArray(new String[0]));
            } else {
                req.deny();
                Toast.makeText(this, "Ogolaanshaha Camera/Mic ayaa loo baahan yahay Live Call-ka", Toast.LENGTH_LONG).show();
            }
        } else if (requestCode == NOTIF_PERM_REQ_CODE) {
            if (grantResults != null && grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                PrayerAlarmReceiver.ensureDefaultAlarmsScheduled(getApplicationContext());
                Toast.makeText(this, "Notifications-ka Eedanka waa la ogolaaday!", Toast.LENGTH_SHORT).show();
            } else {
                Toast.makeText(this, "Ogolow Notifications-ka App-ka si Eedanka Salaadda kuu soo dhaco", Toast.LENGTH_LONG).show();
            }
            refreshOfflineOverlayState();
            notifyWebViewNativeStatusChanged();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQ_CODE && filePathCallback != null) {
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                String dataStr = data.getDataString();
                if (dataStr != null) {
                    results = new Uri[]{Uri.parse(dataStr)};
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        }
    }

    private void injectBlobDownloadHook(WebView view) {
        String js = "(function(){"
                + "if(window.__cardosoBlobHooked)return;window.__cardosoBlobHooked=true;"
                + "document.addEventListener('click',function(e){"
                + "var a=e.target&&e.target.closest?e.target.closest('a[download]'):null;"
                + "if(!a)return;var href=a.getAttribute('href')||'';"
                + "if(href.indexOf('blob:')===0||href.indexOf('data:')===0){"
                + "e.preventDefault();"
                + "var fn=a.getAttribute('download')||'cardoso-file';"
                + "fetch(href).then(function(r){return r.blob();}).then(function(b){"
                + "var rd=new FileReader();rd.onloadend=function(){"
                + "if(window.CardosoAndroid&&rd.result){window.CardosoAndroid.saveBase64File(String(rd.result),fn,b.type||'application/octet-stream');}"
                + "};rd.readAsDataURL(b);}).catch(function(){});"
                + "}},true);})();";
        view.evaluateJavascript(js, null);
    }

    private void convertBlobAndSave(String url, String filename, String mime) {
        String safeUrl = url.replace("'", "\\'");
        String safeName = filename.replace("'", "\\'");
        String safeMime = mime.replace("'", "\\'");
        String js = "fetch('" + safeUrl + "').then(function(r){return r.blob();}).then(function(b){"
                + "var rd=new FileReader();rd.onloadend=function(){"
                + "if(window.CardosoAndroid&&rd.result){window.CardosoAndroid.saveBase64File(String(rd.result),'" + safeName + "',b.type||'" + safeMime + "');}"
                + "};rd.readAsDataURL(b);}).catch(function(){});";
        webView.evaluateJavascript(js, null);
    }

    private boolean hasNotificationPermission() {
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                if (checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
                    return false;
                }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null && !nm.areNotificationsEnabled()) {
                    return false;
                }
            }
            return true;
        } catch (Exception e) {
            return true;
        }
    }

    private boolean canScheduleExactAlarmsSafe() {
        if (Build.VERSION.SDK_INT < 31) return true;
        try {
            AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
            return am == null || am.canScheduleExactAlarms();
        } catch (Exception e) {
            return true;
        }
    }

    private void requestPostNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= 33) {
            if (checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, NOTIF_PERM_REQ_CODE);
            }
        }
    }

    private void openAppNotificationSettings() {
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, NOTIF_PERM_REQ_CODE);
            return;
        }
        try {
            Intent i = new Intent();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                i.setAction(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                i.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
            } else {
                i.setAction(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                i.setData(Uri.parse("package:" + getPackageName()));
            }
            startActivity(i);
        } catch (Exception ignored) {
        }
    }

    private void openExactAlarmSettings() {
        if (Build.VERSION.SDK_INT >= 31) {
            try {
                Intent i = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM);
                i.setData(Uri.parse("package:" + getPackageName()));
                startActivity(i);
            } catch (Exception ignored) {
            }
        }
    }

    private void stopNativeAthanNow() {
        try {
            Intent stopIntent = new Intent(getApplicationContext(), AthanPlaybackService.class);
            stopIntent.setAction(AthanPlaybackService.ACTION_STOP);
            startService(stopIntent);
        } catch (Exception ignored) {
        }
    }

    private void scheduleReliableNativeTest(final String prayerKey, final int delaySeconds) {
        final String safeKey = (prayerKey != null && !prayerKey.isEmpty()) ? prayerKey : "dhuhr";
        if (delaySeconds <= 0) {
            PrayerAlarmReceiver.triggerInstantTestAthan(getApplicationContext(), safeKey, true);
            return;
        }
        final int safeDelay = Math.max(1, Math.min(30, delaySeconds));
        PrayerAlarmReceiver.scheduleTestAthan(getApplicationContext(), safeKey, safeDelay);
        // Backup in-process timer (deduplicated inside PrayerAlarmReceiver via KEY_LAST_TEST_FIRED_AT)
        // so the 5s test ALWAYS fires on time even on OEMs that delay non-exact AlarmManager intents!
        uiHandler.postDelayed(new Runnable() {
            @Override
            public void run() {
                Intent backupIntent = new Intent(getApplicationContext(), PrayerAlarmReceiver.class);
                backupIntent.setAction(PrayerAlarmReceiver.ACTION_PRAYER_ALARM);
                backupIntent.putExtra("prayerKey", safeKey);
                backupIntent.putExtra("somaliName", PrayerAlarmReceiver.somaliNameFor(safeKey));
                backupIntent.putExtra("arabicName", PrayerAlarmReceiver.arabicNameFor(safeKey));
                backupIntent.putExtra("timeStr", "TIJAABO");
                backupIntent.putExtra("isFajr", "fajr".equals(safeKey));
                backupIntent.putExtra("playDua", true);
                backupIntent.putExtra("isTest", true);
                new PrayerAlarmReceiver().onReceive(getApplicationContext(), backupIntent);
            }
        }, (safeDelay * 1000L) + 400L);
    }

    private void notifyWebViewNativeStatusChanged() {
        if (webView != null && pageLoadedOnce) {
            uiHandler.post(new Runnable() {
                @Override
                public void run() {
                    try {
                        webView.evaluateJavascript(
                                "if(typeof window.__cardosoRefreshNativeAthanStatus==='function'){window.__cardosoRefreshNativeAthanStatus();}",
                                null
                        );
                    } catch (Exception ignored) {
                    }
                }
            });
        }
    }

    private class CardosoAndroidBridge {
        @JavascriptInterface
        public boolean isNativeAthanSupported() {
            return true;
        }

        @JavascriptInterface
        public String getNativeAthanDiagnostics() {
            try {
                JSONObject obj = new JSONObject();
                obj.put("hasNotifPerm", hasNotificationPermission());
                obj.put("canExactAlarm", canScheduleExactAlarmsSafe());
                obj.put("enabled", PrayerAlarmReceiver.isNativeAthanEnabled(getApplicationContext()));
                obj.put("scheduledCount", PrayerAlarmReceiver.getScheduledAlarmCount(getApplicationContext()));
                obj.put("offlineAudioReady", PrayerAlarmReceiver.isOfflineAudioReady(getApplicationContext()));
                obj.put("versionName", APP_VERSION_NAME);
                return obj.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        @JavascriptInterface
        public void openNotificationSettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    openAppNotificationSettings();
                }
            });
        }

        @JavascriptInterface
        public void openAlarmSettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    openExactAlarmSettings();
                }
            });
        }

        @JavascriptInterface
        public void syncPrayerAlarms(final String scheduleJson) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    requestPostNotificationPermissionIfNeeded();
                    PrayerAlarmReceiver.scheduleAllFromJson(getApplicationContext(), scheduleJson);
                    refreshOfflineOverlayState();
                    notifyWebViewNativeStatusChanged();
                }
            });
        }

        @JavascriptInterface
        public void cancelPrayerAlarms() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    PrayerAlarmReceiver.cancelAll(getApplicationContext(), true);
                    stopNativeAthanNow();
                    refreshOfflineOverlayState();
                    notifyWebViewNativeStatusChanged();
                }
            });
        }

        @JavascriptInterface
        public void playInstantNativeAthan(final String prayerKey, final boolean playDua) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    requestPostNotificationPermissionIfNeeded();
                    PrayerAlarmReceiver.triggerInstantTestAthan(getApplicationContext(), prayerKey, playDua);
                }
            });
        }

        @JavascriptInterface
        public void playTestNativeAthan(final String prayerKey, final int delaySeconds) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    requestPostNotificationPermissionIfNeeded();
                    scheduleReliableNativeTest(prayerKey, delaySeconds);
                }
            });
        }

        @JavascriptInterface
        public void stopNativeAthan() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    stopNativeAthanNow();
                }
            });
        }

        @JavascriptInterface
        public void saveBase64File(final String dataUrl, final String filename, final String mimeType) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        int comma = dataUrl.indexOf(',');
                        String b64 = comma >= 0 ? dataUrl.substring(comma + 1) : dataUrl;
                        byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
                        String cleanName = (filename == null || filename.trim().isEmpty())
                                ? "CARDOSO_Download.bin"
                                : filename.replaceAll("[^a-zA-Z0-9._-]", "_");
                        String mime = (mimeType == null || mimeType.trim().isEmpty())
                                ? "application/octet-stream" : mimeType;

                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            ContentValues values = new ContentValues();
                            values.put(MediaStore.Downloads.DISPLAY_NAME, cleanName);
                            values.put(MediaStore.Downloads.MIME_TYPE, mime);
                            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                            Uri itemUri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                            if (itemUri != null) {
                                try (OutputStream out = getContentResolver().openOutputStream(itemUri)) {
                                    if (out != null) out.write(bytes);
                                }
                                Toast.makeText(MainActivity.this, "Waa la keydiyay (Downloads): " + cleanName, Toast.LENGTH_LONG).show();
                                if (cleanName.toLowerCase().endsWith(".vcf")) {
                                    try {
                                        Intent openIntent = new Intent(Intent.ACTION_VIEW);
                                        openIntent.setDataAndType(itemUri, "text/x-vcard");
                                        openIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                                        startActivity(openIntent);
                                    } catch (Exception ignored) {
                                    }
                                }
                            }
                        } else {
                            File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                            if (!dir.exists()) dir.mkdirs();
                            File outFile = new File(dir, cleanName);
                            try (FileOutputStream fos = new FileOutputStream(outFile)) {
                                fos.write(bytes);
                            }
                            Toast.makeText(MainActivity.this, "Waa la keydiyay (Downloads): " + cleanName, Toast.LENGTH_LONG).show();
                        }
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, "Faylka lama keydin karin", Toast.LENGTH_SHORT).show();
                    }
                }
            });
        }
    }

    private boolean isNetworkAvailable() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return true;
            NetworkInfo info = cm.getActiveNetworkInfo();
            return info != null && info.isConnected();
        } catch (Exception e) {
            return true;
        }
    }

    private void loadAppUrl() {
        pageLoadedOnce = false;
        errorOverlay.setVisibility(View.GONE);
        splashOverlay.setVisibility(View.VISIBLE);
        boolean online = isNetworkAvailable();
        splashStatusText.setText(online ? "Waa la furayaa CARDOSO AI..." : "Offline Mode — Waa la furayaa Cache-ka...");

        // When offline, try loading the cached /app shell first before showing our native Offline Athan panel!
        webView.getSettings().setCacheMode(online ? WebSettings.LOAD_DEFAULT : WebSettings.LOAD_CACHE_ELSE_NETWORK);

        uiHandler.removeCallbacks(loadTimeoutRunnable);
        uiHandler.postDelayed(loadTimeoutRunnable, online ? LOAD_TIMEOUT_MS : OFFLINE_CACHE_TIMEOUT_MS);
        webView.loadUrl(APP_URL);
    }

    private void showErrorOverlay(final String message) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                uiHandler.removeCallbacks(loadTimeoutRunnable);
                topProgressBar.setVisibility(View.GONE);
                splashOverlay.setVisibility(View.GONE);
                if (message != null && errorSubText != null) {
                    errorSubText.setText(message);
                }
                refreshOfflineOverlayState();
                errorOverlay.setVisibility(View.VISIBLE);
            }
        });
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) webView.saveState(outState);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        long now = System.currentTimeMillis();
        if (now - lastBackPressedAt < 2000L) {
            super.onBackPressed();
        } else {
            lastBackPressedAt = now;
            Toast.makeText(this, "Mar kale guji Back si aad uga baxdo", Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    protected void onDestroy() {
        uiHandler.removeCallbacks(loadTimeoutRunnable);
        if (webView != null) {
            webView.destroy();
        }
        super.onDestroy();
    }
}
