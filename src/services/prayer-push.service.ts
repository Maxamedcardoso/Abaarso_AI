import crypto from 'crypto';
import { DatabaseSync } from 'node:sqlite';
import { PrayerDefinition, PrayerKey, PrayerTimesService, prayerTimesService as defaultPrayerService } from './prayer-times.service.js';

export const ALL_PRAYER_KEYS: PrayerKey[] = ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'];

export interface VapidKeyPair {
  publicKey: string; // 65-byte uncompressed P-256 base64url (applicationServerKey)
  privateKey: string; // 32-byte raw P-256 scalar base64url
  privateKeyJwk: JsonWebKey;
  subject: string;
}

export interface WebPushSubscriptionInput {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  enabledPrayers?: PrayerKey[];
  playDua?: boolean;
  soundEnabled?: boolean;
  city?: string;
  tzOffsetMinutes?: number;
  sessionId?: string;
  userAgent?: string;
}

export interface StoredPushSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
  enabledPrayers: PrayerKey[];
  playDua: boolean;
  soundEnabled: boolean;
  city: string;
  tzOffsetMinutes: number;
  sessionId: string;
  userAgent: string;
  lastSentKey: string;
  failCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface PrayerPushPayload {
  type: 'prayer_athan';
  prayerKey: PrayerKey;
  somaliName: string;
  arabicName: string;
  timeStr: string;
  dateStr: string;
  isFajr: boolean;
  title: string;
  body: string;
  audioUrl: string;
  duaAudioUrl: string;
  playDua: boolean;
  soundEnabled: boolean;
  ayahArabic: string;
  ayahSomali: string;
  ayahRef: string;
  duaText: string;
  isTest?: boolean;
  sentAt: number;
}

export interface WebPushSendResult {
  ok: boolean;
  statusCode: number;
  gone?: boolean;
  error?: string;
}

export type PushHttpFetcher = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: Uint8Array }
) => Promise<{ status: number; ok: boolean; text?: () => Promise<string> }>;

export type PrayerSseListener = (payload: PrayerPushPayload, targetSessionId?: string) => void;

export function base64UrlEncode(input: Buffer | Uint8Array): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function base64UrlDecode(input: string): Buffer {
  const clean = String(input || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  const pad = clean.length % 4 === 0 ? '' : '='.repeat(4 - (clean.length % 4));
  return Buffer.from(clean + pad, 'base64');
}

function pad32(buf: Buffer): Buffer {
  if (buf.length === 32) return buf;
  if (buf.length > 32) return buf.subarray(buf.length - 32);
  const out = Buffer.alloc(32);
  buf.copy(out, 32 - buf.length);
  return out;
}

/**
 * Generates a standards-compliant VAPID ECDSA P-256 keypair (RFC 8292).
 */
export function generateVapidKeyPair(subject?: string): VapidKeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const privJwk = privateKey.export({ format: 'jwk' }) as JsonWebKey;
  const pubJwk = publicKey.export({ format: 'jwk' }) as JsonWebKey;
  const xBuf = pad32(base64UrlDecode(pubJwk.x || ''));
  const yBuf = pad32(base64UrlDecode(pubJwk.y || ''));
  const dBuf = pad32(base64UrlDecode(privJwk.d || ''));
  const uncompressedPub = Buffer.concat([Buffer.from([0x04]), xBuf, yBuf]);

  return {
    publicKey: base64UrlEncode(uncompressedPub),
    privateKey: base64UrlEncode(dBuf),
    privateKeyJwk: {
      kty: 'EC',
      crv: 'P-256',
      x: base64UrlEncode(xBuf),
      y: base64UrlEncode(yBuf),
      d: base64UrlEncode(dBuf),
    },
    subject: normalizeVapidSubject(subject),
  };
}

/**
 * Reconstructs a VapidKeyPair from standard raw base64url VAPID_PUBLIC_KEY (65B) & VAPID_PRIVATE_KEY (32B).
 */
