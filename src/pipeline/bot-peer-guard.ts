/**
 * Multi-Layer Bot-to-Bot Loop Prevention Shield
 *
 * Ensures two CARDOSO AI instances (same server multi-tenant OR different servers)
 * and any external WhatsApp auto-responder / bot NEVER talk to each other or enter
 * an infinite message loop.
 *
 * Layers:
 *   1. Local Multi-Tenant Bot Registry (connected owner + all tenant numbers/JIDs/LIDs)
 *   2. Invisible Zero-Width Peer Signature (cross-server CARDOSO-to-CARDOSO detection)
 *   3. External Auto-Responder / Bot Text Pattern Detection
 *   4. Rapid Ping-Pong Velocity Circuit Breaker (per-chat consecutive fast replies)
 */

export const CARDOSO_PEER_MARK = '\u200B\u2060\u200C';

const DEFAULT_PEER_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const PING_PONG_COOLDOWN_MS = 5 * 60 * 1000;     // 5 minutes mute if robotic bot ping-pong detected
const FAST_REPLY_THRESHOLD_MS = 1800;            // <=1.8s reply after bot sent = robotic instant auto-reply (never catches humans)
const MAX_CONSECUTIVE_FAST_TURNS = 3;            // 3 consecutive sub-1.8s robotic bounces => bot loop
const BURST_WINDOW_MS = 2 * 60 * 1000;           // 2 minutes window
const MAX_FAST_TURNS_IN_WINDOW = 12;             // 12 sub-1.8s robotic exchanges in 2 mins => bot loop

