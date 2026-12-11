package com.cardoso.ai;

import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

/**
 * Top-level PUBLIC JavaScript interface exposed to WebView as `window.CardosoAndroid`.
 *
 * IMPORTANT: Android WebView (Chromium GinJavaBridge on Android 12-15 / Samsung One UI)
 * strictly requires BOTH the class AND its @JavascriptInterface methods to be `public`!
 * Keeping this as a top-level public class guarantees zero reflection visibility failures.
 */
public class CardosoAndroidBridge {

    private final MainActivity activity;

    public CardosoAndroidBridge(MainActivity activity) {
        this.activity = activity;
    }

    @JavascriptInterface
    public boolean isNativeAthanSupported() {
        return true;
    }

    @JavascriptInterface
    public String getAppVersion() {
        return MainActivity.APP_VERSION_NAME;
    }

    @JavascriptInterface
    public String getNativeAthanDiagnostics() {
        try {
            JSONObject obj = new JSONObject();
            obj.put("hasNotifPerm", activity.hasNotificationPermission());
            obj.put("canExactAlarm", activity.canScheduleExactAlarmsSafe());
            obj.put("enabled", PrayerAlarmReceiver.isNativeAthanEnabled(activity.getApplicationContext()));
            obj.put("scheduledCount", PrayerAlarmReceiver.getScheduledAlarmCount(activity.getApplicationContext()));
            obj.put("offlineAudioReady", PrayerAlarmReceiver.isOfflineAudioReady(activity.getApplicationContext()));
            obj.put("versionName", MainActivity.APP_VERSION_NAME);
            return obj.toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    @JavascriptInterface
    public void openNotificationSettings() {
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                activity.openAppNotificationSettings();
            }
        });
    }

    @JavascriptInterface
    public void openAlarmSettings() {
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                activity.openExactAlarmSettings();
            }
        });
    }

    @JavascriptInterface
    public void syncPrayerAlarms(final String scheduleJson) {
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                activity.requestPostNotificationPermissionIfNeeded();
                PrayerAlarmReceiver.scheduleAllFromJson(activity.getApplicationContext(), scheduleJson);
                activity.refreshOfflineOverlayState();
                activity.notifyWebViewNativeStatusChanged();
            }
        });
    }

    @JavascriptInterface
    public void cancelPrayerAlarms() {
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                PrayerAlarmReceiver.cancelAll(activity.getApplicationContext(), true);
                activity.stopNativeAthanNow();
                activity.refreshOfflineOverlayState();
                activity.notifyWebViewNativeStatusChanged();
            }
        });
    }

    @JavascriptInterface
    public void playInstantNativeAthan(final String prayerKey, final boolean playDua) {
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                activity.requestPostNotificationPermissionIfNeeded();
                PrayerAlarmReceiver.triggerInstantTestAthan(activity.getApplicationContext(), prayerKey, playDua);
            }
        });
    }

    @JavascriptInterface
    public void playTestNativeAthan(final String prayerKey, final int delaySeconds) {
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                activity.requestPostNotificationPermissionIfNeeded();
                activity.scheduleReliableNativeTest(prayerKey, delaySeconds);
            }
        });
    }

    @JavascriptInterface
    public void stopNativeAthan() {
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                activity.stopNativeAthanNow();
            }
        });
    }

    @JavascriptInterface
    public void saveBase64File(final String dataUrl, final String filename, final String mimeType) {
        activity.runOnUiThread(new Runnable() {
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
                        Uri itemUri = activity.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                        if (itemUri != null) {
                            try (OutputStream out = activity.getContentResolver().openOutputStream(itemUri)) {
                                if (out != null) out.write(bytes);
                            }
                            Toast.makeText(activity, "Waa la keydiyay (Downloads): " + cleanName, Toast.LENGTH_LONG).show();
                            if (cleanName.toLowerCase().endsWith(".vcf")) {
                                try {
                                    Intent openIntent = new Intent(Intent.ACTION_VIEW);
                                    openIntent.setDataAndType(itemUri, "text/x-vcard");
                                    openIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                                    activity.startActivity(openIntent);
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
                        Toast.makeText(activity, "Waa la keydiyay (Downloads): " + cleanName, Toast.LENGTH_LONG).show();
                    }
                } catch (Exception e) {
                    Toast.makeText(activity, "Faylka lama keydin karin", Toast.LENGTH_SHORT).show();
                }
            }
        });
    }
}
