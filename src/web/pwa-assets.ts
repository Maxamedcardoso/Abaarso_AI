import zlib from 'zlib';

export interface PwaManifestOptions {
  name?: string;
  shortName?: string;
  startUrl?: string;
}

/**
 * Builds a standards-compliant Web App Manifest for Android, iOS, Windows & macOS PWA installation.
 */
export function buildWebManifest(options?: PwaManifestOptions) {
  return {
    id: '/app',
    name: options?.name || 'CARDOSO AI — Smart Assistant App',
    short_name: options?.shortName || 'CARDOSO AI',
    description:
      'Kaaliyahaaga casriga ah ee CARDOSO AI — Sheeko AI (Af-Soomaali & Ingiriisi), Cod (Voice), Sawirro, Waqtiga Salaadda & Maamulka Bot-ka.',
    start_url: options?.startUrl || '/app',
    scope: '/',
    display: 'standalone',
    display_override: ['standalone', 'minimal-ui'],
    orientation: 'portrait-primary',
    background_color: '#070b14',
    theme_color: '#06b6d4',
    lang: 'so',
    dir: 'ltr',
    categories: ['productivity', 'education', 'utilities'],
    icons: [
      {
        src: '/pwa/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/pwa/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/pwa/icon-512-maskable.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
      {
        src: '/pwa/icon.svg',
        sizes: 'any',
        type: 'image/svg+xml',
        purpose: 'any',
      },
    ],
    shortcuts: [
      {
        name: 'Sheeko AI (Chat)',
        short_name: 'Chat AI',
        description: 'Toos ula sheekeyso CARDOSO AI',
        url: '/app',
        icons: [{ src: '/pwa/icon-192.png', sizes: '192x192', type: 'image/png' }],
      },
      {
        name: 'CARDOSO Live Video Call',
        short_name: 'Live Call',
        description: 'Wicitaan muuqaal & cod toos ah (Video ama Cod Keliya)',
        url: '/live-call',
        icons: [{ src: '/pwa/icon-192.png', sizes: '192x192', type: 'image/png' }],
      },
      {
        name: 'Status Views & .vcf Hub',
        short_name: 'Views Hub',
        description: 'Hel 200+ Status Views adigoon ban la kulmin (.vcf)',
        url: '/views',
        icons: [{ src: '/pwa/icon-192.png', sizes: '192x192', type: 'image/png' }],
      },
      {
        name: 'Waqtiga Salaadda & Eedanka',
        short_name: 'Salaadda',
        description: 'Jadwalka 5-ta salaadood, Eedanka codka ah & Ogeysiiska tooska ah',
        url: '/app?tab=prayer',
        icons: [{ src: '/pwa/icon-192.png', sizes: '192x192', type: 'image/png' }],
      },
      {
        name: 'Client Portal',
        short_name: 'Portal',
        description: 'Maamul dashboard-ka macmiilka',
        url: '/portal',
        icons: [{ src: '/pwa/icon-192.png', sizes: '192x192', type: 'image/png' }],
      },
      {
        name: 'Admin Studio',
        short_name: 'Admin',
        description: 'Maamulka Guud ee Mulkiilaha',
        url: '/admin-login',
        icons: [{ src: '/pwa/icon-192.png', sizes: '192x192', type: 'image/png' }],
      },
    ],
  };
}

/**
 * Branded vector SVG app icon.
 */
export function getAppIconSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0b1329"/>
      <stop offset="55%" stop-color="#0f2544"/>
      <stop offset="100%" stop-color="#07101f"/>
    </linearGradient>
    <linearGradient id="ringGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#22d3ee"/>
      <stop offset="50%" stop-color="#06b6d4"/>
      <stop offset="100%" stop-color="#6366f1"/>
    </linearGradient>
    <linearGradient id="sparkGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#34d399"/>
      <stop offset="100%" stop-color="#22d3ee"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="112" fill="url(#bgGrad)"/>
  <circle cx="256" cy="256" r="184" fill="none" stroke="url(#ringGrad)" stroke-width="18" opacity="0.28"/>
  <path d="M 340 168 A 126 126 0 1 0 340 344" fill="none" stroke="url(#ringGrad)" stroke-width="46" stroke-linecap="round"/>
  <circle cx="352" cy="176" r="24" fill="url(#sparkGrad)"/>
  <circle cx="352" cy="336" r="18" fill="#6366f1"/>
  <path d="M256 206 L270 242 L306 256 L270 270 L256 306 L242 270 L206 256 L242 242 Z" fill="#f8fafc"/>
</svg>`;
}

// ─── Pure-Node PNG Encoder (Zero External Dependencies) ───────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function blendPixel(
  rgba: Uint8Array,
  idx: number,
  sr: number,
  sg: number,
  sb: number,
  sa: number
): void {
  if (sa <= 0) return;
  if (sa >= 1) {
    rgba[idx] = clampByte(sr);
    rgba[idx + 1] = clampByte(sg);
    rgba[idx + 2] = clampByte(sb);
    rgba[idx + 3] = 255;
    return;
  }
  const dr = rgba[idx];
  const dg = rgba[idx + 1];
  const db = rgba[idx + 2];
  const da = rgba[idx + 3] / 255;
  const outA = sa + da * (1 - sa);
  if (outA <= 0) return;
  rgba[idx] = clampByte((sr * sa + dr * da * (1 - sa)) / outA);
  rgba[idx + 1] = clampByte((sg * sa + dg * da * (1 - sa)) / outA);
  rgba[idx + 2] = clampByte((sb * sa + db * da * (1 - sa)) / outA);
  rgba[idx + 3] = clampByte(outA * 255);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

const iconCache = new Map<string, Buffer>();

/**
 * Generates and caches a crisp, anti-aliased RGBA PNG app icon of the requested size.
 */
export function getAppIconPng(size: number = 192, maskable: boolean = false): Buffer {
  const safeSize = Math.max(64, Math.min(512, Math.floor(size)));
  const cacheKey = `${safeSize}_${maskable ? 'm' : 'a'}`;
  const cached = iconCache.get(cacheKey);
  if (cached) return cached;

  const rgba = new Uint8Array(safeSize * safeSize * 4);
  const cx = safeSize * 0.5;
  const cy = safeSize * 0.5;
  const scale = maskable ? 0.76 : 1.0;
  const invSize = 1 / safeSize;
  const aa = 1.5;

  // Rounded-square SDF corner radius (non-maskable uses rounded corners; maskable fills full square)
  const cornerR = maskable ? 0 : safeSize * 0.22;
  const halfBox = safeSize * 0.5 - cornerR;

  const ringOuterR = safeSize * 0.36 * scale;
  const ringStroke = safeSize * 0.032 * scale;
  const cRadius = safeSize * 0.245 * scale;
  const cHalfThick = safeSize * 0.048 * scale;
  const dotTopX = cx + safeSize * 0.195 * scale;
  const dotTopY = cy - safeSize * 0.155 * scale;
  const dotTopR = safeSize * 0.046 * scale;
  const dotBotX = cx + safeSize * 0.195 * scale;
  const dotBotY = cy + safeSize * 0.155 * scale;
  const dotBotR = safeSize * 0.036 * scale;
  const sparkR = safeSize * 0.095 * scale;

  for (let y = 0; y < safeSize; y++) {
    const ny = y * invSize;
    const dy = y + 0.5 - cy;
    for (let x = 0; x < safeSize; x++) {
      const nx = x * invSize;
      const dx = x + 0.5 - cx;
      const idx = (y * safeSize + x) * 4;

      // 1. Background rounded rect alpha
      let bgAlpha = 1;
      if (!maskable) {
        const qx = Math.abs(dx) - halfBox;
        const qy = Math.abs(dy) - halfBox;
        const sdf =
          Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
          Math.min(Math.max(qx, qy), 0) -
          cornerR;
        bgAlpha = 1 - smoothstep(-aa * 0.5, aa * 0.5, sdf);
      }
      if (bgAlpha <= 0) continue;

      // Deep futuristic navy gradient with subtle radial glow
      const diag = (nx + ny) * 0.5;
      const distCenter = Math.hypot(dx, dy);
      const glow = Math.max(0, 1 - distCenter / (safeSize * 0.65));
      const bgR = 8 + diag * 10 + glow * 10;
      const bgG = 14 + diag * 24 + glow * 34;
      const bgB = 30 + diag * 42 + glow * 54;
      blendPixel(rgba, idx, bgR, bgG, bgB, bgAlpha);

      // Gradient accent color (cyan -> indigo)
      const gradT = Math.max(0, Math.min(1, (nx * 0.65 + ny * 0.35)));
      const accR = 34 + (99 - 34) * gradT;
      const accG = 211 + (102 - 211) * gradT;
      const accB = 238 + (241 - 238) * gradT;

      // 2. Subtle outer glowing halo ring
      const outerRingDist = Math.abs(distCenter - ringOuterR) - ringStroke * 0.5;
      if (outerRingDist < aa) {
        const a = (1 - smoothstep(-aa * 0.5, aa * 0.5, outerRingDist)) * 0.32 * bgAlpha;
        blendPixel(rgba, idx, accR, accG, accB, a);
      }

      // 3. Bold stylized "C" arc (open on the right between -42deg and +42deg)
      const angle = Math.atan2(dy, dx); // -PI..PI
      const openHalfAngle = 0.72; // ~41 degrees
      let cDist: number;
      if (Math.abs(angle) >= openHalfAngle) {
        cDist = Math.abs(distCenter - cRadius) - cHalfThick;
      } else {
        // Rounded arc end-caps
        const capTopX = Math.cos(-openHalfAngle) * cRadius;
        const capTopY = Math.sin(-openHalfAngle) * cRadius;
        const capBotX = Math.cos(openHalfAngle) * cRadius;
        const capBotY = Math.sin(openHalfAngle) * cRadius;
        const dTop = Math.hypot(dx - capTopX, dy - capTopY) - cHalfThick;
        const dBot = Math.hypot(dx - capBotX, dy - capBotY) - cHalfThick;
        cDist = Math.min(dTop, dBot);
      }
      if (cDist < aa) {
        const a = (1 - smoothstep(-aa * 0.5, aa * 0.5, cDist)) * bgAlpha;
        blendPixel(rgba, idx, accR, accG, accB, a);
      }

      // 4. Emerald-cyan top AI node dot
      const dDot1 = Math.hypot(x + 0.5 - dotTopX, y + 0.5 - dotTopY) - dotTopR;
      if (dDot1 < aa) {
        const a = (1 - smoothstep(-aa * 0.5, aa * 0.5, dDot1)) * bgAlpha;
        blendPixel(rgba, idx, 52, 211, 153, a);
      }

      // 5. Violet-indigo bottom node dot
      const dDot2 = Math.hypot(x + 0.5 - dotBotX, y + 0.5 - dotBotY) - dotBotR;
      if (dDot2 < aa) {
        const a = (1 - smoothstep(-aa * 0.5, aa * 0.5, dDot2)) * bgAlpha;
        blendPixel(rgba, idx, 129, 140, 248, a);
      }

      // 6. Center crisp white 4-point AI star spark (astroid curve: |x|^0.6 + |y|^0.6 <= R^0.6)
      const adx = Math.abs(dx);
      const ady = Math.abs(dy);
      if (adx < sparkR + aa && ady < sparkR + aa) {
        const norm = Math.pow(adx / sparkR, 0.58) + Math.pow(ady / sparkR, 0.58);
        const starDist = (norm - 1.0) * sparkR * 0.45;
        if (starDist < aa) {
          const a = (1 - smoothstep(-aa * 0.5, aa * 0.5, starDist)) * bgAlpha;
          blendPixel(rgba, idx, 248, 250, 252, a);
        }
      }
    }
  }

  // Pack PNG scanlines (filter type 0 per row)
  const stride = safeSize * 4;
  const raw = Buffer.alloc((stride + 1) * safeSize);
  for (let y = 0; y < safeSize; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // None filter
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowStart + 1);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(safeSize, 0);
  ihdr.writeUInt32BE(safeSize, 4);
  ihdr[8] = 8; // Bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // Compression
  ihdr[11] = 0; // Filter
  ihdr[12] = 0; // Interlace

  const idat = zlib.deflateSync(raw, { level: 6 });
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);

  iconCache.set(cacheKey, png);
  return png;
}

/**
 * Service Worker JS enabling real PWA installation, shell caching, offline handling,
 * offline Adhan MP3 caching (with HTTP Range 206 support), and background Web Push prayer notifications.
 */
export function getServiceWorkerJS(): string {
  return `const CACHE_NAME = 'cardoso-ai-pwa-v11';
const AUDIO_CACHE_NAME = 'cardoso-ai-athan-audio-v2';
const SHELL_ASSETS = [
  '/app',
  '/pwa/prayer-client.js',
  '/pwa/icon.svg',
  '/pwa/icon-192.png',
  '/manifest.webmanifest',
  '/pwa/offline'
];
const ATHAN_AUDIO_ASSETS = [
  '/api/app/prayer-audio/standard.mp3',
  '/api/app/prayer-audio/fajr.mp3',
  '/api/app/prayer-audio/dua.mp3'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([
      caches.open(CACHE_NAME).then((cache) =>
        Promise.all(
          SHELL_ASSETS.map((assetUrl) =>
            fetch(assetUrl).then((res) => (res && res.status === 200 ? cache.put(assetUrl, res.clone()) : null)).catch(() => null)
          )
        )
      ).catch(() => {}),
      caches.open(AUDIO_CACHE_NAME).then((cache) =>
        Promise.all(
          ATHAN_AUDIO_ASSETS.map((assetUrl) =>
            cache.match(assetUrl).then((hit) => {
              if (hit) return hit;
              return fetch(assetUrl).then((res) => (res && res.status === 200 ? cache.put(assetUrl, res.clone()) : null)).catch(() => null);
            }).catch(() => null)
          )
        )
      ).catch(() => {})
    ]).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME && k !== AUDIO_CACHE_NAME)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

function fetchWithTimeout(req, ms) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('SW_NET_TIMEOUT'));
      }
    }, ms);
    fetch(req)
      .then((res) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(res);
        }
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
  });
}