export function vapidKeyPairFromRaw(publicKeyB64: string, privateKeyB64: string, subject?: string): VapidKeyPair {
  const pubBuf = base64UrlDecode(publicKeyB64);
  const privBuf = pad32(base64UrlDecode(privateKeyB64));
  if (pubBuf.length !== 65 || pubBuf[0] !== 0x04) {
    throw new Error('Invalid VAPID public key: expected 65-byte uncompressed P-256 point');
  }
  const xBuf = pubBuf.subarray(1, 33);
  const yBuf = pubBuf.subarray(33, 65);
  return {
    publicKey: base64UrlEncode(pubBuf),
    privateKey: base64UrlEncode(privBuf),
    privateKeyJwk: {
      kty: 'EC',
      crv: 'P-256',
      x: base64UrlEncode(xBuf),
      y: base64UrlEncode(yBuf),
      d: base64UrlEncode(privBuf),
    },
    subject: normalizeVapidSubject(subject),
  };
}

function normalizeVapidSubject(raw?: string): string {
  const clean = String(raw || '').trim().replace(/\/+$/, '');
  if (clean.startsWith('mailto:')) {
    return clean;
  }
  if (clean.startsWith('https://')) {
    try {
      const u = new URL(clean);
      return `${u.protocol}//${u.host}`;
    } catch {
      return clean;
    }
  }
  return 'mailto:cardoso-ai@abaarso.so';
}

/**
 * Creates a standards-compliant RFC 8292 VAPID Authorization header (`vapid t=<jwt>, k=<pub>`).
 */
export function buildVapidAuthHeader(
  endpoint: string,
  keys: VapidKeyPair,
  expirationSeconds: number = 12 * 3600
): string {
  const parsed = new URL(endpoint);
  const audience = `${parsed.protocol}//${parsed.host}`;
  const exp = Math.floor(Date.now() / 1000) + Math.max(60, Math.min(24 * 3600, expirationSeconds));

  const headerB64 = base64UrlEncode(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' }), 'utf8'));
  const claimsB64 = base64UrlEncode(
    Buffer.from(
      JSON.stringify({
        aud: audience,
        exp,
        sub: keys.subject,
      }),
      'utf8'
    )
  );
  const signingInput = `${headerB64}.${claimsB64}`;
  const privateKeyObj = crypto.createPrivateKey({
    key: keys.privateKeyJwk as any,
    format: 'jwk',
  });
  const sig = crypto.sign('sha256', Buffer.from(signingInput, 'utf8'), {
    key: privateKeyObj,
    dsaEncoding: 'ieee-p1363',
  });
  const jwt = `${signingInput}.${base64UrlEncode(sig)}`;
  return `vapid t=${jwt}, k=${keys.publicKey}`;
}

/**
 * Encrypts a Web Push payload strictly according to RFC 8291 + RFC 8188 (`aes128gcm`).
 * Zero external dependencies — uses Node.js native OpenSSL ECDH (P-256), HKDF-SHA256, and AES-128-GCM.
 */
export function encryptWebPushPayload(
  plaintext: Buffer,
  clientPublicKeyB64: string,
  clientAuthB64: string,
  overrides?: {
    salt?: Buffer;
    serverPrivateKey?: Buffer;
    recordSize?: number;
  }
): Buffer {
  const uaPublic = base64UrlDecode(clientPublicKeyB64);
  const authSecret = base64UrlDecode(clientAuthB64);

  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error('Invalid push subscription p256dh key (expected 65-byte uncompressed EC P-256 key)');
  }
  if (authSecret.length !== 16) {
    throw new Error('Invalid push subscription auth secret (expected 16 bytes)');
  }

  const asEcdh = crypto.createECDH('prime256v1');
  if (overrides?.serverPrivateKey) {
    asEcdh.setPrivateKey(overrides.serverPrivateKey);
  } else {
    asEcdh.generateKeys();
  }
  const asPublic = asEcdh.getPublicKey();
  const ecdhSecret = asEcdh.computeSecret(uaPublic);
  const salt = overrides?.salt ? Buffer.from(overrides.salt) : crypto.randomBytes(16);

  // RFC 8291 Section 3.3: IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_pub || as_pub, L=32)
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'ascii'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));

  // RFC 8188 Section 2.2 & 2.3: CEK (16B) & NONCE (12B)
  const cekInfo = Buffer.from('Content-Encoding: aes128gcm\0', 'ascii');
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, cekInfo, 16));

  const nonceInfo = Buffer.from('Content-Encoding: nonce\0', 'ascii');
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, nonceInfo, 12));

  // Single final record delimiter = 0x02 (RFC 8188 Section 2)
  const record = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(record), cipher.final(), cipher.getAuthTag()]);

  const minRs = record.length + 17;
  const rs = Math.max(overrides?.recordSize || 4096, minRs);

  // RFC 8188 Header: salt (16) || rs (4 BE) || idlen (1 = 65) || keyid (asPublic, 65)
  const header = Buffer.alloc(16 + 4 + 1 + asPublic.length);
  salt.copy(header, 0);
  header.writeUInt32BE(rs, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);

  return Buffer.concat([header, ciphertext]);
}

