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
import android.os.IBinder;
import android.os.PowerManager;

import java.io.File;

public class AthanPlaybackService extends Service {

    public static final String ACTION_PLAY = "com.cardoso.ai.ACTION_PLAY_ATHAN";
    public static final String ACTION_STOP = "com.cardoso.ai.ACTION_STOP_ATHAN";
    public static final String CHANNEL_ID = "cardoso_prayer_athan_v2";
    private static final int NOTIFICATION_ID = 4401;

    private MediaPlayer mediaPlayer;
    private PowerManager.WakeLock wakeLock;
    private AudioManager.OnAudioFocusChangeListener focusListener;
    private AudioFocusRequest audioFocusRequest;
    private boolean playDuaNext = true;
    private boolean playingDuaStage = false;
    private String baseUrl = "https://abaarso-ai.onrender.com";
    private Notification lastNotification;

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

        String prayerKey = intent != null ? intent.getStringExtra("prayerKey") : "dhuhr";
        String somaliName = intent != null ? intent.getStringExtra("somaliName") : "Salaadda";
        String arabicName = intent != null ? intent.getStringExtra("arabicName") : "";
        String timeStr = intent != null ? intent.getStringExtra("timeStr") : "";
        boolean isFajr = intent != null && intent.getBooleanExtra("isFajr", "fajr".equals(prayerKey));
        boolean isTest = intent != null && intent.getBooleanExtra("isTest", false);
        playDuaNext = intent == null || intent.getBooleanExtra("playDua", true);
        String passedBase = intent != null ? intent.getStringExtra("baseUrl") : null;
        if (passedBase != null && passedBase.startsWith("http")) {
            baseUrl = passedBase.replaceAll("/+$", "");
        }
        playingDuaStage = false;

        ensureNotificationChannel();
        lastNotification = buildNotification(somaliName, arabicName, timeStr, isTest);

        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIFICATION_ID, lastNotification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIFICATION_ID, lastNotification);
        }

        acquireWakeLock();
        startAudioTrack(isFajr ? "fajr" : "standard");

        return START_NOT_STICKY;
    }

    private void ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            try {
                if (nm.getNotificationChannel("cardoso_prayer_athan_v1") != null) {
                    nm.deleteNotificationChannel("cardoso_prayer_athan_v1");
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
                ch.setDescription("Ogeysiiska tooska ah iyo codka Eedanka 5-ta salaadood (CARDOSO AI)");
                ch.enableVibration(true);
                ch.setVibrationPattern(new long[]{0, 400, 200, 400, 200, 600});
                ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                ch.setSound(null, null); // MediaPlayer plays the bundled human Athan cleanly without clipping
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
        String title = titlePrefix + "Waqtiga Salaadda " + (somaliName != null ? somaliName : "")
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

    private void requestAthanAudioFocus(boolean useMediaStream) {
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return;
            if (focusListener == null) {
                focusListener = new AudioManager.OnAudioFocusChangeListener() {
                    @Override
                    public void onAudioFocusChange(int focusChange) {
                        // Continue playing Adhan clearly even during transient focus shifts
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

    private void startAudioTrack(final String kind) {
        releasePlayer();
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            boolean useMediaFallback = false;
            if (am != null) {
                int alarmVol = am.getStreamVolume(AudioManager.STREAM_ALARM);
                int musicVol = am.getStreamVolume(AudioManager.STREAM_MUSIC);
                if (alarmVol <= 0 && musicVol > 0) {
                    useMediaFallback = true;
                }
            }

            requestAthanAudioFocus(useMediaFallback);

            mediaPlayer = new MediaPlayer();
            mediaPlayer.setWakeMode(getApplicationContext(), PowerManager.PARTIAL_WAKE_LOCK);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                mediaPlayer.setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(useMediaFallback ? AudioAttributes.USAGE_MEDIA : AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                        .build());
            } else {
                mediaPlayer.setAudioStreamType(useMediaFallback ? AudioManager.STREAM_MUSIC : AudioManager.STREAM_ALARM);
            }

            // 1. Always prefer offline bundled res/raw Athan MP3 inside the APK (0ms, 100% offline & online)
            boolean dataSourceSet = false;
            int rawResId = getRawAudioResId(kind);
            if (rawResId != 0) {
                try {
                    AssetFileDescriptor afd = getResources().openRawResourceFd(rawResId);
                    if (afd != null) {
                        mediaPlayer.setDataSource(afd.getFileDescriptor(), afd.getStartOffset(), afd.getLength());
                        afd.close();
                        dataSourceSet = true;
                    }
                } catch (Exception ignored) {
                }
            }

            // 2. Fallback to cached local file or remote stream if raw resource wasn't opened
            if (!dataSourceSet) {
                File localFile = PrayerAlarmReceiver.getCachedAudioFile(this, kind);
                String dataSource = (localFile != null && localFile.exists() && localFile.length() > 5000)
                        ? localFile.getAbsolutePath()
                        : (baseUrl + "/api/app/prayer-audio/" + kind + ".mp3");
                mediaPlayer.setDataSource(dataSource);
            }

            mediaPlayer.setOnPreparedListener(new MediaPlayer.OnPreparedListener() {
                @Override
                public void onPrepared(MediaPlayer mp) {
                    try {
                        mp.setVolume(1.0f, 1.0f);
                        mp.start();
                    } catch (Exception e) {
                        keepNotificationWithFallbackChime();
                    }
                }
            });
            mediaPlayer.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
                @Override
                public void onCompletion(MediaPlayer mp) {
                    if (!playingDuaStage && playDuaNext) {
                        playingDuaStage = true;
                        startAudioTrack("dua");
                    } else {
                        stopPlaybackAndSelf();
                    }
                }
            });
            mediaPlayer.setOnErrorListener(new MediaPlayer.OnErrorListener() {
                @Override
                public boolean onError(MediaPlayer mp, int what, int extra) {
                    keepNotificationWithFallbackChime();
                    return true;
                }
            });
            mediaPlayer.prepareAsync();
        } catch (Exception e) {
            keepNotificationWithFallbackChime();
        }
    }

    private void keepNotificationWithFallbackChime() {
        releasePlayer();
        try {
            Uri alarmUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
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
        if (wakeLock != null && wakeLock.isHeld()) {
            try {
                wakeLock.release();
            } catch (Exception ignored) {
            }
        }
        stopSelf();
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "cardoso:athanWakeLock");
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(5 * 60 * 1000L);
            }
        } catch (Exception ignored) {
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
        releasePlayer();
        abandonAthanAudioFocus();
        if (wakeLock != null && wakeLock.isHeld()) {
            try {
                wakeLock.release();
            } catch (Exception ignored) {
            }
        }
        try {
            stopForeground(true);
        } catch (Exception ignored) {
        }
        stopSelf();
    }

    @Override
    public void onDestroy() {
        releasePlayer();
        abandonAthanAudioFocus();
        if (wakeLock != null && wakeLock.isHeld()) {
            try {
                wakeLock.release();
            } catch (Exception ignored) {
            }
        }
        super.onDestroy();
    }
}