async function serveCachedOrFetchAudio(req, url) {
  try {
    const cache = await caches.open(AUDIO_CACHE_NAME);
    const cacheKey = url.pathname;
    let cached = await cache.match(cacheKey);
    if (!cached) {
      const netRes = await fetch(cacheKey);
      if (netRes && netRes.status === 200) {
        await cache.put(cacheKey, netRes.clone()).catch(() => {});
        cached = netRes;
      } else {
        return netRes;
      }
    }
    const rangeHeader = req.headers.get('range');
    if (!rangeHeader) {
      return cached.clone();
    }
    const buf = await cached.clone().arrayBuffer();
    const total = buf.byteLength;
    if (total === 0) {
      return fetch(req);
    }
    const m = /bytes=(\\d*)-(\\d*)/i.exec(rangeHeader);
    if (!m) {
      return new Response(buf, {
        status: 200,
        headers: {
          'Content-Type': 'audio/mpeg',
          'Accept-Ranges': 'bytes',
          'Content-Length': String(total)
        }
      });
    }
    const start = m[1] ? Math.min(total - 1, parseInt(m[1], 10)) : 0;
    const end = m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : total - 1;
    const slice = buf.slice(start, end + 1);
    return new Response(slice, {
      status: 206,
      statusText: 'Partial Content',
      headers: {
        'Content-Type': 'audio/mpeg',
        'Accept-Ranges': 'bytes',
        'Content-Range': 'bytes ' + start + '-' + end + '/' + total,
        'Content-Length': String(slice.byteLength)
      }
    });
  } catch {
    return fetch(req);
  }
}

