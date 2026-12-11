package com.cardoso.ai;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.content.res.AssetFileDescriptor;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

import java.io.File;
import java.io.FileInputStream;

public class AthanPlaybackService extends Service {

    public static final String ACTION_PLAY = "com.cardoso.ai.ACTION_PLAY_ATHAN";
    public static final String ACTION_STOP = "com.cardoso.ai.ACTION_STOP_ATHAN";
    public static final String CHANNEL_ID = "cardoso_prayer_athan_v3";
    private static final int NOTIFICATION_ID = 4401;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private MediaPlayer mediaPlayer;
    private PowerManager.WakeLock wakeLock;
    private AudioManager.OnAudioFocusChangeListener focusListener;
    private AudioFocusRequest audioFocusRequest;
    private boolean playDuaNext = true;
    private boolean playingDuaStage = false;
    private String baseUrl = "https://abaarso-ai.onrender.com";
    private Notification lastNotification;
    private volatile int playbackGeneration = 0;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopPlaybackAndSelf();
            return START_NOT_STICKY;
        }

        acquireWakeLock();
        PrayerAlarmReceiver.releaseHandoffWakeLock();

        String prayerKey = intent != null ? intent.getStringExtra("prayerKey") : "dhuhr";
        String somaliName = intent != null ? intent.getStringExtra("somaliName") : PrayerAlarmReceiver.somaliNameFor(prayerKey);
        String arabicName = intent != null ? intent.getStringExtra("arabicName") : PrayerAlarmReceiver.arabicNameFor(prayerKey);
        String timeStr = intent != null ? intent.getStringExtra("timeStr") : "";
        boolean isFajr = intent != null && intent.getBooleanExtra("isFajr", "fajr".equals(prayerKey));
        boolean isTest = intent != null && intent.getBooleanExtra("isTest", false);
        playDuaNext = intent == null || intent.getBooleanExtra("playDua", true);
        String passedBase = intent != null ? intent.getStringExtra("baseUrl") : null;
        if (passedBase != null && passedBase.startsWith("http")) {
            baseUrl = passedBase.replaceAll("/+$", "");
        }
        playingDuaStage = false;

        ensureNotificationChannel(this);
        lastNotification = buildNotification(somaliName, arabicName, timeStr, isTest);

        boolean fgStarted = false;
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIFICATION_ID, lastNotification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFICATION_ID, lastNotification);
            }
            fgStarted = true;
        } catch (Throwable ignored) {
            fgStarted = false;
        }

        // If Android 14+ ever blocks Foreground Service start from background, STILL post high-priority notification!
        if (!fgStarted) {
            try {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null && lastNotification != null) {
                    nm.notify(NOTIFICATION_ID, lastNotification);
                }
            } catch (Exception ignored) {
            }
        }

        startAudioTrack(isFajr ? "fajr" : "standard", somaliName, arabicName, timeStr, isFajr, isTest);

        return START_NOT_STICKY;
    }

    public static void ensureNotificationChannel(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            try {
                if (nm.getNotificationChannel("cardoso_prayer_athan_v1") != null) {
                    nm.deleteNotificationChannel("cardoso_prayer_athan_v1");
                }
                if (nm.getNotificationChannel("cardoso_prayer_athan_v2") != null) {
                    nm.deleteNotificationChannel("cardoso_prayer_athan_v2");
                }
            } catch (Exception ignored) {
            }
            NotificationChannel existing = nm.getNotificationChannel(CHANNEL_ID);
            if (existing == null) {
                NotificationChannel ch = new NotificationChannel(
                        CHANNEL_ID,
                        "Eedanka & Waqtiga Salaadda",
                        NotificationManager.IMPORTANCE_HIGH
                );
                ch.setDescription("Ogeysiiska tooska ah iyo codka Eedanka 5-ta salaadood (Offline & Online)");
                ch.enableVibration(true);
                ch.setVibrationPattern(new long[]{0, 400, 200, 400, 200, 600});
                ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                ch.setSound(null, null); // MediaPlayer plays the full bundled offline Athan cleanly
                nm.createNotificationChannel(ch);
            }
        }
    }

    private Notification buildNotification(String somaliName, String arabicName, String timeStr, boolean isTest) {
        int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            pendingFlags |= PendingIntent.FLAG_IMMUTABLE;
        }

        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentPi = PendingIntent.getActivity(this, 10, openIntent, pendingFlags);

        Intent stopIntent = new Intent(this, AthanPlaybackService.class);
        stopIntent.setAction(ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(this, 11, stopIntent, pendingFlags);

        String titlePrefix = isTest ? "[TIJAABO] " : "";
        String title = titlePrefix + "Waqtiga Salaadda " + (somaliName != null ? somaliName : "Salaadda")
                + (arabicName != null && !arabicName.isEmpty() ? (" (" + arabicName + ")") : "");
        String body = "Allahu Akbar! Eedanka Salaadda"
                + (timeStr != null && !timeStr.isEmpty() ? (" (" + timeStr + " EAT)") : "")
                + " ayaa socda.";

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);

        builder.setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(body)
                .setContentIntent(contentPi)
                .setOngoing(true)
                .setAutoCancel(false)
                .setCategory(Notification.CATEGORY_ALARM)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .addAction(0, "Jooji Eedanka", stopPi);

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            builder.setPriority(Notification.PRIORITY_MAX);
        }

        return builder.build();
    }

    private int getRawAudioResId(String kind) {
        if ("fajr".equals(kind)) return R.raw.athan_fajr;
        if ("dua".equals(kind)) return R.raw.dua_after_athan;
        return R.raw.athan_standard;
    }

    private boolean shouldUseMediaStream() {
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return false;
            int alarmVol = am.getStreamVolume(AudioManager.STREAM_ALARM);
            int musicVol = am.getStreamVolume(AudioManager.STREAM_MUSIC);
            int alarmMax = Math.max(1, am.getStreamMaxVolume(AudioManager.STREAM_ALARM));
            // Prefer USAGE_ALARM (rings even on Vibrate/DND), unless Alarm stream is muted/very low while Media is louder
            if (alarmVol <= 0 && musicVol > 0) return true;
            if ((alarmVol * 100 / alarmMax) < 15 && musicVol > alarmVol) return true;
            return false;
        } catch (Exception e) {
            return false;
        }
    }

    private void requestAthanAudioFocus(boolean useMediaStream) {
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return;
            if (focusListener == null) {
                focusListener = new AudioManager.OnAudioFocusChangeListener() {
                    @Override
                    public void onAudioFocusChange(int focusChange) {
                        // Continue playing Adhan clearly
                    }
                };
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(useMediaStream ? AudioAttributes.USAGE_MEDIA : AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                        .build();
                audioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                        .setAudioAttributes(attrs)
                        .setOnAudioFocusChangeListener(focusListener)
                        .build();
                am.requestAudioFocus(audioFocusRequest);
            } else {
                am.requestAudioFocus(
                        focusListener,
                        useMediaStream ? AudioManager.STREAM_MUSIC : AudioManager.STREAM_ALARM,
                        AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
                );
            }
        } catch (Exception ignored) {
        }
    }

    private void abandonAthanAudioFocus() {
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && audioFocusRequest != null) {
                am.abandonAudioFocusRequest(audioFocusRequest);
                audioFocusRequest = null;
            } else if (focusListener != null) {
                am.abandonAudioFocus(focusListener);
            }
        } catch (Exception ignored) {
        }
    }

    private void startAudioTrack(
            final String kind,
            final String somaliName,
            final String arabicName,
            final String timeStr,
            final boolean isFajr,
            final boolean isTest) {
        releasePlayer();
        final int gen = ++playbackGeneration;
        final boolean useMediaFallback = shouldUseMediaStream();

        new Thread(new Runnable() {
            @Override
            public void run() {
                if (gen != playbackGeneration) return;
                MediaPlayer prepared = prepareBundledOfflinePlayer(kind, useMediaFallback);
                if (gen != playbackGeneration) {
                    if (prepared != null) {
                        try { prepared.release(); } catch (Exception ignored) {}
                    }
                    return;
                }
                if (prepared == null) {
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            if (gen != playbackGeneration) return;
                            PrayerAlarmReceiver.postDirectBackupNotification(
                                    getApplicationContext(), somaliName, arabicName, timeStr, isFajr, isTest);
                            keepNotificationWithFallbackChime();
                        }
                    });
                    return;
                }

                final MediaPlayer mpReady = prepared;
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        if (gen != playbackGeneration) {
                            try { mpReady.release(); } catch (Exception ignored) {}
                            return;
                        }
                        try {
                            requestAthanAudioFocus(useMediaFallback);
                            mediaPlayer = mpReady;
                            mediaPlayer.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
                                @Override
                                public void onCompletion(MediaPlayer mp) {
                                    if (gen != playbackGeneration) return;
                                    if (!playingDuaStage && playDuaNext) {
                                        playingDuaStage = true;
                                        startAudioTrack("dua", somaliName, arabicName, timeStr, isFajr, isTest);
                                    } else {
                                        stopPlaybackAndSelf();
                                    }
                                }
                            });
                            mediaPlayer.setOnErrorListener(new MediaPlayer.OnErrorListener() {
                                @Override
                                public boolean onError(MediaPlayer mp, int what, int extra) {
                                    if (gen != playbackGeneration) return true;
                                    keepNotificationWithFallbackChime();
                                    return true;
                                }
                            });
                            mediaPlayer.setVolume(1.0f, 1.0f);
                            mediaPlayer.start();
                        } catch (Exception e) {
                            keepNotificationWithFallbackChime();
                        }
                    }
                });
            }
        }).start();
    }

    private MediaPlayer createConfiguredPlayer(boolean useMediaFallback) {
        MediaPlayer mp = new MediaPlayer();
        mp.setWakeMode(getApplicationContext(), PowerManager.PARTIAL_WAKE_LOCK);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            mp.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(useMediaFallback ? AudioAttributes.USAGE_MEDIA : AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build());
        } else {
            mp.setAudioStreamType(useMediaFallback ? AudioManager.STREAM_MUSIC : AudioManager.STREAM_ALARM);
        }
        return mp;
    }

    /**
     * 3-tier 100% offline-first MediaPlayer preparation (runs on background thread so synchronous
     * `prepare()` NEVER races with closing AssetFileDescriptor or blocks the UI thread!):
     *   1) Extracted local file in `filesDir/athan_cache/athan-<kind>.mp3` via FileInputStream
     *   2) Direct bundled `res/raw/athan_*.mp3` keeping AssetFileDescriptor open until `prepare()` finishes
     *   3) Remote HTTPS stream fallback (online only)
     */
    private MediaPlayer prepareBundledOfflinePlayer(String kind, boolean useMediaFallback) {
        // Ensure raw resources are extracted to local seekable MP3 files first (takes ~25ms once, 0 network)
        PrayerAlarmReceiver.extractBundledAudioOfflineSync(getApplicationContext());

        // Tier 1: Local extracted MP3 file (most compatible across Samsung / Tecno / Infinix / Xiaomi / MediaTek)
        File localFile = PrayerAlarmReceiver.getCachedAudioFile(this, kind);
        if (localFile != null && localFile.exists() && localFile.length() > 10000) {
            MediaPlayer mp = null;
            FileInputStream fis = null;
            try {
                mp = createConfiguredPlayer(useMediaFallback);
                fis = new FileInputStream(localFile);
                mp.setDataSource(fis.getFD());
                mp.prepare();
                fis.close();
                return mp;
            } catch (Exception ignored) {
                try { if (fis != null) fis.close(); } catch (Exception ignored2) {}
                try { if (mp != null) mp.release(); } catch (Exception ignored2) {}
            }
        }

        // Tier 2: Direct APK res/raw AssetFileDescriptor (kept open until prepare() succeeds!)
        int rawResId = getRawAudioResId(kind);
        if (rawResId != 0) {
            MediaPlayer mp = null;
            AssetFileDescriptor afd = null;
            try {
                mp = createConfiguredPlayer(useMediaFallback);
                afd = getResources().openRawResourceFd(rawResId);
                if (afd != null) {
                    mp.setDataSource(afd.getFileDescriptor(), afd.getStartOffset(), afd.getLength());
                    mp.prepare();
                    afd.close();
                    return mp;
                }
            } catch (Exception ignored) {
                try { if (afd != null) afd.close(); } catch (Exception ignored2) {}
                try { if (mp != null) mp.release(); } catch (Exception ignored2) {}
            }
        }

        // Tier 3: Remote stream fallback if online
        MediaPlayer mp = null;
        try {
            mp = createConfiguredPlayer(useMediaFallback);
            mp.setDataSource(baseUrl + "/api/app/prayer-audio/" + kind + ".mp3");
            mp.prepare();
            return mp;
        } catch (Exception ignored) {
            try { if (mp != null) mp.release(); } catch (Exception ignored2) {}
        }
        return null;
    }

    private void keepNotificationWithFallbackChime() {
        releasePlayer();
        try {
            Uri alarmUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
            if (alarmUri == null) alarmUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (alarmUri != null) {
                Ringtone rt = RingtoneManager.getRingtone(getApplicationContext(), alarmUri);
                if (rt != null) rt.play();
            }
        } catch (Exception ignored) {
        }
        try {
            stopForeground(false);
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && lastNotification != null) {
                nm.notify(NOTIFICATION_ID, lastNotification);
            }
        } catch (Exception ignored) {
        }
        releaseWakeLock();
        stopSelf();
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "cardoso:athanWakeLock");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(5 * 60 * 1000L);
            }
        } catch (Exception ignored) {
        }
    }

    private void releaseWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) {
            try {
                wakeLock.release();
            } catch (Exception ignored) {
            }
        }
    }

    private void releasePlayer() {
        if (mediaPlayer != null) {
            try {
                if (mediaPlayer.isPlaying()) mediaPlayer.stop();
            } catch (Exception ignored) {
            }
            try {
                mediaPlayer.release();
            } catch (Exception ignored) {
            }
            mediaPlayer = null;
        }
    }

    private void stopPlaybackAndSelf() {
        playbackGeneration++;
        releasePlayer();
        abandonAthanAudioFocus();
        releaseWakeLock();
        PrayerAlarmReceiver.releaseHandoffWakeLock();
        try {
            stopForeground(true);
        } catch (Exception ignored) {
        }
        stopSelf();
    }

    @Override
    public void onDestroy() {
        playbackGeneration++;
        releasePlayer();
        abandonAthanAudioFocus();
        releaseWakeLock();
        PrayerAlarmReceiver.releaseHandoffWakeLock();
        super.onDestroy();
    }
}