const EXTERNAL_BOT_PATTERNS: RegExp[] = [
  /\bthis\s+is\s+an?\s+automated\b/i,
  /\bautomated\s+(?:message|reply|response)\b/i,
  /\bauto[\s-]?repl(?:y|ied)\b/i,
  /\bdo\s+not\s+reply\s+to\s+this\b/i,
  /\breply\s+(?:with\s+)?(?:1|a\s+number|stop)\s+(?:for|to)\b/i,
  /\bpress\s+1\s+for\b/i,
  /\bsend\s+stop\s+to\s+unsubscribe\b/i,
  /\bthank(?:s|\s+you)\s+for\s+contacting\b.*\b(?:away|back\s+to\s+you|shortly|moment)\b/i,
  /\bwe(?:'re|\s+are)\s+currently\s+(?:away|closed|unavailable)\b/i,
  /\bwe\s+will\s+get\s+back\s+to\s+you\s+as\s+soon\s+as\s+possible\b/i,
  /\bpowered\s+by\s+(?:whatsapp|twilio|wati|manychat|chatfuel|botpress|cardoso)\b/i,
  /\bfariin\s+toos\s+ah\b/i,
  /\bsi\s+toos\s+ah\s+ayay\s+u\s+soo\s+baxday\b/i,
  /\bjawaab\s+toos\s+ah\b/i,
];

function normalizeIdentifier(raw?: string): string[] {
  if (!raw) return [];
  const trimmed = String(raw).trim().toLowerCase();
  if (!trimmed) return [];
  const keys = new Set<string>();
  keys.add(trimmed);

  // Strip device suffix (e.g. "252634445566:12@s.whatsapp.net" -> "252634445566")
  const basePart = trimmed.split('@')[0].split(':')[0];
  const digits = basePart.replace(/\D/g, '');
  if (digits.length >= 7) {
    keys.add(digits);
    // Also index last 9 digits to handle local "063..." vs "+25263..." formats cleanly
    if (digits.length >= 9) {
      keys.add(digits.slice(-9));
    }
  }
  return Array.from(keys);
}

interface PingPongState {
  lastBotSentAt: number;
  consecutiveFastReplies: number;
  fastReplyTimestamps: number[];
  mutedUntil: number;
}

class GlobalBotPeerRegistry {
  // tenantId -> Set of normalized identifiers (phone digits, JIDs, LIDs)
  private ownIdentitiesByTenant: Map<string, Set<string>> = new Map();
  // normalized identifier -> expiry epoch ms
  private detectedBotPeers: Map<string, number> = new Map();

  public registerOwnIdentity(tenantId: string, ...identifiers: Array<string | undefined | null>): void {
    const tid = (tenantId || 'owner').trim();
    let set = this.ownIdentitiesByTenant.get(tid);
    if (!set) {
      set = new Set<string>();
      this.ownIdentitiesByTenant.set(tid, set);
    }
    for (const id of identifiers) {
      if (!id) continue;
      for (const norm of normalizeIdentifier(id)) {
        set.add(norm);
      }
    }
  }

  public unregisterOwnIdentity(tenantId: string): void {
    this.ownIdentitiesByTenant.delete((tenantId || 'owner').trim());
  }

  public isOtherLocalBot(
    myTenantId: string,
    ...candidateIds: Array<string | undefined | null>
  ): boolean {
    const myTid = (myTenantId || 'owner').trim();
    const candidates = new Set<string>();
    for (const id of candidateIds) {
      if (!id) continue;
      for (const norm of normalizeIdentifier(id)) {
        candidates.add(norm);
      }
    }
    if (candidates.size === 0) return false;

    for (const [tid, idSet] of this.ownIdentitiesByTenant.entries()) {
      if (tid === myTid) continue;
      for (const cand of candidates) {
        if (idSet.has(cand)) {
          return true;
        }
      }
    }
    return false;
  }

  public markDetectedBotPeer(
    ttlMs: number = DEFAULT_PEER_TTL_MS,
    ...identifiers: Array<string | undefined | null>
  ): void {
    const expiresAt = Date.now() + ttlMs;
    for (const id of identifiers) {
      if (!id) continue;
      for (const norm of normalizeIdentifier(id)) {
        this.detectedBotPeers.set(norm, expiresAt);
      }
    }
    // Keep memory bounded
    if (this.detectedBotPeers.size > 2000) {
      const now = Date.now();
      for (const [k, exp] of this.detectedBotPeers.entries()) {
        if (exp <= now) this.detectedBotPeers.delete(k);
      }
    }
  }

  public isDetectedBotPeer(...candidateIds: Array<string | undefined | null>): boolean {
    const now = Date.now();
    for (const id of candidateIds) {
      if (!id) continue;
      for (const norm of normalizeIdentifier(id)) {
        const exp = this.detectedBotPeers.get(norm);
        if (exp !== undefined) {
          if (exp > now) return true;
          this.detectedBotPeers.delete(norm);
        }
      }
    }
    return false;
  }

  public clearForTests(): void {
    this.ownIdentitiesByTenant.clear();
    this.detectedBotPeers.clear();
  }
}

export const botPeerRegistry = new GlobalBotPeerRegistry();

export function hasCardosoPeerMark(text?: string): boolean {
  return Boolean(text && text.includes(CARDOSO_PEER_MARK));
}

export function stripCardosoPeerMark(text: string): string {
  if (!text || !text.includes(CARDOSO_PEER_MARK)) return text;
  return text.split(CARDOSO_PEER_MARK).join('');
}

/**
 * Appends an invisible zero-width peer signature to outbound WhatsApp bot replies
 * so any other CARDOSO AI instance (even on a separate server) immediately recognizes
 * it came from a bot and never replies back.
 *
 * Skips messages ending with URLs, inline code/code blocks, or short numeric OTPs
 * so copy-pasting links/codes is never affected.
 */
export function tagOutboundBotText(text: string): string {
  if (!text) return text;
  if (text.includes(CARDOSO_PEER_MARK)) return text;
  const trimmed = text.trimEnd();
  if (!trimmed) return text;
  if (/(?:https?:\/\/\S+|`|^\d{4,8}$)/i.test(trimmed)) {
    return text;
  }
  return `${text}${CARDOSO_PEER_MARK}`;
}

export function isAutomatedExternalBotText(text?: string): boolean {
  if (!text) return false;
  const clean = stripCardosoPeerMark(text).trim();
  if (clean.length < 8) return false;
  return EXTERNAL_BOT_PATTERNS.some((re) => re.test(clean));
}

export interface BotPeerCheckInput {
  tenantId: string;
  senderId?: string;
  senderPhone?: string;
  chatId?: string;
  content?: string;
  isFromMe?: boolean;
  isGroup?: boolean;
}

export interface BotPeerCheckResult {
  blocked: boolean;
  reason?: string;
}

/**
 * Checks Layers 1-3 (Local Multi-Tenant Bot Numbers, Invisible Peer Signature,
 * Previously Detected Bot Peers, and External Auto-Responder Templates).
 */
export function checkBotPeerIncoming(input: BotPeerCheckInput): BotPeerCheckResult {
  // Never block host phone's own commands (self-chat / admin fromMe)
  if (input.isFromMe) {
    return { blocked: false };
  }

  const ids = input.isGroup
    ? [input.senderId, input.senderPhone]
    : [input.senderId, input.senderPhone, input.chatId];

  // Layer 1: Cross-server invisible CARDOSO peer signature — ALWAYS drop (100% sent by a bot!)
  if (hasCardosoPeerMark(input.content)) {
    botPeerRegistry.markDetectedBotPeer(DEFAULT_PEER_TTL_MS, ...ids);
    return { blocked: true, reason: 'Cross-instance CARDOSO bot peer signature detected' };
  }

  // Allow human subscribers to send explicit onboarding/pairing commands (!pair, !pdf, !join, !guide)
  // to the Owner bot — a bot never originates these commands (and Layer 1 above already blocks bot-tagged texts).
  const cleanText = stripCardosoPeerMark(input.content || '').trim();
  const isHumanOnboardingCommand =
    input.tenantId === 'owner' &&
    /^!(?:pair|pdf|guide|join|diiwaangeli|codso)\b/i.test(cleanText);

  // Layer 2: Known local multi-tenant bot phone/JID/LID
  if (!isHumanOnboardingCommand && botPeerRegistry.isOtherLocalBot(input.tenantId, ...ids)) {
    return { blocked: true, reason: 'Known local CARDOSO bot peer number blocked' };
  }

  // Layer 2b: Previously detected remote bot peer (24h TTL)
  if (!isHumanOnboardingCommand && botPeerRegistry.isDetectedBotPeer(...ids)) {
    return { blocked: true, reason: 'Previously detected bot peer muted' };
  }

  // Layer 3: External auto-responder / third-party bot text signature
  if (isAutomatedExternalBotText(input.content)) {
    return { blocked: true, reason: 'Automated external bot / auto-reply message ignored' };
  }

  return { blocked: false };
}

/**
 * Layer 4: Per-Router Rapid Ping-Pong Velocity Circuit Breaker.
 * Stops accidental bot-to-bot ping-pong with unknown third-party bots.
 */
export class BotPingPongGuard {
  private states: Map<string, PingPongState> = new Map();

  public recordBotReply(chatId: string, now: number = Date.now()): void {
    const key = String(chatId || '').trim().toLowerCase();
    if (!key) return;
    const state = this.states.get(key) || {
      lastBotSentAt: 0,
      consecutiveFastReplies: 0,
      fastReplyTimestamps: [],
      mutedUntil: 0,
    };
    state.lastBotSentAt = now;
    this.states.set(key, state);
    if (this.states.size > 1000) {
      const oldestKey = this.states.keys().next().value;
      if (oldestKey) this.states.delete(oldestKey);
    }
  }

  public checkIncomingTurn(chatId: string, now: number = Date.now()): BotPeerCheckResult {
    const key = String(chatId || '').trim().toLowerCase();
    if (!key) return { blocked: false };
    const state = this.states.get(key);
    if (!state) return { blocked: false };

    if (state.mutedUntil > now) {
      return { blocked: true, reason: 'Ping-pong bot loop cooldown active' };
    }

    if (state.lastBotSentAt > 0) {
      const delta = now - state.lastBotSentAt;
      if (delta >= 0 && delta <= FAST_REPLY_THRESHOLD_MS) {
        state.consecutiveFastReplies += 1;
        state.fastReplyTimestamps.push(now);
      } else if (delta > 15_000) {
        state.consecutiveFastReplies = 0;
      }

      // Prune timestamps outside rolling 2-minute window
      state.fastReplyTimestamps = state.fastReplyTimestamps.filter(
        (ts) => now - ts <= BURST_WINDOW_MS
      );

      if (
        state.consecutiveFastReplies >= MAX_CONSECUTIVE_FAST_TURNS ||
        state.fastReplyTimestamps.length >= MAX_FAST_TURNS_IN_WINDOW
      ) {
        state.mutedUntil = now + PING_PONG_COOLDOWN_MS;
        state.consecutiveFastReplies = 0;
        return { blocked: true, reason: 'Rapid bot-to-bot ping-pong loop broken automatically' };
      }
    }

    return { blocked: false };
  }

  public resetChat(chatId: string): void {
    this.states.delete(String(chatId || '').trim().toLowerCase());
  }
}