function buildPrayerNotificationOptions(data) {
  const safe = data && typeof data === 'object' ? data : {};
  const prayerKey = safe.prayerKey || 'dhuhr';
  const somaliName = safe.somaliName || 'Salaadda';
  const timeStr = safe.timeStr || '';
  const dateStr = safe.dateStr || '';
  const tag = 'cardoso-prayer-' + prayerKey + (safe.isTest ? ('-test-' + Date.now()) : ('-' + dateStr));
  const title = safe.title || ('Waqtiga Salaadda ' + somaliName + (timeStr ? (' (' + timeStr + ')') : ''));
  const body = safe.body || ('Allahu Akbar! Waxaa la gaadhay Salaadda ' + somaliName + '. Guji si aad u maqasho Eedanka codka ah.');

  return {
    title,
    options: {
      body,
      icon: '/pwa/icon-192.png',
      badge: '/pwa/icon-192.png',
      tag,
      renotify: true,
      requireInteraction: true,
      silent: false,
      vibrate: [400, 200, 400, 200, 700, 200, 400],
      timestamp: safe.sentAt || Date.now(),
      data: safe,
      actions: [
        { action: 'play_athan', title: 'Dhageyso Eedanka' },
        { action: 'stop_athan', title: 'Jooji' }
      ]
    }
  };
}

