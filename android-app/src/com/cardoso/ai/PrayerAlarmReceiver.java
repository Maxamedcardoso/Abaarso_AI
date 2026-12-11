package com.cardoso.ai;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.Calendar;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.TimeZone;

public class PrayerAlarmReceiver extends BroadcastReceiver {

    public static final String ACTION_PRAYER_ALARM = "com.cardoso.ai.ACTION_PRAYER_ALARM";
    public static final String PREFS_NAME = "cardoso_prayer_native_prefs";
    private static final String KEY_SCHEDULE_JSON = "schedule_json";
    private static final String KEY_USER_DISABLED = "user_disabled_athan";
    private static final String KEY_SCHEDULED_COUNT = "scheduled_count";
    private static final String KEY_LAST_TEST_FIRED_AT = "last_test_fired_at";

    public static final String[] PRAYER_KEYS = {"fajr", "dhuhr", "asr", "maghrib", "isha"};
    private static final String[] PRAYER_ARABIC = {"الفجر", "الظهر", "العصر", "المغرب", "العشاء"};
    public static final int[][][] MONTHLY_TIMES = {
            {{4,50},{12,5},{15,25},{18,2},{19,12}},
            {{4,52},{12,8},{15,26},{18,8},{19,16}},
            {{4,48},{12,5},{15,20},{18,8},{19,16}},
            {{4,40},{12,0},{15,12},{18,6},{19,15}},
            {{4,33},{11,57},{15,10},{18,6},{19,17}},
            {{4,35},{12,0},{15,16},{18,11},{19,23}},
            {{4,40},{12,4},{15,19},{18,16},{19,27}},
            {{4,42},{12,4},{15,16},{18,13},{19,22}},
            {{4,38},{11,58},{15,8},{18,4},{19,12}},
            {{4,32},{11,52},{15,4},{17,55},{19,4}},
            {{4,32},{11,51},{15,8},{17,52},{19,3}},
            {{4,40},{11,57},{15,18},{17,57},{19,8}}
    };

    private static volatile PowerManager.WakeLock handoffWakeLock;

