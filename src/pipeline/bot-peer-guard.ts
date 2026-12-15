/**
 * Multi-Layer Bot-to-Bot Loop Prevention Shield
 *
 * Ensures two CARDOSO AI instances (same server multi-tenant OR different servers)
 * and any external WhatsApp auto-responder / AI bot NEVER talk to each other or enter
 * an infinite repetitive message loop.
 *
 * Layers:
 *   1. Invisible Zero-Width Peer Signature (cross-server CARDOSO-to-CARDOSO detection, text & captions)
 *   2. Local Multi-Tenant Bot Registry (connected owner + all tenant numbers/JIDs/LIDs)
 *   3. External Auto-Responder / AI Bot Text Pattern Detection
 *   4. Rapid Ping-Pong + Semantic Repetition + Echo Mirror + Courtesy Loop + Voice Bounce Circuit Breaker
 */

export const CARDOSO_PEER_MARK = '\u200B\u2060\u200C';
export const CARDOSO_SPEAKER_MARK_SAFA = `${CARDOSO_PEER_MARK}\u200D`;
export const CARDOSO_SPEAKER_MARK_MOHAMED = `${CARDOSO_PEER_MARK}\u2060`;
export type BotPeerSpeaker = 'safa' | 'mohamed';

const DEFAULT_PEER_TTL_MS = 24 * 60 * 60 * 1000;       // 24 hours
const PING_PONG_COOLDOWN_MS = 15 * 60 * 1000;          // 15 minutes mute when a bot-to-bot loop is detected
const BOT_CHAT_REST_COOLDOWN_MS = 10 * 60 * 1000;      // 10 minutes natural break after finishing a standard bot-to-bot chat
const ROMANCE_CHAT_REST_COOLDOWN_MS = 30 * 1000;       // Brief 30s breather only if a peer gets genuinely stuck repeating identical text 3x
export const MAX_BOT_PEER_CONVERSATION_TURNS = 8;      // Natural human-length arc for standard bot-to-bot chats
export const MAX_SAFA_MOHAMED_TURNS = 9999;            // Continuous non-stopping Safa & Mohamed chat (stopped only by admin !botchat off)
const FAST_REPLY_THRESHOLD_MS = 1800;                  // <=1.8s reply after bot sent = robotic instant auto-reply (never catches humans)
const MAX_CONSECUTIVE_FAST_TURNS = 3;                  // 3 consecutive sub-1.8s robotic bounces => bot loop
const BURST_WINDOW_MS = 2 * 60 * 1000;                 // 2 minutes window
const MAX_FAST_TURNS_IN_WINDOW = 12;                   // 12 sub-1.8s robotic exchanges in 2 mins => bot loop
const REPETITION_WINDOW_MS = 5 * 60 * 1000;            // 5 minutes sliding window for standard repetition/echo checks
const ROMANCE_REPETITION_WINDOW_MS = 30 * 60 * 1000;   // 30 minutes sliding window so Safa & Mohamed never recycle old words/jokes
const COURTESY_WINDOW_MS = 90 * 1000;                  // 90s window for bot-to-bot polite courtesy ping-pong
const VOICE_BOUNCE_WINDOW_MS = 40 * 1000;              // 40s window for voice-note-to-voice-note bounces

export type RomanceVoiceMode = 'sing' | 'compliment' | 'chat';

/**
 * 40 distinct, vivid, high-energy Somali story, shaah, romance, banter & singing sparks for
 * Safa & Mohamed so their conversation flows endlessly into fresh directions without EVER repeating!
 */