async function notifyBestOpenWindow(payload, fromNotificationClick) {
  const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (!windowClients || windowClients.length === 0) return null;

  // Prefer an open /app window so the full Adhan player handles playback cleanly
  let target = windowClients.find((c) => c.url && c.url.indexOf('/app') !== -1) || windowClients[0];
  try {
    target.postMessage({
      type: 'CARDOSO_PRAYER_PUSH',
      payload,
      fromNotificationClick: Boolean(fromNotificationClick)
    });
  } catch {}
  return target;
}

async function safeShowPrayerNotification(built) {
  try {
    await self.registration.showNotification(built.title, built.options);
    return true;
  } catch {
    try {
      // Fallback without actions/vibrate/renotify for stricter browsers (Safari / Firefox / older WebViews)
      await self.registration.showNotification(built.title, {
        body: built.options.body,
        icon: built.options.icon,
        tag: built.options.tag,
        data: built.options.data
      });
      return true;
    } catch {
      return false;
    }
  }
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    try {
      const txt = event.data ? event.data.text() : '';
      data = { title: 'Waqtiga Salaadda — CARDOSO AI', body: txt || 'Allahu Akbar! Waqtigii salaadda waa la gaadhay.' };
    } catch {
      data = {};
    }
  }

  const built = buildPrayerNotificationOptions(data);
  event.waitUntil(
    Promise.all([
      safeShowPrayerNotification(built).catch(() => {}),
      notifyBestOpenWindow(data, false).catch(() => {})
    ])
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification && event.notification.data) || {};

  if (event.action === 'stop_athan') {
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
        clients.forEach((c) => {
          try { c.postMessage({ type: 'CARDOSO_STOP_ATHAN' }); } catch {}
        });
      })
    );
    return;
  }

  const prayerKey = encodeURIComponent(String(data.prayerKey || 'dhuhr'));
  const playDua = data.playDua === false ? '0' : '1';
  const targetUrl = '/app?athan=1&prayer=' + prayerKey + '&playDua=' + playDua + '&auto=1';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      const appClient = windowClients.find((c) => c.url && c.url.indexOf('/app') !== -1);
      if (appClient) {
        try {
          appClient.postMessage({
            type: 'CARDOSO_PRAYER_PUSH',
            payload: data,
            fromNotificationClick: true
          });
        } catch {}
        if (typeof appClient.focus === 'function') {
          return appClient.focus();
        }
        return appClient;
      }
      if (self.clients && typeof self.clients.openWindow === 'function') {
        return self.clients.openWindow(targetUrl);
      }
      return null;
    })
  );
});