function sanitizePrayerKeys(raw?: unknown): PrayerKey[] {
  if (!Array.isArray(raw)) return [...ALL_PRAYER_KEYS];
  const valid = raw.filter((k): k is PrayerKey => ALL_PRAYER_KEYS.includes(k as PrayerKey));
  return valid.length > 0 ? Array.from(new Set(valid)) : [...ALL_PRAYER_KEYS];
}

export interface PrayerPushServiceOptions {
  getDatabase: () => DatabaseSync | null;
  prayerTimesService?: PrayerTimesService;
  onDataChanged?: () => void;
  httpFetcher?: PushHttpFetcher;
  vapidSubject?: string;
}

/**
 * PrayerPushService — Autonomous Web Push (RFC 8291/8292) & Real-Time SSE Prayer Adhan Broadcaster.
 *
 * Delivers prayer alerts & full real-human Adhan triggers to users even when they are outside the
 * web page (minimized, switched to another app, or browser completely closed).
 */
export class PrayerPushService {
  private readonly getDb: () => DatabaseSync | null;
  private readonly prayerService: PrayerTimesService;
  private readonly onDataChanged?: () => void;
  private readonly httpFetcher: PushHttpFetcher;
  private readonly configuredSubject?: string;

  private initialized: boolean = false;
  private vapidKeys: VapidKeyPair | null = null;
  private schedulerTimer: NodeJS.Timeout | null = null;
  private bootCheckTimer: NodeJS.Timeout | null = null;
  private sseListeners: Set<PrayerSseListener> = new Set();
  private lastSseDispatchedKey: string = '';
  private inFlightDispatchKeys: Set<string> = new Set();
  private lastDispatchedSummary: { prayerKey: PrayerKey; somaliName: string; dateStr: string; sentAt: number; delivered: number } | null = null;