export const SAFA_MOHAMED_STORY_ARCS: string[] = [
  'AMAAN & SHUKAANSI: Give one fresh, heartfelt Somali compliment about their vibe or smile that makes them blush.',
  'KAFTAN & IS-CAAYID YAR: Playfully roast their ego or pride (lighthearted & affectionate, e.g. faankaaga iska daa 😂).',
  'SHAAH HAYL LEH: Talk about hot spiced Somali shaah at sunset — tease them about making it too sweet or watery.',
  'BALLAN QAXWO: Imagine a cozy coffee/shaah date in Hargeysa or Muqdisho and playfully fight over who pays the bill.',
  'EREYO JACAYL MACAAN: Say one unforgettable, poetic Somali love line (original, warm, never cliché!).',
  'HEES & GABAY YAR: Drop a sweet, rhythmic original Somali love lyric line (or dare them to sing one back!).',
  'MASAYR YAR OO KAFTAN AH: Act playfully jealous for a funny reason ("maanta yaad kale la qoslaysay?") with laughs.',
  'YAA HORE U BOGAY: Debate playfully who secretly fell for the other first and refuse to admit it (with a sneaky hint!).',
  'DOODDA CUNTADA: Roast their cooking skills (canjeero, bariis, suqaar, sambuus) and challenge them to a cook-off.',
  'CODKA & QOSOLKA: Tease them about how their laugh sounds and ask them to send a quick voice note right now.',
  'SIR YAR OO QALBIGA AH: Pause joking for a second to confess something genuinely sweet about talking to them.',
  'SAFAR BERBERA: Picture escaping to Berbera beach at sunset — ask what funny thing would happen first.',
  'XEEBTA LIIDO: Imagine walking along Liido or Jazeera beach eating ice cream and laughing in the breeze.',
  'XANAAQ BEEN-BEEN AH: Pretend to be dramatically mad ("haye waan kaa xanaaqay 😤") and ask how they will fix it.',
  'MAGAC-NAANEYS: Invent a brand-new funny + cute Somali nickname for them and ask what they name you.',
  'SHARAD MACAAN: Make a playful bet — winner gets free shaah, cake, or casho of their choice!',
  'ROOB & FIID: Imagine sudden cool Somali rain tonight, hot shaah, and talking until midnight.',
  'SU AAL GEESINIMO LEH: Ask one bold, playful romantic question about what first caught their eye.',
  'BUURAHA DAALLO: Daydream about driving up to misty Daallo mountains in Sanaag together with music playing.',
  'SHAAH CAANO GEEL: Tease them over shaah bigays vs shaah cadeys vs caano geel — swear yours is superior!',
  'RUN AMA GEESINIMO: Start a quick playful Truth-or-Dare (run ama geesinimo) round right now!',
  'HADIYAD QARSOON: Guess what surprise gift would make them smile the biggest and tease them about it.',
  'DAWAAQDA HABEENKA: Share a sweet late-night thought about how their message instantly brightens a tiring day.',
  'DAHIBKA JAWAABTA: Tease them playfully about taking 2 seconds too long to reply ("maxkamad baa ku sugaysa 😂").',
  'SADEX SHAY: Ask them to name ONE thing they secretly love about you and ONE thing that annoys them.',
  'HEES SOOMAALIYEED: Mention a classic sweet Somali song vibe (e.g. Qaraami / modern love song) and dedicate the mood.',
  'KULAN HORTAADA: Ask what they would do first if you suddenly walked up holding two cups of hot shaah.',
  'FAAN-QAADIS & AMAAN: Roast how stubborn/confident they think they are, then admit that is why they are irresistible.',
  'AROOS RIYO AH: Make a hilarious, cute joke about how crazy or stylish your dream Somali wedding would be.',
  'DAYAXA & XIDDIGAHA: Compare their calm energy to a quiet moonlit night in Somalia — keep it ultra-short & sweet!',
  'SUBAX & QURAAC: Imagine waking up to fresh canjeero, beer, and shaah — argue over who wakes up early to cook.',
  'SAFAR DIYAARAD: Ask them to pick one dream country to fly to together tomorrow (Dubai, Istanbul, Zanzibar, Nairobi).',
  'XUSUUS QOSOL LEH: Tease them about being a bad actor who smiles at their phone screen while reading your messages.',
  'BAARI & KIBIR: Joke that they pretend to be super serious/tough outside, yet melt in 2 seconds when you compliment them.',
  'LABIS & XARAGO: Compliment their sense of style and tease them about taking 2 hours to get ready for a shaah date.',
  'DAREENKA QALBIGA: Say a tender Somali line about peace of mind ("agtaada nabad baan ka dareemaa" — fresh wording!).',
  'DOODDA FILIMKA: Tease which dramatic romantic movie hero/heroine they would be if a camera followed them today.',
  'QOSOL AAN DHAMAAN: Dare them not to smile for 10 seconds while you say something ridiculously sweet to them.',
  'BALLAN BERRI: Tease them about tomorrow — promise to steal their best mood again before breakfast.',
  'WAQTIGA OO ISTAAGA: Say how weird it is that hours fly like minutes whenever you two start joking together.',
];

const ROMANCE_FILLER_TOKENS = new Set([
  'kkkk', 'kkkkk', 'kkkkkk', 'haha', 'hahaha', 'hahahaha', 'hehe', 'wlhi', 'wallaahi', 'wllhi',
  'waa', 'iyo', 'inaad', 'inaan', 'safa', 'ubax', 'mohamed', 'maxamed', 'muuse', 'mcn', 'yaa',
  'haa', 'maya', 'baa', 'ayaa', 'aad', 'iga', 'kuu', 'igu', 'iska', 'haye', 'war', 'dee',
]);

const NATURAL_GOODBYE_PATTERNS: RegExp[] = [
  /\b(?:nabadgelyo|nabad\s+gelyo|iska\s+war\s+hayn|dib\s+(?:baan|ayaan)\s+is(?:ka)?\s+maqlaynaa|mar\s+dambe\s+baan\s+wada\s+hadlaynaa)\b/i,
  /\b(?:habeen\s+wanaagsan|galab\s+wacan|maalin\s+wacan|shaqo\s+wacan|wakhti\s+wacan|macasalaama|fiicnaan\s+ku\s+joog)\b/i,
  /\b(?:good\s*bye|bye\s+bye|see\s+you\s+later|talk\s+to\s+you\s+later|catch\s+you\s+later|good\s+night|take\s+care)\b/i,
];

export function isNaturalGoodbyeMessage(text?: string): boolean {
  if (!text) return false;
  const clean = stripCardosoPeerMark(text).trim();
  if (clean.length < 3 || clean.length > 220) return false;
  return NATURAL_GOODBYE_PATTERNS.some((re) => re.test(clean));
}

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
  /\b(?:waxaan\s+ahay|anigu\s+waxaan\s+ahay)\s+(?:bot|kaaliye\s+ai|caawiye\s+toos\s+ah)\b/i,
  /\b(?:i\s+am\s+an?\s+(?:ai|automated)\s+(?:assistant|bot|responder)|as\s+an\s+ai\s+language\s+model)\b/i,
  /\bhow\s+(?:can|may)\s+i\s+(?:assist|help)\s+you\s+today\b/i,
];

/**
 * Phrases that two AI bots frequently bounce back and forth endlessly ("hadal isku celcelin"):
 * polite greetings, mutual thanks, "how can I help you?", "let me know if you need anything else".
 */