self.addEventListener('message', (event) => {
  const msg = event && event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'PRECACHE_ATHAN_AUDIO') {
    event.waitUntil(
      caches.open(AUDIO_CACHE_NAME).then((cache) =>
        Promise.all(
          ATHAN_AUDIO_ASSETS.map((assetUrl) =>
            cache.match(assetUrl).then((hit) => {
              if (hit) return hit;
              return fetch(assetUrl).then((res) => {
                if (res && res.status === 200) {
                  return cache.put(assetUrl, res.clone());
                }
                return null;
              }).catch(() => null);
            })
          )
        )
      ).catch(() => {})
    );
    return;
  }

  if (msg.type === 'SHOW_LOCAL_PRAYER_NOTIFICATION' && msg.payload) {
    const built = buildPrayerNotificationOptions(msg.payload);
    event.waitUntil(safeShowPrayerNotification(built).catch(() => {}));
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Cache-first with Range 206 support for Adhan & Du'a MP3s so prayer audio plays with 0ms delay even offline
  if (url.pathname.startsWith('/api/app/prayer-audio/')) {
    event.respondWith(serveCachedOrFetchAudio(req, url));
    return;
  }

  // Never intercept .vcf/.apk downloads, dynamic /api/ requests, or WebSockets
  if (
    url.pathname.endsWith('.vcf') ||
    url.pathname.endsWith('.apk') ||
    url.pathname.startsWith('/download/') ||
    url.pathname === '/apk' ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/ws/')
  ) return;

  // Network-first for prayer-client.js so UI & prayer logic updates always apply immediately on deploy (cached fallback offline)
  if (url.pathname === '/pwa/prayer-client.js') {
    event.respondWith(
      fetch(new Request(req, { cache: 'no-store' }))
        .then((res) => {
          if (res && res.status === 200 && !res.redirected) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/pwa/prayer-client.js', copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match('/pwa/prayer-client.js'))
    );
    return;
  }

  // Cache-first for static PWA assets (icons & manifest)
  if (url.pathname.startsWith('/pwa/') || url.pathname === '/manifest.webmanifest') {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.status === 200 && !res.redirected) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        });
      })
    );
    return;
  }

  // Never intercept authenticated admin routes/tokens or admin login
  if (
    url.pathname === '/admin' ||
    url.pathname === '/dashboard' ||
    url.pathname === '/admin-login' ||
    url.pathname === '/portal' ||
    url.searchParams.has('admin_token')
  ) return;

  // Only accelerate /app & / HTML navigations with a 3s timeout -> instant cached fallback (never cache / or admin no-store HTML into /app!)
  if ((req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html')) && (url.pathname === '/app' || url.pathname === '/')) {
    event.respondWith(
      caches.match('/app').then((cachedApp) => {
        const shouldCacheAsApp = (res) => {
          if (!res || res.status !== 200 || res.redirected || res.type !== 'basic') return false;
          if (url.pathname !== '/app') return false;
          const cc = String(res.headers.get('cache-control') || '').toLowerCase();
          return !cc.includes('no-store') && !cc.includes('private');
        };
        const netPromise = fetch(req).then((res) => {
          if (shouldCacheAsApp(res)) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/app', copy)).catch(() => {});
          }
          return res;
        });

        // If user already has cached /app, race network against 2.8s timeout so slow mobile never spins forever
        if (cachedApp && url.pathname === '/app') {
          return Promise.race([
            netPromise.catch(() => cachedApp),
            new Promise((resolve) => setTimeout(() => resolve(cachedApp), 2800))
          ]);
        }

        // First-ever visit or /: always prefer live network so authenticated Admin sessions never see stale /app or another admin
        return fetchWithTimeout(req, 15000)
          .then((res) => {
            if (shouldCacheAsApp(res)) {
              const copy = res.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put('/app', copy)).catch(() => {});
            }
            return res;
          })
          .catch(() => caches.match('/app').then((c) => c || caches.match('/pwa/offline')));
      })
    );
  }
});
`;
}

/**
 * Clean Somali offline fallback page served by the Service Worker when disconnected.
 */
export function renderOfflineHTML(): string {
  return `<!DOCTYPE html>
