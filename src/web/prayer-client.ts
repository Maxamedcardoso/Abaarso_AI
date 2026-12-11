/**
 * Standalone cached browser engine for CARDOSO AI Prayer Times,
 * Web Push Notifications (VAPID), SSE live triggers, unthrottled Blob Web Worker clock,
 * MediaSession lockscreen controls, and full real-human Adhan + Du'a playback.
 *
 * Served at /pwa/prayer-client.js (cached offline by Service Worker) to keep /app HTML ultra-light (<40KB Brotli).
 */
export function getPrayerClientJS(): string {
  return `(function initCardosoPrayerModule() {
  if (typeof window === 'undefined' || window.__cardosoPrayerEngineActive) return;
  window.__cardosoPrayerEngineActive = true;

  (function injectPrayerStyles() {
    if (document.getElementById('cardosoPrayerStyles')) return;
    var st = document.createElement('style');
    st.id = 'cardosoPrayerStyles';
    st.textContent =
      '.prayer-box{display:flex;flex-direction:column;align-items:center;gap:.18rem;}' +
      '.prayer-box.live-now{border-color:var(--accent);background:linear-gradient(160deg,var(--accent-soft),rgba(6,182,212,.1));box-shadow:0 0 0 2px rgba(16,185,129,.22);}' +
      '.prayer-box .p-play-btn{border:1px solid rgba(16,185,129,.55);background:var(--accent-soft);color:var(--accent);border-radius:999px;padding:.24rem .62rem;font-size:.69rem;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;gap:.25rem;transition:all .15s;margin-top:.15rem;}' +
      '.prayer-box .p-play-btn:hover{filter:brightness(1.08);}' +
      '.prayer-box .p-play-btn.live-stop{border-color:rgba(239,68,68,.55);background:var(--danger-soft);color:var(--danger);}' +
      '.prayer-countdown-banner{display:flex;align-items:center;justify-content:space-between;gap:.75rem;flex-wrap:wrap;padding:.85rem 1rem;border-radius:14px;margin-bottom:.95rem;background:linear-gradient(135deg,rgba(16,185,129,.14),rgba(6,182,212,.12));border:1px solid rgba(16,185,129,.34);}' +
      '.prayer-cd-left{display:flex;flex-direction:column;gap:.15rem;}' +
      '.prayer-cd-label{font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--accent);}' +
      '.prayer-cd-name{font-size:.98rem;font-weight:800;color:var(--text);}' +
      '.prayer-cd-clock{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:1.18rem;font-weight:800;color:var(--primary-text);background:var(--bg-surface);border:1px solid var(--border-strong);padding:.35rem .75rem;border-radius:10px;letter-spacing:.04em;}' +
      '.athan-status-pill{display:inline-flex;align-items:center;gap:.4rem;padding:.25rem .68rem;border-radius:999px;font-size:.73rem;font-weight:700;}' +
      '.athan-status-pill.on{background:var(--accent-soft);color:var(--accent);border:1px solid rgba(16,185,129,.38);}' +
      '.athan-status-pill.off{background:var(--bg-elevated);color:var(--muted);border:1px solid var(--border);}' +
      '.athan-status-pill.denied{background:var(--danger-soft);color:var(--danger);border:1px solid rgba(239,68,68,.38);}' +
      '.prayer-toggle-row{display:flex;flex-wrap:wrap;gap:.45rem;margin:.75rem 0;}' +
      '.prayer-toggle-chip{border:1px solid var(--border-strong);background:var(--bg-elevated);color:var(--muted);border-radius:999px;padding:.38rem .78rem;font-size:.76rem;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;gap:.35rem;transition:all .16s;}' +
      '.prayer-toggle-chip.active{background:var(--accent-soft);border-color:rgba(16,185,129,.48);color:var(--accent);}' +
      '.athan-opts-row{display:flex;align-items:center;justify-content:space-between;gap:.85rem;flex-wrap:wrap;padding:.72rem .85rem;border-radius:12px;background:var(--bg-elevated);border:1px solid var(--border);margin-bottom:.85rem;font-size:.8rem;}' +
      '.athan-switch-label{display:inline-flex;align-items:center;gap:.5rem;cursor:pointer;font-weight:700;color:var(--text-2);}' +
      '.athan-switch-label input{width:16px;height:16px;accent-color:var(--accent);cursor:pointer;}' +
      '.athan-vol-wrap{display:inline-flex;align-items:center;gap:.45rem;color:var(--muted);font-weight:700;}' +
      '.athan-vol-wrap input[type="range"]{width:96px;accent-color:var(--primary);cursor:pointer;}' +
      '.athan-note-box{margin-top:.8rem;padding:.75rem .9rem;border-radius:12px;background:var(--primary-soft);border:1px solid rgba(6,182,212,.25);font-size:.77rem;line-height:1.55;color:var(--text-2);}' +
      '.athan-mini-bar{position:fixed;left:50%;bottom:calc(4.5rem + var(--safe-bottom));transform:translateX(-50%);z-index:230;width:min(520px,calc(100vw - 1.5rem));background:linear-gradient(135deg,#062b26,#0b1b36);color:#f8fafc;border:1px solid rgba(16,185,129,.55);border-radius:16px;padding:.72rem .9rem;box-shadow:0 16px 40px rgba(0,0,0,.52);display:none;align-items:center;justify-content:space-between;gap:.75rem;}' +
      '.athan-mini-bar.show{display:flex;animation:msgIn .2s ease;}' +
      '.athan-eq-bars{display:inline-flex;align-items:flex-end;gap:3px;height:18px;flex-shrink:0;}' +
      '.athan-eq-bars span{width:3px;border-radius:3px;background:#34d399;animation:athanWave .9s infinite ease-in-out;}' +
      '.athan-eq-bars span:nth-child(1){height:7px;animation-delay:0s;}' +
      '.athan-eq-bars span:nth-child(2){height:16px;animation-delay:.16s;}' +
      '.athan-eq-bars span:nth-child(3){height:11px;animation-delay:.32s;}' +
      '.athan-eq-bars span:nth-child(4){height:18px;animation-delay:.48s;}' +
      '@keyframes athanWave{0%,100%{transform:scaleY(.45);opacity:.7;}50%{transform:scaleY(1);opacity:1;}}' +
      '.athan-eq-bars.paused span{animation:none;height:5px;opacity:.5;}' +
      '.athan-modal-card{background:linear-gradient(165deg,#071f24,#0c162b 58%,#090e1c);color:#f8fafc;border:1px solid rgba(16,185,129,.48);}' +
      '.athan-progress-track{width:100%;height:7px;border-radius:999px;background:rgba(255,255,255,.12);overflow:hidden;margin:.75rem 0 .45rem;}' +
      '.athan-progress-fill{height:100%;width:0%;border-radius:999px;background:linear-gradient(90deg,#10b981,#22d3ee);transition:width .25s linear;}' +
      '.athan-unlock-cta{width:100%;padding:.95rem 1rem;margin-bottom:.85rem;border:none;border-radius:14px;background:linear-gradient(135deg,#10b981,#06b6d4);color:#fff;font-size:.96rem;font-weight:800;cursor:pointer;box-shadow:0 8px 24px rgba(16,185,129,.4);animation:pulseRec 1.2s infinite;display:none;}' +
      '.athan-unlock-cta.show{display:block;}';
    (document.head || document.documentElement).appendChild(st);
  })();

  var PRAYER_PREFS_KEY = 'cardoso_prayer_settings_v1';
  var PRAYER_FINISHED_KEY = 'cardoso_prayer_finished_v1';
  var PRAYER_SCHEDULE_CACHE_KEY = 'cardoso_prayer_schedule_v1';
  var ATHAN_ACTIVE_WINDOW_SEC = 240; // Active Adhan window (4 minutes from prayer time)
  var ALL_PRAYERS_LIST = ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'];
  var FALLBACK_MONTHLY_SCHEDULES = {
    0: [[4,50],[12,5],[15,25],[18,2],[19,12]],
    1: [[4,52],[12,8],[15,26],[18,8],[19,16]],
    2: [[4,48],[12,5],[15,20],[18,8],[19,16]],
    3: [[4,40],[12,0],[15,12],[18,6],[19,15]],
    4: [[4,33],[11,57],[15,10],[18,6],[19,17]],
    5: [[4,35],[12,0],[15,16],[18,11],[19,23]],
    6: [[4,40],[12,4],[15,19],[18,16],[19,27]],
    7: [[4,42],[12,4],[15,16],[18,13],[19,22]],
    8: [[4,38],[11,58],[15,8],[18,4],[19,12]],
    9: [[4,32],[11,52],[15,4],[17,55],[19,4]],
    10: [[4,32],[11,51],[15,8],[17,52],[19,3]],
    11: [[4,40],[11,57],[15,18],[17,57],[19,8]]
  };
  var FALLBACK_PRAYER_META = [
    { key: 'fajr', somaliName: 'Subax', arabicName: 'الفجر', isFajr: true },
    { key: 'dhuhr', somaliName: 'Duhur', arabicName: 'الظهر', isFajr: false },
    { key: 'asr', somaliName: 'Casar', arabicName: 'العصر', isFajr: false },
    { key: 'maghrib', somaliName: 'Maqrib', arabicName: 'المغرب', isFajr: false },
    { key: 'isha', somaliName: 'Cishe', arabicName: 'العشاء', isFajr: false }
  ];
  var prayerState = {
    enabled: false,
    enabledPrayers: ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'],
    playDua: true,
    volume: 1.0,
    pushSubscribed: false,
    pushEndpoint: '',
    pushError: '',
    vapidPublicKey: '',
    subscriberCount: 0,
    dateStr: '',
    prayers: [],
    nextPrayerKey: 'fajr',
    serverOffsetMs: 0,
    duaAudioUrl: '/api/app/prayer-audio/dua.mp3',
    duaText: '',
    audioUnlocked: false,
    audioElPrimed: false,
    audioCtx: null,
    decodedAudioBuffers: {},
    prewarmStarted: false,
    webAudioSource: null,
    webAudioGain: null,
    activePayload: null,
    stage: 'idle',
    autoplayBlocked: false,
    sse: null,
    sseRetryTimer: null,
    clockWorker: null,
    countdownInterval: null,
    lastLocalTriggeredKey: '',
    finishedToday: {},
    lastGridSig: '',
    loaded: false
  };

  function loadFinishedTodayMap() {
    try {
      var raw = localStorage.getItem(PRAYER_FINISHED_KEY);
      if (!raw) return;
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        prayerState.finishedToday = parsed;
      }
    } catch {}
  }

  function isPrayerFinishedToday(dateStr, prayerKey) {
    if (!dateStr || !prayerKey) return false;
    return Boolean(prayerState.finishedToday[dateStr + ':' + prayerKey]);
  }

  function markPrayerFinishedToday(dateStr, prayerKey) {
    if (!dateStr || !prayerKey) return;
    prayerState.finishedToday[dateStr + ':' + prayerKey] = true;
    // Prune keys from previous days
    Object.keys(prayerState.finishedToday).forEach(function(k) {
      if (k.indexOf(dateStr + ':') !== 0) delete prayerState.finishedToday[k];
    });
    try {
      localStorage.setItem(PRAYER_FINISHED_KEY, JSON.stringify(prayerState.finishedToday));
    } catch {}
  }

  function isPrayerCurrentlyLive(p, nowEat) {
    if (!p || !nowEat) return false;
    var dateStr = nowEat.dateStr || prayerState.dateStr;
    if (isPrayerFinishedToday(dateStr, p.key)) return false;

    // 1. Currently playing or paused for this exact prayer
    if (prayerState.stage !== 'idle' && prayerState.activePayload && prayerState.activePayload.prayerKey === p.key) {
      return true;
    }

    // 2. Inside the active Adhan time window (prayer time reached & within 4 minutes, not yet finished/stopped)
    var nowSec = nowEat.hour * 3600 + nowEat.minute * 60 + nowEat.second;
    var pSec = p.hour * 3600 + p.minute * 60;
    return nowSec >= pSec && nowSec < (pSec + ATHAN_ACTIVE_WINDOW_SEC);
  }

  function getSessionIdSafe() {
    try {
      if (typeof state !== 'undefined' && state && state.sessionId) return state.sessionId;
      return localStorage.getItem('cardoso_app_session_id') || 'guest';
    } catch {
      return 'guest';
    }
  }

  function toastSafe(msg, isErr) {
    if (typeof showToast === 'function') showToast(msg, Boolean(isErr));
  }

  function escHtml(s) {
    if (typeof escapeHtml === 'function') return escapeHtml(s);
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function loadSavedPrayerPrefs() {
    try {
      var raw = localStorage.getItem(PRAYER_PREFS_KEY);
      if (!raw) return;
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        prayerState.enabled = Boolean(parsed.enabled);
        if (Array.isArray(parsed.enabledPrayers) && parsed.enabledPrayers.length > 0) {
          prayerState.enabledPrayers = parsed.enabledPrayers.filter(function(k) {
            return ALL_PRAYERS_LIST.indexOf(k) !== -1;
          });
        }
        if (typeof parsed.playDua === 'boolean') prayerState.playDua = parsed.playDua;
        if (typeof parsed.volume === 'number' && parsed.volume >= 0.1 && parsed.volume <= 1) prayerState.volume = parsed.volume;
        if (typeof parsed.pushEndpoint === 'string') prayerState.pushEndpoint = parsed.pushEndpoint;
      }
    } catch {}
  }

  function savePrayerPrefs() {
    try {
      localStorage.setItem(PRAYER_PREFS_KEY, JSON.stringify({
        enabled: prayerState.enabled,
        enabledPrayers: prayerState.enabledPrayers,
        playDua: prayerState.playDua,
        volume: prayerState.volume,
        pushEndpoint: prayerState.pushEndpoint
      }));
    } catch {}
  }

  function isInsideCardosoApk() {
    try {
      return Boolean(window.CardosoAndroid) || /CardosoAIApp/i.test(navigator.userAgent || '');
    } catch {
      return false;
    }
  }

  function hasNativeAndroidAthan() {
    try {
      return Boolean(
        window.CardosoAndroid &&
        (typeof window.CardosoAndroid.syncPrayerAlarms === 'function' ||
         typeof window.CardosoAndroid.isNativeAthanSupported === 'function')
      );
    } catch {
      return false;
    }
  }

  function getNativeAndroidDiagnostics() {
    if (!hasNativeAndroidAthan()) return null;
    try {
      if (typeof window.CardosoAndroid.getNativeAthanDiagnostics === 'function') {
        var raw = window.CardosoAndroid.getNativeAthanDiagnostics();
        if (raw) return JSON.parse(String(raw));
      }
    } catch {}
    return { hasNotifPerm: true, canExactAlarm: true, enabled: true, scheduledCount: 5, offlineAudioReady: true, versionName: '1.0' };
  }

  function openNativeNotifSettings() {
    try {
      if (window.CardosoAndroid && typeof window.CardosoAndroid.openNotificationSettings === 'function') {
        window.CardosoAndroid.openNotificationSettings();
        return;
      }
    } catch {}
    toastSafe('Fadlan gal Settings -> Apps -> CARDOSO AI -> Notifications -> Allow', false);
  }

  function openNativeAlarmSettings() {
    try {
      if (window.CardosoAndroid && typeof window.CardosoAndroid.openAlarmSettings === 'function') {
        window.CardosoAndroid.openAlarmSettings();
        return;
      }
    } catch {}
    toastSafe('Fadlan gal Settings -> Apps -> CARDOSO AI -> Alarms & reminders -> Allow', false);
  }

  function fetchWithAbortTimeout(url, options, timeoutMs) {
    var ms = timeoutMs || 4000;
    if (typeof AbortController !== 'undefined') {
      var ctrl = new AbortController();
      var timer = setTimeout(function() { try { ctrl.abort(); } catch {} }, ms);
      var merged = Object.assign({}, options || {}, { signal: ctrl.signal });
      return fetch(url, merged).finally(function() { clearTimeout(timer); });
    }
    return Promise.race([
      fetch(url, options || {}),
      new Promise(function(_, reject) { setTimeout(function() { reject(new Error('TIMEOUT')); }, ms); })
    ]);
  }

  function openPrayerAthanPanel() {
    if (typeof switchAppTab === 'function') switchAppTab('tools');
    if (typeof switchToolSubTab === 'function') switchToolSubTab('prayer');
  }

  function urlBase64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var rawData = atob(base64);
    var output = new Uint8Array(rawData.length);
    for (var i = 0; i < rawData.length; i++) output[i] = rawData.charCodeAt(i);
    return output;
  }

  var SILENT_WAV_DATA_URI = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

  function pushSubscriptionMatchesVapid(sub, vapidPublicKey) {
    try {
      if (!sub || !vapidPublicKey) return true;
      var rawKey = sub.options && sub.options.applicationServerKey;
      if (!rawKey) return true;
      var existingBytes = new Uint8Array(rawKey);
      var expectedBytes = urlBase64ToUint8Array(vapidPublicKey);
      if (existingBytes.length !== expectedBytes.length) return false;
      for (var i = 0; i < existingBytes.length; i++) {
        if (existingBytes[i] !== expectedBytes[i]) return false;
      }
      return true;
    } catch {
      return true;
    }
  }

  function stopWebAudioFallback() {
    if (prayerState.webAudioSource) {
      try {
        prayerState.webAudioSource.onended = null;
        prayerState.webAudioSource.stop(0);
        prayerState.webAudioSource.disconnect();
      } catch {}
      prayerState.webAudioSource = null;
    }
    if (prayerState.webAudioGain) {
      try { prayerState.webAudioGain.disconnect(); } catch {}
      prayerState.webAudioGain = null;
    }
  }

  function prewarmAthanAudioBuffers() {
    try {
      if (prayerState.prewarmStarted) return;
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!prayerState.audioCtx) prayerState.audioCtx = new AC();
      var ctx = prayerState.audioCtx;
      prayerState.prewarmStarted = true;
      var urls = [
        '/api/app/prayer-audio/standard.mp3',
        '/api/app/prayer-audio/fajr.mp3',
        '/api/app/prayer-audio/dua.mp3'
      ];
      urls.forEach(function(u) {
        if (prayerState.decodedAudioBuffers[u]) return;
        fetch(u).then(function(r) {
          if (!r || !r.ok) return null;
          return r.arrayBuffer();
        }).then(function(buf) {
          if (!buf || !ctx || typeof ctx.decodeAudioData !== 'function') return;
          ctx.decodeAudioData(buf.slice(0)).then(function(decoded) {
            if (decoded) prayerState.decodedAudioBuffers[u] = decoded;
          }).catch(function() {});
        }).catch(function() {});
      });
    } catch {}
  }

  function unlockAthanAudioEngine() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        if (!prayerState.audioCtx) prayerState.audioCtx = new AC();
        if (prayerState.audioCtx.state === 'suspended') {
          prayerState.audioCtx.resume().catch(function() {});
        }
        var buf = prayerState.audioCtx.createBuffer(1, 1, 22050);
        var src = prayerState.audioCtx.createBufferSource();
        src.buffer = buf;
        src.connect(prayerState.audioCtx.destination);
        src.start(0);
      }
      var audioEl = document.getElementById('globalAthanAudio');
      if (audioEl && !prayerState.audioElPrimed && prayerState.stage === 'idle' && audioEl.paused) {
        prayerState.audioElPrimed = true;
        audioEl.muted = true;
        audioEl.src = SILENT_WAV_DATA_URI;
        var primePromise = audioEl.play();
        if (primePromise && typeof primePromise.then === 'function') {
          primePromise.then(function() {
            if (prayerState.stage === 'idle') {
              audioEl.pause();
              audioEl.currentTime = 0;
              audioEl.muted = false;
              audioEl.volume = prayerState.volume;
            }
          }).catch(function() {
            audioEl.muted = false;
            prayerState.audioElPrimed = false;
          });
        } else {
          audioEl.pause();
          audioEl.muted = false;
          audioEl.volume = prayerState.volume;
        }
      }
      prayerState.audioUnlocked = true;
      prewarmAthanAudioBuffers();
    } catch {}
  }

  function playSoftPrayerChime() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!prayerState.audioCtx) prayerState.audioCtx = new AC();
      var ctx = prayerState.audioCtx;
      if (ctx.state === 'suspended') ctx.resume().catch(function() {});
      var now = ctx.currentTime;
      [523.25, 659.25, 783.99].forEach(function(freq, idx) {
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.18);
        gain.gain.setValueAtTime(0.001, now + idx * 0.18);
        gain.gain.exponentialRampToValueAtTime(0.18 * prayerState.volume, now + idx * 0.18 + 0.04);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.18 + 0.55);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.18);
        osc.stop(now + idx * 0.18 + 0.6);
      });
    } catch {}
  }

  function formatDurationMmSs(secs) {
    if (!isFinite(secs) || secs < 0) return '00:00';
    var total = Math.floor(secs);
    var m = Math.floor(total / 60);
    var s = total % 60;
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function formatCountdownHhMmSs(totalSec) {
    var safe = Math.max(0, Math.floor(totalSec));
    var h = Math.floor(safe / 3600);
    var m = Math.floor((safe % 3600) / 60);
    var s = safe % 60;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function getCurrentEatParts() {
    var nowMs = Date.now() + prayerState.serverOffsetMs;
    var d = new Date(nowMs);
    var utcMs = d.getTime() + d.getTimezoneOffset() * 60000;
    var eat = new Date(utcMs + 3 * 3600000);
    return {
      dateStr: eat.getFullYear() + '-' + String(eat.getMonth() + 1).padStart(2, '0') + '-' + String(eat.getDate()).padStart(2, '0'),
      hour: eat.getHours(),
      minute: eat.getMinutes(),
      second: eat.getSeconds()
    };
  }

  function updatePrayerNotificationUI() {
    var topBtn = document.getElementById('prayerAlertTopBtn');
    var topLbl = document.getElementById('prayerAlertTopLabel');
    var badge = document.getElementById('athanNotifStatusBadge');
    var btn = document.getElementById('athanEnableBtn');
    var subEl = document.getElementById('athanSubCountLabel');
    var duaChk = document.getElementById('athanPlayDuaChk');
    var volSlider = document.getElementById('athanVolumeSlider');
    var volLbl = document.getElementById('athanVolLabel');
    var nativePermBtn = document.getElementById('athanNativePermBtn');
    var nativeAlarmBtn = document.getElementById('athanNativeAlarmPermBtn');
    var apkUpdateBtn = document.getElementById('athanApkUpdateBtn');

    var inApk = isInsideCardosoApk();
    var nativeOk = hasNativeAndroidAthan();
    var needsApkUpdate = inApk && !nativeOk;
    var nativeDiag = getNativeAndroidDiagnostics();
    var isOfflineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
    var notifPerm = (typeof Notification !== 'undefined' && Notification.permission) ? Notification.permission : 'unsupported';
    var isNativeDenied = Boolean(nativeDiag && nativeDiag.hasNotifPerm === false);
    var isDenied = nativeOk ? isNativeDenied : (!inApk && notifPerm === 'denied');
    var isOn = Boolean(prayerState.enabled) && !isDenied;

    if (nativePermBtn) nativePermBtn.style.display = isNativeDenied ? 'inline-flex' : 'none';
    if (nativeAlarmBtn) nativeAlarmBtn.style.display = Boolean(nativeDiag && nativeDiag.canExactAlarm === false) ? 'inline-flex' : 'none';
    if (apkUpdateBtn) apkUpdateBtn.style.display = needsApkUpdate ? 'inline-flex' : 'none';

    if (topBtn) topBtn.classList.toggle('active', isOn);
    if (topLbl) topLbl.textContent = isOn ? 'Eedan: On' : 'Eedan: Off';

    if (badge) {
      badge.className = 'athan-status-pill ' + (isDenied ? 'denied' : (isOn ? 'on' : 'off'));
      if (isDenied) badge.textContent = nativeOk ? 'Ogolow Notification-ka Android!' : 'Notifications Waa Xanniban';
      else if (needsApkUpdate) badge.textContent = 'APK Hore · Cusbooneysii v1.0.4';
      else if (isOn) {
        if (nativeOk) {
          badge.textContent = 'Shidan (Android APK · Offline & Online ✓)';
        } else if (isOfflineNow) {
          badge.textContent = 'Shidan (Offline Mode · Codka Diyaar ✓)';
        } else {
          badge.textContent = prayerState.pushSubscribed ? 'Shidan (Web Push + Offline Cod ✓)' : 'Shidan (Tab Furan · Offline Cod ✓)';
        }
      }
      else badge.textContent = 'Waa Dansan Yahay';
    }

    if (btn) {
      if (isOn) {
        btn.className = 'btn btn-danger';
        btn.textContent = '🔕 Dami Eedanka & Ogeysiiska';
      } else {
        btn.className = 'btn btn-emerald';
        btn.textContent = nativeOk
          ? '🔔 Daar Eedanka (Android Offline & Online)'
          : '🔔 Daar Eedanka & Web Notification';
      }
    }

    if (subEl) {
      if (nativeOk) {
        var ver = nativeDiag && nativeDiag.versionName ? ('v' + nativeDiag.versionName) : 'APK';
        var cnt = nativeDiag && nativeDiag.scheduledCount ? nativeDiag.scheduledCount : prayerState.enabledPrayers.length;
        var audTxt = (nativeDiag && nativeDiag.offlineAudioReady === false) ? 'Audio Sugaya' : 'Offline MP3 ✓';
        var permTxt = isNativeDenied ? '❌ Notification Xanniban (Guji badhanka hurdiga!)' : 'Notifications ✓';
        subEl.textContent = isOn
          ? ('Android Native ' + ver + ' · ' + cnt + ' Salaadood · ' + audTxt + ' · ' + permTxt)
          : ('Android Native ' + ver + ' · ' + (isNativeDenied ? permTxt : 'Dansan'));
      } else if (needsApkUpdate) {
        subEl.textContent = '📲 Waxaad ku jirtaa APK-gii hore — guji badhanka buluugga ah "Cusbooneysii APK-ga (v1.0.4)" si Eedanka Offline & Background-ku u shaqeeyo!';
      } else if (isOfflineNow) {
        subEl.textContent = isOn
          ? 'Offline Mode: Codka Eedanka (Cached MP3) & Ogeysiiska maxalliga ah way shidan yihiin ✓'
          : 'Offline Mode: Daar Eedanka si aad u tijaabiso offline';
      } else if (prayerState.pushSubscribed) {
        subEl.textContent = 'Web Push Subscribers: ' + (prayerState.subscriberCount || 0) + ' · Qalabkaagu wuu diiwaangashan yahay (Offline & Online ✓)';
      } else if (prayerState.pushError) {
        subEl.textContent = 'Web Push lama diiwaangelin (' + prayerState.pushError + ') · Subscribers: ' + (prayerState.subscriberCount || 0);
      } else {
        subEl.textContent = 'Web Push Subscribers: ' + (prayerState.subscriberCount || 0);
      }
    }
    if (duaChk) duaChk.checked = Boolean(prayerState.playDua);
    if (volSlider) volSlider.value = String(Math.round(prayerState.volume * 100));
    if (volLbl) volLbl.textContent = Math.round(prayerState.volume * 100) + '%';

    var labels = { fajr: 'Subax', dhuhr: 'Duhur', asr: 'Casar', maghrib: 'Maqrib', isha: 'Cishe' };
    document.querySelectorAll('[data-prayer-toggle]').forEach(function(el) {
      var key = el.getAttribute('data-prayer-toggle');
      var active = prayerState.enabledPrayers.indexOf(key) !== -1;
      el.classList.toggle('active', active);
      el.textContent = (active ? '✓ ' : '+ ') + (labels[key] || key);
    });
  }

  function syncAndroidNativeAlarms() {
    if (!hasNativeAndroidAthan()) return;
    try {
      if (!prayerState.enabled) {
        if (typeof window.CardosoAndroid.cancelPrayerAlarms === 'function') {
          window.CardosoAndroid.cancelPrayerAlarms();
        }
        return;
      }
      if (prayerState.prayers && prayerState.prayers.length > 0) {
        window.CardosoAndroid.syncPrayerAlarms(JSON.stringify({
          enabled: true,
          enabledPrayers: prayerState.enabledPrayers,
          playDua: prayerState.playDua,
          baseUrl: location.origin,
          prayers: prayerState.prayers
        }));
      }
    } catch {}
  }

  async function fetchPrayerPushConfig() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    try {
      var res = await fetchWithAbortTimeout('/api/app/prayer-push/config', {}, 4000);
      var data = await res.json();
      if (data && data.status === 'ok') {
        prayerState.vapidPublicKey = data.vapidPublicKey || '';
        prayerState.subscriberCount = Number(data.subscriberCount || 0);
        updatePrayerNotificationUI();
      }
    } catch {}
  }

  async function precacheAthanAudioInSw() {
    try {
      if ('serviceWorker' in navigator) {
        var reg = await navigator.serviceWorker.ready;
        var worker = reg.active || navigator.serviceWorker.controller;
        if (worker) worker.postMessage({ type: 'PRECACHE_ATHAN_AUDIO' });
      }
    } catch {}
  }

  async function waitForActiveServiceWorkerReg() {
    if (!('serviceWorker' in navigator)) return null;
    try {
      var reg = await navigator.serviceWorker.getRegistration('/');
      if (!reg) {
        reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function() { return null; });
      }
      var readyReg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise(function(resolve) { setTimeout(function() { resolve(reg || null); }, 5500); })
      ]);
      return readyReg || reg || null;
    } catch {
      return null;
    }
  }

  async function registerWebPushSubscription(forceResubscribe) {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      prayerState.pushError = 'Browser-ku ma taageero Web Push';
      return false;
    }
    try {
      prayerState.pushError = '';
      if (!prayerState.vapidPublicKey) await fetchPrayerPushConfig();
      if (!prayerState.vapidPublicKey) {
        prayerState.pushError = 'VAPID key lama helin';
        return false;
      }

      var reg = await waitForActiveServiceWorkerReg();
      if (!reg || !reg.pushManager) {
        prayerState.pushError = 'Service Worker lama heli karin';
        return false;
      }

      var appKeyBytes = urlBase64ToUint8Array(prayerState.vapidPublicKey);
      var sub = await reg.pushManager.getSubscription();
      var keyMismatch = Boolean(sub && !pushSubscriptionMatchesVapid(sub, prayerState.vapidPublicKey));
      if (!sub || forceResubscribe || keyMismatch) {
        if (sub) {
          try { await sub.unsubscribe(); } catch {}
        }
        try {
          sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: appKeyBytes
          });
        } catch (subErr) {
          // Recover automatically if browser still held an old VAPID key subscription
          var existingSub = await reg.pushManager.getSubscription().catch(function() { return null; });
          if (existingSub) {
            try { await existingSub.unsubscribe(); } catch {}
          }
          sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: appKeyBytes
          });
        }
      }
      if (!sub) {
        prayerState.pushError = 'Push subscription lama samayn karin';
        return false;
      }

      var subJson = typeof sub.toJSON === 'function' ? sub.toJSON() : JSON.parse(JSON.stringify(sub));
      var res = await fetch('/api/app/prayer-push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subscription: subJson,
          enabledPrayers: prayerState.enabledPrayers,
          playDua: prayerState.playDua,
          soundEnabled: true,
          sessionId: getSessionIdSafe()
        })
      });
      var data = await res.json();
      if (res.ok && data.status === 'ok') {
        prayerState.pushSubscribed = true;
        prayerState.pushEndpoint = subJson.endpoint || sub.endpoint || '';
        prayerState.pushError = '';
        prayerState.subscriberCount = Number(data.subscriberCount || prayerState.subscriberCount);
        savePrayerPrefs();
        updatePrayerNotificationUI();
        precacheAthanAudioInSw();
        return true;
      }
      prayerState.pushError = (data && data.message) || ('HTTP ' + res.status);
    } catch (err) {
      prayerState.pushError = (err && err.message) ? String(err.message).slice(0, 90) : 'Push error';
    }
    prayerState.pushSubscribed = false;
    updatePrayerNotificationUI();
    return false;
  }

  async function syncPushSubscriptionPrefsIfActive() {
    savePrayerPrefs();
    syncAndroidNativeAlarms();
    if (prayerState.enabled && prayerState.pushSubscribed) {
      await registerWebPushSubscription(false);
    }
  }

  async function togglePrayerNotifications() {
    unlockAthanAudioEngine();
    var btn = document.getElementById('athanEnableBtn');
    if (prayerState.enabled) {
      prayerState.enabled = false;
      savePrayerPrefs();
      syncAndroidNativeAlarms();
      try {
        if ('serviceWorker' in navigator) {
          var reg = await navigator.serviceWorker.getRegistration('/');
          var sub = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
          var ep = (sub && sub.endpoint) || prayerState.pushEndpoint;
          if (sub) await sub.unsubscribe().catch(function() {});
          if (ep) {
            await fetch('/api/app/prayer-push/unsubscribe', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ endpoint: ep })
            }).catch(function() {});
          }
        }
      } catch {}
      prayerState.pushSubscribed = false;
      prayerState.pushEndpoint = '';
      savePrayerPrefs();
      updatePrayerNotificationUI();
      toastSafe('🔕 Ogeysiiska & Eedanka Salaadaha waa la damiyay');
      return;
    }

    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Waa la shidayaa...';
    }
    try {
      if (!hasNativeAndroidAthan() && !isInsideCardosoApk() && typeof Notification !== 'undefined') {
        var perm = Notification.permission;
        if (perm === 'default') perm = await Notification.requestPermission();
        if (perm === 'denied') {
          updatePrayerNotificationUI();
          toastSafe('❌ Fadlan ogolow Notifications-ka browser-kaaga (Site Settings -> Notifications -> Allow)', true);
          return;
        }
      }

      await loadPrayerTimes(true);
      prayerState.enabled = true;
      savePrayerPrefs();

      var isOfflineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
      var inApkNow = isInsideCardosoApk();
      var nativeReadyNow = hasNativeAndroidAthan();
      // Android APK uses native AlarmManager + ForegroundService (NEVER browser Web Push / PushManager!)
      var pushed = (isOfflineNow || nativeReadyNow || inApkNow) ? false : await registerWebPushSubscription(false);
      precacheAthanAudioInSw();
      if (!isOfflineNow) connectPrayerSse();
      startPrayerBackgroundClock();
      syncAndroidNativeAlarms();
      updatePrayerNotificationUI();
      playSoftPrayerChime();

      if (nativeReadyNow) {
        var nd = getNativeAndroidDiagnostics();
        if (nd && nd.hasNotifPerm === false) {
          toastSafe('⚠️ Fadlan guji badhanka "Ogolow Notification-ka Android" si Eedanku kuu soo dhaco!', true);
        } else {
          toastSafe('✅ Eedanka Salaadaha (Android APK · Offline & Online) waa la shiday — xitaa telefoonka oo xidhan!');
        }
      } else if (inApkNow) {
        toastSafe('📲 Waxaad ku jirtaa APK-gii hore — guji "Cusbooneysii APK-ga (v1.0.4)" si Eedanka Offline & Background-ku u shaqeeyo!', true);
      } else if (isOfflineNow) {
        toastSafe('✅ Eedanka Offline waa la shiday — Codka Eedanka & Ogeysiiska way diyaarsan yihiin! Guji "Tijaabi Eedanka Hadda".');
      } else if (pushed) {
        toastSafe('✅ Eedanka & Web Push Notification waa la shiday — Offline & Online labadaba way diyaar yihiin!');
      } else if (/iphone|ipad|ipod/i.test(navigator.userAgent || '') && !window.navigator.standalone) {
        toastSafe('⚠️ iPhone: Guji Share (⬆️) -> Add to Home Screen si Web Push Notification u shaqeeyo!', true);
      } else {
        toastSafe('⚠️ Codka Eedanku wuu shidan yahay tab-ka furan, laakiin Web Push banaanka ah ma shidin' + (prayerState.pushError ? (': ' + prayerState.pushError) : ''), true);
      }
    } finally {
      if (btn) btn.disabled = false;
      updatePrayerNotificationUI();
    }
  }

  function toggleSinglePrayerPref(key) {
    var idx = prayerState.enabledPrayers.indexOf(key);
    if (idx !== -1) {
      if (prayerState.enabledPrayers.length <= 1) {
        toastSafe('Ugu yaraan hal salaad waa inay shidan tahay', true);
        return;
      }
      prayerState.enabledPrayers.splice(idx, 1);
    } else {
      prayerState.enabledPrayers.push(key);
    }
    updatePrayerNotificationUI();
    syncPushSubscriptionPrefsIfActive();
  }

  function updatePrayerAudioPrefs() {
    var duaChk = document.getElementById('athanPlayDuaChk');
    var volSlider = document.getElementById('athanVolumeSlider');
    if (duaChk) prayerState.playDua = Boolean(duaChk.checked);
    if (volSlider) prayerState.volume = Math.max(0.1, Math.min(1, Number(volSlider.value || 100) / 100));
    var audioEl = document.getElementById('globalAthanAudio');
    if (audioEl) audioEl.volume = prayerState.volume;
    if (prayerState.webAudioGain) {
      try { prayerState.webAudioGain.gain.value = prayerState.volume; } catch {}
    }
    updatePrayerNotificationUI();
    syncPushSubscriptionPrefsIfActive();
  }

  function openAthanLiveModal() {
    var modal = document.getElementById('athanLiveModal');
    if (modal) modal.classList.add('open');
  }

  function closeAthanLiveModal() {
    var modal = document.getElementById('athanLiveModal');
    if (modal) modal.classList.remove('open');
  }

  function updateAthanPlayerChrome() {
    var audioEl = document.getElementById('globalAthanAudio');
    var miniBar = document.getElementById('athanMiniBar');
    var miniEq = document.getElementById('athanMiniEq');
    var miniPlayBtn = document.getElementById('athanMiniPlayPauseBtn');
    var modalPlayBtn = document.getElementById('athanModalPlayPauseBtn');
    var stopQuick = document.getElementById('athanStopQuickBtn');
    var unlockBtn = document.getElementById('athanAutoplayUnlockBtn');

    var active = prayerState.stage !== 'idle' && Boolean(prayerState.activePayload);
    var isPlaying = Boolean((audioEl && !audioEl.paused && !audioEl.ended) || prayerState.webAudioSource);

    if (miniBar) miniBar.classList.toggle('show', active);
    if (stopQuick) stopQuick.style.display = active ? 'inline-flex' : 'none';
    if (miniEq) miniEq.classList.toggle('paused', !isPlaying);
    if (miniPlayBtn) miniPlayBtn.textContent = isPlaying ? '⏸' : '▶';
    if (modalPlayBtn) modalPlayBtn.textContent = isPlaying ? '⏸ Hakii' : '▶ Sii Wad';
    if (unlockBtn) unlockBtn.classList.toggle('show', Boolean(prayerState.autoplayBlocked));

    if (prayerState.activePayload) {
      var p = prayerState.activePayload;
      var stageLabel = prayerState.stage === 'dua' ? '🤲 Ducada Eedanka Kaddib' : ('🕌 Eedanka Salaadda ' + (p.somaliName || ''));
      var elMap = {
        athanMiniTitle: stageLabel,
        athanMiniSub: (p.timeStr ? (p.timeStr + ' EAT · ') : '') + (isPlaying ? 'Waa la dhageysanayaa...' : 'La hakiyay'),
        athanModalBadge: p.isTest ? '🔔 TIJAABADA EEDANKA SALAADDA' : '🕌 WAQTIGA SALAADDA LA GAADHAY',
        athanModalTitle: 'Salaadda ' + (p.somaliName || '') + (p.arabicName ? (' (' + p.arabicName + ')') : ''),
        athanModalSub: (p.timeStr ? (p.timeStr + ' EAT — ') : '') + 'Allahu Akbar · Codka Eedanka Dhabta ah',
        athanModalStage: prayerState.stage === 'dua' ? 'Ducada Eedanka Kaddib' : 'Eedanka Codka ah'
      };
      Object.keys(elMap).forEach(function(id) {
        var el = document.getElementById(id);
        if (el) el.textContent = elMap[id];
      });

      var ayahBox = document.getElementById('athanModalAyahBox');
      if (ayahBox) {
        if (p.ayahArabic || p.ayahSomali) {
          ayahBox.style.display = 'block';
          document.getElementById('athanModalAyahAr').textContent = p.ayahArabic || '';
          document.getElementById('athanModalAyahSo').textContent = p.ayahSomali || '';
          document.getElementById('athanModalAyahRef').textContent = p.ayahRef || '';
        } else {
          ayahBox.style.display = 'none';
        }
      }
    }
  }

  function updateMediaSessionForAthan(payload, stage) {
    try {
      if (!('mediaSession' in navigator)) return;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: stage === 'dua' ? 'Ducada Eedanka Kaddib' : ('Eedanka Salaadda ' + (payload.somaliName || '')),
        artist: 'CARDOSO AI · ' + (payload.timeStr || 'Somaliland EAT'),
        album: 'Waqtiga Salaadda',
        artwork: [
          { src: '/pwa/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/pwa/icon-512.png', sizes: '512x512', type: 'image/png' }
        ]
      });
      navigator.mediaSession.setActionHandler('play', togglePlayPauseGlobalAthan);
      navigator.mediaSession.setActionHandler('pause', togglePlayPauseGlobalAthan);
      navigator.mediaSession.setActionHandler('stop', stopGlobalAthan);
    } catch {}
  }

  function setupGlobalAthanAudioEvents() {
    var audioEl = document.getElementById('globalAthanAudio');
    if (!audioEl || audioEl.dataset.bound === '1') return;
    audioEl.dataset.bound = '1';

    audioEl.addEventListener('timeupdate', function() {
      var pct = audioEl.duration > 0 ? Math.min(100, (audioEl.currentTime / audioEl.duration) * 100) : 0;
      var fill = document.getElementById('athanModalProgress');
      var elap = document.getElementById('athanModalElapsed');
      var dur = document.getElementById('athanModalDuration');
      if (fill) fill.style.width = pct.toFixed(1) + '%';
      if (elap) elap.textContent = formatDurationMmSs(audioEl.currentTime);
      if (dur) dur.textContent = formatDurationMmSs(audioEl.duration);
    });
    audioEl.addEventListener('play', function() {
      prayerState.autoplayBlocked = false;
      updateAthanPlayerChrome();
      renderPrayerGrid(true);
    });
    audioEl.addEventListener('pause', function() {
      updateAthanPlayerChrome();
      renderPrayerGrid(true);
    });
    audioEl.addEventListener('error', function() {
      if (prayerState.stage === 'idle' || !prayerState.activePayload) return;
      if (audioEl.dataset.retriedDirect !== '1' && audioEl.src && audioEl.src.indexOf('data:') !== 0) {
        audioEl.dataset.retriedDirect = '1';
        var sep = audioEl.src.indexOf('?') === -1 ? '?' : '&';
        audioEl.src = audioEl.src + sep + 'r=' + Date.now();
        audioEl.load();
        audioEl.play().catch(function() {
          playAthanViaWebAudioFallback(audioEl.src, prayerState.activePayload);
        });
      }
    });
    audioEl.addEventListener('ended', function() {
      if (prayerState.stage === 'athan' && prayerState.playDua && prayerState.activePayload && prayerState.activePayload.playDua !== false) {
        prayerState.stage = 'dua';
        audioEl.src = (prayerState.activePayload && prayerState.activePayload.duaAudioUrl) || prayerState.duaAudioUrl;
        audioEl.currentTime = 0;
        audioEl.volume = prayerState.volume;
        updateMediaSessionForAthan(prayerState.activePayload, 'dua');
        updateAthanPlayerChrome();
        audioEl.play().catch(function() {});
        return;
      }
      if (prayerState.activePayload && prayerState.activePayload.prayerKey) {
        var doneDate = prayerState.activePayload.dateStr || getCurrentEatParts().dateStr;
        markPrayerFinishedToday(doneDate, prayerState.activePayload.prayerKey);
      }
      prayerState.stage = 'idle';
      prayerState.activePayload = null;
      closeAthanLiveModal();
      updateAthanPlayerChrome();
      renderPrayerGrid(true);
    });
  }

  async function playAthanViaWebAudioFallback(audioUrl, payload) {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      if (!prayerState.audioCtx) prayerState.audioCtx = new AC();
      var ctx = prayerState.audioCtx;
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(function() {});
      }
      if (ctx.state !== 'running') return false;
      var decoded = prayerState.decodedAudioBuffers[audioUrl] || null;
      if (!decoded) {
        var res = await fetch(audioUrl);
        if (!res || !res.ok) return false;
        var arrBuf = await res.arrayBuffer();
        decoded = await ctx.decodeAudioData(arrBuf.slice(0));
        if (decoded) prayerState.decodedAudioBuffers[audioUrl] = decoded;
      }
      if (!decoded) return false;
      stopWebAudioFallback();
      var src = ctx.createBufferSource();
      var gain = ctx.createGain();
      gain.gain.value = prayerState.volume;
      src.buffer = decoded;
      src.connect(gain);
      gain.connect(ctx.destination);
      prayerState.webAudioSource = src;
      prayerState.webAudioGain = gain;
      prayerState.autoplayBlocked = false;
      src.onended = function() {
        if (prayerState.webAudioSource !== src) return;
        stopWebAudioFallback();
        if (prayerState.stage === 'athan' && prayerState.playDua && payload && payload.playDua !== false) {
          prayerState.stage = 'dua';
          updateMediaSessionForAthan(payload, 'dua');
          updateAthanPlayerChrome();
          playAthanViaWebAudioFallback(payload.duaAudioUrl || prayerState.duaAudioUrl, payload);
          return;
        }
        if (payload && payload.prayerKey) {
          markPrayerFinishedToday(payload.dateStr || getCurrentEatParts().dateStr, payload.prayerKey);
        }
        prayerState.stage = 'idle';
        prayerState.activePayload = null;
        closeAthanLiveModal();
        updateAthanPlayerChrome();
        renderPrayerGrid(true);
      };
      src.start(0);
      updateAthanPlayerChrome();
      renderPrayerGrid(true);
      return true;
    } catch {
      return false;
    }
  }

  function playAthanWithPayload(payload, showModal) {
    setupGlobalAthanAudioEvents();
    stopWebAudioFallback();
    var audioEl = document.getElementById('globalAthanAudio');
    if (!audioEl) return;

    prayerState.activePayload = payload;
    prayerState.stage = payload.stageOverride === 'dua' ? 'dua' : 'athan';
    prayerState.autoplayBlocked = false;

    var audioUrl = payload.stageOverride === 'dua'
      ? (payload.duaAudioUrl || '/api/app/prayer-audio/dua.mp3')
      : (payload.audioUrl || (payload.isFajr ? '/api/app/prayer-audio/fajr.mp3' : '/api/app/prayer-audio/standard.mp3'));

    audioEl.pause();
    audioEl.muted = false;
    audioEl.dataset.retriedDirect = '0';
    audioEl.src = audioUrl;
    audioEl.volume = prayerState.volume;
    audioEl.currentTime = 0;

    updateMediaSessionForAthan(payload, prayerState.stage);
    updateAthanPlayerChrome();
    if (showModal) openAthanLiveModal();

    var p = audioEl.play();
    if (p && typeof p.catch === 'function') {
      p.catch(function() {
        // Fallback: try decoding & playing real human Adhan MP3 through already-unlocked Web Audio API!
        playAthanViaWebAudioFallback(audioUrl, payload).then(function(playedViaCtx) {
          if (playedViaCtx) return;
          prayerState.autoplayBlocked = true;
          openAthanLiveModal();
          updateAthanPlayerChrome();
          playSoftPrayerChime();
          toastSafe('🔊 Guji badhanka cagaaran si aad u maqasho Eedanka!');
        });
      });
    }
  }

  function resumeBlockedAthan() {
    unlockAthanAudioEngine();
    stopWebAudioFallback();
    var audioEl = document.getElementById('globalAthanAudio');
    if (!audioEl) return;
    prayerState.autoplayBlocked = false;
    audioEl.muted = false;
    audioEl.volume = prayerState.volume;
    audioEl.play().catch(function() {
      if (prayerState.activePayload) {
        var fallbackUrl = prayerState.stage === 'dua'
          ? (prayerState.activePayload.duaAudioUrl || '/api/app/prayer-audio/dua.mp3')
          : (prayerState.activePayload.audioUrl || '/api/app/prayer-audio/standard.mp3');
        playAthanViaWebAudioFallback(fallbackUrl, prayerState.activePayload);
      }
    });
    updateAthanPlayerChrome();
  }

  function togglePlayPauseGlobalAthan() {
    unlockAthanAudioEngine();
    if (prayerState.webAudioSource) {
      stopWebAudioFallback();
      updateAthanPlayerChrome();
      return;
    }
    var audioEl = document.getElementById('globalAthanAudio');
    if (!audioEl) return;
    if (audioEl.paused) audioEl.play().catch(function() {});
    else audioEl.pause();
    updateAthanPlayerChrome();
  }

  function stopGlobalAthan() {
    stopWebAudioFallback();
    var audioEl = document.getElementById('globalAthanAudio');
    if (audioEl) {
      audioEl.pause();
      audioEl.currentTime = 0;
    }
    if (window.CardosoAndroid && typeof window.CardosoAndroid.stopNativeAthan === 'function') {
      try { window.CardosoAndroid.stopNativeAthan(); } catch {}
    }
    if (prayerState.activePayload && prayerState.activePayload.prayerKey) {
      var stopDate = prayerState.activePayload.dateStr || getCurrentEatParts().dateStr;
      markPrayerFinishedToday(stopDate, prayerState.activePayload.prayerKey);
    }
    prayerState.stage = 'idle';
    prayerState.activePayload = null;
    prayerState.autoplayBlocked = false;
    closeAthanLiveModal();
    updateAthanPlayerChrome();
    renderPrayerGrid(true);
  }

  function playAthanAudioByKind(kind, prayerObj) {
    // Strictly allow playing ONLY for the prayer whose active time window is right now (never unreached or passed prayers)
    var nowEat = getCurrentEatParts();
    if (!prayerObj || !isPrayerCurrentlyLive(prayerObj, nowEat)) {
      return;
    }
    unlockAthanAudioEngine();
    var isDua = kind === 'dua';
    var isFajr = kind === 'fajr' || Boolean(prayerObj && prayerObj.isFajr);
    playAthanWithPayload({
      prayerKey: prayerObj.key || prayerObj.prayerKey || 'dhuhr',
      somaliName: prayerObj.somaliName || 'Salaadda',
      arabicName: prayerObj.arabicName || '',
      timeStr: prayerObj.timeStr || '',
      dateStr: nowEat.dateStr || prayerState.dateStr || '',
      isFajr: isFajr,
      audioUrl: isFajr ? '/api/app/prayer-audio/fajr.mp3' : '/api/app/prayer-audio/standard.mp3',
      duaAudioUrl: '/api/app/prayer-audio/dua.mp3',
      playDua: !isDua && prayerState.playDua,
      stageOverride: isDua ? 'dua' : 'athan',
      ayahArabic: prayerObj.ayahArabic || '',
      ayahSomali: prayerObj.ayahSomali || '',
      ayahRef: prayerObj.ayahRef || ''
    }, true);
    renderPrayerGrid(true);
  }

  async function showLocalWebPrayerNotification(payload) {
    try {
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
      var title = payload.title || ('🕌 Waqtiga Salaadda ' + (payload.somaliName || ''));
      var body = payload.body || 'Allahu Akbar! Waxaa la gaadhay waqtigii salaadda.';
      var tag = 'cardoso-prayer-' + (payload.prayerKey || 'dhuhr') + (payload.isTest ? ('-test-' + Date.now()) : ('-' + (payload.dateStr || '')));
      var fullOpts = {
        body: body,
        icon: '/pwa/icon-192.png',
        badge: '/pwa/icon-192.png',
        tag: tag,
        renotify: true,
        requireInteraction: true,
        silent: false,
        vibrate: [400, 200, 400, 200, 700],
        data: payload
      };
      var minimalOpts = {
        body: body,
        icon: '/pwa/icon-192.png',
        tag: tag,
        data: payload
      };

      if ('serviceWorker' in navigator) {
        try {
          var reg = await navigator.serviceWorker.getRegistration('/');
          if (!reg || !reg.active) {
            reg = await Promise.race([
              navigator.serviceWorker.ready,
              new Promise(function(resolve) { setTimeout(function() { resolve(reg || null); }, 1800); })
            ]);
          }
          if (reg && typeof reg.showNotification === 'function') {
            try {
              await reg.showNotification(title, fullOpts);
              return;
            } catch {
              await reg.showNotification(title, minimalOpts);
              return;
            }
          }
        } catch {}
      }

      var n = new Notification(title, {
        body: body,
        icon: '/pwa/icon-192.png',
        tag: tag,
        silent: false
      });
      n.onclick = function() {
        window.focus();
        playAthanWithPayload(payload, true);
      };
    } catch {}
  }

  function claimCrossTabAthanLock(payload) {
    if (!payload || payload.isTest) return true;
    // Allow re-triggering within the active window if audio was previously blocked from playing
    if (prayerState.autoplayBlocked) return true;
    var lockKey = 'cardoso_athan_lock_' + (payload.dateStr || '') + '_' + (payload.prayerKey || '');
    try {
      var prev = Number(localStorage.getItem(lockKey) || 0);
      var now = Date.now();
      // 5-minute lock covers the full 4-minute active Adhan window so each prayer triggers strictly ONCE
      if (prev && (now - prev) < 300000) return false;
      localStorage.setItem(lockKey, String(now));
      return true;
    } catch {
      return true;
    }
  }

  function handleIncomingPrayerAlert(payload, source, fromNotificationClick) {
    if (!payload) return;
    if (!payload.isTest && !fromNotificationClick) {
      if (!prayerState.enabled && source !== 'push') return;
      if (payload.prayerKey && prayerState.enabledPrayers.indexOf(payload.prayerKey) === -1) return;
      if (!claimCrossTabAthanLock(payload)) return;
    }
    if (source !== 'push' && !fromNotificationClick) {
      showLocalWebPrayerNotification(payload);
    }
    playAthanWithPayload(payload, true);
    renderPrayerGrid(true);
    toastSafe('🕌 Waqtiga Salaadda ' + (payload.somaliName || '') + ' (' + (payload.timeStr || '') + ')!');
  }

  function buildTestPrayerPayload(nextP) {
    var p = nextP || { key: 'dhuhr', somaliName: 'Duhur', arabicName: 'الظهر', timeStr: '12:00', isFajr: false };
    return {
      type: 'prayer_athan',
      prayerKey: p.key || 'dhuhr',
      somaliName: p.somaliName || 'Duhur',
      arabicName: p.arabicName || 'الظهر',
      timeStr: p.timeStr || '',
      dateStr: prayerState.dateStr || getCurrentEatParts().dateStr,
      isFajr: Boolean(p.isFajr),
      title: '🔔 [TIJAABO] Waqtiga Salaadda ' + (p.somaliName || 'Duhur'),
      body: 'Allahu Akbar! Tani waa tijaabada Eedanka Salaadda (Offline & Online) — Codku wuu shidan yahay!',
      audioUrl: p.audioUrl || (p.isFajr ? '/api/app/prayer-audio/fajr.mp3' : '/api/app/prayer-audio/standard.mp3'),
      duaAudioUrl: '/api/app/prayer-audio/dua.mp3',
      playDua: prayerState.playDua,
      ayahArabic: p.ayahArabic || '',
      ayahSomali: p.ayahSomali || '',
      ayahRef: p.ayahRef || '',
      isTest: true
    };
  }

  async function triggerInstantAthanTest() {
    unlockAthanAudioEngine();
    if (!prayerState.prayers.length) {
      applyPrayerSchedulePayload(buildOfflinePrayerSchedule());
    }
    var nextP = prayerState.prayers.find(function(x) { return x.key === prayerState.nextPrayerKey; }) || prayerState.prayers[1] || {
      key: 'dhuhr', somaliName: 'Duhur', arabicName: 'الظهر', timeStr: '12:00', isFajr: false
    };

    // 1. Inside Android APK: fire native Foreground Service + bundled offline res/raw Athan MP3 + Notification immediately!
    if (window.CardosoAndroid) {
      if (typeof window.CardosoAndroid.playInstantNativeAthan === 'function') {
        try {
          window.CardosoAndroid.playInstantNativeAthan(nextP.key || 'dhuhr', Boolean(prayerState.playDua));
          toastSafe('🔊 Tijaabada Eedanka & Notification-ka (Android APK · Offline & Online) hadda way bilaabatay!');
          updatePrayerNotificationUI();
          return;
        } catch {}
      } else if (typeof window.CardosoAndroid.playTestNativeAthan === 'function') {
        try {
          window.CardosoAndroid.playTestNativeAthan(nextP.key || 'dhuhr', 1);
          toastSafe('🔊 Tijaabada Eedanka Android APK way bilaabatay!');
          return;
        } catch {}
      }
    }

    // 2. Web / PWA (works 100% BOTH offline and online!):
    // Play real human Athan MP3 synchronously inside the click gesture so mobile browsers NEVER block audio!
    var payload = buildTestPrayerPayload(nextP);
    playAthanWithPayload(payload, true);
    renderPrayerGrid(true);

    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      try { await Notification.requestPermission(); } catch {}
      updatePrayerNotificationUI();
    }
    showLocalWebPrayerNotification(payload);
    toastSafe('🔊 Tijaabada Eedanka & Notification-ka hadda way bilaabatay (Offline & Online)!');
  }

  async function triggerDelayedAthanTest(delaySeconds) {
    unlockAthanAudioEngine();
    var secs = Math.max(0, Math.min(15, Number(delaySeconds || 5)));
    if (secs === 0) {
      return triggerInstantAthanTest();
    }
    if (!hasNativeAndroidAthan() && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      try { await Notification.requestPermission(); } catch {}
      updatePrayerNotificationUI();
    }
    if (!prayerState.prayers.length) {
      applyPrayerSchedulePayload(buildOfflinePrayerSchedule());
    }

    var nextP = prayerState.prayers.find(function(x) { return x.key === prayerState.nextPrayerKey; }) || prayerState.prayers[1] || {
      key: 'dhuhr', somaliName: 'Duhur', arabicName: 'الظهر', timeStr: '12:00', isFajr: false
    };

    if (window.CardosoAndroid && typeof window.CardosoAndroid.playTestNativeAthan === 'function') {
      try {
        window.CardosoAndroid.playTestNativeAthan(nextP.key || 'dhuhr', secs);
        toastSafe('⏳ ' + secs + ' ilbiriqsi kadib Eedanka & Notification-ka Android APK way soo dhacayaan — xitaa haddii aad App-ka ka baxdo ama offline noqoto!');
        return;
      } catch {}
    }

    var isOfflineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
    var serverScheduledPush = false;
    if (!isOfflineNow && prayerState.pushSubscribed) {
      try {
        var res = await fetchWithAbortTimeout('/api/app/prayer-push/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            endpoint: prayerState.pushEndpoint || undefined,
            sessionId: getSessionIdSafe(),
            prayerKey: nextP.key || 'dhuhr',
            playDua: prayerState.playDua,
            delaySeconds: secs
          })
        }, 2500);
        var data = await res.json();
        serverScheduledPush = Boolean(res.ok && data.status === 'ok');
      } catch {}
    }

    toastSafe(
      '⏳ ' + secs + ' ilbiriqsi kadib Notification + Codka Eedanka ayaa soo dhacaya' +
      (isOfflineNow ? ' (Offline Mode)!' : ' — hadda ka bax bogga si aad u tijaabiso!')
    );

    if (!serverScheduledPush) {
      var testPayload = buildTestPrayerPayload(nextP);
      setTimeout(function() {
        handleIncomingPrayerAlert(testPayload, 'local_test', false);
      }, secs * 1000);
    }
  }

  function connectPrayerSse() {
    if (typeof EventSource === 'undefined' || prayerState.sse) return;
    try {
      var es = new EventSource('/api/app/prayer-events?sessionId=' + encodeURIComponent(getSessionIdSafe()));
      prayerState.sse = es;
      es.addEventListener('connected', function(ev) {
        try {
          var info = JSON.parse(ev.data || '{}');
          if (info && info.serverNowMs) prayerState.serverOffsetMs = info.serverNowMs - Date.now();
        } catch {}
      });
      es.addEventListener('prayer', function(ev) {
        try {
          var payload = JSON.parse(ev.data || '{}');
          if (payload && payload.type === 'prayer_athan') {
            handleIncomingPrayerAlert(payload, 'sse', false);
          }
        } catch {}
      });
      es.onerror = function() {
        try { es.close(); } catch {}
        prayerState.sse = null;
        if (prayerState.sseRetryTimer) clearTimeout(prayerState.sseRetryTimer);
        prayerState.sseRetryTimer = setTimeout(function() {
          if (prayerState.enabled) connectPrayerSse();
        }, 8000);
      };
    } catch {}
  }

  function renderPrayerGrid(forceRender) {
    var grid = document.getElementById('prayerGrid');
    if (!grid || !prayerState.prayers || !prayerState.prayers.length) return;

    var nowEat = getCurrentEatParts();
    var audioEl = document.getElementById('globalAthanAudio');
    var isAudioPlaying = Boolean(audioEl && !audioEl.paused && !audioEl.ended && prayerState.stage !== 'idle');
    var activeKey = '';
    for (var k = 0; k < prayerState.prayers.length; k++) {
      if (isPrayerCurrentlyLive(prayerState.prayers[k], nowEat)) {
        activeKey = prayerState.prayers[k].key;
        break;
      }
    }

    var sig = (prayerState.nextPrayerKey || '') + '|' + activeKey + '|' + (isAudioPlaying ? '1' : '0') + '|' + prayerState.stage;
    if (!forceRender && prayerState.lastGridSig === sig) return;
    prayerState.lastGridSig = sig;

    grid.innerHTML = '';
    prayerState.prayers.forEach(function(p) {
      var isLive = isPrayerCurrentlyLive(p, nowEat);
      var isNext = !isLive && (p.key === prayerState.nextPrayerKey);
      var box = document.createElement('div');
      box.className = 'prayer-box' + (isLive ? ' live-now' : (isNext ? ' next' : ''));
      box.innerHTML =
        '<div class="p-name">' + escHtml(p.somaliName) + (isLive ? ' · Hadda' : (isNext ? ' · Next' : '')) + '</div>' +
        '<div class="p-ar">' + escHtml(p.arabicName) + '</div>' +
        '<div class="p-time">' + escHtml(p.timeStr) + '</div>';

      // Show Eedan button STRICTLY for the prayer currently in its active time window (hidden for upcoming, passed, or finished/stopped prayers)
      if (isLive) {
        var btn = document.createElement('button');
        btn.type = 'button';
        var playingThis = isAudioPlaying && prayerState.activePayload && prayerState.activePayload.prayerKey === p.key;
        btn.className = 'p-play-btn' + (playingThis ? ' live-stop' : '');
        btn.textContent = playingThis ? '⏹ Jooji Eedanka' : '▶ Eedan';
        btn.onclick = function() {
          if (playingThis) {
            stopGlobalAthan();
          } else {
            playAthanAudioByKind(p.isFajr ? 'fajr' : 'standard', p);
          }
        };
        box.appendChild(btn);
      }

      grid.appendChild(box);
    });
  }

  function evaluateLocalPrayerClockTick() {
    var nowEat = getCurrentEatParts();
    // Midnight rollover while offline: recompute today's Somaliland EAT prayer timetable automatically!
    if (!prayerState.prayers || !prayerState.prayers.length || (prayerState.dateStr && prayerState.dateStr !== nowEat.dateStr)) {
      var freshOffline = buildOfflinePrayerSchedule();
      prayerState.dateStr = freshOffline.dateStr;
      prayerState.prayers = freshOffline.prayers;
      var dateEl = document.getElementById('prayerDateLabel');
      if (dateEl) dateEl.textContent = freshOffline.dateStr + ' (' + freshOffline.currentTimeEAT + ' EAT)';
      renderPrayerGrid(true);
    }
    if (!prayerState.prayers || !prayerState.prayers.length) return;
    var nowSeconds = nowEat.hour * 3600 + nowEat.minute * 60 + nowEat.second;

    var nextP = null;
    var remainSec = 0;
    for (var i = 0; i < prayerState.prayers.length; i++) {
      var pr = prayerState.prayers[i];
      var pSec = pr.hour * 3600 + pr.minute * 60;
      if (pSec > nowSeconds) {
        nextP = pr;
        remainSec = pSec - nowSeconds;
        break;
      }
    }
    if (!nextP) {
      nextP = prayerState.prayers[0];
      remainSec = (24 * 3600 - nowSeconds) + (nextP.hour * 3600 + nextP.minute * 60);
    }
    if (nextP) prayerState.nextPrayerKey = nextP.key;

    var cdBar = document.getElementById('prayerCountdownBar');
    var cdTitle = document.getElementById('prayerNextTitle');
    var cdClock = document.getElementById('prayerCountdownClock');
    if (cdBar && nextP) {
      cdBar.style.display = 'flex';
      if (cdTitle) cdTitle.textContent = 'Salaadda ' + nextP.somaliName + ' (' + nextP.arabicName + ') — ' + nextP.timeStr + ' EAT';
      if (cdClock) cdClock.textContent = formatCountdownHhMmSs(remainSec);
    }

    // Automatically show/hide the active prayer's Eedan button as prayer time arrives or ends
    renderPrayerGrid(false);

    if (!prayerState.enabled) return;

    for (var j = 0; j < prayerState.prayers.length; j++) {
      var p = prayerState.prayers[j];
      var pStartSec = p.hour * 3600 + p.minute * 60;
      var inActiveWindow = nowSeconds >= pStartSec && nowSeconds < (pStartSec + ATHAN_ACTIVE_WINDOW_SEC);
      if (inActiveWindow && !isPrayerFinishedToday(nowEat.dateStr, p.key)) {
        var triggerKey = nowEat.dateStr + ':' + p.key;
        if (prayerState.lastLocalTriggeredKey !== triggerKey) {
          prayerState.lastLocalTriggeredKey = triggerKey;
          handleIncomingPrayerAlert({
            type: 'prayer_athan',
            prayerKey: p.key,
            somaliName: p.somaliName,
            arabicName: p.arabicName,
            timeStr: p.timeStr,
            dateStr: nowEat.dateStr,
            isFajr: Boolean(p.isFajr),
            title: '🕌 Waqtiga Salaadda ' + p.somaliName + ' (' + p.arabicName + ')',
            body: 'Allahu Akbar! Waxaa la gaadhay Salaadda ' + p.somaliName + ' (' + p.timeStr + ' EAT).',
            audioUrl: p.audioUrl || (p.isFajr ? '/api/app/prayer-audio/fajr.mp3' : '/api/app/prayer-audio/standard.mp3'),
            duaAudioUrl: '/api/app/prayer-audio/dua.mp3',
            playDua: prayerState.playDua,
            ayahArabic: p.ayahArabic || '',
            ayahSomali: p.ayahSomali || '',
            ayahRef: p.ayahRef || '',
            isTest: false
          }, 'local_clock', false);
        }
        break;
      }
    }
  }

  function startPrayerBackgroundClock() {
    if (!prayerState.countdownInterval) {
      prayerState.countdownInterval = setInterval(evaluateLocalPrayerClockTick, 1000);
    }
    if (!prayerState.clockWorker && typeof Worker !== 'undefined' && typeof Blob !== 'undefined') {
      try {
        var wBlob = new Blob(['setInterval(function(){ postMessage(Date.now()); }, 10000);'], { type: 'application/javascript' });
        var worker = new Worker(URL.createObjectURL(wBlob));
        worker.onmessage = evaluateLocalPrayerClockTick;
        prayerState.clockWorker = worker;
      } catch {}
    }
  }

  function buildOfflinePrayerSchedule() {
    var nowMs = Date.now() + prayerState.serverOffsetMs;
    var d = new Date(nowMs);
    var utcMs = d.getTime() + d.getTimezoneOffset() * 60000;
    var eat = new Date(utcMs + 3 * 3600000);
    var month = eat.getMonth();
    var table = FALLBACK_MONTHLY_SCHEDULES[month] || FALLBACK_MONTHLY_SCHEDULES[0];
    var dateStr = eat.getFullYear() + '-' + String(month + 1).padStart(2, '0') + '-' + String(eat.getDate()).padStart(2, '0');
    var currentTimeEAT = String(eat.getHours()).padStart(2, '0') + ':' + String(eat.getMinutes()).padStart(2, '0');
    var prayers = FALLBACK_PRAYER_META.map(function(meta, idx) {
      var hm = table[idx] || [12, 0];
      return {
        key: meta.key,
        somaliName: meta.somaliName,
        arabicName: meta.arabicName,
        hour: hm[0],
        minute: hm[1],
        isFajr: Boolean(meta.isFajr),
        timeStr: String(hm[0]).padStart(2, '0') + ':' + String(hm[1]).padStart(2, '0'),
        audioUrl: meta.isFajr ? '/api/app/prayer-audio/fajr.mp3' : '/api/app/prayer-audio/standard.mp3',
        ayahArabic: '',
        ayahSomali: '',
        ayahRef: ''
      };
    });
    return {
      status: 'ok',
      dateStr: dateStr,
      currentTimeEAT: currentTimeEAT,
      nextPrayerKey: prayers[0].key,
      duaAudioUrl: '/api/app/prayer-audio/dua.mp3',
      duaText: prayerState.duaText || '',
      prayers: prayers
    };
  }

  function applyPrayerSchedulePayload(data) {
    if (!data || !Array.isArray(data.prayers) || !data.prayers.length) return;
    prayerState.loaded = true;
    prayerState.dateStr = data.dateStr || '';
    prayerState.prayers = data.prayers;
    prayerState.nextPrayerKey = data.nextPrayerKey || 'fajr';
    prayerState.duaAudioUrl = data.duaAudioUrl || '/api/app/prayer-audio/dua.mp3';
    if (data.duaText) prayerState.duaText = data.duaText;
    if (data.serverNowMs) prayerState.serverOffsetMs = data.serverNowMs - Date.now();

    var dateEl = document.getElementById('prayerDateLabel');
    if (dateEl) dateEl.textContent = (data.dateStr || '') + ' (' + (data.currentTimeEAT || '') + ' EAT)';

    renderPrayerGrid(true);
    if (data.featuredAyah) {
      var ayahBox = document.getElementById('prayerAyahBox');
      if (ayahBox) ayahBox.style.display = 'block';
      var arEl = document.getElementById('prayerAyahAr');
      var soEl = document.getElementById('prayerAyahSo');
      var refEl = document.getElementById('prayerAyahRef');
      if (arEl) arEl.textContent = data.featuredAyah.arabic || '';
      if (soEl) soEl.textContent = data.featuredAyah.somali || '';
      if (refEl) refEl.textContent = data.featuredAyah.ref || '';
    }
    evaluateLocalPrayerClockTick();
    if (prayerState.enabled) syncAndroidNativeAlarms();
  }

  async function loadPrayerTimes(forceRefresh) {
    if (prayerState.loaded && !forceRefresh) {
      evaluateLocalPrayerClockTick();
      return;
    }
    // Hydrate offline fallback / cached schedule first so offline boots work instantaneously
    if (!prayerState.prayers || !prayerState.prayers.length) {
      try {
        var cachedRaw = localStorage.getItem(PRAYER_SCHEDULE_CACHE_KEY);
        if (cachedRaw) {
          var cachedData = JSON.parse(cachedRaw);
          if (cachedData && Array.isArray(cachedData.prayers) && cachedData.prayers.length) {
            applyPrayerSchedulePayload(cachedData);
          }
        }
      } catch {}
      if (!prayerState.prayers || !prayerState.prayers.length) {
        applyPrayerSchedulePayload(buildOfflinePrayerSchedule());
      }
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      evaluateLocalPrayerClockTick();
      return;
    }
    try {
      var res = await fetchWithAbortTimeout('/api/app/prayer-times', {}, 4000);
      var data = await res.json();
      if (!data || data.status !== 'ok') return;
      try {
        localStorage.setItem(PRAYER_SCHEDULE_CACHE_KEY, JSON.stringify(data));
      } catch {}
      applyPrayerSchedulePayload(data);
    } catch {
      // Offline: ensure local computed Eat schedule matches today's date
      if (!prayerState.prayers || !prayerState.prayers.length) {
        applyPrayerSchedulePayload(buildOfflinePrayerSchedule());
      } else {
        evaluateLocalPrayerClockTick();
      }
    }
  }

  async function initPrayerNotificationEngine() {
    loadSavedPrayerPrefs();
    loadFinishedTodayMap();
    // Auto-reflect native Android APK enabled state on brand-new install (where localStorage is empty)
    try {
      if (hasNativeAndroidAthan() && !localStorage.getItem(PRAYER_PREFS_KEY)) {
        var ndInit = getNativeAndroidDiagnostics();
        if (!ndInit || ndInit.enabled !== false) {
          prayerState.enabled = true;
          savePrayerPrefs();
        }
      }
    } catch {}
    setupGlobalAthanAudioEvents();
    updatePrayerNotificationUI();

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', function(ev) {
        var msg = ev && ev.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'CARDOSO_STOP_ATHAN') {
          stopGlobalAthan();
          return;
        }
        if (msg.type === 'CARDOSO_PRAYER_PUSH' && msg.payload) {
          handleIncomingPrayerAlert(msg.payload, 'push', Boolean(msg.fromNotificationClick));
        }
      });
    }

    var oneTimeUnlock = function() {
      unlockAthanAudioEngine();
      document.removeEventListener('pointerdown', oneTimeUnlock);
      document.removeEventListener('keydown', oneTimeUnlock);
    };
    document.addEventListener('pointerdown', oneTimeUnlock, { passive: true });
    document.addEventListener('keydown', oneTimeUnlock, { passive: true });

    await Promise.all([loadPrayerTimes(true), fetchPrayerPushConfig()]);

    try {
      if ('serviceWorker' in navigator && 'PushManager' in window) {
        var reg = await navigator.serviceWorker.getRegistration('/');
        if (!reg && prayerState.enabled) {
          reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function() { return null; });
        }
        var sub = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
        if (sub && sub.endpoint) {
          var keyMatches = pushSubscriptionMatchesVapid(sub, prayerState.vapidPublicKey);
          prayerState.pushSubscribed = true;
          prayerState.pushEndpoint = sub.endpoint;
          if (!prayerState.enabled && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            prayerState.enabled = true;
            savePrayerPrefs();
          }
          // Always re-sync existing subscription with server (and force resubscribe if VAPID key rotated on Render!)
          registerWebPushSubscription(!keyMatches).catch(function() {});
        } else if (prayerState.enabled && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          registerWebPushSubscription(false).catch(function() {});
        }
      }
    } catch {}

    updatePrayerNotificationUI();
    precacheAthanAudioInSw();
    startPrayerBackgroundClock();
    if (prayerState.enabled) {
      connectPrayerSse();
      syncAndroidNativeAlarms();
      prewarmAthanAudioBuffers();
      evaluateLocalPrayerClockTick();
    }

    // Re-check live prayer window, resume any blocked audio, & reconnect SSE on foreground return
    var onResumeActive = function() {
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      updatePrayerNotificationUI();
      evaluateLocalPrayerClockTick();
      if (prayerState.autoplayBlocked && prayerState.activePayload) {
        resumeBlockedAthan();
      }
      if (prayerState.enabled && typeof navigator !== 'undefined' && navigator.onLine !== false) {
        if (!prayerState.sse) connectPrayerSse();
        if (!prayerState.pushSubscribed && !hasNativeAndroidAthan() && !isInsideCardosoApk() && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          registerWebPushSubscription(false).catch(function() {});
        }
      }
    };
    document.addEventListener('visibilitychange', onResumeActive);
    window.addEventListener('focus', onResumeActive);
    window.addEventListener('online', onResumeActive);
    window.addEventListener('offline', updatePrayerNotificationUI);

    try {
      var params = new URLSearchParams(location.search || '');
      if (params.get('tab') === 'prayer') openPrayerAthanPanel();
      if (params.get('athan') === '1') {
        var pKey = String(params.get('prayer') || prayerState.nextPrayerKey || 'dhuhr').toLowerCase();
        var wantDua = params.get('playDua') !== '0';
        var matched = prayerState.prayers.find(function(x) { return x.key === pKey; }) || prayerState.prayers[0];
        openPrayerAthanPanel();
        if (matched) {
          playAthanWithPayload({
            prayerKey: matched.key,
            somaliName: matched.somaliName,
            arabicName: matched.arabicName,
            timeStr: matched.timeStr,
            dateStr: prayerState.dateStr || getCurrentEatParts().dateStr,
            isFajr: Boolean(matched.isFajr),
            audioUrl: matched.audioUrl,
            duaAudioUrl: '/api/app/prayer-audio/dua.mp3',
            playDua: wantDua,
            ayahArabic: matched.ayahArabic || '',
            ayahSomali: matched.ayahSomali || '',
            ayahRef: matched.ayahRef || ''
          }, true);
          renderPrayerGrid(true);
        } else {
          playAthanWithPayload({
            prayerKey: pKey,
            somaliName: pKey === 'fajr' ? 'Subax' : 'Salaadda',
            arabicName: '',
            timeStr: '',
            dateStr: getCurrentEatParts().dateStr,
            isFajr: pKey === 'fajr',
            audioUrl: pKey === 'fajr' ? '/api/app/prayer-audio/fajr.mp3' : '/api/app/prayer-audio/standard.mp3',
            duaAudioUrl: '/api/app/prayer-audio/dua.mp3',
            playDua: wantDua
          }, true);
          renderPrayerGrid(true);
        }
        if (window.history && typeof window.history.replaceState === 'function') {
          window.history.replaceState({}, document.title, '/app');
        }
      }
    } catch {}
  }

  // ─── Smart iPhone / iPad Native-Feel Install Sheet & Safari Detector ───
  function isIosDevice() {
    var ua = navigator.userAgent || '';
    return /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && Number(navigator.maxTouchPoints || 0) > 1);
  }

  function isIosStandalone() {
    return Boolean(
      window.navigator.standalone === true ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
    );
  }

  function isIosSafariBrowser() {
    var ua = navigator.userAgent || '';
    return isIosDevice() && /safari/i.test(ua) && !/crios|fxios|edgios|opios|fban|fbav|instagram|whatsapp|tiktok|line|snapchat|gsa/i.test(ua);
  }

  function injectIosInstallStyles() {
    if (document.getElementById('cardosoIosStyles')) return;
    var st = document.createElement('style');
    st.id = 'cardosoIosStyles';
    st.textContent =
      '.ios-sheet-backdrop{position:fixed;inset:0;z-index:260;background:rgba(2,6,15,.78);backdrop-filter:blur(8px);display:none;align-items:flex-end;justify-content:center;padding:.75rem;}' +
      '.ios-sheet-backdrop.open{display:flex;animation:msgIn .18s ease;}' +
      '.ios-sheet-card{width:100%;max-width:440px;background:var(--bg-surface);color:var(--text);border:1px solid var(--border-strong);border-radius:22px;padding:1.25rem 1.15rem calc(1.15rem + var(--safe-bottom));box-shadow:0 20px 50px rgba(0,0,0,.55);max-height:88vh;overflow-y:auto;}' +
      '.ios-step-item{display:flex;align-items:flex-start;gap:.75rem;padding:.72rem .8rem;border-radius:14px;background:var(--bg-elevated);border:1px solid var(--border);margin-bottom:.55rem;font-size:.82rem;line-height:1.45;color:var(--text-2);}' +
      '.ios-step-num{width:28px;height:28px;border-radius:9px;background:var(--primary-soft);color:var(--primary);font-weight:800;font-size:.84rem;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;}' +
      '.ios-warn-box{padding:.85rem .95rem;border-radius:14px;background:rgba(245,158,11,.14);border:1px solid rgba(245,158,11,.42);font-size:.82rem;line-height:1.5;color:var(--text);margin-bottom:.85rem;}' +
      '.ios-bounce-arrow{text-align:center;font-size:1.35rem;color:var(--primary);animation:iosBounce 1.15s infinite;margin-top:.35rem;}' +
      '@keyframes iosBounce{0%,100%{transform:translateY(0);}50%{transform:translateY(6px);}}' +
      '.ios-float-banner{position:fixed;left:50%;bottom:calc(4.4rem + var(--safe-bottom));transform:translateX(-50%);z-index:210;width:min(460px,calc(100vw - 1.2rem));background:var(--bg-surface);border:1px solid rgba(6,182,212,.45);border-radius:16px;padding:.68rem .85rem;box-shadow:0 14px 36px rgba(0,0,0,.45);display:flex;align-items:center;justify-content:space-between;gap:.65rem;}';
    (document.head || document.documentElement).appendChild(st);
  }

  function closeIosInstallSheet() {
    var el = document.getElementById('cardosoIosInstallSheet');
    if (el) el.classList.remove('open');
  }

  function copyLinkForSafari() {
    var appUrl = location.origin + '/app';
    if (typeof copyText === 'function') {
      copyText(appUrl, 'Link-ga waa la koobiyeeyay! Hadda ku fur Safari → Paste → Share ⬆️ → Add to Home Screen');
    } else if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(appUrl).then(function() {
        toastSafe('✅ Link-ga waa la koobiyeeyay — ku fur Safari!');
      }).catch(function() { toastSafe(appUrl); });
    } else {
      toastSafe(appUrl);
    }
  }

  function openIosInstallSheet() {
    injectIosInstallStyles();
    var sheet = document.getElementById('cardosoIosInstallSheet');
    if (!sheet) {
      sheet = document.createElement('div');
      sheet.id = 'cardosoIosInstallSheet';
      sheet.className = 'ios-sheet-backdrop';
      sheet.onclick = function(ev) { if (ev.target === sheet) closeIosInstallSheet(); };
      document.body.appendChild(sheet);
    }

    var inSafari = isIosSafariBrowser();
    var nonSafariBanner = inSafari ? '' : (
      '<div class="ios-warn-box">' +
        '<strong>⚠️ Ku Fur Safari Marka Hore!</strong><br/>' +
        'Waxaad hadda link-ga ka furtay gudaha app kale (WhatsApp, Chrome ama TikTok). Apple iPhone wuxuu App Install &amp; Eedan Notification u ogol yahay <b>Safari</b> keliya.' +
        '<button type="button" class="btn btn-primary" style="width:100%;margin-top:.65rem;" onclick="copyLinkForSafari()">📋 Copy Link → Ku Fur Safari</button>' +
      '</div>'
    );

    sheet.innerHTML =
      '<div class="ios-sheet-card">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:.6rem;margin-bottom:.85rem;">' +
          '<div style="display:flex;align-items:center;gap:.65rem;">' +
            '<img src="/pwa/icon-192.png" alt="CARDOSO AI" style="width:42px;height:42px;border-radius:11px;" />' +
            '<div>' +
              '<div style="font-size:1rem;font-weight:800;">🍎 Ku Install Garee iPhone</div>' +
              '<div style="font-size:.74rem;color:var(--muted);">CARDOSO AI App · 100% Bilaash (App Store la&#39;aan)</div>' +
            '</div>' +
          '</div>' +
          '<button type="button" class="btn btn-ghost btn-sm" onclick="closeIosInstallSheet()">✕</button>' +
        '</div>' +
        nonSafariBanner +
        '<div class="ios-step-item"><span class="ios-step-num">1</span><div><strong>Guji badhanka Share (⬆️)</strong> ee badhtamaha hoose ee shaashadda Safari.</div></div>' +
        '<div class="ios-step-item"><span class="ios-step-num">2</span><div>Hoos u rog liiska oo dooro <strong>Add to Home Screen (➕)</strong>.</div></div>' +
        '<div class="ios-step-item"><span class="ios-step-num">3</span><div>Guji <strong>Add</strong> geeska sare ee midig — CARDOSO AI wuxuu ka soo bixi doonaa shaashadda iPhone-kaaga!</div></div>' +
        '<div style="padding:.7rem .85rem;border-radius:12px;background:var(--accent-soft);border:1px solid rgba(16,185,129,.3);font-size:.77rem;color:var(--text-2);margin-bottom:.8rem;line-height:1.45;">' +
          '🕌 <strong>Eedanka Salaadaha iPhone:</strong> Markaad ka furto Home Screen-ka, tag <b>Salaadda</b> oo guji <b>Daar Eedanka &amp; Web Notification</b> → <b>Allow</b>.' +
        '</div>' +
        '<button type="button" class="btn btn-primary" style="width:100%;" onclick="closeIosInstallSheet()">Waan Fahmay</button>' +
        (inSafari ? '<div class="ios-bounce-arrow" title="Badhanka Share wuxuu ku yaal hoos">⬇️</div>' : '') +
      '</div>';

    sheet.classList.add('open');
  }

  function dismissIosFloatingBanner() {
    try { localStorage.setItem('cardoso_ios_banner_dismissed_at', String(Date.now())); } catch {}
    var b = document.getElementById('cardosoIosBanner');
    if (b) b.remove();
  }

  function initIosInstallExperience() {
    if (!isIosDevice() || isIosStandalone()) return;
    injectIosInstallStyles();

    // 1. Slim iPhone hint inside Prayer tab so iPhone users know to Add to Home Screen for Lock Screen Adhan
    var prayerPanel = document.getElementById('tool-panel-prayer');
    if (prayerPanel && !document.getElementById('iosPrayerInstallHint')) {
      var hint = document.createElement('div');
      hint.id = 'iosPrayerInstallHint';
      hint.className = 'card';
      hint.style.borderColor = 'rgba(6,182,212,0.42)';
      hint.style.display = 'flex';
      hint.style.alignItems = 'center';
      hint.style.justifyContent = 'space-between';
      hint.style.gap = '0.7rem';
      hint.style.flexWrap = 'wrap';
      hint.innerHTML =
        '<div style="font-size:0.8rem;line-height:1.45;flex:1;min-width:190px;">' +
          '<strong>🍎 iPhone / iPad:</strong> Ku install garee Home Screen-ka marka hore si <b>Eedanka Web Notification</b> uu u shaqeeyo xitaa shaashadda oo xidhan.' +
        '</div>' +
        '<button type="button" class="btn btn-primary btn-sm" onclick="openIosInstallSheet()">Install on iPhone</button>';
      prayerPanel.insertBefore(hint, prayerPanel.firstChild);
    }

    // 2. Dismissible slim bottom install pill (hidden for 7 days if dismissed)
    try {
      var dismissedAt = Number(localStorage.getItem('cardoso_ios_banner_dismissed_at') || 0);
      if (dismissedAt && (Date.now() - dismissedAt) < 7 * 24 * 3600 * 1000) return;
    } catch {}

    setTimeout(function() {
      if (isIosStandalone() || document.getElementById('cardosoIosBanner')) return;
      var bar = document.createElement('div');
      bar.id = 'cardosoIosBanner';
      bar.className = 'ios-float-banner';
      bar.innerHTML =
        '<div style="display:flex;align-items:center;gap:.6rem;min-width:0;">' +
          '<img src="/pwa/icon-192.png" alt="CARDOSO AI" style="width:36px;height:36px;border-radius:10px;flex-shrink:0;" />' +
          '<div style="min-width:0;">' +
            '<div style="font-size:.82rem;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">🍎 Ku Install Garee iPhone</div>' +
            '<div style="font-size:.71rem;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">App buuxa + Eedanka Salaadda</div>' +
          '</div>' +
        '</div>' +
        '<div style="display:flex;align-items:center;gap:.35rem;flex-shrink:0;">' +
          '<button type="button" class="btn btn-primary btn-sm" onclick="openIosInstallSheet()">Install</button>' +
          '<button type="button" class="btn btn-ghost btn-sm" onclick="dismissIosFloatingBanner()" aria-label="Close">✕</button>' +
        '</div>';
      document.body.appendChild(bar);
    }, 1800);
  }

  // Expose interactive handlers globally for /app HTML controls
  window.openIosInstallSheet = openIosInstallSheet;
  window.closeIosInstallSheet = closeIosInstallSheet;
  window.copyLinkForSafari = copyLinkForSafari;
  window.dismissIosFloatingBanner = dismissIosFloatingBanner;
  window.openPrayerAthanPanel = openPrayerAthanPanel;
  window.togglePrayerNotifications = togglePrayerNotifications;
  window.toggleSinglePrayerPref = toggleSinglePrayerPref;
  window.updatePrayerAudioPrefs = updatePrayerAudioPrefs;
  window.openAthanLiveModal = openAthanLiveModal;
  window.closeAthanLiveModal = closeAthanLiveModal;
  window.resumeBlockedAthan = resumeBlockedAthan;
  window.togglePlayPauseGlobalAthan = togglePlayPauseGlobalAthan;
  window.stopGlobalAthan = stopGlobalAthan;
  window.playAthanAudioByKind = playAthanAudioByKind;
  window.triggerInstantAthanTest = triggerInstantAthanTest;
  window.triggerDelayedAthanTest = triggerDelayedAthanTest;
  window.openNativeNotifSettings = openNativeNotifSettings;
  window.openNativeAlarmSettings = openNativeAlarmSettings;
  window.__cardosoRefreshNativeAthanStatus = updatePrayerNotificationUI;
  window.__cardosoLoadPrayerTimes = loadPrayerTimes;
  window.loadPrayerTimes = loadPrayerTimes;
  window.initPrayerNotificationEngine = initPrayerNotificationEngine;

  var bootPrayerAndIos = function() {
    initPrayerNotificationEngine();
    initIosInstallExperience();
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() { setTimeout(bootPrayerAndIos, 80); });
  } else {
    setTimeout(bootPrayerAndIos, 80);
  }
})();
`;
}
