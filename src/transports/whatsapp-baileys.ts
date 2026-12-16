import makeWASocket, {
  Browsers,
  CacheStore,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  proto,
  WASocket,
  downloadContentFromMessage,
  downloadMediaMessage,
  generateMessageIDV2,
  generateWAMessageContent,
  getBinaryNodeChild,
  getBinaryNodeChildren,
  jidNormalizedUser,
} from '@whiskeysockets/baileys';
import qrcode from 'qrcode-terminal';
import pino from 'pino';
import path from 'path';
import fs from 'fs';
import zlib from 'zlib';
import { IMessagingTransport, IncomingMessage, OutgoingMessageOptions, OutgoingMedia } from './transport.interface.js';
import { MediaProcessorService } from '../services/media-processor.service.js';
import { PhotoEditorService } from '../services/photo-editor.service.js';
import { SignalRetryHandler, resolveGroupMeLid } from '../services/signal-retry-handler.js';
import {
  useAtomicMultiFileAuthState,
  makeCleanCacheableKeyStore,
  installSerializedSignalTransactions,
} from '../services/serialized-signal-key-store.js';
import {
  VoiceReplyService,
  generateSpeechWaveform,
  getOggOpusDurationSeconds,
} from '../services/voice-reply.service.js';
import { OutboundQueue } from './outbound-queue.js';
import { broadcastService, BroadcastService, normalizePhoneNumber, normalizePairingPhone } from '../services/broadcast.service.js';
import { whatsappManagerService, WhatsAppManagerService } from '../services/whatsapp-manager.service.js';
import { statusReactorService, StatusReactorService } from '../services/status-reactor.service.js';
import { StatusEngineService, StatusEngineTelemetry } from '../services/status-engine.service.js';
import {
  botPeerRegistry,
  checkBotPeerIncoming,
  hasCardosoPeerMark,
  stripCardosoPeerMark,
  tagOutboundBotText,
} from '../pipeline/bot-peer-guard.js';
import { detectDirectGroupMention } from '../pipeline/group-mention.js';
import { errorLogService } from '../services/error-log.service.js';

export interface DmTraceEntry {
  timestamp: number;
  stage: string;
  chatId: string;
  detail: string;
  messageId?: string;
}

/**
 * Lightweight bounded TTL cache implementing Baileys' `CacheStore` interface
 * so `msgRetryCounterCache` survives socket reconnects cleanly without unbounded growth.
 */
class BoundedTtlCache implements CacheStore {
  private readonly store: Map<string, { value: unknown; expiresAt: number }> = new Map();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(ttlMs: number = 3_600_000, maxEntries: number = 2000) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
  }

  public get<T>(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  public set<T>(key: string, value: T): void {
    this.store.delete(key);
    this.store.set(key, { value, expiresAt: Date.now() + this.ttlMs });
    while (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest === undefined) break;
      this.store.delete(oldest);
    }
  }

  public del(key: string): void {
    this.store.delete(key);
  }

  public flushAll(): void {
    this.store.clear();
  }
}

export interface BaileysTransportOptions {
  authDir?: string;
  tenantId?: string;
  allowedPhone?: string;
  autoSyncContactsOnEmpty?: boolean;
  allowEnvSessionRestore?: boolean;
  broadcastService?: BroadcastService;
  whatsappManager?: WhatsAppManagerService;
  statusReactor?: StatusReactorService;
  onConnectionChange?: (state: { connected: boolean; phone?: string | null; error?: string }) => void;
  onCredsSaved?: () => void;
  onGroupParticipantsAdd?: (groupJid: string, participants: any[]) => Promise<void>;
}

export class WhatsAppBaileysTransport implements IMessagingTransport {
  public readonly name = 'whatsapp_baileys';
  public currentQR: string | null = null;
  public currentPairingCode: string | null = null;
  public pairingPhone: string | null = null;
  public pairingCodeExpiresAt: number | null = null;
  public pairingError: string | null = null;
  public lastSecurityBlockReason: string | null = null;
  public lastDisconnectCode: number | null = null;
  public lastDisconnectReason: string | null = null;
  public lastWaVersionUsed: [number, number, number] | null = null;
  private pairingInFlight: Promise<{ success: boolean; code?: string; formattedCode?: string; phone?: string; expiresAt?: number; error?: string }> | null = null;
  private isPairingFlowActive: boolean = false;
  private pairingAttemptDisconnect: { statusCode?: number; reason?: string } | null = null;
  private consecutiveReconnectFailures: number = 0;
  private consecutive440Count: number = 0;
  private lastCredsSavePromise: Promise<void> = Promise.resolve();
  private socket: WASocket | null = null;
  private connected: boolean = false;
  private authDir: string;
  private tenantId: string = 'owner';
  private allowedPhone?: string;
  private autoSyncContactsOnEmpty: boolean = true;
  private allowEnvSessionRestore: boolean = true;
  private broadcast: BroadcastService;
  private whatsappManager: WhatsAppManagerService;
  private statusReactor: StatusReactorService;
  private onConnectionChange?: (state: { connected: boolean; phone?: string | null; error?: string }) => void;
  private onCredsSaved?: () => void;
  private onGroupParticipantsAdd?: (groupJid: string, participants: any[]) => Promise<void>;
  private manualStopped: boolean = false;
  private suppressCloseReconnect: boolean = false;
  private contactsResyncAttempted: boolean = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private messageHandler: ((message: IncomingMessage) => Promise<void>) | null = null;
  private typingHandler: ((chatId: string, senderId: string) => void) | null = null;
  private lastActivityTimestamp: number | null = null;
  private rawMessages: Map<string, any> = new Map();
  private botSentMessageIds: Set<string> = new Set();
  /** Bounded cache of bot-sent image buffers keyed by sent msgId so replying to an edited photo ALWAYS recovers exact full-res bytes! */
  private sentImageBuffers: Map<string, { dataBase64: string; mimeType: string; isEditedPhoto: boolean }> = new Map();
  /** Short-lived (8s) per-chat echo cache for fromMe messages ONLY — never drops other people's messages! */
  private recentSentTexts: Map<string, number> = new Map();
  private outboundQueue: OutboundQueue = new OutboundQueue(200, 400, 35_000);
  private sessionExpired: boolean = false;
  /** Message IDs whose real content has already been dispatched (dedupes PDO resend vs. re-emit). */
  private processedMessageIds: Set<string> = new Set();
  /** Timestamp in seconds when this bot instance started up; used to discard old backlogged commands. */
  private botStartTime: number = Math.floor(Date.now() / 1000);
  /** View-Once stubs waiting for the retry / phone resend to deliver real content. */
  private pendingViewOnce: Map<string, NodeJS.Timeout> = new Map();
  private viewOnceFallbackSent: Set<string> = new Set();
  /** Cached outgoing status@broadcast payloads so owner retry receipts can be fulfilled cleanly. */
  private sentStatusMessages: Map<string, { message: any; statusJidList: string[] }> = new Map();
  /** Maps status@broadcast message IDs to the participant JID that requested a retry. */
  private statusRetryParticipants: Map<string, string> = new Map();
  /** Dedicated clean Status Engine (single source of truth for auto-view, LID/PN resolution, & interaction). */
  private statusEngine: StatusEngineService;
  /** Keep-alive timer to maintain status@broadcast presence subscription. */
  private statusPresenceInterval: NodeJS.Timeout | null = null;
  /** Tracks consecutive Bad MAC / decrypt errors per Signal address for rate-limited self-healing. */
  private badMacCounts: Map<string, number> = new Map();
  private lastSessionHealAt: Map<string, number> = new Map();
  /** Bidirectional LID <-> PN JID cache so @lid DMs resolve cleanly to deliverable @s.whatsapp.net targets. */
  private lidToPnMap: Map<string, string> = new Map();
  private pnToLidMap: Map<string, string> = new Map();
  /** Short-TTL (30m) cache of PN JIDs that returned 400 bad-request on assertSessions and succeeded via @lid, avoiding repeat 400 IQ spam. */
  private pnBadRequestUntil: Map<string, number> = new Map();
  /** Automatic WhatsApp error=463 (NackCallerReachoutTimelocked) anti-ban pause for proactive outbound status comments & call-reject DMs. */
  private recentAck463Timestamps: number[] = [];
  private reachout463CooldownUntil: number = 0;
  private last463WarnLogAt: number = 0;
  /** Tracks active status@broadcast relay calls; ONLY status fanouts may silently skip un-sessioned contacts. */
  private activeStatusRelayDepth: number = 0;
  /** Bounded recent DM pipeline trace (last 20 entries) for instant `!info` & Studio diagnostics. */
  private dmTraces: DmTraceEntry[] = [];
  /** Short-lived cache of raw non-status CB:message stanzas so CIPHERTEXT failures can trigger fast prekey retry. */
  private rawDmStanzas: Map<string, { node: any; receivedAt: number }> = new Map();
  private dmFastRetriedIds: Set<string> = new Set();
  /** Watchdog timer that auto-flushes Baileys 6.7.x's event buffer if it ever stays stuck in buffering mode. */
  private bufferWatchdogInterval: NodeJS.Timeout | null = null;
  private consecutiveBufferTicks: number = 0;
  /** Persistent retry-counter cache shared across socket reconnects so Signal retries never loop or drop. */
  private msgRetryCounterCache: BoundedTtlCache = new BoundedTtlCache(3_600_000, 2000);
  /** Explicitly controlled USync device cache so identity/device notifications and retries can immediately evict stale device lists. */
  private userDevicesCache: BoundedTtlCache = new BoundedTtlCache(5 * 60_000, 2000);
  /** Short-TTL (3m) group metadata cache so group encryption & SKDM retries never stall or drop participants. */
  private groupMetadataCache: Map<string, { metadata: any; fetchedAt: number }> = new Map();
  /** Universal disk-persisted outbound message cache so Signal retry receipts NEVER get `undefined` ("Waiting for this message"). */
  private outboundRetryMessages: Map<string, { message: proto.IMessage; remoteJid?: string; storedAt: number }> = new Map();
  /** In-flight outbound message resolvers to eliminate race conditions if a retry receipt arrives before sendMessage resolves. */
  private inFlightOutboundMessages: Map<string, { promise: Promise<proto.IMessage | undefined>; resolve: (msg: proto.IMessage | undefined) => void }> = new Map();
  /** Tracks per-(msgId:participant) retry counts so retry #2+ proactively purges corrupted Signal sessions before assertSessions. */
  private outboundRetryAttempts: Map<string, { count: number; lastAt: number }> = new Map();
  private outboundRetryPersistTimer: NodeJS.Timeout | null = null;
  private lastSessionCloudSyncAt: number = 0;
  private preKeyHealthInterval: NodeJS.Timeout | null = null;
  private signalRetryHandler: SignalRetryHandler;

  constructor(authDirOrOptions: string | BaileysTransportOptions = './baileys_auth_info') {
    if (typeof authDirOrOptions === 'string') {
      this.authDir = authDirOrOptions;
      this.broadcast = broadcastService;
      this.whatsappManager = whatsappManagerService;
      this.statusReactor = statusReactorService;
    } else {
      const opts = authDirOrOptions || {};
      this.authDir = opts.authDir || './baileys_auth_info';
      this.tenantId = opts.tenantId || 'owner';
      this.allowedPhone = opts.allowedPhone;
      this.autoSyncContactsOnEmpty = opts.autoSyncContactsOnEmpty ?? true;
      this.allowEnvSessionRestore = opts.allowEnvSessionRestore ?? false;
      this.broadcast = opts.broadcastService || broadcastService;
      this.whatsappManager = opts.whatsappManager || whatsappManagerService;
      this.statusReactor = opts.statusReactor || statusReactorService;
      this.onConnectionChange = opts.onConnectionChange;
      this.onCredsSaved = opts.onCredsSaved;
      this.onGroupParticipantsAdd = opts.onGroupParticipantsAdd;
    }
    this.statusReactor.setWhatsAppManager(this.whatsappManager);
    this.statusEngine = new StatusEngineService({
      tenantId: this.tenantId,
      whatsappManager: this.whatsappManager,
      statusReactor: this.statusReactor,
      broadcast: this.broadcast,
      shouldPauseReactions: () => this.isReachout463Paused(),
    });
    this.signalRetryHandler = new SignalRetryHandler({
      tenantId: this.tenantId,
      authDir: this.authDir,
      getCachedMessage: (key) => this.lookupCachedOutboundMessage(key),
      getCachedEntry: (key) => this.lookupCachedOutboundEntry(key),
      getCachedGroupMetadata: (jid) => this.getCachedGroupMetadata(jid),
      getAlternateJid: (jid) => this.getFallbackAlternateChatId(jid),
      onDeviceCacheInvalidate: (jid) => this.invalidateDeviceCacheForJid(jid),
      checkAndIncrementRetryCounter: (msgId, participant, maxRetries = 5) => {
        const cacheKey = `${msgId}:${participant}`;
        const prev = this.msgRetryCounterCache.get<number>(cacheKey) || 0;
        const next = prev + 1;
        this.msgRetryCounterCache.set(cacheKey, next);
        return { allowed: prev < maxRetries, count: next };
      },
      onTrace: (stage, chatId, detail, msgId) => this.recordDmTrace(stage, chatId, detail, msgId),
    });
    this.loadOutboundRetryCacheFromDisk();
  }

  public getStatusTelemetry(): StatusEngineTelemetry {
    return this.statusEngine.getTelemetry();
  }

  /** Returns true while proactive outbound automation is paused due to WhatsApp server-side error=463 (reach-out time-lock). */
  public isReachout463Paused(now: number = Date.now()): boolean {
    if (this.reachout463CooldownUntil <= 0) return false;
    if (now >= this.reachout463CooldownUntil) {
      this.reachout463CooldownUntil = 0;
      return false;
    }
    return true;
  }

  public recordReachout463(now: number = Date.now(), targetJid?: string): void {
    this.recentAck463Timestamps = this.recentAck463Timestamps.filter((ts) => now - ts <= 5 * 60_000);
    this.recentAck463Timestamps.push(now);
    if (this.recentAck463Timestamps.length >= 2) {
      this.reachout463CooldownUntil = Math.max(this.reachout463CooldownUntil, now + 60 * 60_000);
      if (now - this.last463WarnLogAt > 10 * 60_000) {
        this.last463WarnLogAt = now;
        console.warn(
          `🛑 [Anti-Ban 463:${this.tenantId}] WhatsApp server returned repeated error=463 (reach-out time-lock${targetJid ? `, last=${targetJid}` : ''}). ` +
            `Proactive status auto-react/comment & call-reject auto-DMs paused for 60m to protect this account!`
        );
      }
    }
  }

  public clearReachout463OnCleanDmAck(): void {
    if (this.reachout463CooldownUntil > 0 || this.recentAck463Timestamps.length > 0) {
      this.reachout463CooldownUntil = 0;
      this.recentAck463Timestamps = [];
      console.log(`✅ [Anti-Ban 463:${this.tenantId}] Clean 1:1 WhatsApp ACK received — lifted proactive cooldown.`);
    }
  }

  private markPnPrefersLid(pnJid: string, err: any, now: number = Date.now()): void {
    if (!pnJid.endsWith('@s.whatsapp.net')) return;
    const msg = String(err?.message || err || '').toLowerCase();
    const isBadReq = Number(err?.data) === 400 || msg.includes('bad-request');
    if (!isBadReq) return;
    this.pnBadRequestUntil.set(pnJid, now + 30 * 60_000);
    this.trimBoundedMap(this.pnBadRequestUntil, 500);
  }

  private shouldPreferLidForPn(pnJid: string, now: number = Date.now()): boolean {
    if (!pnJid.endsWith('@s.whatsapp.net')) return false;
    const until = this.pnBadRequestUntil.get(pnJid);
    if (!until) return false;
    if (now >= until) {
      this.pnBadRequestUntil.delete(pnJid);
      return false;
    }
    return true;
  }

  public recordDmTrace(stage: string, chatId: string, detail: string, messageId?: string): void {
    this.dmTraces.unshift({
      timestamp: Date.now(),
      stage,
      chatId: String(chatId || '?'),
      detail: String(detail || '').slice(0, 140),
      ...(messageId ? { messageId } : {}),
    });
    if (this.dmTraces.length > 20) {
      this.dmTraces.length = 20;
    }
  }

  public getDmTraces(): DmTraceEntry[] {
    return [...this.dmTraces];
  }

  /**
   * Immediately flushes Baileys 6.7.x's event buffer if currently stuck in buffering mode.
   */
  public flushStuckEventBuffer(reason: string = 'manual'): boolean {
    try {
      const ev: any = (this.socket as any)?.ev;
      if (ev && typeof ev.isBuffering === 'function' && ev.isBuffering() && typeof ev.flush === 'function') {
        ev.flush();
        this.consecutiveBufferTicks = 0;
        console.log(`🔄 [BufferGuard:${this.tenantId}] Flushed stuck Baileys event buffer (${reason}).`);
        return true;
      }
    } catch {}
    return false;
  }

  /**
   * Records a verified bidirectional LID <-> PN mapping so 1-on-1 DMs arriving on WhatsApp's
   * newer `@lid` addressing can always reply cleanly over Baileys 6.7.9's reliable `@s.whatsapp.net`
   * Signal path (and still fall back to `@lid` if needed).
   */
  public recordLidPnMapping(lidRaw?: string | null, pnRaw?: string | null, syncToBaileys: boolean = true): void {
    const cleanLid = String(lidRaw || '').trim();
    const cleanPn = String(pnRaw || '').trim();
    if (!cleanLid || !cleanPn) return;
    if (!cleanLid.endsWith('@lid')) return;
    if (cleanPn.endsWith('@lid') || cleanPn.endsWith('@g.us')) return;
    const lidUser = cleanLid.split('@')[0]?.split(':')[0]?.replace(/\D/g, '');
    const pnUser = cleanPn.split('@')[0]?.split(':')[0]?.replace(/\D/g, '');
    if (!lidUser || !pnUser || pnUser.length < 7) return;
    const normLid = `${lidUser}@lid`;
    const normPn = `${pnUser}@s.whatsapp.net`;
    const alreadyKnown = this.lidToPnMap.get(normLid) === normPn;
    this.lidToPnMap.set(normLid, normPn);
    this.pnToLidMap.set(normPn, normLid);
    this.trimBoundedMap(this.lidToPnMap, 5000);
    this.trimBoundedMap(this.pnToLidMap, 5000);
    if (
      syncToBaileys &&
      !alreadyKnown &&
      typeof (this.socket as any)?.signalRepository?.lidMapping?.storeLIDPNMappings === 'function'
    ) {
      Promise.resolve(
        (this.socket as any).signalRepository.lidMapping.storeLIDPNMappings([{ lid: normLid, pn: normPn }])
      ).catch(() => {});
    }
  }

  /**
   * Resolves a `@lid` private DM JID to its canonical `@s.whatsapp.net` PN JID whenever known,
   * preventing Baileys 6.7.9 `@lid` send crashes (`me.lid.split(':')`) and missing-session drops.
   */
  public async resolveDeliverableChatId(rawChatId: string, msgKey?: any): Promise<string> {
    const clean = String(rawChatId || '').trim();
    if (!clean || !clean.endsWith('@lid')) {
      return clean;
    }

    // 1. Inline PN metadata delivered directly by WhatsApp on msg.key (senderPn / remoteJidAlt)
    for (const candidate of [msgKey?.senderPn, msgKey?.remoteJidAlt, msgKey?.participantPn]) {
      const str = String(candidate || '').trim();
      if (str && !str.endsWith('@lid') && !str.endsWith('@g.us')) {
        const digits = str.split('@')[0]?.split(':')[0]?.replace(/\D/g, '');
        if (digits && digits.length >= 7) {
          const pnJid = `${digits}@s.whatsapp.net`;
          this.recordLidPnMapping(clean, pnJid);
          return pnJid;
        }
      }
    }

    // 2. Cached LID -> PN mapping learned from prior messages, contacts, or chats.phoneNumberShare
    const lidUser = clean.split('@')[0]?.split(':')[0]?.replace(/\D/g, '');
    const normLid = lidUser ? `${lidUser}@lid` : clean;
    const cached = this.lidToPnMap.get(normLid) || this.lidToPnMap.get(clean);
    if (cached) {
      return cached;
    }

    // 3. Baileys signalRepository.lidMapping (if available)
    try {
      const lidMap = (this.socket as any)?.signalRepository?.lidMapping;
      if (lidMap && typeof lidMap.getPNForLID === 'function') {
        const mapped = await lidMap.getPNForLID(normLid);
        if (mapped && !String(mapped).endsWith('@lid')) {
          const digits = String(mapped).split('@')[0]?.split(':')[0]?.replace(/\D/g, '');
          if (digits && digits.length >= 7) {
            const pnJid = `${digits}@s.whatsapp.net`;
            this.recordLidPnMapping(normLid, pnJid);
            return pnJid;
          }
        }
      }
    } catch {}

    return clean;
  }

  /**
   * Returns the alternate JID (`@lid` <-> `@s.whatsapp.net`) for a 1-on-1 DM so `sendMessage`
   * can automatically fall back if the primary target JID fails encryption/delivery.
   */
  private getFallbackAlternateChatId(primaryChatId: string, rawQuoted?: any): string | null {
    const clean = String(primaryChatId || '').trim();
    if (!clean || clean.endsWith('@g.us') || clean === 'status@broadcast') return null;

    if (clean.endsWith('@s.whatsapp.net')) {
      const quotedLid = String(rawQuoted?.key?.remoteJid || '').trim();
      if (quotedLid.endsWith('@lid')) return quotedLid;
      const pnUser = clean.split('@')[0]?.split(':')[0]?.replace(/\D/g, '');
      const normPn = pnUser ? `${pnUser}@s.whatsapp.net` : clean;
      return this.pnToLidMap.get(normPn) || null;
    }

    if (clean.endsWith('@lid')) {
      const lidUser = clean.split('@')[0]?.split(':')[0]?.replace(/\D/g, '');
      const normLid = lidUser ? `${lidUser}@lid` : clean;
      const mapped = this.lidToPnMap.get(normLid);
      if (mapped) return mapped;
      const qPn = String(rawQuoted?.key?.senderPn || rawQuoted?.key?.remoteJidAlt || '').trim();
      if (qPn && !qPn.endsWith('@lid')) {
        const digits = qPn.split('@')[0]?.split(':')[0]?.replace(/\D/g, '');
        if (digits && digits.length >= 7) return `${digits}@s.whatsapp.net`;
      }
    }

    return null;
  }

  /**
   * Marks the incoming message as read ONLY right when the bot is actually replying to it,
   * so ignored/silenced/blocked/failed messages are NEVER left "Seen" with no reply!
   */
  private markMessageReadIfNeeded(rawQuoted?: any): void {
    const key = rawQuoted?.key;
    if (!this.socket || !key || key.fromMe) return;
    const remoteJid = String(key.remoteJid || '');
    if (!remoteJid || remoteJid === 'status@broadcast' || this.whatsappManager.isBroadcastListJid(remoteJid)) {
      return;
    }
    this.socket.readMessages([key]).catch(() => {});
  }

  public static phonesMatch(allowedPhone: string, actualPhone: string): boolean {
    const cleanA = String(allowedPhone || '').replace(/\D/g, '').replace(/^00/, '').replace(/^0+/, '');
    const cleanB = String(actualPhone || '').replace(/\D/g, '').replace(/^00/, '').replace(/^0+/, '');
    if (!cleanA || !cleanB) return false;
    if (cleanA === cleanB) return true;
    if (cleanA.length >= 9 && cleanB.endsWith(cleanA)) return true;
    if (cleanB.length >= 9 && cleanA.endsWith(cleanB)) return true;
    return false;
  }

  public setAllowedPhone(phone?: string): void {
    this.allowedPhone = phone;
  }

  public get isConnected(): boolean {
    return this.connected;
  }

  public getBotNumber(): string | null {
    if (!this.socket?.user?.id) return null;
    return this.socket.user.id.split(':')[0].split('@')[0];
  }

  public getBotLid(): string | null {
    const lidRaw =
      (this.socket?.user as any)?.lid ||
      (this.socket as any)?.authState?.creds?.me?.lid ||
      '';
    if (!lidRaw) return null;
    return String(lidRaw).split(':')[0].split('@')[0] || null;
  }

  public getSocket(): WASocket | null {
    return this.socket;
  }

  public getRawMessage(id: string): any {
    return this.rawMessages.get(id);
  }

  public async syncContactsFromWhatsApp(force: boolean = false): Promise<{ synced: boolean; total: number }> {
    if (!this.socket || !this.connected) {
      return { synced: false, total: this.broadcast.getContactsCount() };
    }
    try {
      this.contactsResyncAttempted = true;
      await this.socket.resyncAppState(['critical_unblock_low'], force);
      return { synced: true, total: this.broadcast.getContactsCount() };
    } catch (err: any) {
      console.warn(`⚠️ [Contacts Sync:${this.tenantId}] resyncAppState failed:`, err?.message || err);
      return { synced: false, total: this.broadcast.getContactsCount() };
    } finally {
      // CRITICAL: resyncAppState uses ev.createBufferedFunction -> ev.buffer() WITHOUT auto-flush in Baileys 6.7.x!
      // Always flush in finally (even on error!) so live incoming messages.upsert events are NEVER trapped!
      this.flushStuckEventBuffer('syncContactsFromWhatsApp');
      this.statusEngine.scheduleOfflineBufferFlush(this.socket);
    }
  }

  private restoreCredsBackupIfNeeded(): boolean {
    try {
      const credsPath = path.join(this.authDir, 'creds.json');
      const bakPath = path.join(this.authDir, 'creds.backup.json');
      if (!fs.existsSync(bakPath)) return false;

      let primaryValid = false;
      if (fs.existsSync(credsPath)) {
        try {
          const parsedPrimary = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
          primaryValid = Boolean(parsedPrimary && (parsedPrimary.registered || parsedPrimary.account || parsedPrimary.noiseKey));
        } catch {}
      }
      if (primaryValid) return false;

      const bakRaw = fs.readFileSync(bakPath, 'utf8');
      const parsedBak = JSON.parse(bakRaw);
      if (parsedBak && (parsedBak.registered || parsedBak.account)) {
        fs.writeFileSync(credsPath, bakRaw, 'utf8');
        console.log(`🛡️ [Auth Recovery:${this.tenantId}] Restored corrupted/missing creds.json from atomic backup!`);
        return true;
      }
    } catch {}
    return false;
  }

  private writeAtomicCredsBackup(): void {
    try {
      const credsPath = path.join(this.authDir, 'creds.json');
      if (!fs.existsSync(credsPath)) return;
      const raw = fs.readFileSync(credsPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || (!parsed.registered && !parsed.account)) return;
      const bakPath = path.join(this.authDir, 'creds.backup.json');
      const tmpPath = `${bakPath}.tmp`;
      fs.writeFileSync(tmpPath, raw, 'utf8');
      fs.renameSync(tmpPath, bakPath);
    } catch {}
  }

  private readDiskCredsState(): { exists: boolean; registered: boolean } {
    this.restoreCredsBackupIfNeeded();
    try {
      const credsPath = path.join(this.authDir, 'creds.json');
      if (!fs.existsSync(credsPath)) return { exists: false, registered: false };
      const parsed = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
      // Baileys multi-device QR/pairing-code logins do NOT always flip `registered` to true; a successful pairing
      // is recorded as `account` (+ `me`). Treating such a session as "unregistered" would wipe a freshly scanned
      // device during the 515 restart ("Logging in..." then drops). Unlinked sessions are cleaned by the 401 path.
      const isRegistered = Boolean(parsed?.registered || parsed?.account);
      return { exists: true, registered: isRegistered };
    } catch {
      return { exists: false, registered: false };
    }
  }

  private static isPreservedAuthConfigFile(filename: string): boolean {
    return (
      filename.endsWith('-config.json') ||
      filename.endsWith('-cache.json') ||
      filename.endsWith('-strikes.json') ||
      filename.endsWith('-curfew.json') ||
      filename === 'poll-quiz-sessions.json' ||
      filename.endsWith('_flyer.bin')
    );
  }