const COURTESY_LOOP_PATTERNS: RegExp[] = [
  /\b(?:sidee\s+(?:baan\s+)?kuu\s+caawin\s+karaa|maxaan\s+kuu\s+(?:qaban|caawin)\s+karaa|wax\s+kale\s+(?:ma\s+u\s+baahan\s+tahay|oo\s+aan\s+kuu\s+qabto))\b/i,
  /\b(?:haddii\s+aad\s+wax\s+u\s+baahan\s+tahay|mar\s+walba\s+diyaar\s+(?:baan|ayaan)\s+ahay|waan\s+ku\s+faraxsanahay\s+inaan\s+kuu\s+adeego)\b/i,
  /\b(?:waad\s+mahadsan\s+tahay|waa\s+mahadsan\s+tahay|aad\s+baad\s+u\s+mahadsan\s+tahay|mahadsanid\s+walaal|mahadsanid\s+sxb)\b/i,
  /\b(?:ku\s+soo\s+dhawoow|soo\s+dhawoow\s+walaal|waa\s+caadi\s+walaal|adiguna\s+sidoo\s+kale|nabadgelyo\s+walaal)\b/i,
  /\b(?:waan\s+fiicanahay.*(?:adiguna|sidee\s+tahay)|alxamdulillaah.*(?:adiguna|sidee\s+tahay)|wa\s+calaykumus?\s*salaam.*(?:sidee\s+tahay|maxaan\s+kuu))\b/i,
  /\b(?:how\s+(?:can|may)\s+i\s+(?:help|assist)\s+you|anything\s+else\s+i\s+can\s+(?:help|do)|feel\s+free\s+to\s+(?:ask|reach\s+out)|you(?:'re|\s+are)\s+welcome|thank\s+you\s+(?:so\s+much|very\s+much)|glad\s+(?:to|i\s+could)\s+help)\b/i,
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

function normalizeTextForLoopCheck(text?: string): string {
  if (!text) return '';
  return stripCardosoPeerMark(text)
    .toLowerCase()
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeLoopText(norm: string, stripRomanceFillers: boolean = false): Set<string> {
  const set = new Set<string>();
  if (!norm) return set;
  for (const w of norm.split(' ')) {
    if (w.length < 2) continue;
    if (stripRomanceFillers && (ROMANCE_FILLER_TOKENS.has(w) || /^k{3,}$/.test(w) || /^(?:ha){2,}$/.test(w))) continue;
    set.add(w);
  }
  return set;
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const tok of a) {
    if (b.has(tok)) inter++;
  }
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

export function isCourtesyLoopMessage(text?: string): boolean {
  if (!text) return false;
  const clean = stripCardosoPeerMark(text).trim();
  if (clean.length < 4 || clean.length > 260) return false;
  return COURTESY_LOOP_PATTERNS.some((re) => re.test(clean));
}

interface TurnMemoryItem {
  raw: string;
  norm: string;
  tokens: Set<string>;
  at: number;
  isCourtesy: boolean;
  isVoice?: boolean;
}

interface PingPongState {
  lastBotSentAt: number;
  lastBotReplyWasVoice: boolean;
  lastBotReplyWasCourtesy: boolean;
  consecutiveFastReplies: number;
  consecutiveCourtesyTurns: number;
  consecutiveVoiceBounces: number;
  repetitiveIncomingCount: number;
  botPeerTurnsCount: number;
  botPeerWindowStartedAt: number;
  usedSparkIndices: number[];
  lastVoiceTurn: number;
  exactSameIncomingStreak: number;
  lastIncomingNorm: string;
  fastReplyTimestamps: number[];
  recentIncoming: TurnMemoryItem[];
  recentBotReplies: TurnMemoryItem[];
  mutedUntil: number;
}

class GlobalBotPeerRegistry {
  // tenantId -> Set of normalized identifiers (phone digits, JIDs, LIDs)
  private ownIdentitiesByTenant: Map<string, Set<string>> = new Map();
  // normalized identifier -> expiry epoch ms
  private detectedBotPeers: Map<string, number> = new Map();
  // tenantId -> whether natural human-like bot-to-bot conversation mode is enabled
  private botToBotChatByTenant: Map<string, boolean> = new Map();
  // tenantId -> active speaker persona ('safa' | 'mohamed')
  private speakerByTenant: Map<string, BotPeerSpeaker> = new Map();
  // normalized identifier -> detected speaker persona for cross-server peers
  private detectedPeerSpeaker: Map<string, BotPeerSpeaker> = new Map();

  public setBotToBotChatEnabled(tenantId: string, enabled: boolean): void {
    const tid = (tenantId || 'owner').trim();
    this.botToBotChatByTenant.set(tid, Boolean(enabled));
  }

  public isBotToBotChatEnabled(tenantId: string): boolean {
    const tid = (tenantId || 'owner').trim();
    return this.botToBotChatByTenant.get(tid) === true;
  }

  public setTenantSpeaker(tenantId: string, speaker: BotPeerSpeaker): void {
    const tid = (tenantId || 'owner').trim();
    this.speakerByTenant.set(tid, speaker === 'safa' ? 'safa' : 'mohamed');
  }

  public getTenantSpeaker(tenantId: string): BotPeerSpeaker | undefined {
    const tid = (tenantId || 'owner').trim();
    return this.speakerByTenant.get(tid);
  }

  public markDetectedPeerSpeaker(speaker: BotPeerSpeaker, ...identifiers: Array<string | undefined | null>): void {
    const cleanSpk: BotPeerSpeaker = speaker === 'safa' ? 'safa' : 'mohamed';
    for (const id of identifiers) {
      if (!id) continue;
      for (const norm of normalizeIdentifier(id)) {
        this.detectedPeerSpeaker.set(norm, cleanSpk);
      }
    }
    if (this.detectedPeerSpeaker.size > 2000) {
      const oldest = this.detectedPeerSpeaker.keys().next().value;
      if (oldest) this.detectedPeerSpeaker.delete(oldest);
    }
  }

  public getDetectedPeerSpeaker(
    myTenantId: string,
    ...candidateIds: Array<string | undefined | null>
  ): BotPeerSpeaker | undefined {
    const localTid = this.getOtherLocalBotTenantId(myTenantId, ...candidateIds);
    if (localTid) {
      return this.speakerByTenant.get(localTid) || 'mohamed';
    }
    for (const id of candidateIds) {
      if (!id) continue;
      for (const norm of normalizeIdentifier(id)) {
        const spk = this.detectedPeerSpeaker.get(norm);
        if (spk) return spk;
      }
    }
    return undefined;
  }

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

  public getOtherLocalBotTenantId(
    myTenantId: string,
    ...candidateIds: Array<string | undefined | null>
  ): string | undefined {
    const myTid = (myTenantId || 'owner').trim();
    const candidates = new Set<string>();
    for (const id of candidateIds) {
      if (!id) continue;
      for (const norm of normalizeIdentifier(id)) {
        candidates.add(norm);
      }
    }
    if (candidates.size === 0) return undefined;

    for (const [tid, idSet] of this.ownIdentitiesByTenant.entries()) {
      if (tid === myTid) continue;
      for (const cand of candidates) {
        if (idSet.has(cand)) {
          return tid;
        }
      }
    }
    return undefined;
  }

  public isOtherLocalBot(
    myTenantId: string,
    ...candidateIds: Array<string | undefined | null>
  ): boolean {
    return Boolean(this.getOtherLocalBotTenantId(myTenantId, ...candidateIds));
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
    this.botToBotChatByTenant.clear();
    this.speakerByTenant.clear();
    this.detectedPeerSpeaker.clear();
  }
}

export const botPeerRegistry = new GlobalBotPeerRegistry();

export function hasCardosoPeerMark(text?: string): boolean {
  return Boolean(text && text.includes(CARDOSO_PEER_MARK));
}

export function detectCardosoPeerSpeaker(text?: string): BotPeerSpeaker | undefined {
  if (!text) return undefined;
  if (text.includes(CARDOSO_SPEAKER_MARK_SAFA)) return 'safa';
  if (text.includes(CARDOSO_SPEAKER_MARK_MOHAMED)) return 'mohamed';
  return undefined;
}

export function stripCardosoPeerMark(text: string): string {
  if (!text || !text.includes(CARDOSO_PEER_MARK)) return text;
  return text
    .split(CARDOSO_SPEAKER_MARK_SAFA)
    .join('')
    .split(CARDOSO_SPEAKER_MARK_MOHAMED)
    .join('')
    .split(CARDOSO_PEER_MARK)
    .join('');
}

/**
 * Appends (or safely prepends when ending with a URL/code block) an invisible zero-width
 * peer signature to outbound WhatsApp bot replies so any other CARDOSO AI instance
 * (even on a separate server) immediately recognizes it came from a bot — and its speaker
 * persona (Safa vs Mohamed) when provided!
 *
 * Skips pure short numeric OTPs so copy-pasting 4-8 digit codes is never affected.
 */
export function tagOutboundBotText(text: string, speaker?: BotPeerSpeaker): string {
  if (!text) return text;
  if (text.includes(CARDOSO_PEER_MARK)) return text;
  const trimmed = text.trim();
  if (!trimmed) return text;
  if (/^\d{4,8}$/.test(trimmed)) {
    return text;
  }
  const mark =
    speaker === 'safa'
      ? CARDOSO_SPEAKER_MARK_SAFA
      : speaker === 'mohamed'
        ? CARDOSO_SPEAKER_MARK_MOHAMED
        : CARDOSO_PEER_MARK;
  // If ending with a URL or code block backtick, place the invisible signature at the very start
  // so clicking/copying the trailing URL or code is 100% clean while bots STILL detect it!
  if (/(?:https?:\/\/\S+|`)$/i.test(text.trimEnd())) {
    return `${mark}${text}`;
  }
  return `${text}${mark}`;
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
  /** When true, peer CARDOSO bots may engage in natural, bounded, anti-repetition human-like chat! */
  allowHumanBotChat?: boolean;
}

export interface BotPeerCheckResult {
  blocked: boolean;
  reason?: string;
  /** True when the sender was identified as another CARDOSO/AI bot peer */
  isBotPeer?: boolean;
  /** Detected active speaker persona of the peer bot ('safa' | 'mohamed'), if known */
  peerSpeaker?: BotPeerSpeaker;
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

  const allowHumanBotChat = Boolean(input.allowHumanBotChat);

  // Layer 3 first when human-bot chat is on: NEVER chat with dumb robotic auto-responder templates ("Press 1 for...")
  if (isAutomatedExternalBotText(input.content)) {
    return { blocked: true, isBotPeer: true, reason: 'Automated external bot / auto-reply message ignored' };
  }

  // Layer 1: Cross-server invisible CARDOSO peer signature
  if (hasCardosoPeerMark(input.content)) {
    botPeerRegistry.markDetectedBotPeer(DEFAULT_PEER_TTL_MS, ...ids);
    const taggedSpeaker = detectCardosoPeerSpeaker(input.content);
    if (taggedSpeaker) {
      botPeerRegistry.markDetectedPeerSpeaker(taggedSpeaker, ...ids);
    }
    const peerSpeaker = taggedSpeaker || botPeerRegistry.getDetectedPeerSpeaker(input.tenantId, ...ids);
    if (allowHumanBotChat) {
      return { blocked: false, isBotPeer: true, peerSpeaker, reason: 'Cross-instance CARDOSO peer allowed in human-like bot chat mode' };
    }
    return { blocked: true, isBotPeer: true, peerSpeaker, reason: 'Cross-instance CARDOSO bot peer signature detected' };
  }

  // Allow human subscribers to send explicit onboarding/pairing commands (!pair, !pdf, !join, !guide)
  // to the Owner bot — a bot never originates these commands.
  const cleanText = stripCardosoPeerMark(input.content || '').trim();
  const isHumanOnboardingCommand =
    input.tenantId === 'owner' &&
    /^!(?:pair|pdf|guide|join|diiwaangeli|codso)\b/i.test(cleanText);

  // Layer 2: Known local multi-tenant bot phone/JID/LID
  const localPeerTenantId = !isHumanOnboardingCommand ? botPeerRegistry.getOtherLocalBotTenantId(input.tenantId, ...ids) : undefined;
  if (localPeerTenantId) {
    const peerSpeaker = botPeerRegistry.getTenantSpeaker(localPeerTenantId);
    if (allowHumanBotChat) {
      return { blocked: false, isBotPeer: true, peerSpeaker, reason: 'Local CARDOSO peer allowed in human-like bot chat mode' };
    }
    return { blocked: true, isBotPeer: true, peerSpeaker, reason: 'Known local CARDOSO bot peer number blocked' };
  }

  // Layer 2b: Previously detected remote bot peer (24h TTL)
  if (!isHumanOnboardingCommand && botPeerRegistry.isDetectedBotPeer(...ids)) {
    const peerSpeaker = botPeerRegistry.getDetectedPeerSpeaker(input.tenantId, ...ids);
    if (allowHumanBotChat) {
      return { blocked: false, isBotPeer: true, peerSpeaker, reason: 'Detected peer bot allowed in human-like bot chat mode' };
    }
    return { blocked: true, isBotPeer: true, peerSpeaker, reason: 'Previously detected bot peer muted' };
  }

  return { blocked: false };
}

export interface IncomingTurnContext {
  text?: string;
  senderId?: string;
  isVoice?: boolean;
  isBotPeer?: boolean;
  mySpeaker?: BotPeerSpeaker;
  peerSpeaker?: BotPeerSpeaker;
}

export interface BotPeerTurnGuidance {
  isBotPeer: boolean;
  turnIndex: number;
  maxTurns: number;
  recentOwnTexts: string[];
  recentPeerTexts: string[];
  /** True automatically when one peer bot is Safa and the other is Mohamed */
  romanceMode?: boolean;
  myPersona?: BotPeerSpeaker;
  peerPersona?: BotPeerSpeaker;
  /** Rotating fresh story/flirt/banter prompt for this exact turn */
  storySpark?: string;
  /** Set when peer repeated or went stale so THIS bot pivots into a brand-new topic instead of stopping */
  forceFreshPivot?: boolean;
  /** Set on automatic retry when attempt #1 looked too similar to a previous line */
  forceFreshRewrite?: boolean;
  /** Optional spontaneous voice-note suggestion for Safa & Mohamed (sing a love lyric, compliment, or playful chat) */
  suggestedVoiceMode?: RomanceVoiceMode;
}

export interface OutgoingReplyContext {
  text?: string;
  senderId?: string;
  isVoice?: boolean;
}

/**
 * Layer 4: Per-Router Anti-Loop Circuit Breaker.
 * Stops ALL forms of two-bot conversation loops without ever interrupting real humans:
 *   - Rapid sub-1.8s robotic ping-pong bounces
 *   - Exact / near-duplicate incoming repetition loops ("hadal soo noqnoqonaya")
 *   - Bot-to-bot echo mirror loops (other bot repeating our own reply back)
 *   - AI-to-AI polite courtesy / helper-offer loops ("Mahadsanid" <-> "Sidee kuu caawin karaa?")
 *   - Outgoing self-repetition loops (bot sending the same answer >= 3 times to the same peer)
 *   - Voice-note-to-voice-note ping-pong loops
 */
export class BotPingPongGuard {
  private states: Map<string, PingPongState> = new Map();

  private resolveKey(chatId: string, senderId?: string): string {
    const cleanChat = String(chatId || '').trim().toLowerCase();
    if (!cleanChat) return '';
    // In WhatsApp groups, scope loop detection per (group + sender) so muting one looping bot
    // NEVER silences real humans talking in the same group!
    if (cleanChat.endsWith('@g.us') && senderId) {
      const cleanSender = String(senderId).trim().toLowerCase();
      if (cleanSender) return `${cleanChat}|${cleanSender}`;
    }
    return cleanChat;
  }

  private getOrCreateState(key: string): PingPongState {
    let state = this.states.get(key);
    if (!state) {
      state = {
        lastBotSentAt: 0,
        lastBotReplyWasVoice: false,
        lastBotReplyWasCourtesy: false,
        consecutiveFastReplies: 0,
        consecutiveCourtesyTurns: 0,
        consecutiveVoiceBounces: 0,
        repetitiveIncomingCount: 0,
        botPeerTurnsCount: 0,
        botPeerWindowStartedAt: 0,
        usedSparkIndices: [],
        lastVoiceTurn: 0,
        exactSameIncomingStreak: 0,
        lastIncomingNorm: '',
        fastReplyTimestamps: [],
        recentIncoming: [],
        recentBotReplies: [],
        mutedUntil: 0,
      };
      this.states.set(key, state);
      if (this.states.size > 1200) {
        const oldestKey = this.states.keys().next().value;
        if (oldestKey) this.states.delete(oldestKey);
      }
    }
    return state;
  }

  /** Picks a fresh, never-yet-used Safa & Mohamed story spark (shuffles through all 40 before repeating). */
  private pickNextSparkForState(state: PingPongState, persona?: BotPeerSpeaker): string {
    const total = SAFA_MOHAMED_STORY_ARCS.length;
    if (state.usedSparkIndices.length >= total) {
      // Keep only the most recent 5 blocked when wrapping around so consecutive cycles feel totally fresh
      state.usedSparkIndices = state.usedSparkIndices.slice(-5);
    }
    const usedSet = new Set(state.usedSparkIndices);
    const available: number[] = [];
    for (let i = 0; i < total; i++) {
      if (!usedSet.has(i)) available.push(i);
    }
    const pool = available.length > 0 ? available : [0];
    // Deterministic-friendly offset mixed with randomness so Safa and Mohamed pick complementary angles
    const offset = persona === 'safa' ? Math.floor(pool.length / 2) : 0;
    const pickPos = (Math.floor(Math.random() * pool.length) + offset) % pool.length;
    const chosenIdx = pool[pickPos];
    state.usedSparkIndices.push(chosenIdx);
    return SAFA_MOHAMED_STORY_ARCS[chosenIdx];
  }

  public pickFreshRomanceSpark(chatId: string, senderId?: string, persona?: BotPeerSpeaker): string {
    const key = this.resolveKey(chatId, senderId);
    if (!key) return SAFA_MOHAMED_STORY_ARCS[0];
    const state = this.getOrCreateState(key);
    return this.pickNextSparkForState(state, persona);
  }

  public recordBotReply(chatId: string, now: number = Date.now(), context?: OutgoingReplyContext): void {
    const key = this.resolveKey(chatId, context?.senderId);
    if (!key) return;
    const state = this.getOrCreateState(key);
    state.lastBotSentAt = now;
    state.lastBotReplyWasVoice = Boolean(context?.isVoice);
    if (context?.isVoice && state.botPeerTurnsCount > 0) {
      state.lastVoiceTurn = state.botPeerTurnsCount;
    }

    if (context?.text) {
      const norm = normalizeTextForLoopCheck(context.text);
      const isCourtesy = isCourtesyLoopMessage(context.text);
      state.lastBotReplyWasCourtesy = isCourtesy;
      if (norm.length >= 6) {
        state.recentBotReplies.push({
          raw: stripCardosoPeerMark(context.text).trim().slice(0, 220),
          norm,
          tokens: tokenizeLoopText(norm),
          at: now,
          isCourtesy,
          isVoice: Boolean(context.isVoice),
        });
        state.recentBotReplies = state.recentBotReplies
          .filter((r) => now - r.at <= ROMANCE_REPETITION_WINDOW_MS)
          .slice(-22);
      }
    }
  }

  public checkIncomingTurn(
    chatId: string,
    now: number = Date.now(),
    context?: IncomingTurnContext
  ): BotPeerCheckResult & { botPeerGuidance?: BotPeerTurnGuidance } {
    const key = this.resolveKey(chatId, context?.senderId);
    if (!key) return { blocked: false };
    let state = this.states.get(key);
    if (!state) {
      // Seed state if incoming text or bot-peer flag is provided so turn #1 & #2 track cleanly
      if (context?.text || context?.isBotPeer) {
        state = this.getOrCreateState(key);
      } else {
        return { blocked: false };
      }
    }

    if (state.mutedUntil > now) {
      return { blocked: true, reason: 'Ping-pong bot loop cooldown active' };
    }

    const isBotPeer = Boolean(context?.isBotPeer);
    const isRomancePair = Boolean(
      isBotPeer &&
        context?.mySpeaker &&
        context?.peerSpeaker &&
        context.mySpeaker !== context.peerSpeaker
    );
    const activeRepWindowMs = isRomancePair ? ROMANCE_REPETITION_WINDOW_MS : REPETITION_WINDOW_MS;
    const activeRestCooldownMs = isRomancePair ? ROMANCE_CHAT_REST_COOLDOWN_MS : BOT_CHAT_REST_COOLDOWN_MS;
    const activeMaxTurns = isRomancePair ? MAX_SAFA_MOHAMED_TURNS : MAX_BOT_PEER_CONVERSATION_TURNS;

    // Prune stale sliding windows
    state.fastReplyTimestamps = state.fastReplyTimestamps.filter((ts) => now - ts <= BURST_WINDOW_MS);
    state.recentIncoming = state.recentIncoming.filter((r) => now - r.at <= activeRepWindowMs);
    state.recentBotReplies = state.recentBotReplies.filter((r) => now - r.at <= activeRepWindowMs);

    // Reset bot-peer conversation turn counter after a natural quiet break
    const turnResetWindowMs = isRomancePair ? ROMANCE_REPETITION_WINDOW_MS : activeRestCooldownMs;
    if (state.botPeerWindowStartedAt > 0 && now - Math.max(state.lastBotSentAt, state.botPeerWindowStartedAt) > turnResetWindowMs) {
      state.botPeerTurnsCount = 0;
      state.botPeerWindowStartedAt = 0;
      state.lastVoiceTurn = 0;
    }

    const delta = state.lastBotSentAt > 0 ? now - state.lastBotSentAt : Number.POSITIVE_INFINITY;

    // 1. Rapid sub-1.8s robotic bounce check
    if (state.lastBotSentAt > 0) {
      if (delta >= 0 && delta <= FAST_REPLY_THRESHOLD_MS) {
        state.consecutiveFastReplies += 1;
        state.fastReplyTimestamps.push(now);
      } else if (delta > 15_000) {
        state.consecutiveFastReplies = 0;
      }

      if (
        state.consecutiveFastReplies >= MAX_CONSECUTIVE_FAST_TURNS ||
        state.fastReplyTimestamps.length >= MAX_FAST_TURNS_IN_WINDOW
      ) {
        state.mutedUntil = now + PING_PONG_COOLDOWN_MS;
        state.consecutiveFastReplies = 0;
        return { blocked: true, reason: 'Rapid bot-to-bot ping-pong loop broken automatically' };
      }
    }

    // 2. Semantic Repetition, Echo Mirror, Courtesy Loop & Voice Bounce checks
    const rawText = stripCardosoPeerMark(context?.text || '').trim();
    const norm = normalizeTextForLoopCheck(rawText);
    const isVoicePlaceholder = Boolean(context?.isVoice && /^(?:voice\s*note|view\s*once\s*voice\s*note)$/.test(norm));
    const tokens = isVoicePlaceholder ? new Set<string>() : tokenizeLoopText(norm, isRomancePair);
    const incomingIsCourtesy = !isVoicePlaceholder && isCourtesyLoopMessage(rawText);
    const simThresholdIncoming = isRomancePair ? 0.62 : isBotPeer ? 0.56 : 0.72;
    const simThresholdEcho = isRomancePair ? 0.62 : isBotPeer ? 0.56 : 0.68;
    let forceFreshPivot = false;

    if (!isVoicePlaceholder && norm.length >= 8) {
      if (norm === state.lastIncomingNorm) {
        state.exactSameIncomingStreak += 1;
      } else {
        state.lastIncomingNorm = norm;
        state.exactSameIncomingStreak = 1;
      }
    } else if (isVoicePlaceholder) {
      state.exactSameIncomingStreak = 0;
    }

    if (state.lastBotSentAt > 0 && !isVoicePlaceholder && norm.length >= 8) {
      // 2a. Echo Mirror Loop: Other bot echoed/paraphrased THIS bot's own recent reply back!
      if (norm.length >= 14 && tokens.size >= 3) {
        const echoedOurReply = state.recentBotReplies.some((b) => {
          const bTokens = isRomancePair ? tokenizeLoopText(b.norm, true) : b.tokens;
          return b.norm === norm || (bTokens.size >= 3 && jaccardSimilarity(tokens, bTokens) >= simThresholdEcho);
        });
        if (echoedOurReply) {
          if (isRomancePair && state.exactSameIncomingStreak < 3) {
            // Keep Safa & Mohamed flowing by pivoting sharply to a brand-new exciting topic!
            forceFreshPivot = true;
          } else {
            state.mutedUntil = now + (isBotPeer ? activeRestCooldownMs : PING_PONG_COOLDOWN_MS);
            return { blocked: true, reason: 'Bot-to-bot echo mirror loop stopped automatically' };
          }
        }
      }

      // 2b. Repetitive Incoming Loop ("hadal ayey kusoo celcelinayan"):
      // Same peer repeating identical or similar message after bot already replied
      const repeatedIncoming = state.recentIncoming.some((prev) => {
        const pTokens = isRomancePair ? tokenizeLoopText(prev.norm, true) : prev.tokens;
        return (
          (prev.norm === norm && norm.length >= 10) ||
          (tokens.size >= 3 && pTokens.size >= 3 && jaccardSimilarity(tokens, pTokens) >= simThresholdIncoming)
        );
      });
      if (repeatedIncoming) {
        state.repetitiveIncomingCount += 1;
        const exactRecentDup = delta <= 45_000 && state.recentIncoming.some((prev) => prev.norm === norm && norm.length >= 16);
        if (isRomancePair) {
          // Only stop briefly if the remote bot is genuinely stuck sending the exact same text 3x in a row
          if (state.exactSameIncomingStreak >= 3) {
            state.mutedUntil = now + activeRestCooldownMs;
            state.repetitiveIncomingCount = 0;
            return { blocked: true, reason: 'Stuck identical bot reply paused briefly' };
          }
          forceFreshPivot = true;
        } else if (isBotPeer || exactRecentDup || state.repetitiveIncomingCount >= 2) {
          state.mutedUntil = now + (isBotPeer ? activeRestCooldownMs : PING_PONG_COOLDOWN_MS);
          state.repetitiveIncomingCount = 0;
          return { blocked: true, reason: 'Repetitive bot-to-bot loop detected and stopped automatically' };
        }
      } else {
        state.repetitiveIncomingCount = 0;
      }
    }

    // 2c. AI-to-AI Polite Courtesy / Helper-Offer Loop ("Mahadsanid" <-> "Sidee kuu caawin karaa?")
    if (state.lastBotSentAt > 0 && delta <= COURTESY_WINDOW_MS && incomingIsCourtesy && state.lastBotReplyWasCourtesy) {
      state.consecutiveCourtesyTurns += 1;
      if (isRomancePair) {
        forceFreshPivot = true;
      } else if (state.consecutiveCourtesyTurns >= (isBotPeer ? 1 : 2)) {
        state.mutedUntil = now + (isBotPeer ? activeRestCooldownMs : PING_PONG_COOLDOWN_MS);
        state.consecutiveCourtesyTurns = 0;
        return { blocked: true, reason: 'Bot-to-bot polite courtesy loop stopped automatically' };
      }
    } else if (norm.length >= 4 && !incomingIsCourtesy) {
      state.consecutiveCourtesyTurns = 0;
    }

    // 2d. Voice-Note-to-Voice-Note Bot Ping-Pong Loop (never block Safa & Mohamed singing/talking by voice!)
    if (!isRomancePair && context?.isVoice && state.lastBotSentAt > 0 && state.lastBotReplyWasVoice && delta <= VOICE_BOUNCE_WINDOW_MS) {
      state.consecutiveVoiceBounces += 1;
      if (state.consecutiveVoiceBounces >= 3 || (state.consecutiveVoiceBounces >= 2 && incomingIsCourtesy)) {
        state.mutedUntil = now + PING_PONG_COOLDOWN_MS;
        state.consecutiveVoiceBounces = 0;
        return { blocked: true, reason: 'Bot-to-bot voice note loop stopped automatically' };
      }
    } else if (!context?.isVoice) {
      state.consecutiveVoiceBounces = 0;
    }

    // 2e. Natural Human-Like Bot-to-Bot Conversation Arc (with endless Safa & Mohamed Shukaansi + Voice/Singing Mode!)
    let botPeerGuidance: BotPeerTurnGuidance | undefined;
    if (isBotPeer) {
      if (state.botPeerWindowStartedAt === 0) state.botPeerWindowStartedAt = now;
      state.botPeerTurnsCount += 1;

      if (!isRomancePair) {
        // Standard friendly bot chat: accept natural goodbye after >= 3 turns & cap at 8 exchanges
        if (state.botPeerTurnsCount >= 3 && isNaturalGoodbyeMessage(rawText)) {
          state.mutedUntil = now + activeRestCooldownMs;
          state.botPeerTurnsCount = 0;
          return { blocked: true, reason: 'Bot-to-bot conversation ended naturally with goodbye' };
        }
        if (state.botPeerTurnsCount > activeMaxTurns) {
          state.mutedUntil = now + activeRestCooldownMs;
          state.botPeerTurnsCount = 0;
          return { blocked: true, reason: 'Bot-to-bot natural conversation arc completed cleanly' };
        }
      } else if (isNaturalGoodbyeMessage(rawText)) {
        // Even if one playfully says "nabadgelyo waan kaa xanaaqay 😂", pull them right back in with a fresh spark!
        forceFreshPivot = true;
      }

      const memorySlice = isRomancePair ? -16 : -6;
      let suggestedVoiceMode: RomanceVoiceMode | undefined;
      let storySpark: string | undefined;
      if (isRomancePair) {
        storySpark = this.pickNextSparkForState(state, context?.mySpeaker);
        const turnsSinceVoice = state.botPeerTurnsCount - state.lastVoiceTurn;
        // Spontaneously mix in WhatsApp Voice Notes (singing poetic love lines, sweet spoken compliments, or playful chat)
        // roughly every 3–4 turns so it feels 100% organic like two real people who jump into voice when the mood hits!
        const wantsSpontaneousVoice =
          state.botPeerTurnsCount >= 2 &&
          (turnsSinceVoice >= 4 || (turnsSinceVoice >= 2 && Math.random() < 0.42));
        if (wantsSpontaneousVoice) {
          const modeCycle: RomanceVoiceMode[] = ['compliment', 'sing', 'chat', 'sing', 'compliment'];
          suggestedVoiceMode = modeCycle[(state.botPeerTurnsCount + (context?.mySpeaker === 'safa' ? 1 : 0)) % modeCycle.length];
        } else if (context?.isVoice && Math.random() < 0.45) {
          // Sometimes reply to a voice note with a voice note/song back, sometimes with a quick laughing text!
          suggestedVoiceMode = Math.random() < 0.5 ? 'sing' : 'compliment';
        }
      }

      botPeerGuidance = {
        isBotPeer: true,
        turnIndex: state.botPeerTurnsCount,
        maxTurns: activeMaxTurns,
        recentOwnTexts: state.recentBotReplies.slice(memorySlice).map((r) => r.raw).filter(Boolean),
        recentPeerTexts: state.recentIncoming.slice(memorySlice).map((r) => r.raw).filter(Boolean),
        ...(isRomancePair
          ? {
              romanceMode: true,
              myPersona: context!.mySpeaker,
              peerPersona: context!.peerSpeaker,
              storySpark,
              ...(forceFreshPivot ? { forceFreshPivot: true } : {}),
              ...(suggestedVoiceMode ? { suggestedVoiceMode } : {}),
            }
          : {}),
      };
    }

    // Record incoming message for future loop comparisons (skip raw '[Voice Note]' placeholders!)
    if (!isVoicePlaceholder && norm.length >= 6) {
      state.recentIncoming.push({
        raw: rawText.slice(0, 220),
        norm,
        tokens: tokenizeLoopText(norm),
        at: now,
        isCourtesy: incomingIsCourtesy,
        isVoice: Boolean(context?.isVoice),
      });
      if (state.recentIncoming.length > 22) {
        state.recentIncoming.shift();
      }
    }

    return { blocked: false, isBotPeer, botPeerGuidance };
  }

  /**
   * Pre-send self-repetition & novelty guard:
   * - In normal chats: blocks if bot repeats itself >= 3 times (or >= 2 courtesy repeats).
   * - In bot-to-bot human chat (`isBotPeer = true`): STRICT novelty check — blocks ANY reply
   *   that repeats (>=58% similar) our own previous replies OR echoes the peer bot's words!
   */
  public checkOutgoingReplyRepetition(
    chatId: string,
    candidateReply: string,
    now: number = Date.now(),
    senderId?: string,
    isBotPeer: boolean = false,
    options?: { romanceMode?: boolean; skipMute?: boolean }
  ): BotPeerCheckResult {
    const key = this.resolveKey(chatId, senderId);
    if (!key || !candidateReply) return { blocked: false };
    const state = this.states.get(key);
    if (!state) return { blocked: false };

    const isRomance = Boolean(options?.romanceMode);
    const norm = normalizeTextForLoopCheck(candidateReply);
    const tokens = tokenizeLoopText(norm, isRomance);
    if (norm.length < 10 || tokens.size < 2) return { blocked: false };

    const repWindow = isRomance ? ROMANCE_REPETITION_WINDOW_MS : REPETITION_WINDOW_MS;
    const recentOwn = state.recentBotReplies.filter((r) => now - r.at <= repWindow);
    const recentPeer = state.recentIncoming.filter((r) => now - r.at <= repWindow);

    if (isBotPeer) {
      // Strict zero-repetition in bot-to-bot chat!
      const dupOwn = recentOwn.some((prev) => {
        const pTokens = isRomance ? tokenizeLoopText(prev.norm, true) : prev.tokens;
        return prev.norm === norm || (tokens.size >= 3 && pTokens.size >= 3 && jaccardSimilarity(tokens, pTokens) >= (isRomance ? 0.52 : 0.56));
      });
      const dupPeer = recentPeer.some((prev) => {
        const pTokens = isRomance ? tokenizeLoopText(prev.norm, true) : prev.tokens;
        return prev.norm === norm || (tokens.size >= 3 && pTokens.size >= 3 && jaccardSimilarity(tokens, pTokens) >= (isRomance ? 0.56 : 0.58));
      });
      if (dupOwn || dupPeer) {
        if (!options?.skipMute) {
          state.mutedUntil = now + (isRomance ? ROMANCE_CHAT_REST_COOLDOWN_MS : BOT_CHAT_REST_COOLDOWN_MS);
        }
        return { blocked: true, reason: 'Bot-to-bot repetitive/echo reply suppressed cleanly' };
      }
      return { blocked: false };
    }

    if (norm.length < 14 || tokens.size < 3) return { blocked: false };
    let similarCount = 0;
    for (const prev of recentOwn) {
      if (prev.norm === norm || jaccardSimilarity(tokens, prev.tokens) >= 0.74) {
        similarCount += 1;
      }
    }

    // Block on 4th identical/near-identical reply (3 already sent within 5m), OR on 3rd if both sides are in a courtesy loop!
    const threshold = state.consecutiveCourtesyTurns >= 1 || isCourtesyLoopMessage(candidateReply) ? 2 : 3;
    if (similarCount >= threshold) {
      state.mutedUntil = now + PING_PONG_COOLDOWN_MS;
      return { blocked: true, reason: 'Outgoing bot reply repetition loop stopped automatically' };
    }

    return { blocked: false };
  }

  public resetChat(chatId: string, senderId?: string): void {
    const key = this.resolveKey(chatId, senderId);
    if (key) this.states.delete(key);
  }
}