<html lang="so">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="theme-color" content="#06b6d4" />
  <title>CARDOSO AI — Offline</title>
  <style>
    body {
      margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
      background: #070b14; color: #f8fafc; font-family: system-ui, -apple-system, sans-serif;
      padding: 1.5rem; text-align: center;
    }
    .card {
      max-width: 420px; width: 100%; background: rgba(17,25,44,0.88);
      border: 1px solid rgba(148,163,184,0.2); border-radius: 20px; padding: 2rem 1.5rem;
    }
    .icon { font-size: 3rem; margin-bottom: 0.75rem; }
    h1 { font-size: 1.35rem; margin: 0 0 0.5rem; }
    p { color: #94a3b8; font-size: 0.92rem; line-height: 1.55; margin: 0 0 1.35rem; }
    button {
      background: linear-gradient(135deg, #06b6d4, #2563eb); color: #fff; border: none;
      border-radius: 12px; padding: 0.8rem 1.4rem; font-size: 0.95rem; font-weight: 700; cursor: pointer;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">🕌</div>
    <h1>CARDOSO AI — Offline Mode</h1>
    <p>Khadka Internet-ku wuu go'an yahay hadda, laakiin Eedanka Salaadda ee Offline-ka ah (Cached MP3 + Notification) waad tijaabin kartaa!</p>
    <div style="display:flex;flex-direction:column;gap:0.65rem;margin-bottom:1rem;">
      <button type="button" onclick="testOfflineAthan()" style="background:linear-gradient(135deg,#10b981,#059669);">🔊 Tijaabi Eedanka Offline (Hadda)</button>
      <button type="button" onclick="stopOfflineAthan()" style="background:#3b1219;border:1px solid #ef4444;color:#fca5a5;">⏹ Jooji Eedanka</button>
      <button type="button" onclick="location.reload()">🔄 Dib u Isku Day (Online)</button>
    </div>
    <audio id="offlineAthanEl" preload="none"></audio>
  </div>
  <script>
    function testOfflineAthan() {
      var a = document.getElementById('offlineAthanEl');
      if (a) { a.src = '/api/app/prayer-audio/standard.mp3'; a.currentTime = 0; a.play().catch(function(){}); }
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        var opts = { body: 'Allahu Akbar! Codka Eedanka Offline-ka ah wuu shidan yahay.', icon: '/pwa/icon-192.png', vibrate: [400, 200, 400] };
        if (navigator.serviceWorker && navigator.serviceWorker.ready) {
          navigator.serviceWorker.ready.then(function(reg) {
            return reg.showNotification('🔔 [TIJAABO OFFLINE] Waqtiga Salaadda', opts);
          }).catch(function() {
            try { new Notification('🔔 [TIJAABO OFFLINE] Waqtiga Salaadda', opts); } catch(e) {}
          });
        } else {
          try { new Notification('🔔 [TIJAABO OFFLINE] Waqtiga Salaadda', opts); } catch(e) {}
        }
      }
    }
    function stopOfflineAthan() {
      var a = document.getElementById('offlineAthanEl');
      if (a) { a.pause(); a.currentTime = 0; }
    }
  </script>
</body>
</html>`;
}

/**
 * Reusable <head> tags injected into every CARDOSO AI web page for full PWA installability.
 */
export const PWA_HEAD_TAGS = `
  <link rel="manifest" href="/manifest.webmanifest" />
  <meta name="theme-color" content="#06b6d4" />
  <meta name="application-name" content="CARDOSO AI" />
  <meta name="description" content="CARDOSO AI — Smart Assistant (Af-Soomaali & English), Sawirro, Views Hub & Live Video Chat." />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="CARDOSO AI" />
  <meta property="og:title" content="CARDOSO AI — Smart App & Live Video Chat" />
  <meta property="og:description" content="La hadal CARDOSO AI (Af-Soomaali & English) ama gal Live Video & Voice Chat toos ah — 100% Free!" />
  <meta property="og:image" content="/pwa/icon-512.png" />
  <meta name="twitter:card" content="summary" />
  <meta name="mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="CARDOSO AI" />
  <link rel="icon" type="image/svg+xml" href="/pwa/icon.svg" />
  <link rel="icon" type="image/png" sizes="192x192" href="/pwa/icon-192.png" />
  <link rel="apple-touch-icon" sizes="180x180" href="/pwa/apple-touch-icon.png" />
`;

/**
 * Client-side PWA Service Worker registration + native Install prompt handler (Android, Desktop & iOS Safari).
 */
export const PWA_INSTALL_CLIENT_JS = `
  (function initCardosoPwa() {
    if (typeof window === 'undefined') return;
    window.__cardosoDeferredInstallPrompt = null;

    const isStandalone = () =>
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true ||
      /CardosoAIApp/i.test(navigator.userAgent || '');

    const isIos = () =>
      /iphone|ipad|ipod/i.test(navigator.userAgent || '') ||
      (navigator.platform === 'MacIntel' && Number(navigator.maxTouchPoints || 0) > 1);

    function refreshInstallButtons() {
      const btns = document.querySelectorAll('[data-pwa-install-btn]');
      const apkOnly = document.querySelectorAll('[data-apk-only]');
      const iosOnly = document.querySelectorAll('[data-ios-install-btn]');
      const installedBadges = document.querySelectorAll('[data-pwa-installed-badge]');
      const banner = document.getElementById('pwaInstallBanner');

      if (isStandalone()) {
        btns.forEach(function(b) { b.style.display = 'none'; });
        apkOnly.forEach(function(b) { b.style.display = 'none'; });
        iosOnly.forEach(function(b) { b.style.display = 'none'; });
        installedBadges.forEach(function(b) { b.style.display = 'inline-flex'; });
        if (banner) banner.style.display = 'none';
        return;
      }

      const ios = isIos();
      installedBadges.forEach(function(b) { b.style.display = 'none'; });
      btns.forEach(function(b) { b.style.display = 'inline-flex'; });
      apkOnly.forEach(function(b) { b.style.display = ios ? 'none' : (b.tagName === 'SPAN' ? 'inline' : 'inline-flex'); });
      iosOnly.forEach(function(b) { b.style.display = ios ? (b.tagName === 'SPAN' ? 'inline' : 'inline-flex') : 'none'; });
      if (banner && !localStorage.getItem('cardoso_pwa_banner_dismissed')) {
        if (window.__cardosoDeferredInstallPrompt || ios) {
          banner.style.display = 'flex';
        }
      }
    }

    if ('serviceWorker' in navigator) {
      window.addEventListener('load', function() {
        refreshInstallButtons();
        // Register SW promptly so Web Push & offline Adhan audio work reliably
        setTimeout(function() {
          navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(function(r) {
            if (r && typeof r.update === 'function') r.update().catch(function() {});
          }).catch(function() {});
        }, 700);
      });

      // Pre-unlock fallback <audio> on first user interaction on secondary pages so push Adhan plays cleanly
      var primeSecondaryAudio = function() {
        try {
          if (!window.__cardosoFallbackAthanAudio) {
            window.__cardosoFallbackAthanAudio = new Audio('data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA');
            window.__cardosoFallbackAthanAudio.muted = true;
            var p = window.__cardosoFallbackAthanAudio.play();
            if (p && p.then) {
              p.then(function() {
                window.__cardosoFallbackAthanAudio.pause();
                window.__cardosoFallbackAthanAudio.muted = false;
              }).catch(function() {});
            }
          }
        } catch {}
        document.removeEventListener('pointerdown', primeSecondaryAudio);
        document.removeEventListener('keydown', primeSecondaryAudio);
      };
      document.addEventListener('pointerdown', primeSecondaryAudio, { passive: true });
      document.addEventListener('keydown', primeSecondaryAudio, { passive: true });

      // Fallback Adhan audio listener for secondary pages (/views, /portal, /join, /) if /app is not open
      navigator.serviceWorker.addEventListener('message', function(ev) {
        var msg = ev && ev.data;
        if (!msg || typeof msg !== 'object') return;
        if (window.__cardosoPrayerEngineActive) return;
        if (msg.type === 'CARDOSO_STOP_ATHAN') {
          if (window.__cardosoFallbackAthanAudio) {
            try { window.__cardosoFallbackAthanAudio.pause(); } catch {}
          }
          return;
        }
        if (msg.type === 'CARDOSO_PRAYER_PUSH' && msg.payload) {
          try {
            var p = msg.payload;
            var url = p.audioUrl || (p.isFajr ? '/api/app/prayer-audio/fajr.mp3' : '/api/app/prayer-audio/standard.mp3');
            if (!window.__cardosoFallbackAthanAudio) {
              window.__cardosoFallbackAthanAudio = new Audio();
            }
            var aud = window.__cardosoFallbackAthanAudio;
            aud.src = url;
            aud.currentTime = 0;
            aud.play().catch(function() {});
            if (typeof showToast === 'function') {
              showToast('🕌 ' + (p.title || 'Waqtiga Salaadda waa la gaadhay!'));
            }
          } catch {}
        }
      });
    } else {
      window.addEventListener('load', refreshInstallButtons);
    }

    window.addEventListener('beforeinstallprompt', function(e) {
      e.preventDefault();
      window.__cardosoDeferredInstallPrompt = e;
      refreshInstallButtons();
    });

    window.addEventListener('appinstalled', function() {
      window.__cardosoDeferredInstallPrompt = null;
      refreshInstallButtons();
      if (typeof showToast === 'function') {
        showToast('✅ CARDOSO AI App si guul leh ayaa loo install gareeyay!');
      }
    });

    window.triggerCardosoInstall = async function() {
      if (isStandalone()) {
        if (typeof showToast === 'function') showToast('✅ Horay ayaad ugu jirtaa CARDOSO AI App!');
        return;
      }
      const deferred = window.__cardosoDeferredInstallPrompt;
      if (deferred && typeof deferred.prompt === 'function') {
        deferred.prompt();
        try {
          const choice = await deferred.userChoice;
          if (choice && choice.outcome === 'accepted') {
            window.__cardosoDeferredInstallPrompt = null;
            refreshInstallButtons();
          }
        } catch {}
        return;
      }

      if (isIos() && typeof window.openIosInstallSheet === 'function') {
        window.openIosInstallSheet();
        return;
      }

      // Open custom install help modal if present, otherwise toast helpful Somali steps
      const modal = document.getElementById('pwaInstallHelpModal');
      if (modal) {
        modal.classList.add('open');
        return;
      }

      const msg = isIos()
        ? '📲 iPhone/iPad: Guji badhanka Share (⬆️) ee Safari kadibna dooro "Add to Home Screen" ➕'
        : '📲 Guji saddexda dhibcood (⋮) ee Chrome/Edge kadibna dooro "Install app" ama "Add to Home screen"';
      if (typeof showToast === 'function') {
        showToast(msg);
      } else {
        alert(msg);
      }
    };

    window.dismissCardosoInstallBanner = function() {
      try { localStorage.setItem('cardoso_pwa_banner_dismissed', '1'); } catch {}
      const banner = document.getElementById('pwaInstallBanner');
      if (banner) banner.style.display = 'none';
    };
  })();
`;