  private purgeAuthFilesForFreshPairing(force: boolean = false): void {
    const state = this.readDiskCredsState();
    if (force || (state.exists && !state.registered)) {
      try {
        if (fs.existsSync(this.authDir)) {
          const files = fs.readdirSync(this.authDir);
          for (const f of files) {
            // Preserve user configs, group caches, and active !poll quiz sessions across session refreshes
            if (WhatsAppBaileysTransport.isPreservedAuthConfigFile(f)) continue;
            try {
              fs.rmSync(path.join(this.authDir, f), { recursive: true, force: true });
            } catch {}
          }
          try {
            if (fs.readdirSync(this.authDir).length === 0) fs.rmdirSync(this.authDir);
          } catch {}
          console.log(
            `🧹 [WhatsAppBaileys:${this.tenantId}] Purged ${force ? 'stale disconnected' : 'unregistered'} auth files for a clean WhatsApp pairing.`
          );
        }
      } catch {}
    }
  }

  private purgeUnregisteredAuthDir(): void {
    this.purgeAuthFilesForFreshPairing(false);
  }

  /**
   * Returns current live pairing code info, automatically expiring stale codes so users
   * never try entering an already-dead 8-digit code in WhatsApp.
   */
  public getActivePairingInfo(): {
    code: string | null;
    phone: string | null;
    expiresAt: number | null;
    secondsLeft: number;
    error: string | null;
  } {
    const now = Date.now();
    if (this.currentPairingCode && this.pairingCodeExpiresAt && now >= this.pairingCodeExpiresAt) {
      this.currentPairingCode = null;
      this.pairingCodeExpiresAt = null;
      if (!this.connected && !this.pairingError) {
        this.pairingError = 'Waqtigii pairing code-ka wuu dhammaaday — fadlan mar kale guji Soo Saar.';
      }
    }
    const secondsLeft =
      this.currentPairingCode && this.pairingCodeExpiresAt
        ? Math.max(0, Math.ceil((this.pairingCodeExpiresAt - now) / 1000))
        : 0;
    return {
      code: this.currentPairingCode,
      phone: this.pairingPhone,
      expiresAt: this.pairingCodeExpiresAt,
      secondsLeft,
      error: this.pairingError,
    };
  }

  private static formatPairingErrorSomali(rawErr: any, statusCode?: number): string {
    const msg = String(rawErr?.message || rawErr || '').trim();
    const lower = msg.toLowerCase();
    const code = statusCode ?? (rawErr as any)?.output?.statusCode;
    if (code === 429 || lower.includes('429') || lower.includes('rate') || lower.includes('too many')) {
      return 'WhatsApp wuxuu si ku-meel-gaar ah u hakiyay codsiyada badan (429) — fadlan sug 2-3 daqiiqo kadibna mar kale guji.';
    }
    if (code === 405 || lower.includes('405') || lower.includes('not acceptable') || lower.includes('client_too_old')) {
      return 'WhatsApp server-ku wuxuu diiday nooca xidhiidhka (405) — koodhka nooca waa la cusboonaysiiyay, fadlan 5 ilbiriqsi kadib mar kale guji Soo Saar.';
    }
    if (code === 503 || code === 500 || lower.includes('503') || lower.includes('unavailable')) {
      return 'WhatsApp server-ku hadda wuu mashquulsan yahay (503) — fadlan daqiiqad kadib mar kale guji Soo Saar.';
    }
    if (code === 408 || code === 428 || lower.includes('connection closed') || lower.includes('closed') || lower.includes('428') || lower.includes('408') || lower.includes('timed out')) {
      return `Xidhiidhka WhatsApp server-ka wuu go'ay intii koodhka la soo saarayay${code ? ` (${code})` : ''} — fadlan mar kale guji Soo Saar.`;
    }
    if (lower.includes('bad request') || code === 400) {
      return 'WhatsApp wuu diiday lambarka ama xidhiidhka — hubi in lambarku sax yahay (+252...) kadibna mar kale isku day.';
    }
    return msg || 'Pairing code lama soo saari karin — fadlan mar kale isku day.';
  }

  public async requestPairingCodeForTenant(
    phoneInput?: string
  ): Promise<{ success: boolean; code?: string; formattedCode?: string; phone?: string; expiresAt?: number; error?: string }> {
    if (this.connected) {
      return { success: false, error: 'WhatsApp horay ayuu ugu xidhan yahay!' };
    }

    const cleanedInput = normalizePairingPhone(String(phoneInput || this.allowedPhone || ''));
    if (cleanedInput.length < 9 || cleanedInput.length > 15) {
      return {
        success: false,
        error: 'Fadlan geli lambar WhatsApp ah oo sax ah (tusaale: 252634xxxxxx ama 0634xxxxxx, ha gelin eber dheeraad ah 252 ka dib).',
      };
    }
    if (this.allowedPhone && phoneInput && !WhatsAppBaileysTransport.phonesMatch(this.allowedPhone, cleanedInput)) {
      return {
        success: false,
        error: 'Lambarkani kuma diiwaangashana akoonkan! Fadlan isticmaal lambarkii aad isku diiwaangelisay.',
      };
    }

    const pairingDigits = (this.allowedPhone ? normalizePairingPhone(this.allowedPhone) : cleanedInput) || cleanedInput;

    // 1. Concurrent-request mutex: prevents double clicks or overlapping admin+client clicks from destroying each other's socket/keys!
    if (this.pairingInFlight) {
      return this.pairingInFlight;
    }

    // 2. If a brand-new live pairing code was JUST generated within the last 15s for this exact phone on an active socket, reuse it
    //    instead of tearing down the socket & invalidating the code already displayed on the user's phone!
    const existingInfo = this.getActivePairingInfo();
    if (
      existingInfo.code &&
      existingInfo.phone === pairingDigits &&
      existingInfo.secondsLeft >= 95 &&
      this.socket &&
      !this.connected
    ) {
      const raw = existingInfo.code.replace(/[^A-Z0-9]/gi, '');
      return {
        success: true,
        code: raw,
        formattedCode: existingInfo.code,
        phone: pairingDigits,
        expiresAt: existingInfo.expiresAt || undefined,
      };
    }

    const runAttempt = async (attemptNum: number): Promise<{
      success: boolean;
      code?: string;
      formattedCode?: string;
      phone?: string;
      expiresAt?: number;
      error?: string;
      retryable?: boolean;
    }> => {
      // Recycle into a completely fresh unregistered WebSocket + Noise/creds state so pairingEphemeralKeyPair ALWAYS matches!
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      if (this.socket) {
        this.suppressCloseReconnect = true;
        try {
          this.socket.ev.removeAllListeners('connection.update');
          this.socket.end(undefined);
        } catch {}
        this.socket = null;
      }
      this.currentQR = null;
      this.currentPairingCode = null;
      this.pairingCodeExpiresAt = null;
      this.pairingError = null;
      this.sessionExpired = true; // Prevent start() from re-injecting stale env session bundle during fresh pairing!

      // If disconnected but disk had stale/half-broken creds (which previously locked out users forever!), clean them automatically!
      this.purgeAuthFilesForFreshPairing(true);
      this.consecutiveReconnectFailures = 0;

      // On retry attempt #2, force-refresh the live WhatsApp Web version to recover instantly from any 405 rejection!
      if (attemptNum >= 2) {
        WhatsAppBaileysTransport.invalidateCachedWaVersion();
      }

      this.isPairingFlowActive = true;
      this.pairingAttemptDisconnect = null;

      let startErr: any = null;
      try {
        this.start({ skipEnvRestore: true, forceRefreshVersion: attemptNum >= 2 }).catch((err) => {
          startErr = err;
          this.pairingError = WhatsAppBaileysTransport.formatPairingErrorSomali(err);
        });

        // Wait up to 22s for Baileys handshake + QR/ref ready — BUT break IMMEDIATELY if WhatsApp closes
        // the handshake (e.g. 405 / 429 / 503 / 408) instead of freezing blindly for 20+ seconds!
        const deadline = Date.now() + 22_000;
        while (
          Date.now() < deadline &&
          !startErr &&
          !this.pairingAttemptDisconnect &&
          !this.connected &&
          (!this.getSocket() || !this.currentQR)
        ) {
          await new Promise((r) => setTimeout(r, 150));
        }

        if (this.connected) {
          return { success: false, error: 'WhatsApp horay ayuu ugu xidhan yahay!', retryable: false };
        }

        const dc = this.pairingAttemptDisconnect as { statusCode?: number; reason?: string } | null;
        if (dc) {
          if (dc.statusCode === 405) {
            WhatsAppBaileysTransport.invalidateCachedWaVersion();
          }
          const isRateLimited = dc.statusCode === 429;
          const msg = WhatsAppBaileysTransport.formatPairingErrorSomali(dc.reason || `Status ${dc.statusCode}`, dc.statusCode);
          this.pairingError = msg;
          return { success: false, error: msg, retryable: !isRateLimited };
        }

        const activeSock = this.getSocket();
        if (startErr || !activeSock || !this.currentQR) {
          const msg = startErr
            ? WhatsAppBaileysTransport.formatPairingErrorSomali(startErr)
            : 'Xidhiidhka WhatsApp server-ka wuu daahay, fadlan mar kale guji.';
          this.pairingError = msg;
          return { success: false, error: msg, retryable: true };
        }

        // Brief settle so the initial Noise/QR frame queue clears cleanly before companion_hello
        await new Promise((r) => setTimeout(r, 450));

        try {
          const rawCode = await activeSock.requestPairingCode(pairingDigits);
          const cleanCode = String(rawCode || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
          if (cleanCode.length < 8) {
            throw new Error('WhatsApp ma soo celin koodh 8 xaraf ah');
          }
          const formatted = `${cleanCode.slice(0, 4)}-${cleanCode.slice(4, 8)}`;
          const expiresAt = Date.now() + 110_000; // Valid ~110s before WhatsApp QR refs 408 timeout
          this.currentPairingCode = formatted;
          this.pairingPhone = pairingDigits;
          this.pairingCodeExpiresAt = expiresAt;
          this.pairingError = null;
          console.log(`🔑 [Pairing Code:${this.tenantId}] Generated code ${formatted} for +${pairingDigits} (attempt ${attemptNum})`);
          return { success: true, code: cleanCode, formattedCode: formatted, phone: pairingDigits, expiresAt };
        } catch (err: any) {
          const rawMsg = String(err?.message || err || '').toLowerCase();
          const errCode = (err as any)?.output?.statusCode;
          const isRateLimited = errCode === 429 || rawMsg.includes('429') || rawMsg.includes('rate') || rawMsg.includes('too many');
          const friendly = WhatsAppBaileysTransport.formatPairingErrorSomali(err, errCode);
          this.pairingError = friendly;
          return { success: false, error: friendly, retryable: !isRateLimited };
        }
      } finally {
        this.isPairingFlowActive = false;
      }
    };

    const job = (async () => {
      const first = await runAttempt(1);
      if (first.success || !first.retryable) {
        return {
          success: first.success,
          code: first.code,
          formattedCode: first.formattedCode,
          phone: first.phone,
          expiresAt: first.expiresAt,
          error: first.error,
        };
      }
      console.warn(`⚠️ [Pairing Code:${this.tenantId}] Attempt 1 failed (${first.error}). Retrying automatically on fresh socket...`);
      await new Promise((r) => setTimeout(r, 600));
      const second = await runAttempt(2);
      return {
        success: second.success,
        code: second.code,
        formattedCode: second.formattedCode,
        phone: second.phone,
        expiresAt: second.expiresAt,
        error: second.error,
      };
    })();

    this.pairingInFlight = job;
    try {
      return await job;
    } finally {
      if (this.pairingInFlight === job) {
        this.pairingInFlight = null;
      }
    }
  }

  public async stopWithoutLogout(): Promise<void> {
    this.manualStopped = true;
    this.flushOutboundRetryCacheSync();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.bufferWatchdogInterval) {
      clearInterval(this.bufferWatchdogInterval);
      this.bufferWatchdogInterval = null;
    }
    if (this.preKeyHealthInterval) {
      clearInterval(this.preKeyHealthInterval);
      this.preKeyHealthInterval = null;
    }
    this.connected = false;
    botPeerRegistry.unregisterOwnIdentity(this.tenantId);
    this.currentQR = null;
    this.currentPairingCode = null;
    this.pairingCodeExpiresAt = null;
    this.whatsappManager.setSocket(null);
    if (this.socket) {
      try {
        this.socket.ev.removeAllListeners('connection.update');
        this.socket.end(undefined);
      } catch {}
      this.socket = null;
    }
  }

