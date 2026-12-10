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
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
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
    private static final int[][][] MONTHLY_TIMES = {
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

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();

        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || "android.intent.action.QUICKBOOT_POWERON".equals(action)
                || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            rescheduleSavedAlarms(context);
            return;
        }

        if (ACTION_PRAYER_ALARM.equals(action)) {
            String prayerKey = intent.getStringExtra("prayerKey");
            String somaliName = intent.getStringExtra("somaliName");
            String arabicName = intent.getStringExtra("arabicName");
            String timeStr = intent.getStringExtra("timeStr");
            boolean isFajr = intent.getBooleanExtra("isFajr", false);
            boolean playDua = intent.getBooleanExtra("playDua", true);
            boolean isTest = intent.getBooleanExtra("isTest", false);

            Intent svc = new Intent(context, AthanPlaybackService.class);
            svc.setAction(AthanPlaybackService.ACTION_PLAY);
            svc.putExtra("prayerKey", prayerKey);
            svc.putExtra("somaliName", somaliName);
            svc.putExtra("arabicName", arabicName);
            svc.putExtra("timeStr", timeStr);
            svc.putExtra("isFajr", isFajr);
            svc.putExtra("playDua", playDua);
            svc.putExtra("isTest", isTest);
            svc.putExtra("baseUrl", intent.getStringExtra("baseUrl"));

            boolean startedSvc = false;
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(svc);
                } else {
                    context.startService(svc);
                }
                startedSvc = true;
            } catch (Exception ignored) {
                startedSvc = false;
            }

            if (!startedSvc) {
                postDirectBackupNotification(context, somaliName, arabicName, timeStr, isFajr, isTest);
            }

            // Automatically reschedule all recurring prayers for the next day
            if (!isTest) {
                rescheduleSavedAlarms(context);
            }
        }
    }

    private static void postDirectBackupNotification(
            Context context,
            String somaliName,
            String arabicName,
            String timeStr,
            boolean isFajr,
            boolean isTest) {
        try {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel("cardoso_prayer_alert_backup_v1") != null) {
                    nm.deleteNotificationChannel("cardoso_prayer_alert_backup_v1");
                }
            } catch (Exception ignored) {
            }
            int rawResId = isFajr ? R.raw.athan_fajr : R.raw.athan_standard;
            Uri athanSoundUri = Uri.parse("android.resource://" + context.getPackageName() + "/" + rawResId);
            String backupChannelId = isFajr ? "cardoso_prayer_alert_fajr_v2" : "cardoso_prayer_alert_backup_v2";
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationChannel ch = nm.getNotificationChannel(backupChannelId);
                if (ch == null) {
                    ch = new NotificationChannel(
                            backupChannelId,
                            isFajr ? "Eedanka Subaxda (Fajr)" : "Eedanka Salaadaha",
                            NotificationManager.IMPORTANCE_HIGH
                    );
                    ch.setDescription("Ogeysiiska & codka Eedanka salaadda (Offline & Online)");
                    ch.enableVibration(true);
                    ch.setVibrationPattern(new long[]{0, 400, 200, 400, 200, 600});
                    ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                    ch.setSound(
                            athanSoundUri,
                            new AudioAttributes.Builder()
                                    .setUsage(AudioAttributes.USAGE_ALARM)
                                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                                    .build()
                    );
                    nm.createNotificationChannel(ch);
                }
            }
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

                String resolvedTimeStr = String.format(java.util.Locale.US, "%02d:%02d", hour, minute);

                Intent alarmIntent = new Intent(context, PrayerAlarmReceiver.class);
                alarmIntent.setAction(ACTION_PRAYER_ALARM);
                alarmIntent.putExtra("prayerKey", key);
                alarmIntent.putExtra("somaliName", p.optString("somaliName", key));
                alarmIntent.putExtra("arabicName", p.optString("arabicName", ""));
                alarmIntent.putExtra("timeStr", resolvedTimeStr);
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