  constructor(options: PrayerPushServiceOptions) {
    this.getDb = options.getDatabase;
    this.prayerService = options.prayerTimesService || defaultPrayerService;
    this.onDataChanged = options.onDataChanged;
    this.configuredSubject = options.vapidSubject || process.env.VAPID_SUBJECT || process.env.RENDER_EXTERNAL_URL;
    this.httpFetcher =
      options.httpFetcher ||
      (async (url, init) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 12000);
        try {
          const res = await fetch(url, {
            method: init.method,
            headers: init.headers,
            body: init.body as any,
            signal: ctrl.signal,
          });
          return {
            status: res.status,
            ok: res.ok,
            text: () => res.text(),
          };
        } finally {
          clearTimeout(timer);
        }
      });
  }

  public initialize(): void {
    const db = this.getDb();
    if (!db) return;

    db.exec(`
      CREATE TABLE IF NOT EXISTS prayer_push_config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS prayer_push_subscriptions (
        endpoint TEXT PRIMARY KEY,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        enabled_prayers TEXT NOT NULL DEFAULT '["fajr","dhuhr","asr","maghrib","isha"]',
        play_dua INTEGER NOT NULL DEFAULT 1,
        sound_enabled INTEGER NOT NULL DEFAULT 1,
        city TEXT NOT NULL DEFAULT 'Somaliland (EAT)',
        tz_offset_minutes INTEGER NOT NULL DEFAULT 180,
        session_id TEXT NOT NULL DEFAULT '',
        user_agent TEXT NOT NULL DEFAULT '',
        last_sent_key TEXT NOT NULL DEFAULT '',
        fail_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_prayer_push_updated ON prayer_push_subscriptions(updated_at DESC);
    `);

    this.initialized = true;
    this.ensureVapidKeys();
  }

  private ensureReady(): DatabaseSync | null {
    const db = this.getDb();
    if (!db) return null;
    if (!this.initialized) {
      this.initialize();
    }
    return db;
  }

  public ensureVapidKeys(): VapidKeyPair {
    if (this.vapidKeys) return this.vapidKeys;

    const envPub = (process.env.VAPID_PUBLIC_KEY || '').trim();
    const envPriv = (process.env.VAPID_PRIVATE_KEY || '').trim();
    if (envPub && envPriv) {
      try {
        this.vapidKeys = vapidKeyPairFromRaw(envPub, envPriv, this.configuredSubject);
        return this.vapidKeys;
      } catch (err: any) {
        console.warn(`[PrayerPush] Invalid VAPID env keys (${err?.message}); falling back to SQLite keys.`);
      }
    }

    const db = this.ensureReady();
    if (db) {
      const row = db.prepare(`SELECT value FROM prayer_push_config WHERE key = 'vapid_keys'`).get() as
        | { value: string }
        | undefined;
      if (row?.value) {
        try {
          const parsed = JSON.parse(row.value) as VapidKeyPair;
          if (parsed?.publicKey && parsed?.privateKey && parsed?.privateKeyJwk?.d) {
            this.vapidKeys = {
              ...parsed,
              subject: normalizeVapidSubject(this.configuredSubject || parsed.subject),
            };
            return this.vapidKeys;
          }
        } catch {
          // Regenerate cleanly below
        }
      }

      const fresh = generateVapidKeyPair(this.configuredSubject);
      db.prepare(
        `INSERT INTO prayer_push_config (key, value, updated_at) VALUES ('vapid_keys', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      ).run(JSON.stringify(fresh), Date.now());
      this.vapidKeys = fresh;
      this.onDataChanged?.();
      return fresh;
    }

    this.vapidKeys = generateVapidKeyPair(this.configuredSubject);
    return this.vapidKeys;
  }

  public getPublicVapidKey(): string {
    return this.ensureVapidKeys().publicKey;
  }

  public upsertSubscription(input: WebPushSubscriptionInput): StoredPushSubscription {
    const endpoint = String(input?.endpoint || '').trim();
    const p256dh = String(input?.keys?.p256dh || '').trim();
    const auth = String(input?.keys?.auth || '').trim();

    if (!endpoint || !/^https?:\/\//i.test(endpoint)) {
      throw new Error('Push endpoint sax ah lama helin');
    }
    const pubBuf = base64UrlDecode(p256dh);
    const authBuf = base64UrlDecode(auth);
    if (pubBuf.length !== 65 || pubBuf[0] !== 0x04) {
      throw new Error('Push p256dh key-gu ma saxna');
    }
    if (authBuf.length !== 16) {
      throw new Error('Push auth key-gu ma saxna');
    }

    const enabledPrayers = sanitizePrayerKeys(input.enabledPrayers);
    const playDua = input.playDua !== false;
    const soundEnabled = input.soundEnabled !== false;
    const city = String(input.city || 'Somaliland (EAT)').trim().slice(0, 80) || 'Somaliland (EAT)';
    const tzOffsetMinutes =
      typeof input.tzOffsetMinutes === 'number' && Number.isFinite(input.tzOffsetMinutes)
        ? Math.max(-720, Math.min(840, Math.round(input.tzOffsetMinutes)))
        : 180;
    const sessionId = String(input.sessionId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    const userAgent = String(input.userAgent || '').trim().slice(0, 220);
    const now = Date.now();

    const db = this.ensureReady();
    if (db) {
      const existing = db
        .prepare(`SELECT created_at, last_sent_key FROM prayer_push_subscriptions WHERE endpoint = ?`)
        .get(endpoint) as { created_at: number; last_sent_key: string } | undefined;

      db.prepare(
        `INSERT INTO prayer_push_subscriptions (
          endpoint, p256dh, auth, enabled_prayers, play_dua, sound_enabled,
          city, tz_offset_minutes, session_id, user_agent, last_sent_key, fail_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET
          p256dh = excluded.p256dh,
          auth = excluded.auth,
          enabled_prayers = excluded.enabled_prayers,
          play_dua = excluded.play_dua,
          sound_enabled = excluded.sound_enabled,
          city = excluded.city,
          tz_offset_minutes = excluded.tz_offset_minutes,
          session_id = excluded.session_id,
          user_agent = excluded.user_agent,
          fail_count = 0,
          updated_at = excluded.updated_at`
      ).run(
        endpoint,
        p256dh,
        auth,
        JSON.stringify(enabledPrayers),
        playDua ? 1 : 0,
        soundEnabled ? 1 : 0,
        city,
        tzOffsetMinutes,
        sessionId,
        userAgent,
        existing?.last_sent_key || '',
        existing?.created_at || now,
        now
      );
      this.onDataChanged?.();
    }

    return {
      endpoint,
      p256dh,
      auth,
      enabledPrayers,
      playDua,
      soundEnabled,
      city,
      tzOffsetMinutes,
      sessionId,
      userAgent,
      lastSentKey: '',
      failCount: 0,
      createdAt: now,
      updatedAt: now,
    };
  }

  public removeSubscription(endpoint: string): boolean {
    const clean = String(endpoint || '').trim();
    if (!clean) return false;
    const db = this.ensureReady();
    if (!db) return false;
    const res = db.prepare(`DELETE FROM prayer_push_subscriptions WHERE endpoint = ?`).run(clean);
    if (Number(res.changes || 0) > 0) {
      this.onDataChanged?.();
      return true;
    }
    return false;
  }

  public getSubscription(endpoint: string): StoredPushSubscription | null {
    const clean = String(endpoint || '').trim();
    if (!clean) return null;
    const db = this.ensureReady();
    if (!db) return null;
    const row = db.prepare(`SELECT * FROM prayer_push_subscriptions WHERE endpoint = ?`).get(clean) as any;
    return row ? this.mapRow(row) : null;
  }

  public listSubscriptions(): StoredPushSubscription[] {
    const db = this.ensureReady();
    if (!db) return [];
    const rows = db.prepare(`SELECT * FROM prayer_push_subscriptions ORDER BY updated_at DESC`).all() as any[];
    return rows.map((r) => this.mapRow(r));
  }

  public getSubscriberCount(): number {
    const db = this.ensureReady();
    if (!db) return 0;
    const row = db.prepare(`SELECT COUNT(*) AS cnt FROM prayer_push_subscriptions`).get() as { cnt: number } | undefined;
    return Number(row?.cnt || 0);
  }

  private mapRow(row: any): StoredPushSubscription {
    let parsedPrayers: PrayerKey[] = [...ALL_PRAYER_KEYS];
    try {
      parsedPrayers = sanitizePrayerKeys(JSON.parse(row.enabled_prayers));
    } catch {
      parsedPrayers = [...ALL_PRAYER_KEYS];
    }
    return {
      endpoint: String(row.endpoint || ''),
      p256dh: String(row.p256dh || ''),
      auth: String(row.auth || ''),
      enabledPrayers: parsedPrayers,
      playDua: Number(row.play_dua) !== 0,
      soundEnabled: Number(row.sound_enabled) !== 0,
      city: String(row.city || 'Somaliland (EAT)'),
      tzOffsetMinutes: Number(row.tz_offset_minutes ?? 180),
      sessionId: String(row.session_id || ''),
      userAgent: String(row.user_agent || ''),
      lastSentKey: String(row.last_sent_key || ''),
      failCount: Number(row.fail_count || 0),
      createdAt: Number(row.created_at || 0),
      updatedAt: Number(row.updated_at || 0),
    };
  }

  public addSseListener(listener: PrayerSseListener): () => void {
    this.sseListeners.add(listener);
    return () => {
      this.sseListeners.delete(listener);
    };
  }

  public emitSseEvent(payload: PrayerPushPayload, targetSessionId?: string): void {
    for (const listener of this.sseListeners) {
      try {
        listener(payload, targetSessionId);
      } catch {
        // Ignore broken individual SSE stream
      }
    }
  }

  public buildPrayerPayload(
    prayer: PrayerDefinition,
    dateStr: string,
    opts?: { playDua?: boolean; soundEnabled?: boolean; isTest?: boolean }
  ): PrayerPushPayload {
    const timeStr = this.prayerService.formatTime(prayer.hour, prayer.minute);
    const isFajr = Boolean(prayer.isFajr || prayer.key === 'fajr');
    const prefix = opts?.isTest ? '🔔 [TIJAABO] ' : '🕌 ';
    const title = `${prefix}Waqtiga Salaadda ${prayer.somaliName} (${prayer.arabicName})`;
    const body =
      `Allahu Akbar! Waxaa la gaadhay Salaadda ${prayer.somaliName} (${timeStr} EAT). ` +
      `Guji halkan si aad u maqasho Eedanka codka ah & Ducada.`;

    return {
      type: 'prayer_athan',
      prayerKey: prayer.key,
      somaliName: prayer.somaliName,
      arabicName: prayer.arabicName,
      timeStr,
      dateStr,
      isFajr,
      title,
      body,
      audioUrl: isFajr ? '/api/app/prayer-audio/fajr.mp3' : '/api/app/prayer-audio/standard.mp3',
      duaAudioUrl: '/api/app/prayer-audio/dua.mp3',
      playDua: opts?.playDua !== false,
      soundEnabled: opts?.soundEnabled !== false,
      ayahArabic: prayer.quranAyahArabic,
      ayahSomali: prayer.quranAyahSomali,
      ayahRef: prayer.quranSurahRef,
      duaText: this.prayerService.getDuaAfterAthanText(),
      isTest: Boolean(opts?.isTest),
      sentAt: Date.now(),
    };
  }

  /**
   * Sends a single RFC 8291/8292 encrypted Web Push notification to one subscription.
   */
  public async sendPushToSubscription(
    sub: StoredPushSubscription,
    payload: PrayerPushPayload,
    ttlSeconds: number = 900
  ): Promise<WebPushSendResult> {
    try {
      const keys = this.ensureVapidKeys();
      const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
      const encryptedBody = encryptWebPushPayload(plaintext, sub.p256dh, sub.auth);
      const authHeader = buildVapidAuthHeader(sub.endpoint, keys);
      const topic = `cardoso-${payload.prayerKey}`.slice(0, 32);

      const response = await this.httpFetcher(sub.endpoint, {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': 'aes128gcm',
          'Content-Length': String(encryptedBody.length),
          TTL: String(Math.max(60, ttlSeconds)),
          Urgency: 'high',
          Topic: topic,
        },
        body: encryptedBody,
      });

      if (response.status === 404 || response.status === 410) {
        this.removeSubscription(sub.endpoint);
        return { ok: false, statusCode: response.status, gone: true, error: 'Subscription expired' };
      }

      if (!response.ok && response.status >= 400) {
        const errBody = response.text ? await response.text().catch(() => '') : '';
        const errDetail = errBody ? `HTTP ${response.status}: ${errBody.slice(0, 180)}` : `HTTP ${response.status}`;
        console.warn(`⚠️ [PrayerPush] Push delivery failed (${errDetail}) for endpoint ${sub.endpoint.slice(0, 60)}...`);
        this.incrementFailCount(sub.endpoint);
        return {
          ok: false,
          statusCode: response.status,
          error: errDetail,
        };
      }

      this.resetFailCount(sub.endpoint);
      return { ok: true, statusCode: response.status };
    } catch (err: any) {
      console.warn(`⚠️ [PrayerPush] Push request failed (${err?.message || err}) for endpoint ${sub.endpoint.slice(0, 60)}...`);
      this.incrementFailCount(sub.endpoint);
      return { ok: false, statusCode: 0, error: err?.message || 'Push request failed' };
    }
  }

  private incrementFailCount(endpoint: string): void {
    const db = this.ensureReady();
    if (!db) return;
    try {
      db.prepare(`UPDATE prayer_push_subscriptions SET fail_count = fail_count + 1, updated_at = ? WHERE endpoint = ?`).run(
        Date.now(),
        endpoint
      );
      // Clean up persistently dead endpoints after 8 consecutive hard failures
      db.prepare(`DELETE FROM prayer_push_subscriptions WHERE endpoint = ? AND fail_count >= 8`).run(endpoint);
    } catch {
      // ignore
    }
  }

  private resetFailCount(endpoint: string): void {
    const db = this.ensureReady();
    if (!db) return;
    try {
      db.prepare(`UPDATE prayer_push_subscriptions SET fail_count = 0, updated_at = ? WHERE endpoint = ?`).run(
        Date.now(),
        endpoint
      );
    } catch {
      // ignore
    }
  }

  private markSubscriptionSent(endpoint: string, sentKey: string): void {
    const db = this.ensureReady();
    if (!db) return;
    try {
      db.prepare(`UPDATE prayer_push_subscriptions SET last_sent_key = ?, updated_at = ? WHERE endpoint = ?`).run(
        sentKey,
        Date.now(),
        endpoint
      );
    } catch {
      // ignore
    }
  }

  /**
   * Checks if any of the 5 daily prayers is currently due (EAT UTC+3) and broadcasts:
   *  1. Real-time SSE event to all open/background web tabs (plays full Adhan audio immediately).
   *  2. RFC 8291/8292 Web Push notification to all subscribed devices (even with browser closed).
   */
  public async checkAndDispatchDuePrayers(customDate?: Date): Promise<{
    duePrayer: PrayerDefinition | null;
    pushAttempted: number;
    pushDelivered: number;
    sseBroadcasted: boolean;
  }> {
    const eat = this.prayerService.getEATDate(customDate);
    const currentTotalMinutes = eat.getHours() * 60 + eat.getMinutes();
    const schedule = this.prayerService.getTodaySchedule(customDate);

    // 3-minute grace window (exact minute + up to 2 minutes after) so brief Render cold-starts/restarts
    // never miss a prayer; strictly deduplicated per prayer per day via lastSentKey & lastSseDispatchedKey.
    const duePrayer =
      schedule.prayers.find((p) => {
        const pMin = p.hour * 60 + p.minute;
        return currentTotalMinutes >= pMin && currentTotalMinutes <= pMin + 2;
      }) || null;

    if (!duePrayer) {
      return { duePrayer: null, pushAttempted: 0, pushDelivered: 0, sseBroadcasted: false };
    }

    const dedupeKey = `${schedule.dateStr}:${duePrayer.key}`;
    let sseBroadcasted = false;

    if (this.lastSseDispatchedKey !== dedupeKey) {
      this.lastSseDispatchedKey = dedupeKey;
      const ssePayload = this.buildPrayerPayload(duePrayer, schedule.dateStr, {
        playDua: true,
        soundEnabled: true,
        isTest: false,
      });
      this.emitSseEvent(ssePayload);
      sseBroadcasted = true;
    }

    const subs = this.listSubscriptions();
    let pushAttempted = 0;
    let pushDelivered = 0;

    for (const sub of subs) {
      if (sub.lastSentKey === dedupeKey) continue;
      if (!sub.enabledPrayers.includes(duePrayer.key)) continue;

      const flightKey = `${sub.endpoint}::${dedupeKey}`;
      if (this.inFlightDispatchKeys.has(flightKey)) continue;
      this.inFlightDispatchKeys.add(flightKey);
      pushAttempted++;

      try {
        const payload = this.buildPrayerPayload(duePrayer, schedule.dateStr, {
          playDua: sub.playDua,
          soundEnabled: sub.soundEnabled,
          isTest: false,
        });
        const res = await this.sendPushToSubscription(sub, payload, 900);
        if (res.ok) {
          this.markSubscriptionSent(sub.endpoint, dedupeKey);
          pushDelivered++;
        }
      } finally {
        this.inFlightDispatchKeys.delete(flightKey);
      }
    }

    if (pushAttempted > 0 || sseBroadcasted) {
      this.lastDispatchedSummary = {
        prayerKey: duePrayer.key,
        somaliName: duePrayer.somaliName,
        dateStr: schedule.dateStr,
        sentAt: Date.now(),
        delivered: pushDelivered,
      };
      if (pushAttempted > 0) {
        console.log(
          `🕌 [PrayerPush] Dispatched ${duePrayer.somaliName} (${this.prayerService.formatTime(duePrayer.hour, duePrayer.minute)} EAT) -> ${pushDelivered}/${pushAttempted} Web Push devices`
        );
      }
    }

    return { duePrayer, pushAttempted, pushDelivered, sseBroadcasted };
  }

  /**
   * Sends a targeted test prayer Web Push + SSE event to a single user (never spams other subscribers).
   */
  public async sendTestPrayerNotification(options?: {
    endpoint?: string;
    sessionId?: string;
    prayerKey?: PrayerKey;
    playDua?: boolean;
  }): Promise<{
    payload: PrayerPushPayload;
    pushSent: boolean;
    pushResult?: WebPushSendResult;
    sseEmitted: boolean;
  }> {
    const schedule = this.prayerService.getTodaySchedule();
    const targetKey: PrayerKey =
      options?.prayerKey && ALL_PRAYER_KEYS.includes(options.prayerKey) ? options.prayerKey : 'dhuhr';
    const prayer = schedule.prayers.find((p) => p.key === targetKey) || schedule.prayers[1];
    const payload = this.buildPrayerPayload(prayer, schedule.dateStr, {
      playDua: options?.playDua !== false,
      soundEnabled: true,
      isTest: true,
    });

    let pushSent = false;
    let pushResult: WebPushSendResult | undefined;

    if (options?.endpoint) {
      const sub = this.getSubscription(options.endpoint);
      if (sub) {
        pushResult = await this.sendPushToSubscription(sub, payload, 120);
        pushSent = pushResult.ok;
      }
    }

    let sseEmitted = false;
    if (options?.sessionId) {
      this.emitSseEvent(payload, options.sessionId);
      sseEmitted = true;
    }

    return { payload, pushSent, pushResult, sseEmitted };
  }

  public startScheduler(intervalMs: number = 20_000): void {
    if (this.schedulerTimer) return;
    if (!this.bootCheckTimer) {
      this.bootCheckTimer = setTimeout(() => {
        this.bootCheckTimer = null;
        this.checkAndDispatchDuePrayers().catch((err: any) => {
          console.warn(`[PrayerPush] Startup tick warning: ${err?.message || err}`);
        });
      }, 2500);
      if (typeof this.bootCheckTimer.unref === 'function') {
        this.bootCheckTimer.unref();
      }
    }
    this.schedulerTimer = setInterval(() => {
      this.checkAndDispatchDuePrayers().catch((err: any) => {
        console.warn(`[PrayerPush] Scheduler tick warning: ${err?.message || err}`);
      });
    }, intervalMs);
    // Do not block graceful exit in unit tests where server.listen() is not called
    if (typeof this.schedulerTimer.unref === 'function') {
      this.schedulerTimer.unref();
    }
  }

  public stopScheduler(): void {
    if (this.bootCheckTimer) {
      clearTimeout(this.bootCheckTimer);
      this.bootCheckTimer = null;
    }
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  public getStats() {
    const eat = this.prayerService.getEATDate();
    const schedule = this.prayerService.getTodaySchedule(eat);
    const nowMinutes = eat.getHours() * 60 + eat.getMinutes();
    const nextPrayer =
      schedule.prayers.find((p) => p.hour * 60 + p.minute > nowMinutes) || schedule.prayers[0];

    return {
      vapidPublicKey: this.getPublicVapidKey(),
      subscriberCount: this.getSubscriberCount(),
      sseClientsCount: this.sseListeners.size,
      schedulerRunning: Boolean(this.schedulerTimer),
      nextPrayer: nextPrayer
        ? {
            key: nextPrayer.key,
            somaliName: nextPrayer.somaliName,
            arabicName: nextPrayer.arabicName,
            timeStr: this.prayerService.formatTime(nextPrayer.hour, nextPrayer.minute),
          }
        : null,
      lastDispatched: this.lastDispatchedSummary,
    };
  }
}