  public async unlinkSession(): Promise<void> {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.bufferWatchdogInterval) {
      clearInterval(this.bufferWatchdogInterval);
      this.bufferWatchdogInterval = null;
    }
    try {
      if (this.socket) {
        await this.socket.logout();
      }
    } catch {}
    this.purgeAuthFilesForFreshPairing(true);
    this.outboundRetryMessages.clear();
    this.outboundRetryAttempts.clear();
    this.groupMetadataCache.clear();
    this.msgRetryCounterCache.flushAll();
    if (this.outboundRetryPersistTimer) {
      clearTimeout(this.outboundRetryPersistTimer);
      this.outboundRetryPersistTimer = null;
    }
    this.connected = false;
    botPeerRegistry.unregisterOwnIdentity(this.tenantId);
    this.sessionExpired = true;
    this.currentQR = null;
    this.currentPairingCode = null;
    this.pairingCodeExpiresAt = null;
    this.pairingError = null;
    this.pairingPhone = null;
    this.contactsResyncAttempted = false;
    this.whatsappManager.resetGroupCachesForNewAccount({ clearAutoManaged: false });
    this.whatsappManager.setSocket(null);
    if (!this.manualStopped) {
      this.reconnectTimer = setTimeout(() => this.start({ skipEnvRestore: true }), 1500);
    }
  }

  /** Live-verified WhatsApp Web version floor (prevents Baileys' dead 2.3000.1043857760 fallback from causing mass 405 Connection Failure!) */
  public static readonly VERIFIED_WA_VERSION_FLOOR: [number, number, number] = [2, 3000, 1056665813];
  private static readonly WA_CHROME_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';
  private static cachedWaVersion: {
    version: [number, number, number];
    fetchedAt: number;
    isLiveVerified: boolean;
    source: string;
  } | null = null;
  private static waVersionInFlight: Promise<[number, number, number]> | null = null;

  public static invalidateCachedWaVersion(): void {
    WhatsAppBaileysTransport.cachedWaVersion = null;
  }

  public static getCachedWaVersion(): [number, number, number] | null {
    return WhatsAppBaileysTransport.cachedWaVersion
      ? ([...WhatsAppBaileysTransport.cachedWaVersion.version] as [number, number, number])
      : null;
  }

  public static parseWaVersionString(raw: string): [number, number, number] | null {
    const match = String(raw || '')
      .trim()
      .match(/^(\d+)[.,](\d+)[.,](\d+)$/);
    if (!match) return null;
    const parts: [number, number, number] = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
    return parts;
  }

  public static isVersionAtLeastFloor(ver: [number, number, number]): boolean {
    if (!Array.isArray(ver) || ver.length !== 3) return false;
    const [a, b, c] = ver;
    const [fa, fb, fc] = WhatsAppBaileysTransport.VERIFIED_WA_VERSION_FLOOR;
    if (a !== fa) return a > fa;
    if (b !== fb) return b > fb;
    return c >= fc;
  }

  /**
   * Multi-source live WhatsApp Web version resolver with in-flight deduplication.
   *
   * Critical safeguards:
   * - NEVER caches `isLatest: false` stale fallback versions (like Baileys 6.7.24's dead 2.3000.1043857760
   *   which WhatsApp rejects immediately with HTTP 405 Connection Failure!).
   * - Deduplicates concurrent multi-tenant startup requests into ONE single network fetch.
   * - Falls back cleanly across: WA_WEB_VERSION env -> fetchLatestWaWebVersion (8s + Chrome UA) ->
   *   web.whatsapp.com/check-update JSON -> direct sw.js scrape -> fetchLatestBaileysVersion (if >= floor) ->
   *   verified live floor (short 2-minute TTL so live refresh retries quickly).
   */
  public static async resolveLatestWaVersion(options?: {
    forceRefresh?: boolean;
    fetchWaWeb?: typeof fetchLatestWaWebVersion;
    fetchBaileys?: typeof fetchLatestBaileysVersion;
    fetcher?: typeof fetch;
  }): Promise<[number, number, number]> {
    const forceRefresh = Boolean(options?.forceRefresh);
    const hasCustomInjected = Boolean(options?.fetchWaWeb || options?.fetchBaileys || options?.fetcher);

    const envOverride = WhatsAppBaileysTransport.parseWaVersionString(process.env.WA_WEB_VERSION || '');
    if (envOverride && !hasCustomInjected) {
      WhatsAppBaileysTransport.cachedWaVersion = {
        version: envOverride,
        fetchedAt: Date.now(),
        isLiveVerified: true,
        source: 'env:WA_WEB_VERSION',
      };
      return envOverride;
    }

    if (!forceRefresh && WhatsAppBaileysTransport.cachedWaVersion) {
      const ttlMs = WhatsAppBaileysTransport.cachedWaVersion.isLiveVerified ? 60 * 60 * 1000 : 2 * 60 * 1000;
      if (Date.now() - WhatsAppBaileysTransport.cachedWaVersion.fetchedAt < ttlMs) {
        return [...WhatsAppBaileysTransport.cachedWaVersion.version] as [number, number, number];
      }
    }

    if (!forceRefresh && WhatsAppBaileysTransport.waVersionInFlight) {
      return WhatsAppBaileysTransport.waVersionInFlight;
    }

    const waWebFetcher = options?.fetchWaWeb || fetchLatestWaWebVersion;
    const baileysFetcher = options?.fetchBaileys || fetchLatestBaileysVersion;
    const httpFetch = options?.fetcher || fetch;
    const chromeHeaders = {
      'User-Agent': WhatsAppBaileysTransport.WA_CHROME_UA,
      Accept: '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
    };

    const doResolve = async (): Promise<[number, number, number]> => {
      // 1. Primary: Baileys' official fetchLatestWaWebVersion (ONLY accept when isLatest === true!)
      try {
        const waRes = await waWebFetcher({ signal: AbortSignal.timeout(8000), headers: chromeHeaders });
        if (
          waRes?.isLatest === true &&
          Array.isArray(waRes.version) &&
          waRes.version.length === 3 &&
          WhatsAppBaileysTransport.isVersionAtLeastFloor(waRes.version as [number, number, number])
        ) {
          const ver = [...waRes.version] as [number, number, number];
          WhatsAppBaileysTransport.cachedWaVersion = {
            version: ver,
            fetchedAt: Date.now(),
            isLiveVerified: true,
            source: 'wa_sw_js',
          };
          console.log(`🌐 [WA Version] Resolved live WhatsApp Web version ${ver.join('.')} (source=wa_sw_js)`);
          return ver;
        }
      } catch {}

      // 2. Secondary: Official WhatsApp Web lightweight check-update JSON endpoint (~200 bytes)
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 7000);
        try {
          const resp = await httpFetch(
            `https://web.whatsapp.com/check-update?version=${WhatsAppBaileysTransport.VERIFIED_WA_VERSION_FLOOR.join('.')}&platform=web`,
            { headers: chromeHeaders, signal: ctrl.signal }
          );
          if (resp.ok) {
            const json: any = await resp.json().catch(() => null);
            const parsed = WhatsAppBaileysTransport.parseWaVersionString(String(json?.currentVersion || ''));
            if (parsed && WhatsAppBaileysTransport.isVersionAtLeastFloor(parsed)) {
              WhatsAppBaileysTransport.cachedWaVersion = {
                version: parsed,
                fetchedAt: Date.now(),
                isLiveVerified: true,
                source: 'wa_check_update',
              };
              console.log(`🌐 [WA Version] Resolved live WhatsApp Web version ${parsed.join('.')} (source=wa_check_update)`);
              return parsed;
            }
          }
        } finally {
          clearTimeout(timer);
        }
      } catch {}

      // 3. Tertiary: Direct sw.js text fetch with Chrome headers & dual regex fallback
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 8000);
        try {
          const resp = await httpFetch('https://web.whatsapp.com/sw.js', { headers: chromeHeaders, signal: ctrl.signal });
          if (resp.ok) {
            const body = await resp.text();
            const revMatch =
              body.match(/\\?"client_revision\\?"\s*:\s*(\d{8,12})/) ||
              body.match(/2\.3000\.(\d{8,12})/);
            if (revMatch?.[1]) {
              const ver: [number, number, number] = [2, 3000, Number(revMatch[1])];
              if (WhatsAppBaileysTransport.isVersionAtLeastFloor(ver)) {
                WhatsAppBaileysTransport.cachedWaVersion = {
                  version: ver,
                  fetchedAt: Date.now(),
                  isLiveVerified: true,
                  source: 'wa_sw_direct',
                };
                console.log(`🌐 [WA Version] Resolved live WhatsApp Web version ${ver.join('.')} (source=wa_sw_direct)`);
                return ver;
              }
            }
          }
        } finally {
          clearTimeout(timer);
        }
      } catch {}

      // 4. Quaternary: Baileys GitHub version JSON (ONLY accept if isLatest === true AND >= verified floor!)
      try {
        const bRes = await baileysFetcher({ signal: AbortSignal.timeout(6000) });
        if (
          bRes?.isLatest === true &&
          Array.isArray(bRes.version) &&
          bRes.version.length === 3 &&
          WhatsAppBaileysTransport.isVersionAtLeastFloor(bRes.version as [number, number, number])
        ) {
          const ver = [...bRes.version] as [number, number, number];
          WhatsAppBaileysTransport.cachedWaVersion = {
            version: ver,
            fetchedAt: Date.now(),
            isLiveVerified: true,
            source: 'baileys_github',
          };
          console.log(`🌐 [WA Version] Resolved WhatsApp Web version ${ver.join('.')} (source=baileys_github)`);
          return ver;
        }
      } catch {}

      // 5. Safe verified baseline floor (short 2-min TTL so live lookup retries quickly; NEVER uses dead 1043857760!)
      const floorVer: [number, number, number] = [...WhatsAppBaileysTransport.VERIFIED_WA_VERSION_FLOOR];
      WhatsAppBaileysTransport.cachedWaVersion = {
        version: floorVer,
        fetchedAt: Date.now(),
        isLiveVerified: false,
        source: 'verified_floor',
      };
      console.warn(`⚠️ [WA Version] Live WA version endpoints unreachable; using verified floor ${floorVer.join('.')} (short 2m TTL).`);
      return floorVer;
    };

    const job = doResolve();
    WhatsAppBaileysTransport.waVersionInFlight = job;
    try {
      return await job;
    } finally {
      if (WhatsAppBaileysTransport.waVersionInFlight === job) {
        WhatsAppBaileysTransport.waVersionInFlight = null;
      }
    }
  }

  public static async warmWaVersionCache(): Promise<[number, number, number]> {
    return WhatsAppBaileysTransport.resolveLatestWaVersion();
  }

  private async resolveLatestWaVersion(forceRefresh: boolean = false): Promise<[number, number, number]> {
    return WhatsAppBaileysTransport.resolveLatestWaVersion({ forceRefresh });
  }

  public async start(options?: { skipUnregisteredPurge?: boolean; skipEnvRestore?: boolean; forceRefreshVersion?: boolean }): Promise<void> {
    this.manualStopped = false;
    this.suppressCloseReconnect = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    // Tear down any lingering previous socket before opening a new one to prevent 440 Connection Replaced stutter loops!
    if (this.socket) {
      try {
        this.socket.ev.removeAllListeners('connection.update');
        this.socket.ev.removeAllListeners('messages.upsert');
        this.socket.end(undefined);
      } catch {}
      this.socket = null;
      this.connected = false;
    }
    this.printSafetyWarning();

    // 1. Support complete session bundle (SESSION_BUNDLE_BASE64) for primary owner instance only
    if (!options?.skipEnvRestore && this.allowEnvSessionRestore && !this.sessionExpired && process.env.SESSION_BUNDLE_BASE64 && !fs.existsSync(path.join(this.authDir, 'creds.json'))) {
      try {
        if (!fs.existsSync(this.authDir)) {
          fs.mkdirSync(this.authDir, { recursive: true });
        }
        const cleanRaw = process.env.SESSION_BUNDLE_BASE64.trim().replace(/\s+/g, '');
        let jsonStr = '';
        try {
          const compressed = Buffer.from(cleanRaw, 'base64');
          jsonStr = zlib.gunzipSync(compressed).toString('utf8');
        } catch {
          // If not gzipped or gzip corrupted, try plain base64 JSON
          jsonStr = Buffer.from(cleanRaw, 'base64').toString('utf8');
        }
        const bundle = JSON.parse(jsonStr);
        for (const [filename, content] of Object.entries(bundle)) {
          if (
            filename.startsWith('sender-key-status@broadcast') ||
            filename.startsWith('sender-key-memory-status@broadcast')
          ) {
            continue;
          }
          fs.writeFileSync(path.join(this.authDir, filename), content as string, 'utf8');
        }
        console.log(`✅ [WhatsAppBaileys] Si guul leh ayaa loo soo celiyay ${Object.keys(bundle).length} auth files oo buuxa!`);
      } catch (err: any) {
        console.error('⚠️ [WhatsAppBaileys] Failed to restore SESSION_BUNDLE_BASE64:', err.message);
      }
    }

    // 2. Fallback to single creds.json (SESSION_CREDS_BASE64) for primary owner instance only
    if (!options?.skipEnvRestore && this.allowEnvSessionRestore && !this.sessionExpired && process.env.SESSION_CREDS_BASE64 && !fs.existsSync(path.join(this.authDir, 'creds.json'))) {
      try {
        if (!fs.existsSync(this.authDir)) {
          fs.mkdirSync(this.authDir, { recursive: true });
        }
        const cleanCreds = process.env.SESSION_CREDS_BASE64.trim().replace(/\s+/g, '');
        const credsDecoded = Buffer.from(cleanCreds, 'base64').toString('utf8');
        fs.writeFileSync(path.join(this.authDir, 'creds.json'), credsDecoded, 'utf8');
        console.log('✅ [WhatsAppBaileys] Si guul leh ayaa login-kii looga soo celiyay SESSION_CREDS_BASE64!');
      } catch (err: any) {
        console.error('⚠️ [WhatsAppBaileys] Failed to restore SESSION_CREDS_BASE64:', err.message);
      }
    }

    // Purge our own status sender-key & sender-key-memory files on startup so status #1 starts at iteration 0
    // while keeping incoming status sender keys from contacts intact
    try {
      if (fs.existsSync(this.authDir)) {
        let myPhoneUser = '';
        let myLidUser = '';
        const credsPath = path.join(this.authDir, 'creds.json');
        if (fs.existsSync(credsPath)) {
          try {
            const creds = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
            myPhoneUser = String(creds?.me?.id || '').split('@')[0]?.split(':')[0] || '';
            myLidUser = String(creds?.me?.lid || '').split('@')[0]?.split(':')[0] || '';
          } catch {}
        }

        for (const f of fs.readdirSync(this.authDir)) {
          const isMemory = f.startsWith('sender-key-memory-status@broadcast');
          const isOwnPhoneSenderKey = Boolean(myPhoneUser && f.startsWith(`sender-key-status@broadcast--${myPhoneUser}--`));
          const isOwnLidSenderKey = Boolean(myLidUser && f.startsWith(`sender-key-status@broadcast--${myLidUser}--`));
          if (isMemory || isOwnPhoneSenderKey || isOwnLidSenderKey) {
            try {
              fs.unlinkSync(path.join(this.authDir, f));
            } catch {}
          }
        }
      }
    } catch {}

    // If a previous QR/pairing attempt left unregistered half-baked creds (registered !== true), wipe them cleanly
    // so Baileys performs fresh device registration rather than failing login with "Couldn't link device".
    // CRITICAL: Skip purging during a 515 pairing completion restart so newly accepted creds are NEVER wiped!
    if (!options?.skipUnregisteredPurge) {
      this.purgeUnregisteredAuthDir();
    }

    // Preserve initial process boot timestamp across mid-run reconnects so messages arriving during a
    // brief 3-10s network reconnect are NEVER discarded as "historical"!
    if (!this.botStartTime) {
      this.botStartTime = Math.floor(Date.now() / 1000);
    }
    // Reload disk-persisted outbound retry cache (in case CloudStateSync restored it before start)
    this.loadOutboundRetryCacheFromDisk();

    const { state, saveCreds } = await useAtomicMultiFileAuthState(this.authDir);
    const cleanKeyStore = makeCleanCacheableKeyStore(state.keys);
    const waVersion = await this.resolveLatestWaVersion(Boolean(options?.forceRefreshVersion));
    this.lastWaVersionUsed = waVersion;

    const logger = pino({ level: 'silent' }); // Keep terminal clean

    this.socket = makeWASocket({
      version: waVersion,
      auth: {
        creds: state.creds,
        // Clean cacheable store backed by atomic disk writes; upgraded in-place below with mutex-serialized transactions
        keys: cleanKeyStore as any,
      },
      printQRInTerminal: false, // We handle QR with qrcode-terminal
      logger,
      browser: Browsers.ubuntu('Chrome'),
      connectTimeoutMs: 30_000,
      defaultQueryTimeoutMs: 25_000,
      keepAliveIntervalMs: 25_000,
      syncFullHistory: false, // Do not dump hundreds of old historical chat messages on every connect
      // Allow initial bootstrap & push-name syncs so Baileys 7.x imports existing tcTokens & LID mappings on connect
      // (while skipping FULL/RECENT/ON_DEMAND message archives; our botStartTime guard still drops old messages).
      shouldSyncHistoryMessage: ({ syncType }) =>
        syncType === proto.HistorySync.HistorySyncType.INITIAL_BOOTSTRAP ||
        syncType === proto.HistorySync.HistorySyncType.PUSH_NAME ||
        syncType === proto.HistorySync.HistorySyncType.NON_BLOCKING_DATA,
      shouldIgnoreJid: () => false, // NEVER ignore status@broadcast or any contact JID
      markOnlineOnConnect: true, // Ensure WhatsApp marks companion available and streams status@broadcast events
      emitOwnEvents: false, // Prevents Baileys 6.7.x sendMessage -> upsertMessage -> ev.buffer() stuck-buffer trap
      msgRetryCounterCache: this.msgRetryCounterCache,
      userDevicesCache: this.userDevicesCache,
      maxMsgRetryCount: 5,
      cachedGroupMetadata: async (jid: string) => this.getCachedGroupMetadata(jid),
      getMessage: async (key) => this.getMessageForRetry(key),
    });

    // Replace Baileys 6.7.x's non-mutex `addTransactionCapability` in-place on `socket.authState.keys`
    // so concurrent sends, decrypts, retries, and prekey uploads NEVER interleave or lose Signal ratchet updates!
    installSerializedSignalTransactions(this.socket, cleanKeyStore, {
      maxCommitRetries: 5,
      delayBetweenTriesMs: 250,
    });

    // Legacy Baileys 6.7.9 GroupCipher.encrypt patch (Baileys 7.x uses native libsignal groupEncrypt & removed queueJob)
    if (!(this.socket as any)?.signalRepository?.supportsStatusSessions) {
      try {
        // @ts-ignore
        const { GroupCipher, SenderKeyMessage } = await import('@whiskeysockets/baileys/lib/Signal/Group/index.js');
        const protoAny: any = GroupCipher?.prototype;
        if (protoAny && typeof protoAny.queueJob === 'function' && !protoAny._cardosoPatched) {
          protoAny.encrypt = async function (this: any, paddedPlaintext: any) {
            return await this.queueJob(async () => {
              const record = await this.senderKeyStore.loadSenderKey(this.senderKeyName);
              if (!record) {
                throw new Error('No SenderKeyRecord found for encryption');
              }
              const senderKeyState = record.getSenderKeyState();
              if (!senderKeyState) {
                throw new Error('No session to encrypt message');
              }
              const iteration = senderKeyState.getSenderChainKey().getIteration();
              const senderKey = this.getSenderKey(senderKeyState, iteration);
              const ciphertext = await this.getCipherText(senderKey.getIv(), senderKey.getCipherKey(), paddedPlaintext);
              const senderKeyMessage = new (SenderKeyMessage as any)(
                senderKeyState.getKeyId(),
                senderKey.getIteration(),
                ciphertext,
                senderKeyState.getSigningKeyPrivate()
              );
              await this.senderKeyStore.storeSenderKey(this.senderKeyName, record);
              return senderKeyMessage.serialize();
            });
          };
          protoAny._cardosoPatched = true;
          console.log('🛡️ [Signal GroupCipher] Patched legacy Baileys GroupCipher.encrypt iteration bug.');
        }
      } catch (err: any) {
        console.warn('⚠️ [Signal GroupCipher] Could not apply legacy GroupCipher patch:', err?.message);
      }
    }

    // Install self-healing Signal encryption & stanza guards (also callable from unit tests)
    this.installSignalAndSendGuards(this.socket);

    // Auto-heal corrupted pairwise Signal sessions stuck in Bad MAC loops (e.g. LID/PN ratchet desync)
    // so incoming status SKDM / messages decrypt on retry instead of failing 200+ times forever.
    if ((this.socket as any)?.signalRepository?.decryptMessage) {
      const sigRepo: any = (this.socket as any).signalRepository;
      const origDecrypt = sigRepo.decryptMessage.bind(sigRepo);
      sigRepo.decryptMessage = async (args: { jid: string; type: 'pkmsg' | 'msg'; ciphertext: Uint8Array; sessionScope?: 'status' }) => {
        const signalId =
          typeof sigRepo.jidToSignalProtocolAddress === 'function' && args?.jid
            ? String(sigRepo.jidToSignalProtocolAddress(args.jid))
            : String(args?.jid || '');
        try {
          const plain = await origDecrypt(args);
          if (signalId) this.badMacCounts.delete(signalId);
          return plain;
        } catch (err: any) {
          const msg = String(err?.message || err || '');
          const isCorruptSession =
            msg.includes('Bad MAC') ||
            msg.includes('No matching sessions') ||
            msg.includes('Failed to decrypt message with any known session') ||
            msg.includes('Invalid PreKey ID');
          if (isCorruptSession && signalId) {
            const count = (this.badMacCounts.get(signalId) || 0) + 1;
            this.badMacCounts.set(signalId, count);
            const lastHeal = this.lastSessionHealAt.get(signalId) || 0;
            const now = Date.now();
            // Heal immediately on first Bad MAC / missing session (rate-limited to once per 30s per JID)
            // so a new or desynced contact recovers on the very first retry instead of failing twice!
            if (count >= 1 && now - lastHeal > 30_000) {
              this.lastSessionHealAt.set(signalId, now);
              this.badMacCounts.set(signalId, 0);
              try {
                if (typeof sigRepo.deleteSession === 'function' && args?.jid) {
                  await sigRepo.deleteSession([args.jid], args.sessionScope);
                } else {
                  await (this.socket as any)?.authState?.keys?.set?.({ session: { [signalId]: null } });
                  const safeFile = path.join(this.authDir, `session-${signalId.replace(/\//g, '__').replace(/:/g, '-')}.json`);
                  if (fs.existsSync(safeFile)) {
                    fs.unlinkSync(safeFile);
                  }
                }
                console.warn(`🩹 [Signal Self-Heal:${this.tenantId}] Cleared corrupted decrypt session "${signalId}" (${msg.slice(0, 60)}) so next retry establishes a fresh session.`);
              } catch {}
            }
          }
          throw err;
        }
      };
    }

    // Monitor server ACKs for instant detection of server-side delivery confirmations or 479 rejections
    if ((this.socket as any)?.ws) {
      (this.socket.ws as any).on('CB:ack', (node: any) => {
        try {
          if (node?.attrs?.class === 'message' && node?.attrs?.error) {
            const ackErrCode = String(node.attrs.error);
            const ackFrom = String(node.attrs.from || '?');
            const ackErrMsg = `WhatsApp Server rejected message ${node.attrs.id} (to=${ackFrom}, error=${ackErrCode})`;
            console.error(`🚨 [WhatsApp Server Error ACK:${this.tenantId}] ${ackErrMsg}`);
            errorLogService.record(`WhatsAppBaileys:${this.tenantId}:CB:ack`, new Error(ackErrMsg), 'error');
            if (ackErrCode === '463') {
              this.recordReachout463(Date.now(), ackFrom);
            }
            if (node.attrs.from !== 'status@broadcast') {
              this.recordDmTrace('ack_err', ackFrom, `WhatsApp rejected outbound reply (error=${ackErrCode})`, String(node.attrs.id || ''));
            }
          } else if (node?.attrs?.class === 'message' && node?.attrs?.from && !String(node.attrs.from).endsWith('@g.us') && node.attrs.from !== 'status@broadcast' && !this.isSelfChat(String(node.attrs.from))) {
            this.clearReachout463OnCleanDmAck();
          } else if (node?.attrs?.class === 'message' && node?.attrs?.from === 'status@broadcast') {
            console.log(`✅ [WhatsApp Server ACK] Status broadcast ${node.attrs.id} was successfully accepted by WhatsApp server!`);
          } else if (node?.attrs?.class === 'receipt' && node?.attrs?.error) {
            this.statusEngine.recordReceiptAckError(
              String(node.attrs.id || ''),
              String(node.attrs.error),
              String(node.attrs.from || '')
            );
          }
        } catch {}
      });

      // Handle WhatsApp's newer top-level <status> stanzas (CB:status — WhiskeySockets/Baileys#2858)
      // so WhatsApp never freezes the offline queue or drops the connection with Stream Errored (ack).
      (this.socket.ws as any).on('CB:status', (node: any) => {
        this.statusEngine.observeRawStatusNode(node, this.socket).catch(() => {});
      });

      // Passively observe raw status@broadcast stanzas, Broadcast Lists, AND every private DM wire stanza!
      // Captures LID <-> PN wire attributes early (before cleanMessage) & caches raw DM nodes for fast CIPHERTEXT retry.
      (this.socket.ws as any).on('CB:message', (node: any) => {
        this.statusEngine.observeRawStanza(node, this.socket);
        try {
          const attrs = node?.attrs || {};
          const fromAttr = String(attrs.from || '');
          const recipAttr = String(attrs.recipient || '');
          const msgId = String(attrs.id || '').trim();

          // Always schedule an offline buffer flush when ANY offline stanza arrives (not just status@broadcast!)
          if (attrs.offline) {
            this.statusEngine.scheduleOfflineBufferFlush(this.socket);
          }

          // Capture bidirectional LID <-> PN mappings directly from raw wire attributes on EVERY message
          if (fromAttr.endsWith('@lid')) {
            this.recordLidPnMapping(fromAttr, attrs.sender_pn || attrs.peer_recipient_pn || attrs.participant_pn);
          } else if (fromAttr.endsWith('@s.whatsapp.net') && attrs.sender_lid) {
            this.recordLidPnMapping(attrs.sender_lid, fromAttr);
          }
          if (attrs.participant && String(attrs.participant).endsWith('@lid') && attrs.participant_pn) {
            this.recordLidPnMapping(attrs.participant, attrs.participant_pn);
          } else if (attrs.participant && String(attrs.participant).endsWith('@s.whatsapp.net') && attrs.participant_lid) {
            this.recordLidPnMapping(attrs.participant_lid, attrs.participant);
          }

          // Cache raw non-status DM stanzas briefly (max 200) so CIPHERTEXT decrypt failures can request immediate prekey retry
          if (msgId && fromAttr && fromAttr !== 'status@broadcast' && !fromAttr.endsWith('@newsletter')) {
            this.rawDmStanzas.set(msgId, { node, receivedAt: Date.now() });
            this.trimBoundedMap(this.rawDmStanzas, 200);
          }

          const bcJid = this.whatsappManager.isBroadcastListJid(fromAttr)
            ? fromAttr
            : this.whatsappManager.isBroadcastListJid(recipAttr)
              ? recipAttr
              : '';
          if (bcJid) {
            const part = String(attrs.participant || '');
            this.whatsappManager.recordBroadcastList({ id: bcJid }, false);
            if (part) {
              this.whatsappManager.recordBroadcastListRecipient(bcJid, part, true);
            }
            console.log(`📢 [Raw Broadcast List Stanza] list=${bcJid} id=${msgId || '?'} from=${fromAttr} recipient=${recipAttr || '-'} participant=${part || '-'}`);
          }
        } catch {}
      });

      // Baileys 6.7.x server_sync / offline notifications invoke resyncAppState (ev.buffer() without auto-flush)
      (this.socket.ws as any).on('CB:notification', (node: any) => {
        if (node?.attrs?.offline || node?.attrs?.type === 'server_sync') {
          this.statusEngine.scheduleOfflineBufferFlush(this.socket);
        }
      });

      // Capture raw CB:receipt stanzas for WhatsApp Broadcast Lists!
      // CRITICAL: Baileys 6.7.9 messages-recv.js:530 ONLY emits message-receipt.update for
      // groups and status@broadcast — it silently drops participant JIDs on Broadcast List receipts!
      (this.socket.ws as any).on('CB:receipt', (node: any) => {
        try {
          const fromAttr = String(node?.attrs?.from || '');
          const recipAttr = String(node?.attrs?.recipient || '');
          const bcJid = this.whatsappManager.isBroadcastListJid(fromAttr)
            ? fromAttr
            : this.whatsappManager.isBroadcastListJid(recipAttr)
              ? recipAttr
              : '';
          if (!bcJid) return;

          const candidates: string[] = [];
          if (node?.attrs?.participant) candidates.push(String(node.attrs.participant));
          if (Array.isArray(node?.content)) {
            const walkReceipt = (children: any[]) => {
              for (const child of children) {
                if (child?.attrs?.jid) candidates.push(String(child.attrs.jid));
                if (child?.attrs?.participant) candidates.push(String(child.attrs.participant));
                if (Array.isArray(child?.content)) walkReceipt(child.content);
              }
            };
            walkReceipt(node.content);
          }

          let newlyAdded = 0;
          for (const c of candidates) {
            if (this.whatsappManager.recordBroadcastListRecipient(bcJid, c, true)) {
              newlyAdded++;
            }
          }
          if (newlyAdded > 0) {
            const total = this.whatsappManager.getBroadcastList(bcJid)?.recipients.length || 0;
            console.log(`📢 [Raw CB:receipt Broadcast Sync] +${newlyAdded} xubin cusub -> ${bcJid} (Wadarta: ${total})`);
          }
        } catch {}
      });

      // Ensure Baileys 6.7.x's event buffer is flushed after offline batch completion so queued statuses are emitted.
      (this.socket.ws as any).on('CB:ib,,offline', () => {
        this.statusEngine.scheduleOfflineBufferFlush(this.socket);
      });
    }

    // Install status@broadcast cache/retry hooks and CB:receipt listener
    this.installStatusHooks(this.socket);

    this.whatsappManager.setSocket(this.socket);

    this.socket.ev.on('creds.update', async () => {
      const saveTask = (async () => {
        try {
          // Never persist a temporary empty-string `me.lid = ''` guard onto disk
          if (state?.creds?.me && state.creds.me.lid === '') {
            delete state.creds.me.lid;
          }
          await saveCreds();
          this.writeAtomicCredsBackup();
          this.onCredsSaved?.();
        } catch (err: any) {
          console.warn(`⚠️ [WhatsAppBaileys:${this.tenantId}] creds.update save warning:`, err?.message || err);
        }
      })();
      this.lastCredsSavePromise = saveTask;
      await saveTask;
    });

    this.socket.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        this.currentQR = qr;
        // ONLY print terminal QR code for the primary 'owner' tenant!
        // Subscribers pair via the Web Studio dashboard, preventing overlapping QR codes in the terminal!
        if (this.tenantId === 'owner') {
          console.log(`\n======================================================`);
          console.log(`  SCAN THIS QR CODE IN WHATSAPP TO LINK (OWNER BOT):`);
          console.log('======================================================');
          qrcode.generate(qr, { small: true });
          console.log('Open WhatsApp > Linked Devices > Link a Device\n');
        } else {
          console.log(`🔑 [WhatsAppBaileys:${this.tenantId}] QR code generated (accessible in Web Studio).`);
        }
      }

      if (connection === 'close') {
        this.connected = false;
        botPeerRegistry.unregisterOwnIdentity(this.tenantId);
        if (this.statusPresenceInterval) {
          clearInterval(this.statusPresenceInterval);
          this.statusPresenceInterval = null;
        }
        if (this.bufferWatchdogInterval) {
          clearInterval(this.bufferWatchdogInterval);
          this.bufferWatchdogInterval = null;
        }
        if (this.preKeyHealthInterval) {
          clearInterval(this.preKeyHealthInterval);
          this.preKeyHealthInterval = null;
        }
        this.consecutiveBufferTicks = 0;
        this.whatsappManager.setSocket(null);
        if (this.manualStopped || this.suppressCloseReconnect) {
          this.suppressCloseReconnect = false;
          return;
        }
        const statusCode = (lastDisconnect?.error as any)?.output?.statusCode;
        const disconnectMsg = String((lastDisconnect?.error as any)?.message || '');
        this.lastDisconnectCode = typeof statusCode === 'number' ? statusCode : null;
        this.lastDisconnectReason = disconnectMsg || null;
        const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
        console.log(
          `[WhatsAppBaileys:${this.tenantId}] Connection closed (status: ${statusCode}${disconnectMsg ? `, reason: ${disconnectMsg}` : ''}, waVer: ${this.lastWaVersionUsed?.join('.') || '?'}). Reconnecting: ${shouldReconnect}`
        );
        this.onConnectionChange?.({ connected: false, phone: this.getBotNumber(), error: statusCode ? String(statusCode) : undefined });

        // If requestPairingCodeForTenant() is actively driving this handshake, notify it immediately and DO NOT
        // spawn a competing background reconnect timer that fights the pairing controller!
        if (this.isPairingFlowActive) {
          if (statusCode === 405) {
            WhatsAppBaileysTransport.invalidateCachedWaVersion();
          }
          this.pairingAttemptDisconnect = {
            statusCode: typeof statusCode === 'number' ? statusCode : undefined,
            reason: disconnectMsg || undefined,
          };
          return;
        }

        if (statusCode === DisconnectReason.loggedOut) {
          this.sessionExpired = true;
          this.consecutiveReconnectFailures = 0;
          this.consecutive440Count = 0;
          this.currentPairingCode = null;
          this.pairingCodeExpiresAt = null;
          this.pairingPhone = null;
          console.warn(`⚠️ [WhatsAppBaileys:${this.tenantId}] Session expired or unlinked (401 Logged Out). Purging stale auth...`);
          this.whatsappManager.resetGroupCachesForNewAccount({ clearAutoManaged: false });
          this.purgeAuthFilesForFreshPairing(true);
          // Only auto-restart background QR listener for primary owner; subscribers stay paused cleanly until Web Studio pairing!
          if (!this.manualStopped && this.tenantId === 'owner') {
            this.reconnectTimer = setTimeout(() => this.start(), 3000);
          }
        } else if (statusCode === DisconnectReason.restartRequired) {
          // 515 Stream Restart right after entering 8-digit pairing code or scanning QR:
          // Await any in-flight creds.json flush and skip unregistered purge so brand-new pairing NEVER drops!
          this.consecutiveReconnectFailures = 0;
          this.currentPairingCode = null;
          this.pairingCodeExpiresAt = null;
          console.log(`🔄 [WhatsAppBaileys:${this.tenantId}] Pairing restart required (515). Flushing creds & completing WhatsApp link...`);
          Promise.resolve(this.lastCredsSavePromise).finally(() => {
            if (!this.manualStopped) {
              this.reconnectTimer = setTimeout(() => this.start({ skipUnregisteredPurge: true }), 700);
            }
          });
        } else if (statusCode === DisconnectReason.connectionReplaced) {
          this.consecutive440Count++;
          const backoff440Ms = Math.min(90_000, 20_000 * this.consecutive440Count) + Math.floor(Math.random() * 4000);
          console.warn(
            `⚠️ [WhatsAppBaileys:${this.tenantId}] Session conflict (440 Connection Replaced #${this.consecutive440Count}). Backing off ${Math.round(backoff440Ms / 1000)}s...`
          );
          if (!this.manualStopped) {
            this.reconnectTimer = setTimeout(() => this.start(), backoff440Ms);
          }
        } else if (statusCode === 405) {
          // 405 Connection Failure = WhatsApp rejected client version or handshake!
          // NEVER wipe creds.json; immediately invalidate cached WA version & back off progressively (no 3s IP storm!).
          WhatsAppBaileysTransport.invalidateCachedWaVersion();
          this.consecutiveReconnectFailures++;
          const backoff405Ms =
            Math.min(60_000, 5000 * Math.pow(2, Math.min(this.consecutiveReconnectFailures - 1, 4))) +
            Math.floor(Math.random() * 2000);
          console.warn(
            `⚠️ [WhatsAppBaileys:${this.tenantId}] WhatsApp rejected handshake (405 Connection Failure #${this.consecutiveReconnectFailures}). Cleared WA version cache & retrying in ${Math.round(backoff405Ms / 1000)}s...`
          );
          if (!this.manualStopped) {
            this.reconnectTimer = setTimeout(() => this.start({ forceRefreshVersion: true }), backoff405Ms);
          }
        } else if (shouldReconnect && !this.manualStopped) {
          if (statusCode === DisconnectReason.timedOut && !this.readDiskCredsState().registered) {
            this.currentPairingCode = null;
            this.pairingCodeExpiresAt = null;
            this.pairingError = 'Waqtigii pairing code-ka wuu dhammaaday — fadlan mar kale guji Soo Saar.';
            this.purgeUnregisteredAuthDir();
            // If an unregistered subscriber tenant times out on QR pairing, pause and wait for user action in Web Studio
            // rather than spinning in an infinite 408 timeout loop in the background.
            if (this.tenantId !== 'owner') {
              console.log(`⏸️ [WhatsAppBaileys:${this.tenantId}] QR pairing timed out (408). Standing by for Web Studio user action.`);
              return;
            }
          } else if (!this.readDiskCredsState().registered && this.currentPairingCode) {
            // Socket dropped before pairing finished: clear invalidated code so user doesn't type a dead code
            this.currentPairingCode = null;
            this.pairingCodeExpiresAt = null;
          }
          this.consecutiveReconnectFailures++;
          const backoffMs =
            Math.min(45_000, 3000 * Math.pow(2, Math.min(this.consecutiveReconnectFailures - 1, 4))) +
            Math.floor(Math.random() * 1500);
          this.reconnectTimer = setTimeout(() => this.start(), backoffMs);
        }
      } else if (connection === 'open') {
        const botId = this.socket?.user?.id || '';
        const botLid = (this.socket?.user as any)?.lid || '';
        const botPhone = botId.split(':')[0].split('@')[0].replace(/\D/g, '');

        // Phone-Number Lock: strictly applies to subscriber tenants with an assigned allowedPhone.
        // The server owner is the primary administrator and must NEVER be locked out of their own bot!
        if (this.tenantId !== 'owner' && this.allowedPhone && botPhone && !WhatsAppBaileysTransport.phonesMatch(this.allowedPhone, botPhone)) {
          console.error(`⛔ [Security Phone Lock:${this.tenantId}] Connected phone ${botPhone} does NOT match allowedPhone ${this.allowedPhone}! Disconnecting & purging auth.`);
          this.lastSecurityBlockReason = `Lambarka ku xidhmay (${botPhone}) kuma jiro diiwaanka akoonkan (${this.allowedPhone}).`;
          this.connected = false;
          this.currentQR = null;
          this.currentPairingCode = null;
          this.whatsappManager.setSocket(null);
          this.onConnectionChange?.({ connected: false, phone: botPhone, error: this.lastSecurityBlockReason });
          const sockToLogout = this.socket;
          this.socket = null;
          this.manualStopped = true;
          Promise.resolve(sockToLogout?.logout()).catch(() => {}).finally(() => {
            try {
              fs.rmSync(this.authDir, { recursive: true, force: true });
            } catch {}
          });
          return;
        }

        this.connected = true;
        this.sessionExpired = false;
        this.consecutiveReconnectFailures = 0;
        this.consecutive440Count = 0;
        this.lastDisconnectCode = null;
        this.lastDisconnectReason = null;
        this.currentQR = null;
        this.currentPairingCode = null;
        this.pairingCodeExpiresAt = null;
        this.pairingError = null;
        this.lastSecurityBlockReason = null;
        this.lastActivityTimestamp = Date.now();
        if (botId || botLid) {
          this.broadcast.setBotJid(botId, botLid);
          this.whatsappManager.setBotJid(botId || botLid);
        }
        this.whatsappManager.setSocket(this.socket);
        this.onConnectionChange?.({ connected: true, phone: botPhone || null });
        // Heal stale unacknowledged owner primary-phone Signal sessions on connect
        this.whatsappManager.ensureOwnerSessionHealthy(false).catch((err) => {
          console.warn(`⚠️ [WhatsAppBaileys:${this.tenantId}] Owner session health check failed:`, err?.message || err);
        });
        if (this.autoSyncContactsOnEmpty && !this.contactsResyncAttempted && this.broadcast.getContactsCount() === 0) {
          setTimeout(() => {
            if (this.connected && this.broadcast.getContactsCount() === 0) {
              this.syncContactsFromWhatsApp(true).catch(() => {});
            }
          }, 4500);
        }
        console.log(`\n✅ [WhatsAppBaileys:${this.tenantId}] Successfully connected to WhatsApp Multi-Device network!`);
        // Register our connected phone/JID/LID in the global BotPeerRegistry so two CARDOSO bots NEVER talk to each other
        botPeerRegistry.registerOwnIdentity(
          this.tenantId,
          this.socket?.user?.id,
          (this.socket?.user as any)?.lid,
          botLid,
          this.allowedPhone
        );
        // Notify WhatsApp network that companion is active/available so live status updates stream reliably
        this.socket?.sendPresenceUpdate?.('available').catch(() => {});
        // Explicitly subscribe to status@broadcast presence so WhatsApp server keeps routing status updates to companion
        this.socket?.presenceSubscribe?.('status@broadcast').catch(() => {});
        // Check phone Read-Receipts privacy setting so !info / !statusinfo warns immediately if Read Receipts are OFF
        this.statusEngine.checkReadReceiptsPrivacy(this.socket).catch(() => {});
        // Sync & persist socket.user.lid into authState.creds.me.lid if missing so Baileys 6.7.x LID replies
        // and @lid retry receipts from our own phone NEVER fail `isNodeFromMe` or crash on `me.lid.split(':')`!
        if (botLid && (this.socket as any)?.authState?.creds?.me && !(this.socket as any).authState.creds.me.lid) {
          (this.socket as any).authState.creds.me.lid = botLid;
          try {
            this.socket?.ev?.emit?.('creds.update', { me: (this.socket as any).authState.creds.me });
          } catch {}
        }

        // Flush any events buffered during initial connect/offline sync
        this.statusEngine.scheduleOfflineBufferFlush(this.socket);

        // Keep WhatsApp server prekeys topped up on connect and every 6h so recipients NEVER fail X3DH session negotiation!
        (this.socket as any)?.uploadPreKeysToServerIfRequired?.().catch(() => {});
        if (this.preKeyHealthInterval) clearInterval(this.preKeyHealthInterval);
        this.preKeyHealthInterval = setInterval(() => {
          if (this.connected && this.socket) {
            (this.socket as any)?.uploadPreKeysToServerIfRequired?.().catch(() => {});
          }
        }, 6 * 60 * 60 * 1000);
        if (typeof this.preKeyHealthInterval.unref === 'function') {
          this.preKeyHealthInterval.unref();
        }

        // Stuck-buffer watchdog: Baileys 6.7.x ev.createBufferedFunction activates ev.buffer() without auto-flush.
        // If ev.isBuffering() ever stays stuck true for 2 consecutive 2.5s ticks (~5s), force-flush immediately so
        // live incoming messages.upsert events can NEVER freeze!
        if (this.bufferWatchdogInterval) clearInterval(this.bufferWatchdogInterval);
        this.consecutiveBufferTicks = 0;
        this.bufferWatchdogInterval = setInterval(() => {
          const ev: any = (this.socket as any)?.ev;
          if (!this.connected || !ev || typeof ev.isBuffering !== 'function') {
            this.consecutiveBufferTicks = 0;
            return;
          }
          if (ev.isBuffering()) {
            this.consecutiveBufferTicks++;
            if (this.consecutiveBufferTicks >= 2) {
              this.flushStuckEventBuffer('watchdog_5s');
            }
          } else {
            this.consecutiveBufferTicks = 0;
          }
        }, 2500);
        if (typeof this.bufferWatchdogInterval.unref === 'function') {
          this.bufferWatchdogInterval.unref();
        }
        // Re-arm persisted !poll quizzes & immediately deliver any results that finished while offline/restarting
        this.whatsappManager.getPollQuiz().onTransportConnected(this);
        // Proactively warm up participating groups cache so Admin Dashboard Voice Note to Groups loads instantly!
        setTimeout(() => {
          if (this.connected && this.socket) {
            this.whatsappManager
              .listParticipatingGroupsDetailed({ forceRefresh: true, isTransportConnected: true })
              .then((res) => {
                if (res.groups.length > 0) {
                  console.log(`👥 [Groups Sync:${this.tenantId}] Cached ${res.groups.length} WhatsApp groups (${res.source}).`);
                }
              })
              .catch(() => {});
            this.whatsappManager
              .syncAllBroadcastListsFromWhatsApp()
              .then((lists) => {
                if (lists.length > 0) {
                  console.log(`📢 [Broadcast Lists Sync:${this.tenantId}] Cached ${lists.length} WhatsApp Broadcast Lists.`);
                }
              })
              .catch(() => {});
          }
        }, 3000);

        // Keep status presence subscription refreshed every 10 minutes
        if (this.statusPresenceInterval) clearInterval(this.statusPresenceInterval);
        this.statusPresenceInterval = setInterval(() => {
          if (this.connected && this.socket) {
            this.socket?.presenceSubscribe?.('status@broadcast').catch(() => {});
            this.socket?.sendPresenceUpdate?.('available').catch(() => {});
          }
        }, 10 * 60 * 1000);
      }
    });

    // ─── Contact & Chat Synchronization for Smart Broadcasting ───────────────
    const syncContactEntry = (entry: any) => {
      if (!entry) return;
      // Prefer the user's own WhatsApp profile name (notify/pushName/verifiedName) over saved phonebook nickname (entry.name)
      const profileName = entry.notify || entry.pushName || entry.verifiedName;
      const resolvedName = profileName || entry.name;
      const isProfileName = Boolean(profileName);
      const candidateIds = [entry.id, entry.lid, entry.pnJid, entry.phoneNumber]
        .filter((v): v is string => typeof v === 'string' && v.length > 0);
      // Record LID <-> PN mapping for StatusEngine when both are present on a contact/chat entry
      const lidCandidate = candidateIds.find((c) => c.endsWith('@lid'));
      const pnCandidate = candidateIds.find((c) => c.endsWith('@s.whatsapp.net'));
      if (lidCandidate && pnCandidate) {
        this.statusEngine.recordLidMapping(lidCandidate, pnCandidate);
        this.recordLidPnMapping(lidCandidate, pnCandidate);
      }
      for (const jid of candidateIds) {
        const normalizedJid = jid.includes('@') ? jid : `${jid.replace(/[^0-9]/g, '')}@s.whatsapp.net`;
        if (this.broadcast.isValidIndividualJid(normalizedJid)) {
          this.broadcast.recordContact(normalizedJid, resolvedName, false, isProfileName);
        }
      }
    };

    // Baileys multi-device emits 'messaging-history.set' with full initial sync of chats & contacts
    this.socket.ev.on('messaging-history.set', ({ chats, contacts, messages }: any) => {
      // On-demand history may carry a View-Once message we are still waiting for, fresh (<24h) statuses,
      // OR historical Broadcast List messages carrying userReceipt lists of recipients!
      if (Array.isArray(messages)) {
        for (const m of messages) {
          if (m?.key?.remoteJid === 'status@broadcast') {
            this.handleIncomingStatusMessage(m, 'history').catch(err =>
              console.error('[WhatsAppBaileys] Error processing history status message:', err)
            );
            continue;
          }
          if (this.whatsappManager.isBroadcastListJid(m?.key?.remoteJid)) {
            const receiptJids = Array.isArray(m?.userReceipt)
              ? m.userReceipt.map((r: any) => r?.userJid).filter(Boolean)
              : [];
            this.whatsappManager.recordBroadcastList(
              { id: m.key.remoteJid, recipients: receiptJids },
              receiptJids.length > 0
            );
          }
          if (m?.message && m?.key?.id && this.pendingViewOnce.has(m.key.id)) {
            this.processIncomingBaileysMessage(m, 'history').catch(err =>
              console.error('[WhatsAppBaileys] Error processing history View-Once message:', err)
            );
          }
        }
      }
      if (Array.isArray(contacts)) contacts.forEach(syncContactEntry);
      if (Array.isArray(chats)) {
        chats.forEach(syncContactEntry);
        const groupChats = chats.filter((c: any) => typeof c?.id === 'string' && c.id.endsWith('@g.us'));
        if (groupChats.length > 0) {
          this.whatsappManager.recordDiscoveredGroups(groupChats, true);
        }
        const broadcastChats = chats.filter((c: any) => this.whatsappManager.isBroadcastListJid(c?.id));
        for (const bc of broadcastChats) {
          this.whatsappManager.recordBroadcastList(bc, true);
        }
      }
      this.statusEngine.scheduleOfflineBufferFlush(this.socket);
      console.log(`📋 [Contacts Sync:${this.tenantId}] Synchronized ${this.broadcast.getContactsCount()} contacts from WhatsApp Multi-Device history!`);
    });

    this.socket.ev.on('chats.upsert', (chats: any[]) => {
      if (Array.isArray(chats)) {
        chats.forEach(syncContactEntry);
        const groupChats = chats.filter((c: any) => typeof c?.id === 'string' && c.id.endsWith('@g.us'));
        if (groupChats.length > 0) {
          this.whatsappManager.recordDiscoveredGroups(groupChats, true);
        }
        const broadcastChats = chats.filter((c: any) => this.whatsappManager.isBroadcastListJid(c?.id));
        for (const bc of broadcastChats) {
          this.whatsappManager.recordBroadcastList(bc, true);
        }
      }
    });

    this.socket.ev.on('chats.update', (updates: any[]) => {
      if (Array.isArray(updates)) {
        const groupChats = updates.filter((c: any) => typeof c?.id === 'string' && c.id.endsWith('@g.us'));
        if (groupChats.length > 0) {
          this.whatsappManager.recordDiscoveredGroups(groupChats, true);
        }
        const broadcastChats = updates.filter((c: any) => this.whatsappManager.isBroadcastListJid(c?.id));
        for (const bc of broadcastChats) {
          this.whatsappManager.recordBroadcastList(bc, true);
        }
      }
    });

    this.socket.ev.on('groups.upsert', (groups: any[]) => {
      if (Array.isArray(groups) && groups.length > 0) {
        this.whatsappManager.recordDiscoveredGroups(groups, true);
      }
    });

    this.socket.ev.on('groups.update', (updates: any[]) => {
      if (Array.isArray(updates) && updates.length > 0) {
        for (const u of updates) {
          if (u?.id) this.groupMetadataCache.delete(String(u.id));
        }
        this.whatsappManager.recordDiscoveredGroups(updates, true);
      }
    });

    this.socket.ev.on('contacts.upsert', (contacts: any[]) => {
      if (Array.isArray(contacts)) contacts.forEach(syncContactEntry);
    });

    this.socket.ev.on('contacts.update', (updates: any[]) => {
      if (Array.isArray(updates)) updates.forEach(syncContactEntry);
    });

    this.socket.ev.on('lid-mapping.update', ({ lid, pn }) => {
      const lidJid = lid ? (lid.includes('@') ? lid : `${lid}@lid`) : '';
      const pnJid = pn ? (pn.includes('@') ? pn : `${pn}@s.whatsapp.net`) : '';
      if (lidJid && pnJid) {
        this.statusEngine.recordLidMapping(lidJid, pnJid);
        this.recordLidPnMapping(lidJid, pnJid, false);
      }
      if (pnJid && this.broadcast.isValidIndividualJid(pnJid)) {
        const existingName = lidJid ? this.broadcast.getContactName(lidJid) : undefined;
        this.broadcast.recordContact(pnJid, existingName, false, Boolean(existingName));
      }
    });

    // ─── Incoming Call Handler (Configurable Auto-reject & Voice Redirect) ──────
    this.socket.ev.on('call', async (calls) => {
      for (const call of calls) {
        if (call.status === 'offer') {
          console.log(`\n📞 [Incoming Call] Wicitaan laga helay: ${call.from} (ID: ${call.id})`);
          const callerPhone = call.from.split('@')[0].split(':')[0].replace(/\D/g, '');
          if (this.whatsappManager?.isAIDisabledForNumber(callerPhone)) {
            console.log(`📞 [Incoming Call Allowed] Wicitaanka ${callerPhone} lama jarin sababtoo ah AI-ga ayaa laga xidhay (!off).`);
            continue;
          }
          const shouldReject = this.whatsappManager ? this.whatsappManager.shouldRejectCall(callerPhone) : false;
          if (!shouldReject) {
            console.log(`📞 [Incoming Call Allowed] Wicitaanka ${callerPhone} waa loo ogolaaday sababtoo ah Call Reject kuma saarna.`);
            continue;
          }

          try {
            // 1. Gracefully reject the incoming call
            await this.socket?.rejectCall(call.id, call.from);

            if (this.isReachout463Paused()) {
              console.log(`🛑 [Anti-Ban 463:${this.tenantId}] Call from +${callerPhone} rejected without sending cold auto-DM (463 cooldown active).`);
              continue;
            }

            // 2. Prepare friendly redirect message
            const callNotice = `Waan ka xumahay walaal, ma qaban karo wicitaan toos ah hadda. 📵\nFadlan iigu soo duub *Cod (Voice Note)* su'aashaada, aniguna isla markiiba cod baan kuugu soo jawaabayaa! 🎙️✨`;

            // 3. Synthesize natural Somali voice note so the user hears voice immediately
            try {
              const voiceResult = await VoiceReplyService.synthesizeVoice(callNotice, 'so', {
                speaker: VoiceReplyService.getDefaultSpeaker(this.tenantId),
                humanMaster: true,
              });
              if (voiceResult) {
                await this.sendMedia(call.from, {
                  type: 'audio',
                  dataBuffer: voiceResult.buffer,
                  mimeType: voiceResult.mimeType || 'audio/ogg; codecs=opus',
                  ptt: true,
                  seconds: voiceResult.seconds,
                  waveform: voiceResult.waveform,
                });
              }
            } catch (vErr) {
              console.warn('[WhatsAppBaileys] Voice synthesis for call redirect failed:', vErr);
            }

            // 4. Also send text notice
            await this.sendMessage(call.from, callNotice);
            console.log(`✅ [Call Handled] Qofkii soo wacay (+${callerPhone}) waa laga xidhay, waxaana loo diray cod iyo qoraal codsanaya Voice Note!`);
          } catch (err) {
            console.error('[WhatsAppBaileys] Error handling call:', err);
          }
        }
      }
    });

    // ─── View-Once (1️⃣) raw stanza hook ─────────────────────────────────────
    // WhatsApp delivers View-Once media to linked devices as <unavailable type="view_once"/>
    // WITHOUT an <enc> payload. Baileys skips the retry receipt for these, so we send one
    // ourselves (with pre-keys) asking the sender's device to re-encrypt it for this device.
    const rawWs: any = (this.socket as any).ws;
    rawWs?.on?.('CB:message', (node: any) => {
      try {
        const unavailable = getBinaryNodeChild(node, 'unavailable');
        const enc = getBinaryNodeChild(node, 'enc');
        const unavailType = String(unavailable?.attrs?.type || '');
        if (unavailable && !enc && /^view_once/i.test(unavailType)) {
          console.log(`👁️‍🗨️ [View-Once Stanza] type=${unavailType} id=${node.attrs?.id} from=${node.attrs?.from} — codsanaya retry + resend...`);
          const sock: any = this.socket;
          if (sock?.sendRetryRequest) {
            Promise.resolve(sock.sendRetryRequest(node, true)).catch((e: any) =>
              console.warn(`[WhatsAppBaileys] View-Once retry request failed: ${e?.message}`)
            );
          }
        }
      } catch (err: any) {
        console.warn(`[WhatsAppBaileys] CB:message hook error: ${err?.message}`);
      }
    });

    // ─── Status View Receipts & Broadcast List Recipient Auto-Sync ───────────
    this.socket.ev.on('message-receipt.update', (receipts) => {
      for (const item of receipts) {
        if (item.key?.remoteJid === 'status@broadcast' && item.receipt?.userJid) {
          const statusId = item.key.id || '';
          const viewerJid = item.receipt.userJid;
          const readTimestamp = item.receipt.readTimestamp || (item.receipt as any).receiptTimestamp;

          const result = this.whatsappManager.recordStatusView(statusId, viewerJid, readTimestamp);
          if (result.recorded) {
            console.log(`👁️ [Status View] Qof ayaa daawatay status-kaaga: ${result.viewerName || viewerJid} (Wadarta: ${result.count})`);
          }
        } else if (this.whatsappManager.isBroadcastListJid(item.key?.remoteJid) && item.receipt?.userJid) {
          const listJid = item.key.remoteJid!;
          const memberJid = item.receipt.userJid;
          const added = this.whatsappManager.recordBroadcastListRecipient(listJid, memberJid, true);
          if (added) {
            const count = this.whatsappManager.getBroadcastList(listJid)?.recipients.length || 0;
            console.log(`📢 [Broadcast List Sync] Waxaa la diiwaangeliyay xubin cusub (${memberJid}) -> ${listJid} (Wadarta: ${count})`);
          }
        }
      }
    });

    // ─── Listen for Phone-Side Status & Message Deletions ────────────────────
    this.socket.ev.on('messages.delete', async (item: any) => {
      try {
        const keys = Array.isArray(item?.keys) ? item.keys : [item?.key].filter(Boolean);
        for (const k of keys) {
          const isStatus = k?.remoteJid === 'status@broadcast';
          const id = k?.id;
          if (id && (isStatus || this.whatsappManager.hasPostedStatus(id))) {
            console.log(`🗑️ [Phone Status Delete Detected] User manually deleted status ${id} on phone. Propagating delete to all contacts...`);
            await this.whatsappManager.deleteStatusById(id, { fromPhone: true });
          }
        }
      } catch (err: any) {
        console.warn(`[WhatsAppBaileys] Error handling messages.delete: ${err?.message}`);
      }
    });

    this.socket.ev.on('messages.update', async (updates: any[]) => {
      try {
        for (const update of updates) {
          const id = update?.key?.id;
          const isRevoke = update?.update?.message === null || (update?.update as any)?.messageStubType === proto.WebMessageInfo.StubType.REVOKE;
          if (id && isRevoke && (update?.key?.remoteJid === 'status@broadcast' || this.whatsappManager.hasPostedStatus(id))) {
            console.log(`🗑️ [Status Revoke Detected] Status ${id} was revoked. Ensuring delete is propagated to all contacts...`);
            await this.whatsappManager.deleteStatusById(id, { fromPhone: true });
          }
          // Fallback poll vote capture if Baileys delivers pollUpdates via messages.update
          const pollUpdates = (update?.update as any)?.pollUpdates;
          if (id && Array.isArray(pollUpdates) && pollUpdates.length > 0 && this.whatsappManager.getPollQuiz().isTrackedPollMessage(id)) {
            for (const pu of pollUpdates) {
              if (!pu?.vote) continue;
              const syntheticMsg = {
                key: pu.pollUpdateMessageKey || update.key,
                message: {
                  pollUpdateMessage: {
                    pollCreationMessageKey: { id, remoteJid: update?.key?.remoteJid, participant: update?.key?.participant },
                    vote: pu.vote,
                    senderTimestampMs: pu.senderTimestampMs,
                  },
                },
              };
              await this.handleIncomingPollUpdate(syntheticMsg).catch(() => {});
            }
          }
        }
      } catch (err: any) {
        console.warn(`[WhatsAppBaileys] Error handling messages.update: ${err?.message}`);
      }
    });

    // ─── Group Participants Updates (Auto-Welcome / Auto-Guard / Views Group Auto-Capture) ───
    this.socket.ev.on('group-participants.update', async ({ id, participants, action }: any) => {
      try {
        if (id) this.groupMetadataCache.delete(String(id));
        if (action === 'add') {
          if (this.whatsappManager.isAutoGroupManaged(id)) {
            await this.whatsappManager.handleAutoWelcome(id, participants, this);
          }
          if (this.onGroupParticipantsAdd && Array.isArray(participants) && participants.length > 0) {
            await this.onGroupParticipantsAdd(id, participants);
          }
        }
      } catch (err: any) {
        console.warn(`[WhatsAppBaileys] Error handling group-participants.update: ${err?.message}`);
      }
    });

    // Track live WhatsApp typing indicators (`composing`) so MessageRouter waits naturally
    // while a human is still typing their 2nd message in a burst instead of interrupting mid-thought!
    this.socket.ev.on('presence.update', ({ id, presences }: any) => {
      try {
        if (!id || !presences || !this.typingHandler) return;
        const resolvedChatId = String(id).endsWith('@lid')
          ? (this.lidToPnMap.get(String(id)) || String(id))
          : String(id);
        for (const [participantJid, info] of Object.entries(presences as Record<string, any>)) {
          if (info?.lastKnownPresence === 'composing') {
            const resolvedSender = String(participantJid).endsWith('@lid')
              ? (this.lidToPnMap.get(String(participantJid)) || String(participantJid))
              : String(participantJid);
            this.typingHandler(resolvedChatId, resolvedSender);
          }
        }
      } catch {}
    });

    this.socket.ev.on('messages.upsert', async ({ messages, type }) => {
      const nowSec = Math.floor(Date.now() / 1000);
      const upsertTasks: Promise<void>[] = [];

      for (const msg of messages) {
        if (!msg?.key) continue;

        // ─── WhatsApp Status (Story) Dedicated Handler ───────────────────────
        // Stories arrive under remoteJid === 'status@broadcast'.
        // Route them immediately to handleIncomingStatusMessage so they are
        // NEVER dropped by chat timestamp filters, View-Once stubs, or processedMessageIds!
        if (msg.key.remoteJid === 'status@broadcast') {
          try {
            await this.handleIncomingStatusMessage(msg, type);
          } catch (err: any) {
            console.error('[WhatsAppBaileys] Error handling status@broadcast:', err);
          }
          continue;
        }

        // 0. Live WhatsApp Poll Vote Capture (for timed `!poll +mawduuc` quiz sessions)
        // Must run BEFORE `botStartTime` and `type !== 'notify'` / `fromMe` skips so votes cast
        // during a brief server restart or from ANY device/member are ALWAYS captured!
        try {
          const handledPollVote = await this.handleIncomingPollUpdate(msg);
          if (handledPollVote) continue;
        } catch (pollErr: any) {
          console.warn('[WhatsAppBaileys] Error handling pollUpdateMessage:', pollErr?.message || pollErr);
        }

        // Drop non-status messages sent before this bot run began (prevents executing old backlogged commands on startup).
        const ts = WhatsAppBaileysTransport.toNumber(msg.messageTimestamp);
        if (ts > 0 && ts < this.botStartTime - 5) {
          if (msg.key?.id) this.processedMessageIds.add(msg.key.id);
          continue;
        }

        // 1. Primary phone answered our placeholder-resend (PDO) request → decode the real message(s)
        const resent = this.extractPdoResendMessages(msg);
        for (const recovered of resent) {
          console.log(`📥 [PDO Resend] Taleefanka ayaa dib u soo diray fariin (id=${recovered?.key?.id}).`);
          try {
            await this.processIncomingBaileysMessage(recovered, 'pdo');
          } catch (err) {
            console.error('[WhatsAppBaileys] Error processing PDO resend message:', err);
          }
        }

        // 2. 'append' batches (offline / buffered events) are only accepted when they are
        //    recent incoming messages, a pending View-Once, OR a live fromMe Broadcast List command
        //    (WhatsApp Multi-Device often syncs phone-sent Broadcast List commands via 'append').
        if (type !== 'notify') {
          const id = msg.key?.id || '';
          const isRecent = ts > 0 && nowSec - ts <= 300;
          const isPending = Boolean(id && this.pendingViewOnce.has(id));
          const isFreshBroadcastListCmd =
            this.whatsappManager.isBroadcastListJid(msg.key?.remoteJid) &&
            ts >= this.botStartTime - 5 &&
            (ts === 0 || nowSec - ts <= 60);
          if (!isFreshBroadcastListCmd && (msg.key?.fromMe || !(isRecent || isPending))) continue;
        }

        // Dispatch concurrently within the batch so 2+ rapid messages enter MessageRouter's burst combiner together
        // instead of blocking message #2 behind message #1's burst timer + AI call!
        upsertTasks.push(
          this.processIncomingBaileysMessage(msg, type).catch((err) => {
            console.error('[WhatsAppBaileys] Error processing message:', err);
          })
        );
      }
      if (upsertTasks.length > 0) {
        await Promise.all(upsertTasks);
      }
    });
  }

  /**
   * Captures and decrypts incoming WhatsApp `pollUpdateMessage` payloads for active `!poll` quiz sessions.
   */
  private async handleIncomingPollUpdate(msg: any): Promise<boolean> {
    const rawMsg = msg?.message;
    if (!rawMsg) return false;

    const pollUpdate =
      rawMsg.pollUpdateMessage ||
      rawMsg.ephemeralMessage?.message?.pollUpdateMessage ||
      rawMsg.deviceSentMessage?.message?.pollUpdateMessage ||
      rawMsg.viewOnceMessage?.message?.pollUpdateMessage ||
      rawMsg.viewOnceMessageV2?.message?.pollUpdateMessage;

    if (!pollUpdate?.pollCreationMessageKey?.id || !pollUpdate?.vote) {
      return false;
    }

    const pollMsgId = String(pollUpdate.pollCreationMessageKey.id);
    const quizService = this.whatsappManager.getPollQuiz();
    if (!quizService.isTrackedPollMessage(pollMsgId)) {
      return true;
    }

    const botPnRaw = this.socket?.user?.id || '';
    const botLidRaw =
      (this.socket?.user as any)?.lid ||
      (this.socket as any)?.authState?.creds?.me?.lid ||
      '';
    const botPnJid = botPnRaw ? jidNormalizedUser(botPnRaw) : '';
    const botLidJid = botLidRaw ? jidNormalizedUser(botLidRaw) : '';

    const voterCandidates: string[] = [];
    if (msg.key?.fromMe) {
      if (botPnJid) voterCandidates.push(botPnJid);
      if (botLidJid) voterCandidates.push(botLidJid);
    } else {
      for (const c of [
        msg.key?.participant,
        (msg.key as any)?.participantPn,
        (msg.key as any)?.senderPn,
        (msg.key as any)?.participantLid,
        msg.participant,
        msg.key?.remoteJid,
      ]) {
        if (c && !String(c).endsWith('@g.us')) {
          voterCandidates.push(String(c));
        }
      }
    }

    // Resolve real phone number (PN) when voter arrived as a @lid
    let resolvedPhone = '';
    const directPn = voterCandidates.find((j) => j.endsWith('@s.whatsapp.net'));
    if (directPn) {
      resolvedPhone = directPn.split('@')[0].split(':')[0].replace(/\D/g, '');
    } else {
      const lidCandidate = voterCandidates.find((j) => j.endsWith('@lid'));
      if (lidCandidate && (this.socket as any)?.signalRepository?.lidMapping?.getPNForLID) {
        try {
          const pnJid = await (this.socket as any).signalRepository.lidMapping.getPNForLID(lidCandidate);
          if (pnJid && !String(pnJid).endsWith('@lid')) {
            resolvedPhone = String(pnJid).split('@')[0].split(':')[0].replace(/\D/g, '');
            if (resolvedPhone) {
              voterCandidates.push(`${resolvedPhone}@s.whatsapp.net`);
            }
          }
        } catch {}
      }
    }

    const contactLookupJid = resolvedPhone ? `${resolvedPhone}@s.whatsapp.net` : voterCandidates[0] || '';
    const savedContactName = contactLookupJid ? this.broadcast.getContactName(contactLookupJid) : undefined;
    const voterName = (msg.pushName || savedContactName || '').trim() || undefined;

    const creatorCandidates: string[] = [];
    if (pollUpdate.pollCreationMessageKey.participant) {
      creatorCandidates.push(String(pollUpdate.pollCreationMessageKey.participant));
    }
    if (botPnJid) creatorCandidates.push(botPnJid);
    if (botLidJid) creatorCandidates.push(botLidJid);

    const tsRaw = pollUpdate.senderTimestampMs;
    const timestampMs =
      typeof tsRaw === 'number'
        ? tsRaw
        : typeof tsRaw?.toNumber === 'function'
          ? tsRaw.toNumber()
          : Date.now();

    const rec = quizService.handleEncryptedPollUpdate({
      pollMsgId,
      vote: pollUpdate.vote,
      voterJids: voterCandidates,
      voterPhone: resolvedPhone || undefined,
      voterName,
      pollCreatorCandidates: creatorCandidates,
      timestampMs,
    });

    if (rec.recorded) {
      console.log(
        `🗳️ [PollQuiz:${this.tenantId}] Recorded vote on Q#${(rec.questionIndex ?? 0) + 1} by ${voterName || resolvedPhone || voterCandidates[0]} (choice=${JSON.stringify(rec.selectedIndices)})`
      );
    }
    return true;
  }

  /** Converts number / Long / string timestamps to a plain number (seconds). */
  private static toNumber(value: any): number {
    if (value == null) return 0;
    let n = 0;
    if (typeof value === 'number') n = value;
    else if (typeof value?.toNumber === 'function') n = value.toNumber();
    else {
      const parsed = Number(value);
      n = Number.isFinite(parsed) ? parsed : 0;
    }
    // If timestamp was provided in milliseconds (e.g. > 1e11), normalize down to seconds
    if (n > 1e11) n = Math.floor(n / 1000);
    return n;
  }

  /** Decodes PEER_DATA_OPERATION placeholder-resend responses into full WebMessageInfo objects. */
  private extractPdoResendMessages(msg: any): any[] {
    const results =
      msg?.message?.protocolMessage?.peerDataOperationRequestResponseMessage?.peerDataOperationResult || [];
    const out: any[] = [];
    for (const r of results) {
      const bytes = r?.placeholderMessageResendResponse?.webMessageInfoBytes;
      if (!bytes) continue;
      try {
        out.push(proto.WebMessageInfo.decode(bytes));
      } catch (err: any) {
        console.warn(`[WhatsAppBaileys] Failed decoding PDO webMessageInfoBytes: ${err?.message}`);
      }
    }
    return out;
  }

  private isSelfChat(chatId: string): boolean {
    const num = chatId.split('@')[0].split(':')[0];
    const botNum = this.getBotNumber();
    const botLid = ((this.socket?.user as any)?.lid || '').split(':')[0].split('@')[0];
    return Boolean(num && ((botNum && num === botNum) || (botLid && num === botLid)));
  }

  /**
   * A View-Once stub (<unavailable type="view_once"/>) arrived without content.
   * Wait for the retry / phone resend to deliver the real message; if WhatsApp never
   * releases it to this linked device, reply helpfully instead of staying silent.
   */
  private handleViewOnceStub(msg: any): void {
    const id: string = msg.key?.id || '';
    if (!id || this.processedMessageIds.has(id) || this.pendingViewOnce.has(id)) return;

    const chatId: string = msg.key.remoteJid || '';
    const isGroup = chatId.endsWith('@g.us');
    const fromMe = Boolean(msg.key.fromMe);
    console.log(`\n👁️‍🗨️ [View-Once 1️⃣ Stub] Fariin hal-mar-la-arko ayaa timid (id=${id}, chat=${chatId}). Waxaa la sugayaa in dib loo soo diro...`);

    // Ask the primary phone again via placeholder resend AND on-demand history sync
    const sock: any = this.socket;
    if (sock?.requestPlaceholderResend) {
      Promise.resolve(
        sock.requestPlaceholderResend({ remoteJid: chatId, fromMe, id, participant: msg.key.participant || undefined })
      ).catch(() => {});
    }
    if (sock?.fetchMessageHistory) {
      const ts = WhatsAppBaileysTransport.toNumber(msg.messageTimestamp) * 1000 || Date.now();
      Promise.resolve(
        sock.fetchMessageHistory(2, msg.key, ts)
      ).catch(() => {});
    }

    const timer = setTimeout(() => {
      this.pendingViewOnce.delete(id);
      if (this.processedMessageIds.has(id)) return;
      console.warn(`⚠️ [View-Once 1️⃣] WhatsApp ma u oggolaan linked device-ka inuu furo fariinta (id=${id}).`);
      // Groups: stay quiet (we cannot know whether the bot was addressed). Host's own outgoing
      // View-Once to other people must never trigger a reply in that person's chat.
      if (isGroup) return;
      if (fromMe && !this.isSelfChat(chatId)) return;
      this.sendViewOnceFallback(chatId, id).catch(err =>
        console.error('[WhatsAppBaileys] View-Once fallback reply failed:', err)
      );
    }, 12000);

    this.pendingViewOnce.set(id, timer);
  }

  /** Natural Somali voice (or text) reply asking the user to resend View-Once media normally. */
  private async sendViewOnceFallback(chatId: string, messageId?: string): Promise<void> {
    if (messageId) {
      if (this.viewOnceFallbackSent.has(messageId)) return;
      this.viewOnceFallbackSent.add(messageId);
      if (this.viewOnceFallbackSent.size > 300) {
        const oldest = this.viewOnceFallbackSent.values().next().value;
        if (oldest) this.viewOnceFallbackSent.delete(oldest);
      }
    }

    const notice =
      'Walaal, codadka ama sawirrada *View Once (1️⃣)* waxaa xannibay amniga WhatsApp-ka si aan aaladaha ku xiran toos ugu furin. 🔒\n\n' +
      'Si aan isla markiiba uga jawaabo, labadan midkood samee:\n' +
      '• *Swipe/Reply ku qabo:* Codkaaga uun reply u dheh, WhatsApp-kuna toos buu ii soo fasaxayaa! 💬\n' +
      '• *Cod Caadi ah:* Ii soo duub cod adigoon taaban astaanta (1️⃣) — isla markiiba cod baan kuugu soo jawaabayaa! 🎙️✨';

    let voiceSent = false;
    try {
      const voice = await VoiceReplyService.synthesizeVoice(notice, 'so', {
        speaker: VoiceReplyService.getDefaultSpeaker(this.tenantId),
        humanMaster: true,
      });
      if (voice) {
        voiceSent = await this.sendMedia(chatId, {
          type: 'audio',
          dataBuffer: voice.buffer,
          mimeType: voice.mimeType || 'audio/ogg; codecs=opus',
          ptt: true,
          seconds: voice.seconds,
          waveform: voice.waveform,
        }, messageId ? { replyToMessageId: messageId } : undefined);
      }
    } catch (vErr: any) {
      console.warn(`[WhatsAppBaileys] View-Once fallback voice synthesis failed: ${vErr?.message}`);
    }
    if (!voiceSent) {
      await this.sendMessage(chatId, notice, messageId ? { replyToMessageId: messageId } : undefined);
    }
    console.log(`📨 [View-Once 1️⃣] Qofka waxaa loo diray jawaab ku saabsan fariinta hal-mar-la-arko.`);
  }

  /**
   * Dedicated, unblockable handler for all WhatsApp Status (Story) events.
   * Delegates cleanly to the from-scratch `StatusEngineService` (single source of truth).
   */
  public async handleIncomingStatusMessage(msg: any, source: string): Promise<void> {
    await this.statusEngine.handleStatusUpsert(msg, source, this.socket);
  }

  private async processIncomingBaileysMessage(msg: any, source: string): Promise<void> {
    if (!msg?.key) return;

    // View-Once stub or undecrypted CIPHERTEXT stub without content
    if (!msg.message) {
      if ((msg.key as any)?.isViewOnce) {
        this.handleViewOnceStub(msg);
        return;
      }
      const stubType = (msg as any)?.messageStubType;
      const remoteJid = String(msg.key.remoteJid || '');
      if (
        stubType === proto.WebMessageInfo.StubType.CIPHERTEXT &&
        remoteJid &&
        remoteJid !== 'status@broadcast' &&
        !msg.key.fromMe
      ) {
        const msgId = String(msg.key.id || '');
        const stubParams = Array.isArray((msg as any)?.messageStubParameters)
          ? (msg as any).messageStubParameters.join('; ')
          : 'CIPHERTEXT';
        console.warn(`🔐 [DM Decrypt Retry:${this.tenantId}] Message ${msgId} from ${remoteJid} failed decryption (${stubParams}). Requesting fast prekey retry...`);
        this.recordDmTrace('ciphertext_fail', remoteJid, `Decrypt failed (${stubParams.slice(0, 80)})`, msgId);
        errorLogService.record(
          `WhatsAppBaileys:${this.tenantId}:decrypt`,
          new Error(`DM CIPHERTEXT from ${remoteJid}: ${stubParams}`),
          'warn'
        );

        // Trigger immediate prekey retry (forceIncludeKeys=true) using cached raw stanza so new/desynced senders
        // re-encrypt on attempt #1 instead of waiting for Baileys' 5s placeholder sleep without prekeys!
        const cachedRaw = msgId ? this.rawDmStanzas.get(msgId) : undefined;
        const sock: any = this.socket;
        if (cachedRaw?.node && msgId && !this.dmFastRetriedIds.has(msgId) && typeof sock?.sendRetryRequest === 'function') {
          this.dmFastRetriedIds.add(msgId);
          if (this.dmFastRetriedIds.size > 500) {
            const oldest = this.dmFastRetriedIds.values().next().value;
            if (oldest) this.dmFastRetriedIds.delete(oldest);
          }
          Promise.resolve(sock.sendRetryRequest(cachedRaw.node, true)).catch((e: any) => {
            console.warn(`⚠️ [DM Decrypt Retry:${this.tenantId}] Fast prekey retry failed for ${msgId}: ${e?.message || e}`);
          });
        }
      }
      return;
    }

    if (msg.key.id && this.processedMessageIds.has(msg.key.id)) return;

    const rawChatId = msg.key.remoteJid || '';
    const isGroup = rawChatId.endsWith('@g.us');
    const isBroadcastList = this.whatsappManager.isBroadcastListJid(rawChatId);

    // Record any bidirectional LID <-> PN metadata delivered by WhatsApp on this message
    if (!isGroup && rawChatId.endsWith('@lid')) {
      this.recordLidPnMapping(rawChatId, (msg.key as any)?.senderPn || (msg.key as any)?.remoteJidAlt);
    } else if (!isGroup && rawChatId.endsWith('@s.whatsapp.net') && (msg.key as any)?.senderLid) {
      this.recordLidPnMapping((msg.key as any)?.senderLid, rawChatId);
    } else if (isGroup && msg.key.participant?.endsWith('@lid') && (msg.key as any)?.participantPn) {
      this.recordLidPnMapping(msg.key.participant, (msg.key as any)?.participantPn);
    }

    // CRITICAL FIX FOR NEWLY LINKED SUBSCRIBERS (WhatsApp LID rollout + Baileys 6.7.9):
    // When a private 1-on-1 DM arrives as `...@lid`, resolve its real PN JID (`...@s.whatsapp.net`)
    // immediately so replies use Baileys' battle-tested PN Signal path (never crashing on `me.lid.split(':')`
    // or silently dropping un-sessioned `@lid` targets!).
    const chatId =
      !isGroup && !isBroadcastList && rawChatId !== 'status@broadcast' && rawChatId.endsWith('@lid')
        ? await this.resolveDeliverableChatId(rawChatId, msg.key)
        : rawChatId;

    if (isGroup) {
      this.whatsappManager.recordDiscoveredGroup({ id: chatId }, false);
    } else if (isBroadcastList) {
      const receiptJids = Array.isArray((msg as any).userReceipt)
        ? (msg as any).userReceipt.map((r: any) => r?.userJid).filter(Boolean)
        : [];
      this.whatsappManager.recordBroadcastList(
        { id: chatId, recipients: receiptJids },
        receiptJids.length > 0
      );
    }
    const senderId = isGroup
      ? (msg.key.participant || msg.participant || rawChatId)
      : chatId;
    const nowSec = Math.floor(Date.now() / 1000);
    const msgTimestamp = WhatsAppBaileysTransport.toNumber(msg.messageTimestamp);

    // ─── Drop Historical Messages & Commands on Startup ───────────────────────
    // When the bot boots up, WhatsApp Multi-Device sends backlogged/unread chat messages.
    // If an owner message (fromMe: true) or command was sent before this bot run started
    // (or is older than 90s), NEVER execute it! This prevents re-posting old deleted statuses
    // or re-triggering past commands (e.g. !status, !deletestatus) from chat history.
    if (chatId !== 'status@broadcast') {
      const isHistoricalOwnerMsg = Boolean(msg.key?.fromMe) && (
        (msgTimestamp > 0 && msgTimestamp < this.botStartTime - 10) ||
        (msgTimestamp > 0 && nowSec - msgTimestamp > 90)
      );
      if (isHistoricalOwnerMsg) {
        if (msg.key?.id) this.processedMessageIds.add(msg.key.id);
        console.log(`⏳ [Historical Command Ignored] Skipped stale fromMe message (${msg.key?.id}, age: ${nowSec - msgTimestamp}s) to prevent re-executing old commands on startup.`);
        return;
      }

      // Also ignore any management/prefix commands from any user that are older than 180s on connect
      if (msgTimestamp > 0 && nowSec - msgTimestamp > 180) {
        if (msg.key?.id) this.processedMessageIds.add(msg.key.id);
        return;
      }
    }

    // Cache raw message so we can safely quote it in replies AND recover View Once media when quoted
    // (Never cache status@broadcast messages so Baileys retry handler cannot re-relay status without statusJidList)
    if (msg.key?.id && chatId !== 'status@broadcast') {
      this.rawMessages.set(msg.key.id, msg);
      if (this.rawMessages.size > 1000) {
        const oldest = this.rawMessages.keys().next().value;
        if (oldest) this.rawMessages.delete(oldest);
      }
    }

    // ─── WhatsApp Status (Story) Handling & Auto-View Status ─────────────────
    if (chatId === 'status@broadcast') {
      await this.handleIncomingStatusMessage(msg, source);
      return;
    }

    // Always record sender WhatsApp profile pushName and real phone JID (senderPn / participantPn)
    if (!msg.key.fromMe) {
      const targetProfileJid = isGroup ? (msg.key.participant || '') : chatId;
      if (msg.pushName && this.broadcast.isValidIndividualJid(targetProfileJid)) {
        this.broadcast.recordContact(targetProfileJid, msg.pushName, false, true);
      }
      const realPnJid = (msg.key as any)?.senderPn || (msg.key as any)?.participantPn;
      if (realPnJid && this.broadcast.isValidIndividualJid(realPnJid)) {
        this.broadcast.recordContact(realPnJid, msg.pushName, false, Boolean(msg.pushName));
      }
    }

    // ─── Unwrap View Once ("one-click" 1️⃣), Ephemeral & Detect Message Type ──
    const unwrapped = MediaProcessorService.unwrapMessage(msg.message);
    const innerMsg = unwrapped.message;

    // Anti-Delete / Ghost message capture for groups (Delete for Everyone)
    const revokeProto = msg.message?.protocolMessage || (innerMsg as any)?.protocolMessage;
    if (revokeProto?.type === proto.Message.ProtocolMessage.Type.REVOKE && revokeProto.key?.id) {
      this.whatsappManager.recordRevocation(chatId, revokeProto.key.id);
      return;
    }

    const msgType = unwrapped.msgType;
    const isViewOnce = unwrapped.isViewOnce || Boolean((msg.key as any)?.isViewOnce);
    const isAudio = unwrapped.mediaKind === 'audio';
    const isImage = unwrapped.mediaKind === 'image';
    const isVideo = unwrapped.mediaKind === 'video';
    const isDocument = unwrapped.mediaKind === 'document';
    const isMedia = Boolean(unwrapped.mediaKind);

    // Extract clean text from text, extended text, or media caption
    const text =
      innerMsg.conversation ||
      innerMsg.extendedTextMessage?.text ||
      innerMsg.imageMessage?.caption ||
      innerMsg.videoMessage?.caption ||
      innerMsg.documentMessage?.caption ||
      (isAudio ? (isViewOnce ? '🎙️ [View Once Voice Note]' : '🎙️ [Voice Note]') : '') ||
      '';

    // Ingest native WhatsApp shared contact cards (Share Contacts via WhatsApp)
    if (innerMsg.contactMessage?.vcard) {
      const res = this.broadcast.importFromText(innerMsg.contactMessage.vcard);
      console.log(`👤 [WhatsApp Contact Shared]: Processed vCard (${res.added} new added).`);
    }
    if (innerMsg.contactsArrayMessage?.contacts) {
      let totalAdded = 0;
      for (const c of innerMsg.contactsArrayMessage.contacts) {
        if (c.vcard) {
          const res = this.broadcast.importFromText(c.vcard);
          totalAdded += res.added;
        }
      }
      console.log(`👥 [WhatsApp Contacts Shared]: Processed contacts batch (${totalAdded} new added).`);
    }

    // Skip completely empty non-media messages
    if (!text.trim() && !isMedia && !innerMsg.contactMessage && !innerMsg.contactsArrayMessage) return;

    // Real content arrived → mark processed (dedupes PDO path vs. Baileys re-emit) & cancel View-Once wait
    if (msg.key.id) {
      this.processedMessageIds.add(msg.key.id);
      if (this.processedMessageIds.size > 2000) {
        const oldest = this.processedMessageIds.values().next().value;
        if (oldest) this.processedMessageIds.delete(oldest);
      }
      const pendingTimer = this.pendingViewOnce.get(msg.key.id);
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        this.pendingViewOnce.delete(msg.key.id);
        console.log(`✅ [View-Once 1️⃣] Fariintii hal-mar-la-arko si guul leh ayaa loo helay (source=${source})!`);
      }
      // NOTE: Do NOT mark the message as "Seen" (blue ticks) prematurely here!
      // Read receipts are sent inside sendMessage() / sendMedia() ONLY when the bot actually replies,
      // so ignored, silenced ([SILENCE]), blocked, or failed messages never "Seen-zone" the sender
      // and never erase unread badges on the owner's/subscriber's phone!

      // Record in group message cache for Anti-Delete / Ghost Hunter
      if (isGroup && text.trim()) {
        const senderJid = msg.key.participant || msg.participant || (msg.key as any)?.senderPn || chatId;
        this.whatsappManager.recordIncomingGroupMessage(chatId, msg.key.id, senderJid, text.trim());
      }
    }

    // ─── Log incoming message ─────────────────────────────────────────────────
    const mediaTag = isViewOnce ? '(VIEW-ONCE 1️⃣ MEDIA) ' : isMedia ? '(MEDIA) ' : '';
    if (isBroadcastList) {
      console.log(`\n📢 [Broadcast List ${mediaTag}Message:${this.tenantId}] "${text || msgType}" | List ID: ${chatId}`);
    } else if (isGroup) {
      console.log(`\n📩 [Group ${mediaTag}Message:${this.tenantId}] "${text || msgType}" | Group ID: ${chatId} | Qofka: ${senderId}`);
    } else {
      console.log(`\n📩 [Private ${mediaTag}Message:${this.tenantId}] "${text || msgType}" | Laga soo diray: ${senderId}`);
    }

    // ─── Download & encode media (including View Once 1️⃣) to base64 for Gemini ─
    // Skip downloading stickers — user rule: never reply with text to stickers!
    const isIncomingSticker = unwrapped.msgType === 'stickerMessage' || unwrapped.baileysMediaType === 'sticker';
    let mediaAttachment: { type: 'image' | 'audio' | 'document' | 'video'; mimeType: string; dataBase64: string; fileName?: string; isViewOnce?: boolean } | undefined;
    if (!isIncomingSticker && isMedia && unwrapped.mediaContent && unwrapped.baileysMediaType && unwrapped.mediaKind) {
      try {
        const stream = await downloadContentFromMessage(unwrapped.mediaContent as any, unwrapped.baileysMediaType as any);
        const rawMime = (unwrapped.mediaContent as any)?.mimetype || '';
        const mimeType = MediaProcessorService.getMimeType(msgType, rawMime);
        const dataBase64 = await MediaProcessorService.streamToBase64(stream as any);
        if (dataBase64) {
          mediaAttachment = {
            type: unwrapped.mediaKind,
            mimeType,
            dataBase64,
            fileName: (unwrapped.mediaContent as any)?.fileName,
            isViewOnce,
          };
          if (isViewOnce) {
            console.log(`👁️‍🗨️ [View-Once / One-Click 1️⃣] Si guul leh ayaa loo furay oo loo akhriyay ${unwrapped.mediaKind} (${mimeType})!`);
          }
        }
      } catch (mediaErr: any) {
        console.warn(`[WhatsAppBaileys] Media download failed (${mediaErr?.message}), trying downloadMediaMessage fallback...`);
        try {
          const buffer = await downloadMediaMessage(
            { key: msg.key, message: innerMsg } as any,
            'buffer',
            {},
            {
              logger: pino({ level: 'silent' }) as any,
              reuploadRequest: this.socket ? this.socket.updateMediaMessage : (async (m: any) => m),
            }
          );
          if (buffer && Buffer.isBuffer(buffer) && buffer.length > 0) {
            const rawMime = (unwrapped.mediaContent as any)?.mimetype || '';
            const mimeType = MediaProcessorService.getMimeType(msgType, rawMime);
            mediaAttachment = {
              type: unwrapped.mediaKind,
              mimeType,
              dataBase64: buffer.toString('base64'),
              fileName: (unwrapped.mediaContent as any)?.fileName,
              isViewOnce,
            };
            console.log(`✅ [WhatsAppBaileys] Fallback downloadMediaMessage succeeded for ${unwrapped.mediaKind}!`);
          }
        } catch (fallbackErr: any) {
          console.warn(`[WhatsAppBaileys] Fallback media download also failed: ${fallbackErr?.message}`);
        }
      }
    }

    // ─── Extract contextInfo from ALL possible message types (including unwrapped View Once) ──
    // CRITICAL: For voice notes (audioMessage), contextInfo is on audioMessage, NOT extendedTextMessage!
    const contextInfoRaw =
      innerMsg.audioMessage?.contextInfo ||
      innerMsg.ptvMessage?.contextInfo ||
      innerMsg.extendedTextMessage?.contextInfo ||
      innerMsg.imageMessage?.contextInfo ||
      innerMsg.documentMessage?.contextInfo ||
      innerMsg.videoMessage?.contextInfo ||
      innerMsg.stickerMessage?.contextInfo ||
      msg.message.audioMessage?.contextInfo ||
      msg.message.ptvMessage?.contextInfo ||
      msg.message.extendedTextMessage?.contextInfo ||
      msg.message.imageMessage?.contextInfo ||
      msg.message.documentMessage?.contextInfo ||
      msg.message.videoMessage?.contextInfo ||
      undefined;

    // Support Quoted Media (including when user quotes a bot-edited photo, View Once 1️⃣ voice note, photo, or video!)
    const quotedStanzaIdForMedia = contextInfoRaw?.stanzaId || '';
    const cachedSentImage = quotedStanzaIdForMedia ? this.sentImageBuffers.get(quotedStanzaIdForMedia) : undefined;
    if (!mediaAttachment && cachedSentImage) {
      mediaAttachment = {
        type: 'image',
        mimeType: cachedSentImage.mimeType,
        dataBase64: cachedSentImage.dataBase64,
      };
      console.log(`📎 [Quoted Bot Photo] Recovered exact full-res sent photo from memory (id=${quotedStanzaIdForMedia}, edited=${cachedSentImage.isEditedPhoto}).`);
    }

    const cachedOriginalMsg = quotedStanzaIdForMedia ? this.rawMessages.get(quotedStanzaIdForMedia) : undefined;
    const quotedUnwrapped = contextInfoRaw?.quotedMessage
      ? MediaProcessorService.unwrapMessage(contextInfoRaw.quotedMessage)
      : null;
    const cachedUnwrapped = cachedOriginalMsg?.message
      ? MediaProcessorService.unwrapMessage(cachedOriginalMsg.message)
      : null;

    // Prefer quotedUnwrapped if it has valid mediaKey + (url or directPath); otherwise recover from cachedOriginalMsg!
    const quotedHasKeys = Boolean(
      quotedUnwrapped?.mediaContent?.mediaKey &&
      (quotedUnwrapped?.mediaContent?.url || quotedUnwrapped?.mediaContent?.directPath)
    );
    const effectiveQuoted = quotedHasKeys
      ? quotedUnwrapped
      : (cachedUnwrapped?.mediaContent ? cachedUnwrapped : quotedUnwrapped);

    const hasQuotedMedia = !mediaAttachment && Boolean(effectiveQuoted?.mediaContent && effectiveQuoted?.baileysMediaType && effectiveQuoted?.mediaKind);

    if (hasQuotedMedia && effectiveQuoted) {
      try {
        const stream = await downloadContentFromMessage(
          effectiveQuoted.mediaContent as any,
          effectiveQuoted.baileysMediaType as any
        );
        const rawMime = (effectiveQuoted.mediaContent as any)?.mimetype || '';
        const mimeType = MediaProcessorService.getMimeType(effectiveQuoted.msgType, rawMime);
        const dataBase64 = await MediaProcessorService.streamToBase64(stream as any);
        if (dataBase64) {
          mediaAttachment = {
            type: effectiveQuoted.mediaKind!,
            mimeType,
            dataBase64,
            fileName: (effectiveQuoted.mediaContent as any)?.fileName,
            isViewOnce: effectiveQuoted.isViewOnce,
          };
          console.log(`📎 [Quoted ${effectiveQuoted.isViewOnce ? 'View-Once 1️⃣ ' : ''}Media] Si guul leh ayaa loo soo dejiyay ${effectiveQuoted.mediaKind} laga soo xigtay chat-ka!`);
        }
      } catch (quotedErr: any) {
        console.warn(`[WhatsAppBaileys] Quoted media download failed: ${quotedErr?.message}`);
      }
    }

    // ─── ANTI-LOOP & ECHO GUARDS ─────────────────────────────────────────────
    // 1. Skip if message ID is known to be sent by this bot
    if (msg.key?.id && this.botSentMessageIds.has(msg.key.id)) {
      return;
    }

    const lowerText = text.toLowerCase().trim();

    // 2. Echo Protection: Ignore ONLY our own (fromMe) exact echo within 8s for this same chat.
    //    NEVER drop another person's message (!fromMe) just because the bot previously said "Wcs" or "Haye sxb"!
    if (msg.key.fromMe && lowerText) {
      const echoKey = `${chatId}::${lowerText}`;
      const sentAt = this.recentSentTexts.get(echoKey);
      if (sentAt && Date.now() - sentAt <= 8000) {
        return;
      }
    }

    // 3. Signature Protection: Drop any message containing bot tags/error banners
    if (
      lowerText.includes('[cardoso ai]') ||
      lowerText.includes('[cardoso ai cooldown]') ||
      lowerText.includes('xadkii daqiiqada') ||
      lowerText.includes('server-ku wuxuu gaadhay xadkii') ||
      lowerText.includes('gemini api request failed')
    ) {
      return;
    }

    // Detect bot triggers: '@cardoso', '!cardoso', short voice trigger '@cod'/'!cod'/'@safa'/'@maxamed', image trigger '@sawir'/'!sawir', photo-edit trigger '@edit'/'!edit'/'!quruxi', or broadcast commands
    const hasVoiceCommand =
      lowerText.includes('@cod') ||
      lowerText.startsWith('!cod') ||
      /\b@cod\b/i.test(lowerText) ||
      /^@(?:safa|ubax|maxamed|mohamed|muuse)\b/i.test(lowerText);
    const hasImageCommand = lowerText.includes('@sawir') || lowerText.startsWith('!sawir') || lowerText.includes('@image') || lowerText.startsWith('!image') || /\b@sawir\b/i.test(lowerText);
    const hasEditCommand =
      lowerText.includes('@edit') ||
      lowerText.startsWith('!edit') ||
      lowerText.includes('@quruxi') ||
      lowerText.startsWith('!quruxi') ||
      lowerText.includes('@hagaaji') ||
      lowerText.startsWith('!hagaaji') ||
      /\b@(?:edit|quruxi|hagaaji)\b/i.test(lowerText);
    const hasBroadcastCommand =
      lowerText.startsWith('!fariin') ||
      lowerText.startsWith('!barasho') ||
      lowerText.startsWith('!broadcast') ||
      lowerText.startsWith('!contacts') ||
      lowerText.startsWith('!liis') ||
      lowerText.startsWith('!xiriir') ||
      lowerText.startsWith('!jooji') ||
      lowerText.startsWith('1jooji-group') ||
      lowerText.startsWith('1jooji_group') ||
      lowerText.startsWith('jooji-group') ||
      lowerText.startsWith('!group-jooji') ||
      lowerText.startsWith('!group_jooji') ||
      lowerText.startsWith('1group-jooji') ||
      lowerText.startsWith('group-jooji') ||
      lowerText.startsWith('!dir-group') ||
      lowerText.startsWith('!dir_group') ||
      lowerText.startsWith('.dir-group') ||
      lowerText.startsWith('/dir-group') ||
      lowerText.startsWith('1dir-group') ||
      lowerText.startsWith('!group-dir') ||
      lowerText.startsWith('!group_dir') ||
      lowerText.startsWith('.group-dir') ||
      lowerText.startsWith('/group-dir') ||
      lowerText.startsWith('#group-dir') ||
      lowerText.startsWith('1group-dir') ||
      lowerText.startsWith('group-dir') ||
      lowerText.startsWith('!dar') ||
      lowerText.startsWith('!add') ||
      lowerText.startsWith('!kudar') ||
      lowerText.startsWith('!shub') ||
      lowerText.startsWith('!import') ||
      lowerText.startsWith('!load-contacts') ||
      lowerText.startsWith('!bclist') ||
      lowerText.startsWith('!bc ') ||
      lowerText.startsWith('!admin');

    const isContactsDoc = Boolean(
      mediaAttachment?.type === 'document' &&
      /\.(vcf|csv|txt)$/i.test(mediaAttachment.fileName || '')
    );

    // Any command starting with standard prefix (!, ., /, #)
    const isPrefixCommand = /^[!./#][a-zA-Z0-9_-]+/i.test(lowerText);

    // Any WhatsApp management or bot command keyword (with or without prefix)
    const hasManagementCommand =
      /^[!./#]?(?:status|post-status|sheeko|status-ai|autoview|tagall|dhammaan|kick|ka-saar|promote|dalacsii|demote|hoos-u-dhig|mute|xidh|unmute|fur|grouplink|link|groupinfo|setname|setbio|setstatus|setpp|setpfp|block|unblock|autoreply|delete|tirtir|reply|send|cod|maamul|help|contact|reset|rules|xeerar|xeerarka|pdf|buug|guide|amarada|commands)\b/i.test(lowerText) ||
      /^[!./#]?(?:(?:ai\s+)?(?:on|off)\s+groups?|groups?\s+(?:on|off))\b/i.test(lowerText);

    const explicitBotCommand =
      lowerText.includes('@cardoso') ||
      lowerText.startsWith('!cardoso') ||
      isPrefixCommand ||
      hasVoiceCommand ||
      hasImageCommand ||
      hasEditCommand ||
      hasBroadcastCommand ||
      isContactsDoc;

    const hasCardosoMention =
      explicitBotCommand ||
      ((!isGroup || Boolean(msg.key.fromMe)) && hasManagementCommand);

    // 4. Strict fromMe Handling:
    // Allow host messages only with explicit triggers — or a View-Once test sent to the bot's own chat
    // (the bot itself never sends View-Once messages).
    if (msg.key.fromMe) {
      const isSelfViewOnceTest = isViewOnce && this.isSelfChat(chatId);
      if (!hasCardosoMention && !isSelfViewOnceTest) {
        return;
      }
    }

    // ─── Bot JID & LID extraction ─────────────────────────────────────────────
    const botJidRaw = this.socket?.user?.id || '';
    const botLidRaw =
      (this.socket?.user as any)?.lid ||
      (this.socket as any)?.authState?.creds?.me?.lid ||
      '';
    const botJid = botJidRaw.split(':')[0].split('@')[0];
    const botLid = String(botLidRaw).split(':')[0].split('@')[0];

    const quotedSender = contextInfoRaw?.participant || '';
    const quotedStanzaId = contextInfoRaw?.stanzaId || '';

    const isReplyingToBot = Boolean(
      !msg.key.fromMe &&
      (
        (quotedSender && botJid && quotedSender.includes(botJid)) ||
        (quotedSender && botLid && quotedSender.includes(botLid)) ||
        (quotedStanzaId && this.botSentMessageIds.has(quotedStanzaId))
      )
    );

    if (isReplyingToBot) {
      console.log(`💬 [Reply Detected:${this.tenantId}] Ardaygu wuxuu reply ugu sameeyay bot-ka! quotedSender=${quotedSender} botJid=${botJid} botLid=${botLid} stanzaId=${quotedStanzaId}`);
    }

    // In 1-on-1 private DM: ALWAYS respond.
    // In groups: native @tag (PN or LID), phone-number mention, reply-to-bot, or explicit bot trigger.
    // STRICT GUARD: NEVER respond to @all / @everyone / @dhammaan / mass-tags!
    const mentionedJids: string[] = contextInfoRaw?.mentionedJid || [];
    const groupMentionsRaw: any[] = Array.isArray((contextInfoRaw as any)?.groupMentions)
      ? (contextInfoRaw as any).groupMentions
      : [];
    const groupMentions: string[] = groupMentionsRaw
      .map((g: any) => String(g?.groupJid || g || '').trim())
      .filter(Boolean);

    const botPhones = [botJid, this.allowedPhone || ''].filter(Boolean);
    const botLids = botLid ? [botLid] : [];
    const groupMentionCheck = isGroup && !msg.key.fromMe
      ? detectDirectGroupMention({
          text,
          mentionedJids,
          groupMentions,
          isReplyingToBot,
          botPhones,
          botLids,
        })
      : { isMentioned: !isGroup, isMassMention: false, matchType: 'none' as const };

    const isMassMention = Boolean(isGroup && !msg.key.fromMe && groupMentionCheck.isMassMention);
    const isDirectPersonalTag = Boolean(
      isGroup &&
      !msg.key.fromMe &&
      !isMassMention &&
      groupMentionCheck.isMentioned &&
      !explicitBotCommand
    );
    const isMentioned =
      !isGroup ||
      (!isMassMention && (groupMentionCheck.isMentioned || hasCardosoMention));

    if (isMassMention) {
      console.log(`🔇 [Group @all Shield:${this.tenantId}] Mass/All mention (${groupMentionCheck.reason}) laga helay group-ka ${chatId} — aamusnaan buuxda.`);
    }

    // For non-audio media in groups, skip early if not mentioned/replied-to (audio is checked after peer-bot detection below)
    if (isMedia && !isAudio && isGroup && !isMentioned) return;

    // View-Once media whose bytes WhatsApp withheld (no mediaKey / download blocked):
    // never send a blind placeholder to Gemini (it would hallucinate) — explain instead.
    if (isMedia && isViewOnce && !mediaAttachment && (!isGroup || isMentioned)) {
      console.warn(`⚠️ [View-Once 1️⃣] Media-da lama soo dejin karin (mediaKey/url ma jiro). Jawaab caawimo ah ayaa la dirayaa.`);
      await this.sendViewOnceFallback(chatId, msg.key.id || undefined);
      return;
    }

    const isStoryReply = Boolean(
      (contextInfoRaw?.remoteJid === 'status@broadcast' && contextInfoRaw?.quotedMessage) ||
      quotedSender === 'status@broadcast'
    );
    const quotedInner = quotedUnwrapped?.message;
    const quotedText =
      quotedInner?.conversation ||
      quotedInner?.extendedTextMessage?.text ||
      quotedInner?.imageMessage?.caption ||
      quotedInner?.videoMessage?.caption ||
      quotedInner?.documentMessage?.caption ||
      '';

    let resolvedSenderPhone = '';
    const pnCandidate =
      (msg.key as any)?.senderPn ||
      (msg.key as any)?.participantPn ||
      (msg.key as any)?.remoteJidAlt ||
      (senderId.endsWith('@s.whatsapp.net') ? senderId : (!isGroup && chatId.endsWith('@s.whatsapp.net') ? chatId : ''));
    if (pnCandidate && !String(pnCandidate).endsWith('@lid')) {
      resolvedSenderPhone = String(pnCandidate).split('@')[0].split(':')[0].replace(/\D/g, '');
    } else if (senderId.endsWith('@lid') && (this.socket as any)?.signalRepository?.lidMapping?.getPNForLID) {
      try {
        const pnJid = await (this.socket as any).signalRepository.lidMapping.getPNForLID(senderId);
        if (pnJid && !String(pnJid).endsWith('@lid')) {
          resolvedSenderPhone = String(pnJid).split('@')[0].split(':')[0].replace(/\D/g, '');
        }
      } catch {}
    }

    const isSticker = unwrapped.msgType === 'stickerMessage' || unwrapped.baileysMediaType === 'sticker';

    // 1. STICKERS -> 100% SILENT (never reply with text to a sticker and never flash "Typing...")
    if (isSticker && !text && !msg.key.fromMe) {
      console.log(`🏷️ [WhatsAppBaileys:${this.tenantId}] Sticker laga helay ${msg.pushName || senderId} — aamusnaan (qoraal lama dirayo).`);
      return;
    }

    // 2. BOT-TO-BOT SHIELD -> Drop automated external bots, or allow CARDOSO peer bots in natural human-like chat mode!
    // NOTE: Defer to MessageRouter (which awaits SQLite getBotConfig) if botToBotChat hasn't hydrated yet on boot.
    let incomingIsBotPeer = false;
    let incomingPeerSpeaker: 'safa' | 'mohamed' | undefined;
    let incomingPeerDiinRole: 'macallin' | 'arday' | undefined;
    const rawHadCardosoPeerMark = !msg.key.fromMe && hasCardosoPeerMark(text);
    if (!msg.key.fromMe) {
      const allowHumanBotChatAtTransport = botPeerRegistry.hasBotToBotChatSetting(this.tenantId)
        ? botPeerRegistry.isBotToBotChatEnabled(this.tenantId)
        : true;
      const peerGuardCheck = checkBotPeerIncoming({
        tenantId: this.tenantId,
        senderId,
        senderPhone: resolvedSenderPhone || undefined,
        chatId,
        content: text,
        isFromMe: false,
        isGroup,
        allowHumanBotChat: allowHumanBotChatAtTransport,
      });
      if (peerGuardCheck.blocked) {
        console.log(`🛡️ [BotPeerGuard:${this.tenantId}] Dropped bot-to-bot message from ${resolvedSenderPhone || senderId}: ${peerGuardCheck.reason}`);
        if (!isGroup) {
          this.recordDmTrace('dropped_bot_peer', chatId, peerGuardCheck.reason || 'BotPeerGuard blocked', msg.key.id || undefined);
        }
        return;
      }
      incomingIsBotPeer = Boolean(peerGuardCheck.isBotPeer);
      incomingPeerSpeaker = peerGuardCheck.peerSpeaker;
      incomingPeerDiinRole = peerGuardCheck.peerDiinRole;
    }

    // Allow unmentioned voice notes/media in groups ONLY when coming from an active paired peer bot in a diin/romance session
    const isActiveGroupPeerAudio = Boolean(
      isGroup &&
      isAudio &&
      incomingIsBotPeer &&
      (incomingPeerDiinRole || botPeerRegistry.getActiveDiinSession(this.tenantId, senderId, resolvedSenderPhone))
    );
    if (isMedia && isGroup && !isMentioned && !isActiveGroupPeerAudio) return;

    const cleanIncomingText = stripCardosoPeerMark(text);

    const isReplyingToEditedPhoto = Boolean(
      cachedSentImage?.isEditedPhoto ||
      PhotoEditorService.isEditedPhotoCaption(quotedText)
    );

    const incoming: IncomingMessage = {
      id: msg.key.id || `baileys_${Date.now()}`,
      senderId,
      senderPhone: resolvedSenderPhone || undefined,
      senderName: msg.pushName || undefined,
      chatId,
      isGroup,
      content: cleanIncomingText || (isAudio || mediaAttachment?.type === 'audio' ? '🎙️ [Voice Note – Fadlan codkan dhagayso oo jawaab sii]' : isImage || mediaAttachment?.type === 'image' ? '🖼️ [Sawir – Fadlan sawirkan eeg oo ka hadal waxa ku jira]' : isVideo || mediaAttachment?.type === 'video' ? '🎬 [Muuqaal – Fadlan muuqaalkan daawo oo dhagayso kadibna ka jawaab]' : isDocument || mediaAttachment?.type === 'document' ? '📄 [Dukumenti – Fadlan soo koob macluumaadka muhiimka ah]' : ''),
      rawTimestamp: WhatsAppBaileysTransport.toNumber(msg.messageTimestamp) * 1000 || Date.now(),
      isMentioned,
      isFromMe: Boolean(msg.key.fromMe),
      replyToMessageId: msg.key.id || undefined,
      quotedMessageId: quotedStanzaId || undefined,
      quotedParticipant: quotedSender || undefined,
      quotedText: quotedText || undefined,
      isStoryReply: isStoryReply || undefined,
      isSticker: isSticker || undefined,
      mentionedJids: mentionedJids.length > 0 ? mentionedJids : undefined,
      groupMentions: groupMentions.length > 0 ? groupMentions : undefined,
      isMassMention: isMassMention || undefined,
      isDirectPersonalTag: isDirectPersonalTag || undefined,
      isReplyingToEditedPhoto: isReplyingToEditedPhoto || undefined,
      isBotPeer: incomingIsBotPeer || undefined,
      peerSpeaker: incomingPeerSpeaker,
      peerDiinRole: incomingPeerDiinRole,
      hadCardosoPeerMark: rawHadCardosoPeerMark || undefined,
      media: mediaAttachment,
    };

    if (this.messageHandler) {
      // ZERO GHOST TYPING RULE:
      // NEVER send "composing" ("Typing...") BEFORE messageHandler decides whether to reply!
      // If the bot stays silent ([SILENCE], sticker, closure, @all, !off, unmentioned group),
      // the user MUST NEVER see "Typing...".
      // "composing" is ONLY triggered inside sendMessage() right when a real text reply is actually being sent!
      // For explicit voice/podcast requests where audio synthesis takes a few seconds, show "recording" only when allowed.
      const senderCheckKey = resolvedSenderPhone || (isGroup ? senderId : chatId);
      const aiAllowedForPresence =
        this.whatsappManager.isAIEnabled() &&
        !this.whatsappManager.isAIDisabledForNumber(senderCheckKey) &&
        (!isGroup || (isMentioned && !isMassMention && this.whatsappManager.isGroupAIEnabled(chatId)));
      const wantsRecordingPresence = Boolean(
        isAudio ||
        mediaAttachment?.type === 'audio' ||
        hasVoiceCommand ||
        /^[!./#]podcast\b/i.test(lowerText)
      );
      const canShowRecordingPresence = Boolean(
        this.socket &&
        wantsRecordingPresence &&
        !msg.key.fromMe &&
        !isBroadcastList &&
        chatId !== 'status@broadcast' &&
        aiAllowedForPresence
      );
      let presenceKeepAlive: NodeJS.Timeout | undefined;
      if (canShowRecordingPresence) {
        this.socket!.sendPresenceUpdate('recording', chatId).catch(() => {});
        presenceKeepAlive = setInterval(() => {
          if (this.socket && this.connected) {
            this.socket.sendPresenceUpdate('recording', chatId).catch(() => {});
          }
        }, 4500);
      }

      try {
        await this.messageHandler(incoming);
      } catch (err) {
        console.error('[WhatsAppBaileys] Error processing message:', err);
      } finally {
        if (presenceKeepAlive) {
          clearInterval(presenceKeepAlive);
        }
        if (canShowRecordingPresence) {
          this.socket?.sendPresenceUpdate('paused', chatId).catch(() => {});
        }
      }
    }
  }

  public async stop(): Promise<void> {
    this.connected = false;
    this.flushOutboundRetryCacheSync();
    botPeerRegistry.unregisterOwnIdentity(this.tenantId);
    this.statusEngine.disposeTimers();
    this.whatsappManager.getPollQuiz().disposeTimersOnly();
    if (this.statusPresenceInterval) {
      clearInterval(this.statusPresenceInterval);
      this.statusPresenceInterval = null;
    }
    if (this.bufferWatchdogInterval) {
      clearInterval(this.bufferWatchdogInterval);
      this.bufferWatchdogInterval = null;
    }
    if (this.preKeyHealthInterval) {
      clearInterval(this.preKeyHealthInterval);
      this.preKeyHealthInterval = null;
    }
    if (this.socket) {
      this.socket.end(undefined);
      this.socket = null;
    }
  }

  private async waitForConnectedSocket(maxWaitMs: number = 7000): Promise<boolean> {
    if (this.socket && this.connected) return true;
    // If manually stopped or no reconnect is active, don't block callers/tests
    if (this.manualStopped || (!this.reconnectTimer && !this.socket && !this.pairingInFlight)) {
      return false;
    }
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline && !this.manualStopped) {
      if (this.socket && this.connected) return true;
      await new Promise((r) => setTimeout(r, 250));
    }
    return Boolean(this.socket && this.connected);
  }

  private ensureSafeCredsMeLid(jid: string): void {
    if (!jid.endsWith('@lid')) return;
    const sock: any = this.socket;
    const me = sock?.authState?.creds?.me;
    if (!me) return;
    if (me.lid == null) {
      const userLid = (sock?.user as any)?.lid;
      me.lid = userLid ? String(userLid) : '';
    }
  }

  private async socketSendWithTimeout(
    jid: string,
    payload: any,
    sendOptions?: any,
    timeoutMs: number = 20_000
  ): Promise<any> {
    if (!this.socket) throw new Error('WhatsApp socket not available');
    // Guard Baileys 6.7.x messages-send.js:412 `me.lid.split(':')` crash directly before sendMessage()
    // (sendMessage calls internal closure relayMessage, bypassing socket.relayMessage wrappers!)
    this.ensureSafeCredsMeLid(jid);
    let timer: NodeJS.Timeout | undefined;
    const sendPromise = sendOptions !== undefined
      ? this.socket.sendMessage(jid, payload, sendOptions)
      : this.socket.sendMessage(jid, payload);
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`WhatsApp sendMessage timed out after ${timeoutMs}ms (jid=${jid})`)),
        timeoutMs
      );
    });
    try {
      return await Promise.race([sendPromise, timeoutPromise]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Fallback #3 for 1-on-1 DMs when standard multi-device `socket.sendMessage()` fails
   * (e.g., Baileys 6.7.x `assertSessions` threw because a secondary companion device or missing `me.lid`
   * returned `<error>` in `<iq xmlns="encrypt">`).
   * Targets ONLY the recipient's primary device (`participant: { jid }`), bypassing `getUSyncDevices`
   * and broken self-device fanout so the human STILL receives the reply!
   */
  private async relayDirectToPrimaryDevice(
    targetJid: string,
    msgPayload: any,
    timeoutMs: number = 20_000
  ): Promise<any> {
    const sock: any = this.socket;
    if (!sock || typeof sock.relayMessage !== 'function') {
      throw new Error('Socket relayMessage not available');
    }
    if (targetJid.endsWith('@g.us') || targetJid === 'status@broadcast') {
      throw new Error('Primary-device relay is for 1-on-1 DMs only');
    }
    this.ensureSafeCredsMeLid(targetJid);
    const cleanTarget = jidNormalizedUser(targetJid) || targetJid;
    const protoMsg = await generateWAMessageContent(msgPayload, {
      upload: sock.waUploadToServer,
    });
    const messageId = generateMessageIDV2(sock.user?.id);
    // Cache BEFORE transmitting on the wire so instant retry receipts NEVER miss!
    this.cacheOutboundRetryMessage(messageId, protoMsg, cleanTarget);
    let timer: NodeJS.Timeout | undefined;
    const relayPromise = sock.relayMessage(cleanTarget, protoMsg, {
      messageId,
      participant: { jid: cleanTarget },
      useUserDevicesCache: false,
    });
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`WhatsApp primary-device relay timed out after ${timeoutMs}ms (jid=${cleanTarget})`)),
        timeoutMs
      );
    });
    try {
      await Promise.race([relayPromise, timeoutPromise]);
      return {
        key: { id: messageId, remoteJid: cleanTarget, fromMe: true },
        message: protoMsg,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  public async sendMessage(chatId: string, text: string, options?: OutgoingMessageOptions): Promise<boolean> {
    if (!(await this.waitForConnectedSocket())) {
      console.warn(`[WhatsAppBaileys:${this.tenantId}] Cannot send message: transport not connected.`);
      return false;
    }

    // Intercept WhatsApp Broadcast List JIDs (<id>@broadcast != status@broadcast):
    // Baileys 6.7.9 corrupts non-status @broadcast JIDs into @s.whatsapp.net in messages-send.js:267.
    // Resolve the real Broadcast List recipients and fan out cleanly OUTSIDE outboundQueue (no deadlock!).
    if (this.whatsappManager.isBroadcastListJid(chatId)) {
      const resolved = await this.whatsappManager.resolveBroadcastListRecipients(chatId, true);
      if (resolved.recipients.length === 0) {
        console.warn(`⚠️ [WhatsAppBaileys] Broadcast List ${chatId} has 0 resolved recipients.`);
        return false;
      }
      let sent = 0;
      for (let i = 0; i < resolved.recipients.length; i++) {
        const ok = await this.sendMessage(resolved.recipients[i], text, {
          mentions: options?.mentions,
        });
        if (ok) sent++;
        if (i < resolved.recipients.length - 1) {
          await new Promise(r => setTimeout(r, 350 + Math.floor(Math.random() * 250)));
        }
      }
      return sent > 0;
    }

    // Immediately cache short-lived per-chat outbound text (8s TTL) to kill fromMe echoes only
    const normalizedText = text.trim().toLowerCase();
    if (normalizedText) {
      this.recentSentTexts.set(`${chatId}::${normalizedText}`, Date.now());
      this.trimBoundedMap(this.recentSentTexts, 200);
    }

    return this.outboundQueue.enqueue(async () => {
      try {
        if (!(await this.waitForConnectedSocket())) {
          console.warn(`[WhatsAppBaileys:${this.tenantId}] Send aborted inside queue: socket disconnected.`);
          return false;
        }
        const rawQuoted = options?.replyToMessageId ? this.rawMessages.get(options.replyToMessageId) : undefined;
        const isStatus = chatId === 'status@broadcast';
        const resolvedChatId = isStatus
          ? chatId
          : await this.resolveDeliverableChatId(chatId, rawQuoted?.key);
        const preferredLidAlt =
          !isStatus && this.shouldPreferLidForPn(resolvedChatId)
            ? this.getFallbackAlternateChatId(resolvedChatId, rawQuoted)
            : null;
        const deliveryChatId = preferredLidAlt?.endsWith('@lid') ? preferredLidAlt : resolvedChatId;

        if (normalizedText && deliveryChatId !== chatId) {
          this.recentSentTexts.set(`${deliveryChatId}::${normalizedText}`, Date.now());
          this.trimBoundedMap(this.recentSentTexts, 200);
        }

        // Realistic human typing pacing ONLY right before an actual non-empty text message is sent (skip on status updates)
        if (!isStatus && text.trim().length > 0) {
          const envPace = process.env.WHATSAPP_TYPING_PACE_MS;
          let typingMs: number;
          if (envPace !== undefined && Number.isFinite(Number(envPace)) && Number(envPace) >= 0) {
            typingMs = Number(envPace);
          } else if (text.length <= 18) {
            typingMs = 650 + Math.floor(Math.random() * 450);      // 0.65s – 1.1s ("Wcs", "Haye sxb", "😂")
          } else if (text.length <= 90) {
            typingMs = 1100 + Math.floor(Math.random() * 800);     // 1.1s – 1.9s (1–2 short human lines)
          } else {
            typingMs = 1700 + Math.floor(Math.random() * 1100);    // 1.7s – 2.8s (3 short lines)
          }
          if (typingMs > 0) {
            await this.socket!.sendPresenceUpdate('composing', deliveryChatId).catch(() => {});
            await new Promise(resolve => setTimeout(resolve, typingMs));
            await this.socket!.sendPresenceUpdate('paused', deliveryChatId).catch(() => {});
          }
        }
        const customStatusJids = (options as any)?.statusJidList?.length
          ? (options as any).statusJidList
          : (isStatus ? this.whatsappManager.getStatusRecipients() : undefined);
        const sendOptions: any = {};
        if (isStatus) {
          sendOptions.broadcast = true;
          sendOptions.useUserDevicesCache = false;
          sendOptions.backgroundColor = (options as any)?.backgroundColor || '#1e3c72';
          sendOptions.font = (options as any)?.font || 1;
          if (customStatusJids && customStatusJids.length > 0) {
            sendOptions.statusJidList = customStatusJids;
          }
          await this.whatsappManager.resetStatusSenderKeyMemory();
        } else if (rawQuoted && rawQuoted.key?.remoteJid === deliveryChatId) {
          // Only attach quoted context when target JID matches the raw message's remoteJid
          // (avoids cross-JID @lid vs @s.whatsapp.net quote rejections).
          sendOptions.quoted = rawQuoted;
        }

        let sentMsg: any = undefined;
        const altChatId = !isStatus ? this.getFallbackAlternateChatId(deliveryChatId, rawQuoted) : null;
        // Append invisible cross-server CARDOSO peer signature + active speaker persona (Safa/Mohamed) + optional diin role
        // In groups, look up the active diin session via the quoted participant or @mentions (NOT the @g.us group JID!).
        const activeBotSpeaker = VoiceReplyService.getDefaultSpeaker(this.tenantId);
        const quotedPeerJid = rawQuoted?.key?.participant || rawQuoted?.participant;
        const quotedPeerPn = (rawQuoted?.key as any)?.participantPn || (rawQuoted?.key as any)?.senderPn || (rawQuoted?.key as any)?.remoteJidAlt;
        const diinPeerCandidates = isStatus
          ? []
          : deliveryChatId.endsWith('@g.us')
            ? [quotedPeerJid, quotedPeerPn, ...(options?.mentions || [])]
            : [deliveryChatId, chatId, altChatId, quotedPeerPn];
        const activeDiinRole = diinPeerCandidates.length > 0
          ? botPeerRegistry.getActiveDiinRole(this.tenantId, ...diinPeerCandidates)
          : undefined;
        const outboundText = isStatus ? text : tagOutboundBotText(text, activeBotSpeaker, activeDiinRole);
        const msgPayload: any = { text: outboundText };
        if (options?.mentions && options.mentions.length > 0) {
          msgPayload.mentions = options.mentions;
        }

        const hasSendOptions = Object.keys(sendOptions).length > 0;
        try {
          sentMsg = await this.socketSendWithTimeout(deliveryChatId, msgPayload, hasSendOptions ? sendOptions : undefined, 20_000);
        } catch (sendErr) {
          this.invalidateDeviceCacheForJid(deliveryChatId);
          let directErr: any = sendErr;
          // Fallback 1: only retry direct send on same JID when options (e.g. quoted) were actually attached
          if (hasSendOptions) {
            console.warn(`[WhatsAppBaileys:${this.tenantId}] Send with options failed (${deliveryChatId}), falling back to direct send:`, sendErr);
            try {
              sentMsg = await this.socketSendWithTimeout(deliveryChatId, msgPayload, undefined, 20_000);
            } catch (e1) {
              directErr = e1;
            }
          } else {
            console.warn(`[WhatsAppBaileys:${this.tenantId}] Direct send failed (${deliveryChatId}):`, sendErr);
          }

          if (!sentMsg) {
            // Fallback 2: if PN <-> LID alternate JID exists for this 1-on-1 chat, retry on alternate JID!
            let altErr: any = directErr;
            if (altChatId && altChatId !== deliveryChatId) {
              console.warn(`[WhatsAppBaileys:${this.tenantId}] Direct send to ${deliveryChatId} failed — retrying via alternate JID ${altChatId}...`);
              try {
                sentMsg = await this.socketSendWithTimeout(altChatId, msgPayload, undefined, 20_000);
                if (altChatId.endsWith('@lid')) {
                  this.markPnPrefersLid(deliveryChatId, directErr);
                }
              } catch (e2) {
                this.invalidateDeviceCacheForJid(altChatId);
                altErr = e2;
              }
            }
            // Fallback 3: Primary-device direct relay (bypasses broken multi-device assertSessions / 400 bad-request / missing me.lid!)
            if (!sentMsg && !isStatus && !deliveryChatId.endsWith('@g.us')) {
              const relayTargets = Array.from(new Set([deliveryChatId, altChatId].filter((j): j is string => Boolean(j))));
              let relaySucceeded = false;
              for (const rTarget of relayTargets) {
                try {
                  console.warn(`🩹 [WhatsAppBaileys:${this.tenantId}] Multi-device send failed — attempting primary-device direct relay to ${rTarget}...`);
                  sentMsg = await this.relayDirectToPrimaryDevice(rTarget, msgPayload, 20_000);
                  relaySucceeded = true;
                  break;
                } catch (relayErr) {
                  altErr = relayErr;
                }
              }
              if (!relaySucceeded) {
                throw altErr;
              }
            } else if (!sentMsg) {
              throw altErr;
            }
          }
        }

        // Send "Seen" read receipt ONLY AFTER the reply actually succeeded (ZERO Seen-Zone on failed sends!)
        if (!isStatus && text.trim().length > 0 && rawQuoted) {
          this.markMessageReadIfNeeded(rawQuoted);
        }

        if (sentMsg?.key?.id) {
          if (deliveryChatId !== 'status@broadcast') {
            this.cacheRawMessage(sentMsg);
          }
          this.botSentMessageIds.add(sentMsg.key.id);
          if (this.botSentMessageIds.size > 500) {
            const oldest = this.botSentMessageIds.keys().next().value;
            if (oldest) this.botSentMessageIds.delete(oldest);
          }
        }

        if (!isStatus && !deliveryChatId.endsWith('@g.us')) {
          this.recordDmTrace('send_ok', deliveryChatId, `Replied (${text.trim().slice(0, 48)})`, sentMsg?.key?.id);
        }
        this.lastActivityTimestamp = Date.now();
        return true;
      } catch (err: any) {
        console.error(`[WhatsAppBaileys:${this.tenantId}] Send error (chatId=${chatId}):`, err);
        if (chatId !== 'status@broadcast' && !chatId.endsWith('@g.us')) {
          this.recordDmTrace('send_err', chatId, String(err?.message || err).slice(0, 100));
        }
        errorLogService.record(
          `WhatsAppBaileys:${this.tenantId}:sendMessage`,
          err instanceof Error ? err : new Error(String(err?.message || err)),
          'error'
        );
        return false;
      }
    });
  }

  public async sendMedia(chatId: string, media: OutgoingMedia, options?: OutgoingMessageOptions): Promise<boolean> {
    if (!(await this.waitForConnectedSocket())) {
      console.warn(`[WhatsAppBaileys:${this.tenantId}] Cannot send media: transport not connected.`);
      return false;
    }

    // Intercept WhatsApp Broadcast List JIDs (<id>@broadcast != status@broadcast) BEFORE outboundQueue:
    // Encode Ogg Opus + waveform ONCE, then fan out cleanly to each authentic recipient in the list!
    if (this.whatsappManager.isBroadcastListJid(chatId)) {
      const resolved = await this.whatsappManager.resolveBroadcastListRecipients(chatId, true);
      if (resolved.recipients.length === 0) {
        console.warn(`⚠️ [WhatsAppBaileys] Broadcast List ${chatId} has 0 resolved recipients for media send.`);
        return false;
      }
      let preparedMedia: OutgoingMedia = media;
      if (media.type === 'audio' && (media.ptt ?? true)) {
        let audioBuf = media.dataBuffer;
        let isOgg = audioBuf.length >= 4 && audioBuf.slice(0, 4).toString('ascii') === 'OggS';
        if (!isOgg) {
          try {
            audioBuf = await VoiceReplyService.convertMediaToOggOpusStrict(audioBuf);
            isOgg = audioBuf.length >= 4 && audioBuf.slice(0, 4).toString('ascii') === 'OggS';
          } catch {}
        }
        preparedMedia = {
          ...media,
          dataBuffer: audioBuf,
          mimeType: isOgg ? 'audio/ogg; codecs=opus' : media.mimeType,
          ptt: true,
          seconds: isOgg ? (media.seconds || getOggOpusDurationSeconds(audioBuf)) : media.seconds,
          waveform: isOgg ? (media.waveform || generateSpeechWaveform(audioBuf)) : media.waveform,
        };
      }
      let sent = 0;
      for (let i = 0; i < resolved.recipients.length; i++) {
        const ok = await this.sendMedia(resolved.recipients[i], preparedMedia);
        if (ok) sent++;
        if (i < resolved.recipients.length - 1) {
          await new Promise(r => setTimeout(r, 350 + Math.floor(Math.random() * 250)));
        }
      }
      return sent > 0;
    }

    return this.outboundQueue.enqueue(async () => {
      try {
        const rawQuoted = options?.replyToMessageId ? this.rawMessages.get(options.replyToMessageId) : undefined;
        const isStatus = chatId === 'status@broadcast';
        const resolvedChatId = isStatus
          ? chatId
          : await this.resolveDeliverableChatId(chatId, rawQuoted?.key);
        const preferredLidAlt =
          !isStatus && this.shouldPreferLidForPn(resolvedChatId)
            ? this.getFallbackAlternateChatId(resolvedChatId, rawQuoted)
            : null;
        const deliveryChatId = preferredLidAlt?.endsWith('@lid') ? preferredLidAlt : resolvedChatId;
        const customStatusJids = (options as any)?.statusJidList?.length
          ? (options as any).statusJidList
          : (isStatus ? this.whatsappManager.getStatusRecipients() : undefined);

        const sendOptions: any = {};
        if (isStatus) {
          sendOptions.broadcast = true;
          sendOptions.useUserDevicesCache = false;
          sendOptions.backgroundColor = (options as any)?.backgroundColor || '#1e3c72';
          sendOptions.font = (options as any)?.font || 1;
          if (customStatusJids && customStatusJids.length > 0) {
            sendOptions.statusJidList = customStatusJids;
          }
          await this.whatsappManager.resetStatusSenderKeyMemory();
        } else if (rawQuoted && rawQuoted.key?.remoteJid === deliveryChatId) {
          sendOptions.quoted = rawQuoted;
        }

        const hasMediaSendOptions = Object.keys(sendOptions).length > 0;
        const dispatchMediaPayload = async (payload: any, label: string): Promise<any> => {
          try {
            return await this.socketSendWithTimeout(
              deliveryChatId,
              payload,
              hasMediaSendOptions ? sendOptions : undefined,
              25_000
            );
          } catch (quotedErr) {
            this.invalidateDeviceCacheForJid(deliveryChatId);
            let directErr: any = quotedErr;
            if (hasMediaSendOptions) {
              console.warn(`[WhatsAppBaileys:${this.tenantId}] Quoted ${label} send failed (${deliveryChatId}), falling back to direct send:`, quotedErr);
              try {
                return await this.socketSendWithTimeout(deliveryChatId, payload, undefined, 25_000);
              } catch (e1) {
                directErr = e1;
              }
            } else {
              console.warn(`[WhatsAppBaileys:${this.tenantId}] Direct ${label} send failed (${deliveryChatId}):`, quotedErr);
            }

            let altErr: any = directErr;
            const altChatId = !isStatus ? this.getFallbackAlternateChatId(deliveryChatId, rawQuoted) : null;
            if (altChatId && altChatId !== deliveryChatId) {
              console.warn(`[WhatsAppBaileys:${this.tenantId}] Direct ${label} send to ${deliveryChatId} failed — retrying via alternate JID ${altChatId}...`);
              try {
                const altRes = await this.socketSendWithTimeout(altChatId, payload, undefined, 25_000);
                if (altChatId.endsWith('@lid')) {
                  this.markPnPrefersLid(deliveryChatId, directErr);
                }
                return altRes;
              } catch (e2) {
                this.invalidateDeviceCacheForJid(altChatId);
                altErr = e2;
              }
            }

            // Fallback 3: Primary-device direct relay (bypasses broken multi-device assertSessions / 400 bad-request!)
            if (!isStatus && !deliveryChatId.endsWith('@g.us')) {
              const relayTargets = Array.from(new Set([deliveryChatId, altChatId].filter((j): j is string => Boolean(j))));
              for (const rTarget of relayTargets) {
                try {
                  console.warn(`🩹 [WhatsAppBaileys:${this.tenantId}] Multi-device ${label} send failed — attempting primary-device direct relay to ${rTarget}...`);
                  return await this.relayDirectToPrimaryDevice(rTarget, payload, 25_000);
                } catch (relayErr) {
                  altErr = relayErr;
                }
              }
            }
            throw altErr;
          }
        };

        let sentMediaMsg: any = undefined;

        const activeCaptionSpeaker = VoiceReplyService.getDefaultSpeaker(this.tenantId);
        const mediaAltChatId = !isStatus ? this.getFallbackAlternateChatId(deliveryChatId, rawQuoted) : null;
        const mediaQuotedPeerJid = rawQuoted?.key?.participant || rawQuoted?.participant;
        const mediaQuotedPeerPn = (rawQuoted?.key as any)?.participantPn || (rawQuoted?.key as any)?.senderPn || (rawQuoted?.key as any)?.remoteJidAlt;
        const mediaDiinCandidates = isStatus
          ? []
          : deliveryChatId.endsWith('@g.us')
            ? [mediaQuotedPeerJid, mediaQuotedPeerPn, ...(options?.mentions || [])]
            : [deliveryChatId, chatId, mediaAltChatId, mediaQuotedPeerPn];
        const activeCaptionDiinRole = mediaDiinCandidates.length > 0
          ? botPeerRegistry.getActiveDiinRole(this.tenantId, ...mediaDiinCandidates)
          : undefined;
        const taggedMediaCaption = media.caption
          ? (isStatus ? media.caption : tagOutboundBotText(media.caption, activeCaptionSpeaker, activeCaptionDiinRole))
          : undefined;

        if (media.type === 'image') {
          const imgPayload = {
            image: media.dataBuffer,
            mimetype: media.mimeType || 'image/jpeg',
            caption: taggedMediaCaption,
          };
          sentMediaMsg = await dispatchMediaPayload(imgPayload, 'image');
        } else if (media.type === 'audio') {
          // Send authentic playable WhatsApp Voice Note (PTT with green/blue waveform, NOT a generic audio file!)
          const isPtt = media.ptt ?? true;
          let audioBuf = media.dataBuffer;
          let isOgg =
            audioBuf.length >= 4 && audioBuf.slice(0, 4).toString('ascii') === 'OggS';

          // WhatsApp Android & iOS strictly require Ogg Opus ("OggS") for playable PTT Voice Notes!
          if (isPtt && !isOgg) {
            try {
              audioBuf = await VoiceReplyService.convertMediaToOggOpusStrict(audioBuf);
              isOgg = audioBuf.length >= 4 && audioBuf.slice(0, 4).toString('ascii') === 'OggS';
            } catch (convErr: any) {
              console.warn('[WhatsAppBaileys] PTT Opus conversion notice:', convErr?.message || convErr);
            }
          }

          const audioPayload: any = {
            audio: audioBuf,
            mimetype: isOgg ? 'audio/ogg; codecs=opus' : (media.mimeType || 'audio/mpeg'),
            ptt: isPtt,
          };

          if (isPtt && isOgg) {
            audioPayload.seconds = media.seconds || getOggOpusDurationSeconds(audioBuf);
            audioPayload.waveform = media.waveform || generateSpeechWaveform(audioBuf);
            try {
              await this.socket?.sendPresenceUpdate('recording', deliveryChatId);
            } catch {}
          } else if (!isPtt && media.fileName) {
            audioPayload.fileName = media.fileName;
          }

          try {
            sentMediaMsg = await dispatchMediaPayload(audioPayload, 'audio');
          } finally {
            if (isPtt) {
              try {
                await this.socket?.sendPresenceUpdate('paused', deliveryChatId);
              } catch {}
            }
          }
        } else if (media.type === 'video') {
          const videoPayload: any = {
            video: media.dataBuffer,
            mimetype: media.mimeType || 'video/mp4',
            ...(taggedMediaCaption ? { caption: taggedMediaCaption } : {}),
          };
          sentMediaMsg = await dispatchMediaPayload(videoPayload, 'video');
        } else if (media.type === 'document') {
          const docPayload: any = {
            document: media.dataBuffer,
            mimetype: media.mimeType || 'application/pdf',
            fileName: media.fileName || 'CARDOSO_AI_Guide.pdf',
            ...(taggedMediaCaption ? { caption: taggedMediaCaption } : {}),
          };
          sentMediaMsg = await dispatchMediaPayload(docPayload, 'document');
        }

        // Mark incoming message Seen ONLY AFTER media reply actually succeeded
        if (!isStatus && rawQuoted) {
          this.markMessageReadIfNeeded(rawQuoted);
        }

        // Track bot-sent media IDs so students can quote or reply to them in groups & iterative photo edits
        if (sentMediaMsg?.key?.id) {
          if (deliveryChatId !== 'status@broadcast') {
            this.cacheRawMessage(sentMediaMsg);
            const isCacheableSentImage =
              Buffer.isBuffer(media.dataBuffer) &&
              media.dataBuffer.length > 0 &&
              (media.type === 'image' ||
                (media.type === 'document' &&
                  /^image\/(jpeg|jpg|png|webp)/i.test(media.mimeType || '') &&
                  media.dataBuffer.length <= 8_500_000));
            if (isCacheableSentImage) {
              this.sentImageBuffers.delete(sentMediaMsg.key.id);
              this.sentImageBuffers.set(sentMediaMsg.key.id, {
                dataBase64: media.dataBuffer.toString('base64'),
                mimeType: media.mimeType || 'image/jpeg',
                isEditedPhoto: PhotoEditorService.isEditedPhotoCaption(media.caption),
              });
              this.trimBoundedMap(this.sentImageBuffers, 50);
            }
          }
          this.botSentMessageIds.add(sentMediaMsg.key.id);
          if (this.botSentMessageIds.size > 500) {
            const oldest = this.botSentMessageIds.keys().next().value;
            if (oldest) this.botSentMessageIds.delete(oldest);
          }
        }

        if (!isStatus && !deliveryChatId.endsWith('@g.us')) {
          this.recordDmTrace('send_ok', deliveryChatId, `Replied media (${media.type})`, sentMediaMsg?.key?.id);
        }
        this.lastActivityTimestamp = Date.now();
        return true;
      } catch (err: any) {
        console.error(`[WhatsAppBaileys:${this.tenantId}] Error sending media (chatId=${chatId}):`, err);
        errorLogService.record(
          `WhatsAppBaileys:${this.tenantId}:sendMedia`,
          err instanceof Error ? err : new Error(String(err?.message || err)),
          'error'
        );
        return false;
      }
    });
  }

  public async postStatus(content: { text?: string; media?: OutgoingMedia; backgroundColor?: string; font?: number }): Promise<boolean> {
    if (content.media) {
      const res = await this.whatsappManager.postMediaStatus({
        buffer: content.media.dataBuffer,
        mimeType: content.media.mimeType,
        caption: content.media.caption,
        type: content.media.type === 'document' ? 'image' : content.media.type,
      }, {
        backgroundColor: content.backgroundColor,
      });
      return res.success;
    } else if (content.text) {
      const res = await this.whatsappManager.postTextStatus(content.text, {
        backgroundColor: content.backgroundColor,
        font: content.font,
      });
      return res.success;
    }
    return false;
  }

  public async deleteMessage(chatId: string, messageId: string, participant?: string): Promise<boolean> {
    if (!this.socket || !this.connected) return false;
    try {
      const isStatus = chatId === 'status@broadcast' || messageId.startsWith('status_');
      if (isStatus) {
        const cleanId = messageId.replace(/^status_/, '');
        const res = await this.whatsappManager.deleteStatusById(cleanId);
        return res.success;
      }

      const raw = this.rawMessages.get(messageId);
      const key = raw?.key || {
        remoteJid: chatId,
        fromMe: true,
        id: messageId,
        participant,
      };
      const res = await this.whatsappManager.deleteMessage(chatId, key);
      return res.success;
    } catch {
      return false;
    }
  }

  public async reactToMessage(chatId: string, messageId: string, emoji: string, participant?: string): Promise<boolean> {
    if (!this.socket || !this.connected) return false;
    try {
      const raw = this.rawMessages.get(messageId);
      const key = raw?.key || {
        remoteJid: chatId,
        fromMe: false,
        id: messageId,
        participant,
      };
      const res = await this.whatsappManager.reactToMessage(chatId, key, emoji);
      return res.success;
    } catch {
      return false;
    }
  }

  public async sendContactCard(chatId: string, name: string, phoneNumber: string): Promise<boolean> {
    if (!this.socket || !this.connected) return false;
    try {
      const cleanPhone = phoneNumber.replace(/\D/g, '');
      const vcard =
        'BEGIN:VCARD\n' +
        'VERSION:3.0\n' +
        `FN:${name}\n` +
        `TEL;type=CELL;type=VOICE;waid=${cleanPhone}:+${cleanPhone}\n` +
        'END:VCARD';

      await this.socket.sendMessage(chatId, {
        contacts: {
          displayName: name,
          contacts: [{ vcard }],
        },
      });
      console.log(`👤 [WhatsAppBaileys] Sent native contact card for "${name}" (+${cleanPhone}) to ${chatId}`);
      return true;
    } catch (err: any) {
      console.warn(`[WhatsAppBaileys] sendContactCard error: ${err?.message}`);
      return false;
    }
  }

  public onMessage(handler: (message: IncomingMessage) => Promise<void>): void {
    this.messageHandler = handler;
  }

  public onUserTyping(handler: (chatId: string, senderId: string) => void): void {
    this.typingHandler = handler;
  }

  public getStatus() {
    return {
      name: this.name,
      connected: this.connected,
      activeChats: 1,
      lastActivity: this.lastActivityTimestamp,
    };
  }

  private trimBoundedMap<K, V>(map: Map<K, V>, maxEntries: number): void {
    while (map.size > maxEntries) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  private cacheRawMessage(msg: any): void {
    const id = msg?.key?.id;
    if (!id || !msg?.message) {
      return;
    }
    this.rawMessages.set(id, msg);
    this.trimBoundedMap(this.rawMessages, 1000);
  }

  private cacheSentStatusMessage(id: string, message: any, statusJidList: string[]): void {
    if (!id || !message) {
      return;
    }
    this.sentStatusMessages.set(id, { message, statusJidList: [...statusJidList] });
    this.trimBoundedMap(this.sentStatusMessages, 50);
  }

  private getOutboundRetryCachePath(): string {
    return path.join(this.authDir, 'outbound-retry-cache.json');
  }

  private loadOutboundRetryCacheFromDisk(): void {
    try {
      const cachePath = this.getOutboundRetryCachePath();
      if (!fs.existsSync(cachePath)) return;
      const raw = fs.readFileSync(cachePath, 'utf8');
      const entries = JSON.parse(raw);
      if (!Array.isArray(entries)) return;
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      for (const entry of entries) {
        if (!entry?.id || !entry?.protoB64) continue;
        const storedAt = Number(entry.storedAt || 0);
        if (storedAt > 0 && storedAt < cutoff) continue;
        try {
          const decoded = proto.Message.decode(Buffer.from(String(entry.protoB64), 'base64'));
          this.outboundRetryMessages.set(String(entry.id), {
            message: decoded,
            remoteJid: entry.remoteJid ? String(entry.remoteJid) : undefined,
            storedAt: storedAt || Date.now(),
          });
        } catch {}
      }
      this.trimBoundedMap(this.outboundRetryMessages, 400);
    } catch {}
  }

  public flushOutboundRetryCacheSync(): void {
    if (this.outboundRetryPersistTimer) {
      clearTimeout(this.outboundRetryPersistTimer);
      this.outboundRetryPersistTimer = null;
    }
    try {
      if (!fs.existsSync(this.authDir) || this.outboundRetryMessages.size === 0) return;
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      const all = Array.from(this.outboundRetryMessages.entries()).slice(-300);
      const serialized: Array<{ id: string; remoteJid?: string; storedAt: number; protoB64: string }> = [];
      for (const [id, entry] of all) {
        if (entry.storedAt < cutoff) continue;
        try {
          const encoded = proto.Message.encode(proto.Message.fromObject(entry.message as any)).finish();
          serialized.push({
            id,
            ...(entry.remoteJid ? { remoteJid: entry.remoteJid } : {}),
            storedAt: entry.storedAt,
            protoB64: Buffer.from(encoded).toString('base64'),
          });
        } catch {}
      }
      const cachePath = this.getOutboundRetryCachePath();
      const tmpPath = `${cachePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(serialized), 'utf8');
      fs.renameSync(tmpPath, cachePath);
    } catch {}
  }

  private schedulePersistOutboundRetryCache(): void {
    if (this.outboundRetryPersistTimer) return;
    this.outboundRetryPersistTimer = setTimeout(() => {
      this.outboundRetryPersistTimer = null;
      this.flushOutboundRetryCacheSync();
    }, 750);
    if (typeof this.outboundRetryPersistTimer.unref === 'function') {
      this.outboundRetryPersistTimer.unref();
    }
  }

  private registerInFlightOutboundMessage(id: string): void {
    if (!id || this.inFlightOutboundMessages.has(id)) return;
    let resolveFn: (msg: proto.IMessage | undefined) => void = () => {};
    const promise = new Promise<proto.IMessage | undefined>((resolve) => {
      resolveFn = resolve;
    });
    this.inFlightOutboundMessages.set(id, { promise, resolve: resolveFn });
    this.trimBoundedMap(this.inFlightOutboundMessages, 200);
  }

  private resolveInFlightOutboundMessage(id: string, msg: proto.IMessage | undefined): void {
    if (!id) return;
    const inflight = this.inFlightOutboundMessages.get(id);
    if (inflight) {
      this.inFlightOutboundMessages.delete(id);
      inflight.resolve(msg);
    }
  }

  public cacheOutboundRetryMessage(id: string, message: proto.IMessage | undefined, remoteJid?: string): void {
    if (!id || !message || remoteJid === 'status@broadcast') {
      this.resolveInFlightOutboundMessage(id, undefined);
      return;
    }
    const protoType = (message as any)?.protocolMessage?.type;
    if (
      protoType === proto.Message.ProtocolMessage.Type.HISTORY_SYNC_NOTIFICATION ||
      protoType === proto.Message.ProtocolMessage.Type.APP_STATE_SYNC_KEY_SHARE
    ) {
      this.resolveInFlightOutboundMessage(id, undefined);
      return;
    }
    this.outboundRetryMessages.delete(id);
    this.outboundRetryMessages.set(id, {
      message,
      remoteJid,
      storedAt: Date.now(),
    });
    this.trimBoundedMap(this.outboundRetryMessages, 400);
    this.resolveInFlightOutboundMessage(id, message);
    this.schedulePersistOutboundRetryCache();
    this.scheduleSessionCloudSync();
  }

  /**
   * Throttled (every 20s max) notification to CloudStateSync so newly established pairwise
   * Signal `session-*.json` files and `outbound-retry-cache.json` persist safely across Render restarts.
   */
  private scheduleSessionCloudSync(): void {
    if (!this.onCredsSaved) return;
    const now = Date.now();
    if (now - this.lastSessionCloudSyncAt < 20_000) return;
    this.lastSessionCloudSyncAt = now;
    try {
      this.onCredsSaved();
    } catch {}
  }

  /**
   * Pure cache lookup (including in-flight send wait up to 8s) returning BOTH the cached
   * `proto.IMessage` AND its original `remoteJid` so `SignalRetryHandler` knows the exact
   * destination chat JID even on self-device `@lid` retries.
   */
  private async lookupCachedOutboundEntry(key: {
    id?: string | null;
    remoteJid?: string | null;
    participant?: string | null;
  }): Promise<{ message: proto.IMessage; remoteJid?: string } | undefined> {
    const msgId = key?.id ? String(key.id) : '';
    if (!msgId) return undefined;
    if (key.remoteJid === 'status@broadcast') {
      const st = this.sentStatusMessages.get(msgId);
      return st?.message ? { message: st.message, remoteJid: 'status@broadcast' } : undefined;
    }

    const cachedOutbound = this.outboundRetryMessages.get(msgId);
    if (cachedOutbound?.message) {
      return { message: cachedOutbound.message, remoteJid: cachedOutbound.remoteJid };
    }
    const cachedRaw = this.rawMessages.get(msgId);
    if (cachedRaw?.message) {
      return { message: cachedRaw.message, remoteJid: cachedRaw.key?.remoteJid };
    }

    if (this.inFlightOutboundMessages.has(msgId)) {
      const inflight = this.inFlightOutboundMessages.get(msgId);
      if (inflight) {
        let timer: NodeJS.Timeout | undefined;
        try {
          const found = await Promise.race([
            inflight.promise,
            new Promise<undefined>((resolve) => {
              timer = setTimeout(() => resolve(undefined), 8000);
            }),
          ]);
          if (found) {
            const refreshed = this.outboundRetryMessages.get(msgId);
            return { message: found, remoteJid: refreshed?.remoteJid };
          }
        } finally {
          if (timer) clearTimeout(timer);
        }
      }
    }
    return undefined;
  }

  /**
   * Pure cache lookup (including in-flight send wait up to 8s) used by `SignalRetryHandler`.
   */
  private async lookupCachedOutboundMessage(key: {
    id?: string | null;
    remoteJid?: string | null;
    participant?: string | null;
  }): Promise<proto.IMessage | undefined> {
    const entry = await this.lookupCachedOutboundEntry(key);
    return entry?.message;
  }

  /**
   * Evicts a user (and any mapped PN <-> LID alternate) from Baileys' USync `userDevicesCache`
   * so added/removed/reinstalled phones are discovered immediately on the next send.
   */
  public invalidateDeviceCacheForJid(jid: string): void {
    const clean = String(jid || '').trim();
    if (!clean) return;
    const users = new Set<string>();
    const bare = clean.split('@')[0]?.split(':')[0];
    if (bare) users.add(bare);

    const alt = this.getFallbackAlternateChatId(clean);
    if (alt) {
      const altBare = alt.split('@')[0]?.split(':')[0];
      if (altBare) users.add(altBare);
    }
    for (const u of users) {
      this.userDevicesCache.del(u);
    }
  }

  /**
   * Purges all local pairwise Signal sessions (`session-<user>.*.json` + key-store entries)
   * when WhatsApp delivers `<notification type="encrypt"><identity/></notification>` (peer
   * reinstalled WhatsApp or rotated security code) or when a linked device is removed.
   * Baileys 6.7.x explicitly leaves identity-change handling unimplemented (`// not handling right now`),
   * which causes every future outgoing message to that contact to get stuck on "Waiting for this message"!
   */
  public async purgeSessionsForIdentityChange(
    jid: string,
    socket: any = this.socket,
    specificDeviceJids?: string[]
  ): Promise<number> {
    const keys = socket?.authState?.keys;
    const sigRepo = socket?.signalRepository;
    const users = new Set<string>();

    const clean = String(jid || '').trim();
    if (clean) {
      const bare = clean.split('@')[0]?.split(':')[0];
      if (bare) users.add(bare);
      const alt = this.getFallbackAlternateChatId(clean);
      if (alt) {
        const altBare = alt.split('@')[0]?.split(':')[0];
        if (altBare) users.add(altBare);
      }
      this.invalidateDeviceCacheForJid(clean);
      this.signalRetryHandler.clearFreshSessionMarker(clean);
      if (alt) this.signalRetryHandler.clearFreshSessionMarker(alt);
    }

    const signalIdsToDelete = new Set<string>();

    if (Array.isArray(specificDeviceJids) && specificDeviceJids.length > 0) {
      for (const devJid of specificDeviceJids) {
        const devClean = String(devJid || '').trim();
        if (!devClean) continue;
        this.signalRetryHandler.clearFreshSessionMarker(devClean);
        if (sigRepo && typeof sigRepo.jidToSignalProtocolAddress === 'function') {
          try {
            const addr = String(sigRepo.jidToSignalProtocolAddress(devClean));
            if (addr) signalIdsToDelete.add(addr);
          } catch {}
        } else {
          const u = devClean.split('@')[0]?.split(':')[0];
          const d = devClean.includes(':') ? devClean.split(':')[1]?.split('@')[0] : '0';
          if (u) signalIdsToDelete.add(`${u}.${d || '0'}`);
        }
      }
    } else {
      // Full identity rotation: purge device 0 + any existing `session-<user>.*.json` files on disk
      for (const u of users) {
        signalIdsToDelete.add(`${u}.0`);
      }
      try {
        if (fs.existsSync(this.authDir)) {
          for (const f of fs.readdirSync(this.authDir)) {
            if (!f.startsWith('session-') || !f.endsWith('.json')) continue;
            const stem = f.slice('session-'.length, -'.json'.length);
            const fileUser = stem.split('.')[0];
            if (fileUser && users.has(fileUser)) {
              signalIdsToDelete.add(stem);
            }
          }
        }
      } catch {}
    }

    if (signalIdsToDelete.size === 0) return 0;

    const sessionNulls: Record<string, null> = {};
    for (const signalId of signalIdsToDelete) {
      sessionNulls[signalId] = null;
      const safeFile = path.join(this.authDir, `session-${signalId.replace(/\//g, '__').replace(/:/g, '-')}.json`);
      if (fs.existsSync(safeFile)) {
        try {
          fs.unlinkSync(safeFile);
        } catch {}
      }
    }

    try {
      await keys?.set?.({ session: sessionNulls });
    } catch {}

    return signalIdsToDelete.size;
  }

  /**
   * Handles WhatsApp `<notification type="encrypt">` (`<identity/>` change) and `<notification type="devices">`
   * stanzas that Baileys 6.7.x ignores, preventing permanent "Waiting for this message" when a contact
   * reinstalls WhatsApp, switches phones, or adds/removes linked devices!
   */
  public async handleEncryptOrDeviceNotification(node: any, socket: any = this.socket): Promise<boolean> {
    const notifType = node?.attrs?.type;
    if (notifType === 'encrypt') {
      const from = String(node?.attrs?.from || '').trim();
      const identityNode = getBinaryNodeChild(node, 'identity');
      if (identityNode && from && from !== 's.whatsapp.net') {
        const purged = await this.purgeSessionsForIdentityChange(from, socket);
        console.warn(
          `🔑 [Identity Change:${this.tenantId}] ${from} changed Signal identity — purged ${purged} stale session(s) & evicted device cache so next message opens a fresh pkmsg session.`
        );
        this.recordDmTrace('identity_reset', from, `Purged ${purged} stale session(s) after identity change`);
        return true;
      }
      return false;
    }

    if (notifType === 'devices') {
      const from = String(node?.attrs?.from || '').trim();
      const children = Array.isArray(node?.content) ? node.content : [];
      let handled = false;
      for (const child of children) {
        const targetJid = String(child?.attrs?.jid || from || '').trim();
        if (targetJid) {
          this.invalidateDeviceCacheForJid(targetJid);
          handled = true;
        }
        if (child?.tag === 'remove') {
          const removedDevices = getBinaryNodeChildren(child, 'device')
            .map((d: any) => String(d?.attrs?.jid || '').trim())
            .filter(Boolean);
          if (removedDevices.length > 0) {
            await this.purgeSessionsForIdentityChange(targetJid, socket, removedDevices);
            console.log(
              `📱 [Devices Sync:${this.tenantId}] Purged ${removedDevices.length} removed device session(s) for ${targetJid || from}.`
            );
          }
        } else if (child?.tag === 'add' || child?.tag === 'update') {
          console.log(
            `📱 [Devices Sync:${this.tenantId}] Evicted USync device cache for ${targetJid || from} (${child.tag}).`
          );
        }
      }
      return handled;
    }

    return false;
  }

  public async getCachedGroupMetadata(jid: string): Promise<any | undefined> {
    if (!jid || !jid.endsWith('@g.us')) return undefined;
    const cached = this.groupMetadataCache.get(jid);
    if (cached && Date.now() - cached.fetchedAt < 180_000) {
      return cached.metadata;
    }
    try {
      const sock: any = this.socket;
      if (sock && typeof sock.groupMetadata === 'function') {
        const meta = await sock.groupMetadata(jid);
        if (meta && Array.isArray(meta.participants)) {
          this.groupMetadataCache.set(jid, { metadata: meta, fetchedAt: Date.now() });
          this.trimBoundedMap(this.groupMetadataCache, 300);
          return meta;
        }
      }
    } catch {}
    return cached?.metadata;
  }

  private async healSessionBeforeRepeatedRetry(participantJid: string, remoteJid?: string | null): Promise<void> {
    const sock: any = this.socket;
    const sigRepo = sock?.signalRepository;
    const keys = sock?.authState?.keys;
    if (!keys?.set) return;

    if (participantJid && sigRepo && typeof sigRepo.jidToSignalProtocolAddress === 'function') {
      try {
        const signalId = String(sigRepo.jidToSignalProtocolAddress(participantJid));
        if (signalId) {
          await keys.set({ session: { [signalId]: null } });
          const safeFile = path.join(this.authDir, `session-${signalId.replace(/\//g, '__').replace(/:/g, '-')}.json`);
          if (fs.existsSync(safeFile)) {
            try { fs.unlinkSync(safeFile); } catch {}
          }
          console.warn(
            `🩹 [Retry Self-Heal:${this.tenantId}] Purged corrupted Signal session "${signalId}" before repeated retry so WhatsApp establishes a fresh pkmsg session.`
          );
        }
      } catch {}
    }

    // For groups on repeated retry #2+, also mint a fresh SenderKey (iteration 0) + SKDM so stuck members decrypt immediately
    if (remoteJid && remoteJid.endsWith('@g.us')) {
      try {
        await keys.set({ 'sender-key-memory': { [remoteJid]: null } });
        const meId = String(sock?.authState?.creds?.me?.id || sock?.user?.id || '');
        if (meId && sigRepo && typeof sigRepo.jidToSignalProtocolAddress === 'function') {
          const meAddr = String(sigRepo.jidToSignalProtocolAddress(meId));
          const senderKeyName = `${remoteJid}::${meAddr}`;
          await keys.set({ 'sender-key': { [senderKeyName]: null } });
        }
      } catch {}
    }
  }

  private isOwnerParticipantJid(jid: string, socket: any = this.socket): boolean {
    const reqUser = String(jid || '').split('@')[0]?.split(':')[0]?.replace(/\D/g, '');
    if (!reqUser) {
      return false;
    }

    const ownerUsers = new Set<string>();
    const sockPhone = String(socket?.user?.id || '').split('@')[0]?.split(':')[0]?.replace(/\D/g, '');
    const sockLid = String(socket?.user?.lid || '').split('@')[0]?.split(':')[0]?.replace(/\D/g, '');
    if (sockPhone) ownerUsers.add(sockPhone);
    if (sockLid) ownerUsers.add(sockLid);

    for (const ownerJid of this.whatsappManager.getOwnerOnlyRecipients()) {
      const num = String(ownerJid || '').split('@')[0]?.split(':')[0]?.replace(/\D/g, '');
      if (num) ownerUsers.add(num);
    }

    return ownerUsers.has(reqUser);
  }

  /**
   * Provides stored message payloads to Baileys on Signal retry receipts,
   * including disk-persisted outbound messages, in-flight sends (zero race condition),
   * and `status@broadcast` payloads — preventing "Waiting for this message. This may take a while."
   * On retry attempt #2+ for a non-status participant, proactively purges the corrupted Signal
   * session right BEFORE Baileys' `assertSessions([participant], true)` so a spotless fresh
   * X3DH `pkmsg` session is negotiated immediately.
   */
  public async getMessageForRetry(key: {
    id?: string | null;
    remoteJid?: string | null;
    participant?: string | null;
  }): Promise<proto.IMessage | undefined> {
    const msgId = key?.id ? String(key.id) : '';
    if (!msgId) {
      return undefined;
    }
    if (key.remoteJid === 'status@broadcast') {
      return this.sentStatusMessages.get(msgId)?.message;
    }

    let found: proto.IMessage | undefined =
      this.outboundRetryMessages.get(msgId)?.message ||
      this.rawMessages.get(msgId)?.message;

    // Eliminate race condition if a fast <receipt type="retry"> arrived before sendMessage() resolved
    if (!found && this.inFlightOutboundMessages.has(msgId)) {
      const inflight = this.inFlightOutboundMessages.get(msgId);
      if (inflight) {
        let timer: NodeJS.Timeout | undefined;
        try {
          found = await Promise.race([
            inflight.promise,
            new Promise<undefined>((resolve) => {
              timer = setTimeout(() => resolve(undefined), 8000);
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      }
    }

    const participant = String(key.participant || key.remoteJid || '').trim();
    const attemptKey = `${msgId}:${participant}`;
    const prevAttempt = this.outboundRetryAttempts.get(attemptKey);
    const attemptCount = prevAttempt && Date.now() - prevAttempt.lastAt < 600_000 ? prevAttempt.count + 1 : 1;
    this.outboundRetryAttempts.set(attemptKey, { count: attemptCount, lastAt: Date.now() });
    this.trimBoundedMap(this.outboundRetryAttempts, 500);

    if (found) {
      if (attemptCount >= 2 && participant) {
        await this.healSessionBeforeRepeatedRetry(participant, key.remoteJid);
      }
      console.log(
        `🔄 [Retry Resend:${this.tenantId}] Fulfilling Signal retry #${attemptCount} for msg=${msgId} (chat=${key.remoteJid || '?'}, participant=${participant || '?'})`
      );
      this.recordDmTrace(
        'retry_resend',
        String(key.remoteJid || participant || '?'),
        `Re-encrypted retry #${attemptCount} cleanly`,
        msgId
      );
      return found;
    }

    console.warn(
      `⚠️ [Retry Miss:${this.tenantId}] No cached payload for msg=${msgId} (chat=${key.remoteJid || '?'}, participant=${participant || '?'})`
    );
    this.recordDmTrace(
      'retry_miss',
      String(key.remoteJid || participant || '?'),
      `Retry #${attemptCount} missed cache`,
      msgId
    );
    return undefined;
  }

  /**
   * Records participant JIDs from `<receipt type="retry" from="status@broadcast">`
   * stanzas so `relayMessage` knows which device requested a resend even when
   * Baileys takes its `sendToAll` path and omits `participant` and `statusJidList`.
   */
  public handleStatusReceiptNode(node: any): void {
    try {
      const attrs = node?.attrs;
      const isStatusReceipt = attrs?.from === 'status@broadcast' || attrs?.recipient === 'status@broadcast';
      if (!attrs || attrs.type !== 'retry' || !isStatusReceipt) {
        return;
      }
      const participant = String(
        attrs.participant || (attrs.from !== 'status@broadcast' ? attrs.from : '') || ''
      ).trim();
      if (!participant) {
        return;
      }

      const ids = new Set<string>();
      if (attrs.id) {
        ids.add(String(attrs.id));
      }
      if (Array.isArray(node.content)) {
        for (const child of node.content) {
          if (child?.tag === 'item' && child?.attrs?.id) {
            ids.add(String(child.attrs.id));
          } else if (child?.tag === 'list' && Array.isArray(child.content)) {
            for (const item of child.content) {
              if (item?.tag === 'item' && item?.attrs?.id) {
                ids.add(String(item.attrs.id));
              }
            }
          }
        }
      }

      for (const id of ids) {
        this.statusRetryParticipants.set(id, participant);
      }
      this.trimBoundedMap(this.statusRetryParticipants, 100);
    } catch {}
  }

  /**
   * Installs Signal encryption self-healing and stanza participant guards:
   * - For 1-on-1 DMs / groups: if `encryptMessage` hits "No session record" / "Bad MAC",
   *   forces `assertSessions([jid], true)` and retries encryption immediately instead of
   *   returning an empty 0-byte buffer that silently strips the recipient from the stanza!
   * - For `status@broadcast` fanouts (`activeStatusRelayDepth > 0`) or secondary companion
   *   devices (`device > 0`): gracefully skips un-sessioned devices so one unreachable device
   *   never blocks delivery to the primary phone.
   * - In `sendNode`: guarantees `addressing_mode="pn"` on `status@broadcast` and aborts if a
   *   non-status stanza ever has ALL recipient `<to>` nodes stripped down to 0.
   */
  public installSignalAndSendGuards(socket: any): void {
    if (!socket) return;

    // 0. Install spec-compliant `<receipt type="retry">` handler (direct top-level `<enc>` for 1:1 DM retries,
    //    per-JID serialization, inline `<keys>` injection, burst session reuse, owner LID detection & LID group retries!)
    this.signalRetryHandler.installOnSocket(socket);

    // 0a. Install identity-change / device-list notification self-healing AND server `<ack error="479">` retry fallback
    if (socket.ws && typeof socket.ws.on === 'function' && !(socket.ws as any).__cardosoSignalNotifHooked) {
      (socket.ws as any).__cardosoSignalNotifHooked = true;
      socket.ws.on('CB:notification', (node: any) => {
        this.handleEncryptOrDeviceNotification(node, socket).catch(() => {});
      });
      socket.ws.on('CB:ack', (node: any) => {
        if (node?.attrs?.class === 'message' && node?.attrs?.error) {
          this.signalRetryHandler.handleServerAckError(socket, node).catch(() => {});
        }
      });
    }

    // 0b. Fix Baileys 6.7.x `messages-send.js:358` LID-group SenderKey bug:
    //     When sending to a modern `addressingMode === 'lid'` group, Baileys passes our PN `meId` instead
    //     of our LID `meLid` into `encryptGroupMessage`, causing every group member to see
    //     "Waiting for this message. This may take a while."! Switching `meId` -> `resolveGroupMeLid(meId, meLid)`
    //     aligns SenderKeyName with WhatsApp's `addressing_mode="lid"` delivery!
    if (
      socket.signalRepository?.encryptGroupMessage &&
      !(socket.signalRepository.encryptGroupMessage as any).__cardosoLidFixed
    ) {
      const sigRepo = socket.signalRepository;
      const origEncryptGroup = sigRepo.encryptGroupMessage.bind(sigRepo);
      const wrappedEncryptGroup = async (args: { group: string; meId: string; data: Uint8Array }) => {
        if (args?.group && args.group.endsWith('@g.us')) {
          const cachedMeta =
            this.groupMetadataCache.get(args.group)?.metadata ||
            (await this.getCachedGroupMetadata(args.group));
          const isLidGroup = cachedMeta?.addressingMode === 'lid';
          const meLid = String(socket?.authState?.creds?.me?.lid || (socket?.user as any)?.lid || '').trim();
          if (isLidGroup && meLid) {
            const effectiveMeId = resolveGroupMeLid(args.meId, meLid);
            if (effectiveMeId !== args.meId) {
              return origEncryptGroup({ ...args, meId: effectiveMeId });
            }
          }
        }
        return origEncryptGroup(args);
      };
      (wrappedEncryptGroup as any).__cardosoLidFixed = true;
      sigRepo.encryptGroupMessage = wrappedEncryptGroup;
    }

    // Universally wrap `socket.sendMessage` so 100% of outbound messages from EVERY service
    // (transport, whatsappManager, statusReactor, pollQuiz, sendContactCard, welcomes, broadcasts)
    // pre-register an in-flight ID BEFORE transmitting and persist into `outbound-retry-cache.json`
    // immediately — eliminating "Waiting for this message. This may take a while." on Signal retries!
    if (typeof socket.sendMessage === 'function' && !(socket.sendMessage as any).__cardosoRetryWrapped) {
      const origSendMessage = socket.sendMessage.bind(socket);
      const wrappedSendMessage = async (jid: string, content: any, options?: any) => {
        const isStatus = jid === 'status@broadcast';
        const preId = !isStatus
          ? String(options?.messageId || generateMessageIDV2(socket?.user?.id))
          : (options?.messageId ? String(options.messageId) : undefined);
        const nextOpts = preId ? { ...(options || {}), messageId: preId } : options;

        if (preId && !isStatus) {
          this.registerInFlightOutboundMessage(preId);
        }
        try {
          const result = nextOpts !== undefined
            ? await origSendMessage(jid, content, nextOpts)
            : await origSendMessage(jid, content);
          const finalId = result?.key?.id ? String(result.key.id) : preId;
          if (!isStatus && finalId && result?.message) {
            this.cacheOutboundRetryMessage(finalId, result.message, jid);
            this.cacheRawMessage(result);
            if (preId && preId !== finalId) {
              this.resolveInFlightOutboundMessage(preId, result.message);
            }
          } else if (preId && !isStatus) {
            this.resolveInFlightOutboundMessage(preId, undefined);
          }
          return result;
        } catch (err) {
          if (preId && !isStatus) {
            this.resolveInFlightOutboundMessage(preId, undefined);
          }
          throw err;
        }
      };
      (wrappedSendMessage as any).__cardosoRetryWrapped = true;
      socket.sendMessage = wrappedSendMessage;
    }

    // Guard Baileys' executeUSyncQuery (called directly via sock.executeUSyncQuery inside getUSyncDevices):
    // When replying to a brand-new @lid or a number with a broken linked device, USyncDeviceProtocol.parser
    // throws on ANY single <error> node and kills the entire sendMessage()! Degrading gracefully to an empty
    // additional device list lets Baileys deliver straight to the recipient's primary phone (device 0)!
    if (typeof socket.executeUSyncQuery === 'function' && !(socket.executeUSyncQuery as any).__cardosoWrapped) {
      const origUSync = socket.executeUSyncQuery.bind(socket);
      const wrappedUSync = async (usyncQuery: any) => {
        try {
          return await origUSync(usyncQuery);
        } catch (err: any) {
          const isDeviceQuery = Array.isArray(usyncQuery?.protocols) &&
            usyncQuery.protocols.some((p: any) => p?.name === 'devices');
          if (isDeviceQuery && !socket?.signalRepository?.supportsStatusSessions) {
            console.warn(`🩹 [USync Guard:${this.tenantId}] Device lookup error (${err?.message || err}) — falling back to primary device.`);
            return { list: [], sideList: [] };
          }
          throw err;
        }
      };
      (wrappedUSync as any).__cardosoWrapped = true;
      socket.executeUSyncQuery = wrappedUSync;
    }

    if (socket.signalRepository?.encryptMessage && !(socket.signalRepository.encryptMessage as any).__cardosoWrapped) {
      const sigRepo = socket.signalRepository;
      const origEncrypt = sigRepo.encryptMessage.bind(sigRepo);
      const wrappedEncrypt = async (args: { jid: string; data: Buffer }) => {
        try {
          return await origEncrypt(args);
        } catch (err: any) {
          const targetDevice = args?.jid?.split(':')[1]?.split('@')[0] || '0';
          const isPrimaryDevice = targetDevice === '0' || !args?.jid?.includes(':');

          const errMsg = String(err?.message || err || '');
          const isSessionErr =
            errMsg.includes('No session record') ||
            errMsg.includes('No sessions') ||
            errMsg.includes('Session') ||
            errMsg.includes('session') ||
            errMsg.includes('MAC');

          // 1. For real 1-on-1 DMs / groups (NOT status@broadcast), self-heal the EXACT target JID's
          //    Signal session via assertSessions([args.jid], true) and retry encryption ONCE!
          //    CRITICAL: NEVER substitute a different `@lid` session's ciphertext into a `@s.whatsapp.net`
          //    `<to>` node — cross-JID ciphertext substitution guarantees Bad MAC ("Waiting for this message")!
          if (isSessionErr && this.activeStatusRelayDepth === 0 && typeof socket.assertSessions === 'function') {
            try {
              if (typeof sigRepo.jidToSignalProtocolAddress === 'function') {
                const signalId = String(sigRepo.jidToSignalProtocolAddress(args.jid));
                if (signalId && (errMsg.includes('MAC') || errMsg.includes('No open session'))) {
                  await socket?.authState?.keys?.set?.({ session: { [signalId]: null } }).catch(() => {});
                }
              }
              this.signalRetryHandler.clearFreshSessionMarker(args.jid);
              await socket.assertSessions([args.jid], true);
              const healed = await origEncrypt(args);
              if (healed?.ciphertext && healed.ciphertext.length > 0) {
                console.log(`🩹 [Signal Self-Heal:${this.tenantId}] Re-established session & encrypted DM for ${args.jid}!`);
                return healed;
              }
            } catch (healErr: any) {
              console.warn(`⚠️ [Signal Self-Heal:${this.tenantId}] Session re-assert failed for ${args.jid}: ${healErr?.message || healErr}`);
            }
          }

          // 2. ONLY skip with empty buffer for status@broadcast fanouts OR secondary companion devices (device > 0).
          //    NEVER silently drop the primary recipient device (device 0) of a 1-on-1 DM!
          if (isSessionErr && (this.activeStatusRelayDepth > 0 || !isPrimaryDevice)) {
            console.warn(
              `🛡️ [Signal Repository:${this.tenantId}] Skipping un-sessioned ${this.activeStatusRelayDepth > 0 ? 'status recipient' : 'secondary device'} ${args.jid}.`
            );
            return { type: 'msg', ciphertext: Buffer.alloc(0) };
          }
          throw err;
        }
      };
      (wrappedEncrypt as any).__cardosoWrapped = true;
      sigRepo.encryptMessage = wrappedEncrypt;
    }

    if (typeof socket.sendNode === 'function' && !(socket.sendNode as any).__cardosoWrapped) {
      const origSendNode = socket.sendNode.bind(socket);
      const wrappedSendNode = async (frame: any) => {
        const isStatusStanza = frame?.tag === 'message' && frame?.attrs?.to === 'status@broadcast';
        if (isStatusStanza) {
          // WhatsApp server on LID-migrated accounts strictly requires addressing_mode="pn" on status stanzas
          // to avoid rejecting with <ack error="479"/> (smax-invalid)
          frame.attrs.addressing_mode = 'pn';
        }

        const myPhoneUser = String(socket?.user?.id || socket?.authState?.creds?.me?.id || '')
          .split('@')[0]
          ?.split(':')[0]
          ?.replace(/\D/g, '');

        if (frame?.tag === 'message' && Array.isArray(frame.content)) {
          for (const child of frame.content) {
            if (child?.tag === 'participants' && Array.isArray(child.content)) {
              const beforeCount = child.content.length;
              const seenJids = new Set<string>();
              child.content = child.content.filter((toNode: any) => {
                if (!toNode || toNode.tag !== 'to' || !Array.isArray(toNode.content)) return false;
                const toJid = String(toNode.attrs?.jid || '');
                // Guard against Baileys 6.7.x `me.lid === ''` fallback generating a fake `<myPhone>@lid` node
                if (myPhoneUser && toJid.endsWith('@lid')) {
                  const toUser = toJid.split('@')[0]?.split(':')[0];
                  if (toUser === myPhoneUser) return false;
                }
                // Deduplicate identical participant stanzas while preserving authentic device targeting (e.g. :0 for phone)
                if (toJid) {
                  if (seenJids.has(toJid)) return false;
                  seenJids.add(toJid);
                }
                const encNode = toNode.content.find((c: any) => c?.tag === 'enc');
                if (encNode && (!encNode.content || encNode.content.length === 0)) {
                  return false;
                }
                return true;
              });
              // For non-status messages, NEVER silently transmit a ghost stanza whose encrypted recipients were all stripped!
              if (!isStatusStanza && beforeCount > 0 && child.content.length === 0) {
                throw new Error(`All encrypted participant nodes were empty for ${frame?.attrs?.to || 'unknown'}`);
              }
            }
          }
        }
        return await origSendNode(frame);
      };
      (wrappedSendNode as any).__cardosoWrapped = true;
      socket.sendNode = wrappedSendNode;
    }
  }

  /**
   * Instruments a Baileys socket to:
   * 1. Guard Baileys 6.7.9's `@lid` `me.lid.split(':')` crash on freshly paired sessions.
   * 2. Force `useUserDevicesCache: false` on `status@broadcast` relays (Baileys `sendMessage` strips it).
   * 3. Cache outgoing status payloads by message ID for retry receipts.
   * 4. Restore `statusJidList` and heal owner `:0` PN sessions when a retry arrives for `status@broadcast`,
   *    preventing Baileys `sendMessagesAgain` from sending empty participant lists or mangling `@lid` JIDs.
   */
  public installStatusHooks(socket: any): void {
    if (!socket) {
      return;
    }

    if (socket.ws && typeof socket.ws.on === 'function' && !(socket.ws as any).__statusReceiptHooked) {
      (socket.ws as any).__statusReceiptHooked = true;
      socket.ws.on('CB:receipt', (node: any) => this.handleStatusReceiptNode(node));
    }

    if (typeof socket.relayMessage === 'function' && !(socket.relayMessage as any).__statusWrapped) {
      const origRelay = socket.relayMessage.bind(socket);
      const wrappedRelay = async (jid: string, message: any, options: any = {}) => {
        if (jid !== 'status@broadcast') {
          // Guard against Baileys 6.7.9 messages-send.js:412 TypeError:
          // `authState.creds?.me?.lid.split(':')[0] || user` crashes if `me.lid` is undefined on a newly linked account;
          // setting it to '' makes `''.split(':')[0] || user` safely fall back to `user`!
          if (jid.endsWith('@lid') && socket?.authState?.creds?.me && socket.authState.creds.me.lid == null) {
            socket.authState.creds.me.lid = '';
          }
          // Cache non-status relayed messages BEFORE wire transmission so instant retries NEVER miss!
          if (options?.messageId && message) {
            this.cacheOutboundRetryMessage(String(options.messageId), message, jid);
          }
          return origRelay(jid, message, options);
        }

        this.activeStatusRelayDepth++;
        try {
          const relayOpts: any = { ...(options || {}), useUserDevicesCache: false };

          if (Array.isArray(relayOpts.statusJidList) && relayOpts.statusJidList.length > 0) {
            // Reactions to other people's statuses don't need owner session healing or posted-status retry caching
            if (!message?.reactionMessage) {
              await this.whatsappManager.ensureOwnerSessionHealthy(false);
              if (relayOpts.messageId) {
                this.cacheSentStatusMessage(String(relayOpts.messageId), message, relayOpts.statusJidList);
              }
            }
            return await origRelay(jid, message, relayOpts);
          }

          // Retry path (or omitted statusJidList): determine requester and ensure clean SKDM delivery
          const messageId = relayOpts.messageId ? String(relayOpts.messageId) : '';
          const recordedParticipant = messageId ? this.statusRetryParticipants.get(messageId) : undefined;
          const requesterJid = String(relayOpts.participant?.jid || recordedParticipant || '').trim();

          await this.whatsappManager.resetStatusSenderKeyMemory();

          if (!requesterJid || this.isOwnerParticipantJid(requesterJid, socket)) {
            await this.whatsappManager.ensureOwnerSessionHealthy(true);
            delete relayOpts.participant;
            let ownerRecipients = this.whatsappManager.getOwnerOnlyRecipients();
            if (ownerRecipients.length === 0) {
              const sockPhone = String(socket?.user?.id || '').split('@')[0]?.split(':')[0]?.replace(/\D/g, '');
              if (sockPhone) {
                ownerRecipients = [`${sockPhone}@s.whatsapp.net`];
              }
            }
            if (ownerRecipients.length > 0) {
              relayOpts.statusJidList = ownerRecipients;
            }
          } else if (requesterJid.endsWith('@s.whatsapp.net')) {
            if (!relayOpts.participant?.jid || !String(relayOpts.participant.jid).endsWith('@s.whatsapp.net')) {
              delete relayOpts.participant;
              const cleanUser = requesterJid.split('@')[0]?.split(':')[0];
              if (cleanUser) {
                relayOpts.statusJidList = [`${cleanUser}@s.whatsapp.net`];
              }
            }
          } else {
            // Third-party @lid retry: Baileys messages-send.js:366 encodes @lid participant retries as @s.whatsapp.net
            // when groupData is absent, so strip participant and use PN recipient list instead.
            delete relayOpts.participant;
            const cachedRecipients = messageId ? this.sentStatusMessages.get(messageId)?.statusJidList : undefined;
            const fallbackRecipients = (cachedRecipients && cachedRecipients.length > 0)
              ? cachedRecipients
              : this.whatsappManager.getStatusRecipients();
            if (fallbackRecipients.length > 0) {
              relayOpts.statusJidList = fallbackRecipients;
            }
          }

          return await origRelay(jid, message, relayOpts);
        } finally {
          this.activeStatusRelayDepth = Math.max(0, this.activeStatusRelayDepth - 1);
        }
      };
      (wrappedRelay as any).__statusWrapped = true;
      socket.relayMessage = wrappedRelay;
    }
  }

  private static safetyWarningPrinted = false;

  private printSafetyWarning(): void {
    if (WhatsAppBaileysTransport.safetyWarningPrinted) return;
    WhatsAppBaileysTransport.safetyWarningPrinted = true;
    console.log(`
⚠️  ==============================================================
⚠️  WHATSAPP WEB AUTOMATION BAN RISK NOTICE
⚠️  ==============================================================
⚠️  CARDOSO AI uses WhatsApp Web multi-device companion protocol.
⚠️  Meta actively monitors and suspends accounts detected using
⚠️  automated scripts or bulk unsolicited messaging.
⚠️
⚠️  SAFETY MEASURES INCLUDED IN THIS CODE:
⚠️  1. Mention-only trigger in groups (bot only speaks when tagged).
⚠️  2. Anti-spam typing presence and debounce delays.
⚠️  3. Per-student rate limits to prevent loop spamming.
⚠️  4. Never use your primary personal number for mass bots.
⚠️  ==============================================================
`);
  }
}