    public static synchronized void acquireHandoffWakeLock(Context context) {
        try {
            if (handoffWakeLock == null) {
                PowerManager pm = (PowerManager) context.getApplicationContext().getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    handoffWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "cardoso:alarmHandoff");
                    handoffWakeLock.setReferenceCounted(false);
                }
            }
            if (handoffWakeLock != null && !handoffWakeLock.isHeld()) {
                handoffWakeLock.acquire(35_000L);
            }
        } catch (Exception ignored) {
        }
    }

    public static synchronized void releaseHandoffWakeLock() {
        try {
            if (handoffWakeLock != null && handoffWakeLock.isHeld()) {
                handoffWakeLock.release();
            }
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();

        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || "android.intent.action.QUICKBOOT_POWERON".equals(action)
                || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
                || Intent.ACTION_TIME_CHANGED.equals(action)
                || Intent.ACTION_TIMEZONE_CHANGED.equals(action)
                || "android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED".equals(action)) {
            ensureDefaultAlarmsScheduled(context);
            return;
        }

        if (ACTION_PRAYER_ALARM.equals(action)) {
            acquireHandoffWakeLock(context);
            String prayerKey = intent.getStringExtra("prayerKey");
            String somaliName = intent.getStringExtra("somaliName");
            String arabicName = intent.getStringExtra("arabicName");
            String timeStr = intent.getStringExtra("timeStr");
            boolean isFajr = intent.getBooleanExtra("isFajr", "fajr".equals(prayerKey));
            boolean playDua = intent.getBooleanExtra("playDua", true);
            boolean isTest = intent.getBooleanExtra("isTest", false);

            // Prevent duplicate double-fire if backup Handler & AlarmManager fire within 3s of each other on a test
            if (isTest) {
                SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                long lastTest = prefs.getLong(KEY_LAST_TEST_FIRED_AT, 0L);
                long now = System.currentTimeMillis();
                if (now - lastTest < 2500L) {
                    releaseHandoffWakeLock();
                    return;
                }
                prefs.edit().putLong(KEY_LAST_TEST_FIRED_AT, now).apply();
            }

            triggerAthanServiceOrFallback(
                    context,
                    prayerKey,
                    somaliName,
                    arabicName,
                    timeStr,
                    isFajr,
                    playDua,
                    isTest,
                    intent.getStringExtra("baseUrl")
            );

            // Automatically reschedule all recurring prayers for the next day
            if (!isTest) {
                rescheduleSavedAlarms(context);
            }
        }
    }

    public static void triggerAthanServiceOrFallback(
            Context context,
            String prayerKey,
            String somaliName,
            String arabicName,
            String timeStr,
            boolean isFajr,
            boolean playDua,
            boolean isTest,
            String baseUrl) {
        Context appCtx = context.getApplicationContext();
        acquireHandoffWakeLock(appCtx);

        Intent svc = new Intent(appCtx, AthanPlaybackService.class);
        svc.setAction(AthanPlaybackService.ACTION_PLAY);
        svc.putExtra("prayerKey", prayerKey != null ? prayerKey : "dhuhr");
        svc.putExtra("somaliName", somaliName != null ? somaliName : somaliNameFor(prayerKey));
        svc.putExtra("arabicName", arabicName != null ? arabicName : arabicNameFor(prayerKey));
        svc.putExtra("timeStr", timeStr != null ? timeStr : "");
        svc.putExtra("isFajr", isFajr);
        svc.putExtra("playDua", playDua);
        svc.putExtra("isTest", isTest);
        if (baseUrl != null) svc.putExtra("baseUrl", baseUrl);

        boolean startedSvc = false;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                appCtx.startForegroundService(svc);
            } else {
                appCtx.startService(svc);
            }
            startedSvc = true;
        } catch (Throwable ignored) {
            startedSvc = false;
        }

        if (!startedSvc) {
            postDirectBackupNotification(appCtx, somaliName, arabicName, timeStr, isFajr, isTest);
            releaseHandoffWakeLock();
        }
    }

    public static void ensureBackupChannels(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        try {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            try {
                if (nm.getNotificationChannel("cardoso_prayer_alert_backup_v1") != null) {
                    nm.deleteNotificationChannel("cardoso_prayer_alert_backup_v1");
                }
            } catch (Exception ignored) {
            }
            createSoundChannelIfMissing(context, nm, "cardoso_prayer_alert_backup_v2", "Eedanka Salaadaha", R.raw.athan_standard);
            createSoundChannelIfMissing(context, nm, "cardoso_prayer_alert_fajr_v2", "Eedanka Subaxda (Fajr)", R.raw.athan_fajr);
        } catch (Exception ignored) {
        }
    }

    private static void createSoundChannelIfMissing(Context context, NotificationManager nm, String channelId, String name, int rawResId) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        if (nm.getNotificationChannel(channelId) != null) return;
        Uri soundUri = Uri.parse("android.resource://" + context.getPackageName() + "/" + rawResId);
        NotificationChannel ch = new NotificationChannel(channelId, name, NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("Ogeysiiska & codka Eedanka salaadda (Offline & Online)");
        ch.enableVibration(true);
        ch.setVibrationPattern(new long[]{0, 400, 200, 400, 200, 600});
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        ch.setSound(
                soundUri,
                new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
        );
        nm.createNotificationChannel(ch);
    }

    public static void postDirectBackupNotification(
            Context context,
            String somaliName,
            String arabicName,
            String timeStr,
            boolean isFajr,
            boolean isTest) {
        try {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            ensureBackupChannels(context);

            int rawResId = isFajr ? R.raw.athan_fajr : R.raw.athan_standard;
            Uri athanSoundUri = Uri.parse("android.resource://" + context.getPackageName() + "/" + rawResId);
            String backupChannelId = isFajr ? "cardoso_prayer_alert_fajr_v2" : "cardoso_prayer_alert_backup_v2";

            int pFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) pFlags |= PendingIntent.FLAG_IMMUTABLE;
            Intent openIntent = new Intent(context, MainActivity.class);
            openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent pi = PendingIntent.getActivity(context, 5301, openIntent, pFlags);

            String prefix = isTest ? "[TIJAABO] " : "";
            String title = prefix + "Waqtiga Salaadda " + (somaliName != null ? somaliName : "Salaadda")
                    + (arabicName != null && !arabicName.isEmpty() ? (" (" + arabicName + ")") : "");
            String body = "Allahu Akbar! Waxaa la gaadhay Salaadda"
                    + (timeStr != null && !timeStr.isEmpty() ? (" (" + timeStr + " EAT)") : "")
                    + " — Eedanku wuu dhawaaqayaa.";

            Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    ? new Notification.Builder(context, backupChannelId)
                    : new Notification.Builder(context);
            b.setSmallIcon(R.mipmap.ic_launcher)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setContentIntent(pi)
                    .setAutoCancel(true)
                    .setCategory(Notification.CATEGORY_ALARM)
                    .setVisibility(Notification.VISIBILITY_PUBLIC);
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
                b.setPriority(Notification.PRIORITY_MAX);
                b.setSound(athanSoundUri, AudioManager.STREAM_ALARM);
            }
            nm.notify(4402, b.build());
        } catch (Exception ignored) {
        }
    }

    public static File getCachedAudioFile(Context context, String kind) {
        File dir = new File(context.getFilesDir(), "athan_cache");
        if (!dir.exists()) dir.mkdirs();
        String safeKind = "fajr".equals(kind) ? "fajr" : ("dua".equals(kind) ? "dua" : "standard");
        return new File(dir, "athan-" + safeKind + ".mp3");
    }

    /**
     * Extracts the bundled offline MP3s from `res/raw/` into `filesDir/athan_cache/` (100% offline, 0 network!).
     * Guarantees every Android MediaPlayer implementation has a real seekable local file ready immediately!
     */
    public static void extractBundledAudioOfflineAsync(final Context context) {
        final Context appCtx = context.getApplicationContext();
        new Thread(new Runnable() {
            @Override
            public void run() {
                extractBundledAudioOfflineSync(appCtx);
            }
        }).start();
    }

    public static void extractBundledAudioOfflineSync(Context context) {
        String[] kinds = new String[]{"standard", "fajr", "dua"};
        int[] resIds = new int[]{R.raw.athan_standard, R.raw.athan_fajr, R.raw.dua_after_athan};
        for (int i = 0; i < kinds.length; i++) {
            try {
                File outFile = getCachedAudioFile(context, kinds[i]);
                if (outFile.exists() && outFile.length() > 50000) continue;
                File tmpFile = new File(outFile.getAbsolutePath() + ".tmp");
                try (InputStream in = context.getResources().openRawResource(resIds[i]);
                     FileOutputStream fos = new FileOutputStream(tmpFile)) {
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        fos.write(buf, 0, n);
                    }
                }
                if (tmpFile.length() > 10000) {
                    tmpFile.renameTo(outFile);
                } else {
                    tmpFile.delete();
                }
            } catch (Exception ignored) {
            }
        }
    }

    public static boolean isOfflineAudioReady(Context context) {
        try {
            File std = getCachedAudioFile(context, "standard");
            if (std.exists() && std.length() > 50000) return true;
            return context.getResources().openRawResourceFd(R.raw.athan_standard) != null;
        } catch (Exception e) {
            return false;
        }
    }

    public static String buildDefaultOfflineScheduleJson() {
        try {
            TimeZone eatTz = TimeZone.getTimeZone("GMT+03:00");
            Calendar nowEat = Calendar.getInstance(eatTz);
            int month = nowEat.get(Calendar.MONTH);
            if (month < 0 || month >= MONTHLY_TIMES.length) month = 0;

            JSONObject root = new JSONObject();
            root.put("enabled", true);
            root.put("playDua", true);
            root.put("baseUrl", "https://abaarso-ai.onrender.com");

            JSONArray enabledArr = new JSONArray();
            JSONArray prayersArr = new JSONArray();
            for (int i = 0; i < PRAYER_KEYS.length; i++) {
                String k = PRAYER_KEYS[i];
                enabledArr.put(k);
                int h = MONTHLY_TIMES[month][i][0];
                int m = MONTHLY_TIMES[month][i][1];
                JSONObject p = new JSONObject();
                p.put("key", k);
                p.put("somaliName", somaliNameFor(k));
                p.put("arabicName", PRAYER_ARABIC[i]);
                p.put("hour", h);
                p.put("minute", m);
                p.put("isFajr", "fajr".equals(k));
                p.put("timeStr", String.format(Locale.US, "%02d:%02d", h, m));
                prayersArr.put(p);
            }
            root.put("enabledPrayers", enabledArr);
            root.put("prayers", prayersArr);
            return root.toString();
        } catch (Exception e) {
            return "";
        }
    }

    public static boolean isNativeAthanEnabled(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return !prefs.getBoolean(KEY_USER_DISABLED, false);
    }

    public static int getScheduledAlarmCount(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return prefs.getInt(KEY_SCHEDULED_COUNT, 0);
    }

    /**
     * Automatically ensures all 5 Somaliland daily prayer alarms are armed offline on first APK
     * launch and across reboots (unless the user explicitly turned Athan OFF).
     */
    public static void ensureDefaultAlarmsScheduled(Context context) {
        Context appCtx = context.getApplicationContext();
        ensureBackupChannels(appCtx);
        extractBundledAudioOfflineAsync(appCtx);

        SharedPreferences prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        if (prefs.getBoolean(KEY_USER_DISABLED, false)) {
            return;
        }
        String saved = prefs.getString(KEY_SCHEDULE_JSON, "");
        if (saved == null || saved.trim().isEmpty()) {
            saved = buildDefaultOfflineScheduleJson();
        }
        if (saved != null && !saved.trim().isEmpty()) {
            scheduleAllFromJson(appCtx, saved);
        }
    }

    public static void scheduleAllFromJson(Context context, String scheduleJson) {
        if (scheduleJson == null || scheduleJson.trim().isEmpty()) return;
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);

        try {
            JSONObject root = new JSONObject(scheduleJson);
            boolean enabled = root.optBoolean("enabled", true);
            prefs.edit()
                    .putString(KEY_SCHEDULE_JSON, scheduleJson)
                    .putBoolean(KEY_USER_DISABLED, !enabled)
                    .apply();

            cancelAll(context, false);
            if (!enabled) return;

            String baseUrl = root.optString("baseUrl", "https://abaarso-ai.onrender.com");
            boolean playDua = root.optBoolean("playDua", true);
            extractBundledAudioOfflineAsync(context);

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
            int scheduledCount = 0;

            for (int i = 0; i < prayers.length(); i++) {
                JSONObject p = prayers.optJSONObject(i);
                if (p == null) continue;
                String key = p.optString("key", "");
                if (!enabledSet.isEmpty() && !enabledSet.contains(key)) continue;

                int idx = prayerIndex(key);
                int hour = p.optInt("hour", -1);
                int minute = p.optInt("minute", -1);

                Calendar nowEat = Calendar.getInstance(eatTz);
                nowEat.setTimeInMillis(nowMs);
                int eatMonth = nowEat.get(Calendar.MONTH);
                if (eatMonth >= 0 && eatMonth < MONTHLY_TIMES.length && idx >= 0 && idx < 5) {
                    hour = MONTHLY_TIMES[eatMonth][idx][0];
                    minute = MONTHLY_TIMES[eatMonth][idx][1];
                }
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

                String resolvedTimeStr = String.format(Locale.US, "%02d:%02d", hour, minute);

                Intent alarmIntent = new Intent(context, PrayerAlarmReceiver.class);
                alarmIntent.setAction(ACTION_PRAYER_ALARM);
                alarmIntent.putExtra("prayerKey", key);
                alarmIntent.putExtra("somaliName", p.optString("somaliName", somaliNameFor(key)));
                alarmIntent.putExtra("arabicName", p.optString("arabicName", arabicNameFor(key)));
                alarmIntent.putExtra("timeStr", resolvedTimeStr);
                alarmIntent.putExtra("isFajr", p.optBoolean("isFajr", "fajr".equals(key)));
                alarmIntent.putExtra("playDua", playDua);
                alarmIntent.putExtra("isTest", false);
                alarmIntent.putExtra("baseUrl", baseUrl);

                int reqCode = 5100 + prayerIndex(key);
                PendingIntent pi = buildBroadcastPi(context, reqCode, alarmIntent);
                scheduleExactWakeAlarm(context, am, cal.getTimeInMillis(), pi);
                scheduledCount++;
            }
            prefs.edit().putInt(KEY_SCHEDULED_COUNT, scheduledCount).apply();
        } catch (Exception ignored) {
        }
    }

    public static void rescheduleSavedAlarms(Context context) {
        ensureDefaultAlarmsScheduled(context);
    }

    public static void triggerInstantTestAthan(Context context, String prayerKey, boolean playDua) {
        String key = (prayerKey != null && !prayerKey.isEmpty()) ? prayerKey : "dhuhr";
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putLong(KEY_LAST_TEST_FIRED_AT, System.currentTimeMillis()).apply();
        triggerAthanServiceOrFallback(
                context,
                key,
                somaliNameFor(key),
                arabicNameFor(key),
                "TIJAABO",
                "fajr".equals(key),
                playDua,
                true,
                "https://abaarso-ai.onrender.com"
        );
    }

    public static void scheduleTestAthan(Context context, String prayerKey, int delaySeconds) {
        String key = (prayerKey != null && !prayerKey.isEmpty()) ? prayerKey : "dhuhr";
        if (delaySeconds <= 0) {
            triggerInstantTestAthan(context, key, true);
            return;
        }
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) {
            triggerInstantTestAthan(context, key, true);
            return;
        }
        int safeDelay = Math.max(1, Math.min(30, delaySeconds));
        long triggerAt = System.currentTimeMillis() + (safeDelay * 1000L);

        Intent alarmIntent = new Intent(context, PrayerAlarmReceiver.class);
        alarmIntent.setAction(ACTION_PRAYER_ALARM);
        alarmIntent.putExtra("prayerKey", key);
        alarmIntent.putExtra("somaliName", somaliNameFor(key));
        alarmIntent.putExtra("arabicName", arabicNameFor(key));
        alarmIntent.putExtra("timeStr", "TIJAABO");
        alarmIntent.putExtra("isFajr", "fajr".equals(key));
        alarmIntent.putExtra("playDua", true);
        alarmIntent.putExtra("isTest", true);
        alarmIntent.putExtra("baseUrl", "https://abaarso-ai.onrender.com");

        PendingIntent pi = buildBroadcastPi(context, 5199, alarmIntent);
        scheduleExactWakeAlarm(context, am, triggerAt, pi);
    }

    public static void cancelAll(Context context, boolean clearSaved) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        if (clearSaved) {
            prefs.edit()
                    .putBoolean(KEY_USER_DISABLED, true)
                    .putInt(KEY_SCHEDULED_COUNT, 0)
                    .apply();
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
        boolean canExact = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms();
        if (canExact) {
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
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
                    return;
                }
            } catch (Exception ignored) {
            }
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

    public static int prayerIndex(String key) {
        for (int i = 0; i < PRAYER_KEYS.length; i++) {
            if (PRAYER_KEYS[i].equals(key)) return i;
        }
        return 1;
    }

    public static String somaliNameFor(String key) {
        if ("fajr".equals(key)) return "Subax";
        if ("dhuhr".equals(key)) return "Duhur";
        if ("asr".equals(key)) return "Casar";
        if ("maghrib".equals(key)) return "Maqrib";
        if ("isha".equals(key)) return "Cishe";
        return "Salaadda";
    }

    public static String arabicNameFor(String key) {
        int idx = prayerIndex(key);
        if (idx >= 0 && idx < PRAYER_ARABIC.length) return PRAYER_ARABIC[idx];
        return "";
    }
}
