package com.cardoso.ai;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Calendar;
import java.util.HashSet;
import java.util.Set;
import java.util.TimeZone;

public class PrayerAlarmReceiver extends BroadcastReceiver {

    public static final String ACTION_PRAYER_ALARM = "com.cardoso.ai.ACTION_PRAYER_ALARM";
    private static final String PREFS_NAME = "cardoso_prayer_native_prefs";
    private static final String KEY_SCHEDULE_JSON = "schedule_json";
    private static final String[] PRAYER_KEYS = {"fajr", "dhuhr", "asr", "maghrib", "isha"};

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();

        if (Intent.ACTION_BOOT_COMPLETED.equals(action)) {
            rescheduleSavedAlarms(context);
            return;
        }

        if (ACTION_PRAYER_ALARM.equals(action)) {
            Intent svc = new Intent(context, AthanPlaybackService.class);
            svc.setAction(AthanPlaybackService.ACTION_PLAY);
            svc.putExtra("prayerKey", intent.getStringExtra("prayerKey"));
            svc.putExtra("somaliName", intent.getStringExtra("somaliName"));
            svc.putExtra("arabicName", intent.getStringExtra("arabicName"));
            svc.putExtra("timeStr", intent.getStringExtra("timeStr"));
            svc.putExtra("isFajr", intent.getBooleanExtra("isFajr", false));
            svc.putExtra("playDua", intent.getBooleanExtra("playDua", true));
            svc.putExtra("isTest", intent.getBooleanExtra("isTest", false));
            svc.putExtra("baseUrl", intent.getStringExtra("baseUrl"));

            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(svc);
                } else {
                    context.startService(svc);
                }
            } catch (Exception ignored) {
            }

            // Automatically reschedule all recurring prayers for the next day
            if (!intent.getBooleanExtra("isTest", false)) {
                rescheduleSavedAlarms(context);
            }
        }
    }

    public static File getCachedAudioFile(Context context, String kind) {
        File dir = new File(context.getFilesDir(), "athan_cache");
        if (!dir.exists()) dir.mkdirs();
        String safeKind = "fajr".equals(kind) ? "fajr" : ("dua".equals(kind) ? "dua" : "standard");
        return new File(dir, "athan-" + safeKind + ".mp3");
    }

    public static void precacheAudioFilesAsync(final Context context, final String rawBaseUrl) {
        final String baseUrl = (rawBaseUrl != null && rawBaseUrl.startsWith("http"))
                ? rawBaseUrl.replaceAll("/+$", "")
                : "https://abaarso-ai.onrender.com";

        new Thread(new Runnable() {
            @Override
            public void run() {
                String[] kinds = new String[]{"standard", "fajr", "dua"};
                for (String kind : kinds) {
                    try {
                        File outFile = getCachedAudioFile(context, kind);
                        if (outFile.exists() && outFile.length() > 10000) continue;

                        URL url = new URL(baseUrl + "/api/app/prayer-audio/" + kind + ".mp3");
                        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
                        conn.setConnectTimeout(15000);
                        conn.setReadTimeout(20000);
                        if (conn.getResponseCode() == 200) {
                            File tmpFile = new File(outFile.getAbsolutePath() + ".tmp");
                            try (InputStream in = conn.getInputStream();
                                 FileOutputStream fos = new FileOutputStream(tmpFile)) {
                                byte[] buf = new byte[8192];
                                int n;
                                while ((n = in.read(buf)) > 0) {
                                    fos.write(buf, 0, n);
                                }
                            }
                            if (tmpFile.length() > 5000) {
                                tmpFile.renameTo(outFile);
                            } else {
                                tmpFile.delete();
                            }
                        }
                        conn.disconnect();
                    } catch (Exception ignored) {
                    }
                }
            }
        }).start();
    }

    public static void scheduleAllFromJson(Context context, String scheduleJson) {
        if (scheduleJson == null || scheduleJson.trim().isEmpty()) return;
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putString(KEY_SCHEDULE_JSON, scheduleJson).apply();

        cancelAll(context, false);
        try {
            JSONObject root = new JSONObject(scheduleJson);
            if (!root.optBoolean("enabled", true)) return;

            String baseUrl = root.optString("baseUrl", "https://abaarso-ai.onrender.com");
            boolean playDua = root.optBoolean("playDua", true);
            precacheAudioFilesAsync(context, baseUrl);

            Set<String> enabledSet = new HashSet<>();
            JSONArray enArr = root.optJSONArray("enabledPrayers");
            if (enArr != null) {
                for (int i = 0; i < enArr.length(); i++) {
                    enabledSet.add(enArr.optString(i, ""));
                }
            }

            JSONArray prayers = root.optJSONArray("prayers");
            if (prayers == null) return;

            AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;

            TimeZone eatTz = TimeZone.getTimeZone("GMT+03:00");
            long nowMs = System.currentTimeMillis();

            for (int i = 0; i < prayers.length(); i++) {
                JSONObject p = prayers.optJSONObject(i);
                if (p == null) continue;
                String key = p.optString("key", "");
                if (!enabledSet.isEmpty() && !enabledSet.contains(key)) continue;

                int hour = p.optInt("hour", -1);
                int minute = p.optInt("minute", -1);
                if (hour < 0 || minute < 0) continue;

                Calendar cal = Calendar.getInstance(eatTz);
                cal.setTimeInMillis(nowMs);
                cal.set(Calendar.HOUR_OF_DAY, hour);
                cal.set(Calendar.MINUTE, minute);
                cal.set(Calendar.SECOND, 0);
                cal.set(Calendar.MILLISECOND, 0);
                if (cal.getTimeInMillis() <= nowMs + 15000L) {
                    cal.add(Calendar.DAY_OF_YEAR, 1);
                }

                Intent alarmIntent = new Intent(context, PrayerAlarmReceiver.class);
                alarmIntent.setAction(ACTION_PRAYER_ALARM);
                alarmIntent.putExtra("prayerKey", key);
                alarmIntent.putExtra("somaliName", p.optString("somaliName", key));
                alarmIntent.putExtra("arabicName", p.optString("arabicName", ""));
                alarmIntent.putExtra("timeStr", p.optString("timeStr", ""));
                alarmIntent.putExtra("isFajr", p.optBoolean("isFajr", "fajr".equals(key)));
                alarmIntent.putExtra("playDua", playDua);
                alarmIntent.putExtra("isTest", false);
                alarmIntent.putExtra("baseUrl", baseUrl);

                int reqCode = 5100 + prayerIndex(key);
                PendingIntent pi = buildBroadcastPi(context, reqCode, alarmIntent);
                scheduleExactWakeAlarm(context, am, cal.getTimeInMillis(), pi);
            }
        } catch (Exception ignored) {
        }
    }

    public static void rescheduleSavedAlarms(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String saved = prefs.getString(KEY_SCHEDULE_JSON, "");
        if (saved != null && !saved.isEmpty()) {
            scheduleAllFromJson(context, saved);
        }
    }

    public static void scheduleTestAthan(Context context, String prayerKey, int delaySeconds) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        int safeDelay = Math.max(1, Math.min(30, delaySeconds));
        long triggerAt = System.currentTimeMillis() + (safeDelay * 1000L);
        String key = (prayerKey != null && !prayerKey.isEmpty()) ? prayerKey : "dhuhr";

        Intent alarmIntent = new Intent(context, PrayerAlarmReceiver.class);
        alarmIntent.setAction(ACTION_PRAYER_ALARM);
        alarmIntent.putExtra("prayerKey", key);
        alarmIntent.putExtra("somaliName", somaliNameFor(key));
        alarmIntent.putExtra("arabicName", "");
        alarmIntent.putExtra("timeStr", "TIJAABO");
        alarmIntent.putExtra("isFajr", "fajr".equals(key));
        alarmIntent.putExtra("playDua", true);
        alarmIntent.putExtra("isTest", true);
        alarmIntent.putExtra("baseUrl", "https://abaarso-ai.onrender.com");

        PendingIntent pi = buildBroadcastPi(context, 5199, alarmIntent);
        scheduleExactWakeAlarm(context, am, triggerAt, pi);
    }

    public static void cancelAll(Context context, boolean clearSaved) {
        if (clearSaved) {
            SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit().remove(KEY_SCHEDULE_JSON).apply();
        }
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        for (int i = 0; i < PRAYER_KEYS.length; i++) {
            Intent alarmIntent = new Intent(context, PrayerAlarmReceiver.class);
            alarmIntent.setAction(ACTION_PRAYER_ALARM);
            PendingIntent pi = buildBroadcastPi(context, 5100 + i, alarmIntent);
            am.cancel(pi);
        }
    }

    private static void scheduleExactWakeAlarm(Context context, AlarmManager am, long triggerAtMs, PendingIntent pi) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                Intent showIntent = new Intent(context, MainActivity.class);
                int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
                PendingIntent showPi = PendingIntent.getActivity(context, 5200, showIntent, flags);
                AlarmManager.AlarmClockInfo info = new AlarmManager.AlarmClockInfo(triggerAtMs, showPi);
                am.setAlarmClock(info, pi);
                return;
            }
        } catch (Exception ignored) {
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
            } else {
                am.set(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
            }
        } catch (Exception ignored) {
        }
    }

    private static PendingIntent buildBroadcastPi(Context context, int reqCode, Intent intent) {
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getBroadcast(context, reqCode, intent, flags);
    }

    private static int prayerIndex(String key) {
        for (int i = 0; i < PRAYER_KEYS.length; i++) {
            if (PRAYER_KEYS[i].equals(key)) return i;
        }
        return 1;
    }

    private static String somaliNameFor(String key) {
        if ("fajr".equals(key)) return "Subax";
        if ("dhuhr".equals(key)) return "Duhur";
        if ("asr".equals(key)) return "Casar";
        if ("maghrib".equals(key)) return "Maqrib";
        if ("isha".equals(key)) return "Cishe";
        return "Salaadda";
    }
}
