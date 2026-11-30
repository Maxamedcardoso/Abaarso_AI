import fs from 'fs';
import path from 'path';
import { IMessagingTransport } from '../transports/transport.interface.js';
import { normalizePhoneNumber } from './broadcast.service.js';

export interface GroupDmMemoryMirror {
  loadGroupDmSent(): Array<{ groupJid: string; memberKey: string; altKey: string }>;
  recordGroupDmSent(groupJid: string, memberKey: string, altKey?: string): void;
  clearGroupDmSent(groupJid?: string): void;
}

export interface GroupDmMember {
  /** Deliverable WhatsApp JID (e.g. 252634123456@s.whatsapp.net or <lid>@lid) */
  jid: string;
  /** Primary canonical deduplication key (e.g. "252634123456" or "lid:184930294829") */
  key: string;
  /** Optional secondary alias key (e.g. LID when resolved to PN) so user is never messaged twice */
  altKey?: string;
  /** Optional saved first name / contact name */
  name?: string;
}

export interface GroupDmSafetyConfig {
  batchSize: number;
  minDelayMs: number;
  maxDelayMs: number;
  midBatchPauseAfter: number;
  midBatchPauseMinMs: number;
  midBatchPauseMaxMs: number;
  typingMinMs: number;
  typingMaxMs: number;
  maxConsecutiveFailures: number;
}

export interface GroupDmProgress {
  isActive: boolean;
  groupJid: string;
  groupName: string;
  totalInBatch: number;
  sentCount: number;
  failedCount: number;
  remainingInGroup: number;
  isAborted: boolean;
  startedAt: number;
}

export interface CachedGroupListEntry {
  jid: string;
  name: string;
  participantsCount?: number;
}

interface PersistedGroupDmState {
  sentByGroup: Record<string, string[]>;
  lastGroupList?: CachedGroupListEntry[];
}

export const GROUP_DM_BATCH_SIZE = 20;

export const DEFAULT_GROUP_DM_SAFETY: GroupDmSafetyConfig = {
  batchSize: GROUP_DM_BATCH_SIZE,
  minDelayMs: 12_000,         // 12s minimum human delay between DMs
  maxDelayMs: 22_000,         // 22s maximum human delay between DMs
  midBatchPauseAfter: 10,     // Extra breathing pause halfway through the 20-person batch
  midBatchPauseMinMs: 30_000, // 30s rest
  midBatchPauseMaxMs: 45_000, // 45s rest
  typingMinMs: 1_200,         // Authentic short typing indicator before send
  typingMaxMs: 2_200,
  maxConsecutiveFailures: 3,  // Anti-Ban emergency stop after 3 consecutive failures
};

/**
 * 20+ completely distinct Somali opening lines ("xaga hore qoraal is-bedbeddelaya").
 * Shuffled per batch so all 20 recipients in a batch receive a DIFFERENT opening line.
 */
export const GROUP_DM_OPENERS: readonly string[] = [
  'Asc walaal{name},',
  'Salaam diiran{name},',
  'Assalaamu calaykum wll{name},',
  'Haye walaal{name}, iska waran?',
  'Asc sxb{name}, rajo fiican baan kuu rajaynayaa.',
  'Salaan qaali ah walaal{name},',
  'Assalaamu calaykum{name}, nabad iyo khayr.',
  'Haye wll{name}, xaaladdaadu sidee tahay?',
  'Asc walaal{name}, fariin kooban ayaan kuu siday:',
  'Salaam walaal{name}, wax yar baan rabay inaan kula wadaago:',
  'Assalaamu calaykum walaal qaali ah{name},',
  'Haye wll{name}, si degdeg ah baan kuugu soo qoray:',
  'Asc wll{name}, Alle ha ku barakeeyo.',
  'Salaan wanaagsan walaal{name},',
  'Assalaamu calaykum{name}, waxaan rajaynayaa inaad fiican tahay.',
  'Haye walaal{name}, ogaysiis yar baan kuu hayaa:',
  'Asc walaal{name}, khayr iyo barwaaqo.',
  'Salaam wll{name}, bal fariintan yar eeg:',
  'Assalaamu calaykum wll{name}, waqti fiican.',
  'Haye walaal qaali ah{name}, salaan kadib:',
  'Asc{name}, maalin wanaagsan oo khayr leh.',
  'Salaam diiran wll{name}, fariin muhiim ah:',
];

/**
 * 20+ completely distinct Somali closing lines ("xaga dambe qoraal is-bedbeddelaya").
 * Shuffled independently per batch so all 20 recipients in a batch receive a DIFFERENT closing line.
 */
export const GROUP_DM_CLOSERS: readonly string[] = [
  'Mahadsanid walaal.',
  'Waqtigaaga waad ku mahadsan tahay.',
  'Khayr Allaha ku siiyo wll.',
  'Guul iyo barwaaqo ayaan kuu rajaynayaa.',
  'Maalin wanaagsan walaal.',
  'Wixii faahfaahin ah halkan iigu soo qor.',
  'Jazaakallahu khayr wll.',
  'Nabad gelyo iyo nasiib wacan.',
  'Ilaahay haku dhowro walaal.',
  'Farxad iyo caafimaad baan kuu rajaynayaa.',
  'Mahadsanid, hadhow aan is maqalno.',
  'Waa mahadsan tahay waqtigaaga qaaliga ah.',
  'Alle haku garab galo wll.',
  'Haddii su\'aal jirto xor baad u tahay inaad i weydiiso.',
  'Nabad iyo khayr ku waar walaal.',
  'Shukran jaziilan wll.',
  'Guul wacan ayaan kuu rajeeyay.',
  'Waa ku mahadsan tahay akhriskaaga.',
  'Barako iyo caafimaad wll.',
  'Is maqal dambe oo khayr leh walaal.',
  'Mahadsanid mar labaad wll.',
  'Nasiib iyo horumar wacan walaal.',
];

function shuffleCopy<T>(items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Normalizes a WhatsApp JID or phone number into a stable deduplication key.
 */
export function normalizeGroupMemberKey(jidOrPhone: string): string {
  const raw = String(jidOrPhone || '').trim().toLowerCase();
  if (!raw) return '';
  const userPart = raw.split('@')[0].split(':')[0];
  const digits = userPart.replace(/\D/g, '');
  if (raw.endsWith('@lid')) {
    return digits ? `lid:${digits}` : `lid:${userPart}`;
  }
  if (digits.length >= 7) {
    return normalizePhoneNumber(digits);
  }
  return userPart;
}

/**
 * Composes one varied private DM message with a unique Somali opener (xaga hore),
 * the exact official message in the middle, and a unique Somali closer (xaga dambe).
 */
export function composeVariedGroupDmMessage(
  officialMessage: string,
  openerTemplate: string,
  closerTemplate: string,
  recipientName?: string
): string {
  const cleanName = (recipientName || '').trim().split(/\s+/)[0] || '';
  const validName = cleanName.length >= 2 && /[a-zA-Z\u0600-\u06FF]/.test(cleanName) ? ` ${cleanName}` : '';
  const opener = openerTemplate.replace(/\{name\}/g, validName).replace(/\s+,/g, ',').replace(/\s+/g, ' ').trim();
  const body = officialMessage.trim();
  const closer = closerTemplate.trim();
  return `${opener}\n\n${body}\n\n${closer}`;
}

/**
 * GroupDmBroadcastService — Anti-Ban Private DM Broadcaster for Group Members (`!dir-group`).
 *
 * Core guarantees:
 * 1. Sends STRICTLY 20 unsent members per batch (`GROUP_DM_BATCH_SIZE = 20`).
 * 2. Persists every sent member per group to disk (`group-dm-broadcast-config.json` in `authDir`)
 *    immediately after each send so NO member is ever messaged twice across batches or restarts.
 * 3. Every message in the 20-person batch gets a 100% unique opening line AND closing line
 *    wrapping the official message (anti-spam variation).
 * 4. Randomized human delays (12-22s), mid-batch breathing pause after 10 messages (30-45s),
 *    simulated typing presence, and 3-failure emergency auto-stop.
 * 5. Instant stop anytime via `!jooji-group` / `1jooji-group` / `!jooji`.
 */
export class GroupDmBroadcastService {
  private readonly storagePath: string;
  private safety: GroupDmSafetyConfig;
  private sentByGroup: Map<string, Set<string>> = new Map();
  private lastGroupList: CachedGroupListEntry[] = [];
  private active: GroupDmProgress = {
    isActive: false,
    groupJid: '',
    groupName: '',
    totalInBatch: 0,
    sentCount: 0,
    failedCount: 0,
    remainingInGroup: 0,
    isAborted: false,
    startedAt: 0,
  };
  private sleepCancel: (() => void) | null = null;
  private activePromise: Promise<void> | null = null;
  private memoryMirror?: GroupDmMemoryMirror;
  private onStateChanged?: (urgent: boolean) => void;

  constructor(options?: {
    authDir?: string;
    storagePath?: string;
    safetyOverrides?: Partial<GroupDmSafetyConfig>;
    memoryMirror?: GroupDmMemoryMirror;
    onStateChanged?: (urgent: boolean) => void;
  }) {
    const authDir = options?.authDir || path.join(process.cwd(), 'baileys_auth_info');
    // Ends with `-config.json` so Baileys auth hygiene & CloudStateSync preserve it automatically!
    this.storagePath = options?.storagePath || path.join(authDir, 'group-dm-broadcast-config.json');
    this.safety = { ...DEFAULT_GROUP_DM_SAFETY, ...options?.safetyOverrides };
    this.memoryMirror = options?.memoryMirror;
    this.onStateChanged = options?.onStateChanged;
    this.loadState();
    this.hydrateFromMemoryMirror();
  }

  /**
   * Attaches SQLite redundant mirror & CloudStateSync dirty-notification callback so
   * `!dir-group` sent history ALWAYS survives Render auto-deploys & restarts!
   */
  public attachPersistence(params: {
    memoryMirror?: GroupDmMemoryMirror;
    onStateChanged?: (urgent: boolean) => void;
  }): void {
    if (params.memoryMirror) {
      this.memoryMirror = params.memoryMirror;
      this.hydrateFromMemoryMirror();
    }
    if (params.onStateChanged) {
      this.onStateChanged = params.onStateChanged;
    }
  }

  private hydrateFromMemoryMirror(): void {
    if (!this.memoryMirror) return;
    try {
      const rows = this.memoryMirror.loadGroupDmSent();
      let mergedAny = false;
      for (const r of rows) {
        if (!r.groupJid || !r.memberKey) continue;
        let set = this.sentByGroup.get(r.groupJid);
        if (!set) {
          set = new Set<string>();
          this.sentByGroup.set(r.groupJid, set);
        }
        if (!set.has(r.memberKey)) {
          set.add(r.memberKey);
          mergedAny = true;
        }
        if (r.altKey && r.altKey !== r.memberKey && !set.has(`alias:${r.altKey}`)) {
          set.add(`alias:${r.altKey}`);
          mergedAny = true;
        }
      }
      if (mergedAny) {
        // Backfill JSON file from SQLite backup so both storage layers stay 100% synced!
        this.saveState(false);
      }
    } catch {}
  }

  public setSafetyConfig(overrides: Partial<GroupDmSafetyConfig>): void {
    this.safety = { ...this.safety, ...overrides };
  }

  public getProgress(): GroupDmProgress {
    return { ...this.active };
  }

  public isRunning(): boolean {
    return this.active.isActive;
  }

  /** Used in tests to deterministically await completion of the background batch loop. */
  public async waitForActiveRun(): Promise<void> {
    if (this.activePromise) {
      await this.activePromise;
    }
  }

  public setLastGroupList(groups: CachedGroupListEntry[]): void {
    this.lastGroupList = groups.slice(0, 60);
    this.saveState();
  }

  public getGroupByListIndex(indexOneBased: number): CachedGroupListEntry | null {
    if (!Number.isInteger(indexOneBased) || indexOneBased < 1 || indexOneBased > this.lastGroupList.length) {
      return null;
    }
    return this.lastGroupList[indexOneBased - 1] || null;
  }

  public getSentCountForGroup(groupJid: string): number {
    const set = this.sentByGroup.get(groupJid);
    if (!set) return 0;
    // Count only primary entries (exclude secondary lid: alias if paired with PN)
    let count = 0;
    for (const k of set) {
      if (!k.startsWith('alias:')) count++;
    }
    return count;
  }

  private static setContainsKey(set: Set<string>, candidate?: string): boolean {
    if (!candidate) return false;
    return set.has(candidate) || set.has(`alias:${candidate}`);
  }

  /**
   * Checks whether this member has ALREADY been sent a `!dir-group` DM in THIS group OR ANY OTHER group!
   * Prevents duplicate DMs even when the same person belongs to multiple WhatsApp groups or switches between PN & LID.
   */
  public hasAlreadyBeenSent(groupJid: string, key: string, altKey?: string): boolean {
    const groupSet = this.sentByGroup.get(groupJid);
    if (groupSet && (GroupDmBroadcastService.setContainsKey(groupSet, key) || GroupDmBroadcastService.setContainsKey(groupSet, altKey))) {
      return true;
    }
    // Cross-group deduplication: never DM the same person twice across overlapping groups!
    for (const [otherGroupJid, otherSet] of this.sentByGroup.entries()) {
      if (otherGroupJid === groupJid) continue;
      if (GroupDmBroadcastService.setContainsKey(otherSet, key) || GroupDmBroadcastService.setContainsKey(otherSet, altKey)) {
        return true;
      }
    }
    return false;
  }

  public markSentForGroup(groupJid: string, key: string, altKey?: string, urgentSync: boolean = false): void {
    let set = this.sentByGroup.get(groupJid);
    if (!set) {
      set = new Set<string>();
      this.sentByGroup.set(groupJid, set);
    }
    if (key) set.add(key);
    if (altKey && altKey !== key) set.add(`alias:${altKey}`);
    try {
      this.memoryMirror?.recordGroupDmSent(groupJid, key, altKey);
    } catch {}
    this.saveState(urgentSync);
  }

  public resetGroupHistory(groupJid: string, groupName?: string): { cleared: number; message: string } {
    const prevCount = this.getSentCountForGroup(groupJid);
    this.sentByGroup.delete(groupJid);
    try {
      this.memoryMirror?.clearGroupDmSent(groupJid);
    } catch {}
    this.saveState(true);
    const label = groupName || groupJid;
    return {
      cleared: prevCount,
      message: `🔄 *[Group DM Reset — ${label}]*: Liiskii dadkii hore loogu diray (${prevCount} qof) waa la tirtiray. Hadda waxaad u bilaabi kartaa fariin cusub adigoo qoraya \`!dir-group\`.`,
    };
  }

  public resetAllHistory(): { cleared: number; message: string } {
    let totalCleared = 0;
    for (const gJid of this.sentByGroup.keys()) {
      totalCleared += this.getSentCountForGroup(gJid);
    }
    this.sentByGroup.clear();
    try {
      this.memoryMirror?.clearGroupDmSent();
    } catch {}
    this.saveState(true);
    return {
      cleared: totalCleared,
      message: `🔄 *[Group DM Reset — DHAMMAAN GROUPS-KA]*: Liiskii dadkii hore loogu diray (*${totalCleared} qof*) waa la tirtiray dhammaan groups-ka. Hadda fariin cusub waad bilaabi kartaa!`,
    };
  }

  /**
   * Immediately aborts the active `!dir-group` batch (`!jooji-group` / `1jooji-group`).
   */
  public stopActiveBatch(): { stopped: boolean; message: string; sentCount: number; groupName: string } {
    if (!this.active.isActive) {
      return {
        stopped: false,
        sentCount: 0,
        groupName: '',
        message: 'ℹ️ Ma jirto diris `!dir-group` ah oo hadda socota.',
      };
    }

    this.active.isAborted = true;
    const sent = this.active.sentCount;
    const total = this.active.totalInBatch;
    const groupName = this.active.groupName;

    if (this.sleepCancel) {
      const cancel = this.sleepCancel;
      this.sleepCancel = null;
      cancel();
    }

    return {
      stopped: true,
      sentCount: sent,
      groupName,
      message:
        `🛑 *[DIR-GROUP WAA LA JOOJIYAY — !jooji-group]* 🛑\n\n` +
        `• 👥 Group-ka: *${groupName}*\n` +
        `• ✅ Inta la gaadhsiiyay: *${sent}/${total} qof*\n` +
        `• 🔒 Dadkii loo diray waa la kaydiyay — mar labaad looma celin doono markaad dib u bilowdo.`,
    };
  }

  /**
   * Filters eligible unsent recipients for a group, strictly enforcing:
   * - Excluding own bot/owner numbers & LIDs
   * - Excluding opted-out recipients
   * - Excluding anyone previously sent in this group
   * - Deduplicating participants
   */
  public selectNextBatch(params: {
    groupJid: string;
    allMembers: GroupDmMember[];
    excludeKeys: Set<string>;
    isOptedOut?: (jid: string) => boolean;
  }): {
    batch: GroupDmMember[];
    totalEligible: number;
    alreadySentCount: number;
    remainingAfterBatch: number;
  } {
    const { groupJid, allMembers, excludeKeys, isOptedOut } = params;
    const seen = new Set<string>();
    const eligible: GroupDmMember[] = [];
    let alreadySentCount = 0;

    for (const m of allMembers) {
      if (!m.jid || !m.key) continue;
      if (excludeKeys.has(m.key) || (m.altKey && excludeKeys.has(m.altKey))) continue;
      if (seen.has(m.key) || (m.altKey && seen.has(m.altKey))) continue;
      seen.add(m.key);
      if (m.altKey) seen.add(m.altKey);

      if (this.hasAlreadyBeenSent(groupJid, m.key, m.altKey)) {
        alreadySentCount++;
        continue;
      }
      if (isOptedOut && isOptedOut(m.jid)) {
        continue;
      }
      eligible.push(m);
    }

    const batchSize = Math.max(1, this.safety.batchSize);
    const batch = eligible.slice(0, batchSize);
    const remainingAfterBatch = Math.max(0, eligible.length - batch.length);

    return {
      batch,
      totalEligible: eligible.length,
      alreadySentCount,
      remainingAfterBatch,
    };
  }

  /**
   * Starts a safe, anti-ban 20-member private DM batch for a WhatsApp group.
   * Each of the 20 messages receives a unique opener (xaga hore) + exact official message + unique closer (xaga dambe).
   */
  public async startGroupDmBatch(params: {
    groupJid: string;
    groupName: string;
    officialMessage: string;
    allMembers: GroupDmMember[];
    excludeKeys: Set<string>;
    reportChatId: string | null;
    transport: IMessagingTransport;
    isOptedOut?: (jid: string) => boolean;
  }): Promise<{ success: boolean; message: string; batchCount: number; remainingAfterBatch: number }> {
    const { groupJid, groupName, officialMessage, allMembers, excludeKeys, reportChatId, transport, isOptedOut } = params;

    if (this.active.isActive) {
      return {
        success: false,
        batchCount: 0,
        remainingAfterBatch: 0,
        message:
          `⚠️ Waxaa hadda socota diris \`!dir-group\` ah oo ku socota *${this.active.groupName}* (${this.active.sentCount}/${this.active.totalInBatch} qof).\n` +
          `Fadlan sug inta ay dhammaanayso ama qor \`!jooji-group\` (ama \`1jooji-group\`) si aad u joojiso.`,
      };
    }

    const cleanOfficial = officialMessage.trim();
    if (cleanOfficial.length < 2) {
      return {
        success: false,
        batchCount: 0,
        remainingAfterBatch: 0,
        message:
          `⚠️ Fadlan qor fariinta rasmiga ah!\n\n` +
          `Tusaale (Self-Chat):\n\`!dir-group Magaca Group-ka | Fariintaada halkan ku qor\``,
      };
    }

    const selection = this.selectNextBatch({
      groupJid,
      allMembers,
      excludeKeys,
      isOptedOut,
    });

    if (selection.batch.length === 0) {
      const totalSent = Math.max(this.getSentCountForGroup(groupJid), selection.alreadySentCount);
      if (totalSent > 0) {
        return {
          success: false,
          batchCount: 0,
          remainingAfterBatch: 0,
          message:
            `✅ *[DHAMMAAN WAA LOO DIRAY — ${groupName}]*\n\n` +
            `Dhammaan xubnaha ku jira group-kan (*${totalSent} qof*) fariinta hore ayaa loogu diray — qofna mar labaad looma celinayo!\n\n` +
            `💡 Haddii aad fariin cusub oo kale u dirayso group-kan, marka hore liiska dib u bilow adigoo qoraya:\n` +
            `\`!dir-group reset ${groupName}\` (ama \`!dir-group reset all\` dhammaan groups-ka).`,
        };
      }
      return {
        success: false,
        batchCount: 0,
        remainingAfterBatch: 0,
        message: `⚠️ Xubno fariin loo diri karo lagama helin group-ka *${groupName}*.`,
      };
    }

    // Prepare 20 unique shuffled openers & 20 unique shuffled closers so EVERY message is distinct!
    const openers = shuffleCopy(GROUP_DM_OPENERS);
    const closers = shuffleCopy(GROUP_DM_CLOSERS);

    const preparedPayloads = selection.batch.map((member, idx) => ({
      member,
      text: composeVariedGroupDmMessage(
        cleanOfficial,
        openers[idx % openers.length],
        closers[idx % closers.length],
        member.name
      ),
    }));

    this.active = {
      isActive: true,
      groupJid,
      groupName,
      totalInBatch: preparedPayloads.length,
      sentCount: 0,
      failedCount: 0,
      remainingInGroup: selection.remainingAfterBatch,
      isAborted: false,
      startedAt: Date.now(),
    };

    const avgDelaySec = (this.safety.minDelayMs + this.safety.maxDelayMs) / 2000;
    const hasMidPause = this.safety.midBatchPauseAfter > 0 && preparedPayloads.length > this.safety.midBatchPauseAfter;
    const midPauseSec = hasMidPause ? (this.safety.midBatchPauseMinMs + this.safety.midBatchPauseMaxMs) / 2000 : 0;
    const estMinutes = Math.max(1, Math.ceil(((preparedPayloads.length - 1) * avgDelaySec + midPauseSec) / 60));

    const sample1 = preparedPayloads[0]?.text || '';
    const sample2 = preparedPayloads[1]?.text || '';

    // Launch non-blocking background delivery loop
    this.activePromise = this.runDeliveryLoop({
      groupJid,
      groupName,
      payloads: preparedPayloads,
      remainingAfterBatch: selection.remainingAfterBatch,
      reportChatId,
      transport,
    }).catch((err) => {
      console.error('❌ [GroupDmBroadcast] Loop error:', err);
      this.active.isActive = false;
    });

    const startMsg =
      `🚀 *[DIR-GROUP — DUFCAD ${preparedPayloads.length} QOF BILAABATAY]*\n\n` +
      `• 👥 *Group-ka:* ${groupName}\n` +
      `• 📤 *Dufcaddan:* ${preparedPayloads.length} qof (20 qof halkii mar)\n` +
      `• ✅ *Hore loo diray:* ${selection.alreadySentCount} qof (mar labaad looma dirayo)\n` +
      `• ⏳ *Hadhay dufcaddan kadib:* ${selection.remainingAfterBatch} qof\n` +
      `• 🛡️ *Anti-Ban:* Hakad ${Math.round(this.safety.minDelayMs / 1000)}–${Math.round(this.safety.maxDelayMs / 1000)}s + nasasho qofka 10-aad (~${estMinutes} daqiiqo) + xaga hore & xaga dambe is-bedbeddelaya.\n\n` +
      `📝 *Tusaale 1:*\n"${sample1}"` +
      (sample2 ? `\n\n📝 *Tusaale 2:*\n"${sample2}"` : '') +
      `\n\n🛑 Si aad u joojiso wakhti kasta qor: \`!jooji-group\` (ama \`1jooji-group\`)`;

    return {
      success: true,
      batchCount: preparedPayloads.length,
      remainingAfterBatch: selection.remainingAfterBatch,
      message: startMsg,
    };
  }

  private async runDeliveryLoop(params: {
    groupJid: string;
    groupName: string;
    payloads: Array<{ member: GroupDmMember; text: string }>;
    remainingAfterBatch: number;
    reportChatId: string | null;
    transport: IMessagingTransport;
  }): Promise<void> {
    const { groupJid, groupName, payloads, remainingAfterBatch, reportChatId, transport } = params;
    let consecutiveFailures = 0;
    let emergencyStopped = false;

    try {
      for (let i = 0; i < payloads.length; i++) {
        if (this.active.isAborted) {
          break;
        }

        const { member, text } = payloads[i];

        // Optional human-like typing indicator before each private DM
        const sock = transport.getSocket?.();
        if (sock && this.safety.typingMaxMs > 0) {
          try {
            await sock.sendPresenceUpdate('composing', member.jid);
            const typingMs =
              this.safety.typingMinMs +
              Math.floor(Math.random() * Math.max(1, this.safety.typingMaxMs - this.safety.typingMinMs));
            if (typingMs > 0) {
              await this.sleepAbortable(typingMs);
            }
          } catch {}
          if (this.active.isAborted) break;
        }

        let delivered = false;
        try {
          delivered = await transport.sendMessage(member.jid, text);
        } catch (err: any) {
          console.warn(`⚠️ [GroupDmBroadcast] Failed sending to ${member.jid}: ${err?.message || err}`);
          delivered = false;
        }

        if (sock && this.safety.typingMaxMs > 0) {
          try {
            await sock.sendPresenceUpdate('paused', member.jid);
          } catch {}
        }

        if (delivered) {
          this.active.sentCount++;
          consecutiveFailures = 0;

          // After a successful send, Baileys often populates/refreshes the Signal LID <-> PN mapping:
          // Resolve the complementary key immediately so LID/PN flips in future runs NEVER duplicate!
          let resolvedAltKey = member.altKey;
          try {
            const lidMap = (sock as any)?.signalRepository?.lidMapping;
            if (!resolvedAltKey && lidMap) {
              if (member.jid.endsWith('@s.whatsapp.net') && typeof lidMap.getLIDForPN === 'function') {
                const mappedLid = await lidMap.getLIDForPN(member.jid);
                if (mappedLid) resolvedAltKey = normalizeGroupMemberKey(String(mappedLid));
              } else if (member.jid.endsWith('@lid') && typeof lidMap.getPNForLID === 'function') {
                const mappedPn = await lidMap.getPNForLID(member.jid);
                if (mappedPn && !String(mappedPn).endsWith('@lid')) {
                  resolvedAltKey = normalizeGroupMemberKey(String(mappedPn));
                }
              }
            }
          } catch {}

          // Persist immediately to JSON + SQLite; trigger urgent CloudStateSync on 1st DM, every 5th DM, and final DM!
          const isUrgentSync =
            this.active.sentCount === 1 ||
            this.active.sentCount % 5 === 0 ||
            i === payloads.length - 1;
          this.markSentForGroup(groupJid, member.key, resolvedAltKey, isUrgentSync);
          console.log(
            `📨 [GroupDmBroadcast:${groupName}] Sent ${this.active.sentCount}/${payloads.length} -> ${member.jid}`
          );
        } else {
          this.active.failedCount++;
          consecutiveFailures++;
          if (consecutiveFailures >= this.safety.maxConsecutiveFailures) {
            emergencyStopped = true;
            this.active.isAborted = true;
            console.error(
              `🚨 [GroupDmBroadcast:${groupName}] Anti-Ban Emergency Stop after ${consecutiveFailures} consecutive failures!`
            );
            if (reportChatId) {
              await transport.sendMessage(
                reportChatId,
                `🚨 *[ANTI-BAN EMERGENCY STOP — ${groupName}]*\n\n` +
                  `${consecutiveFailures} fariin oo isxiga ayaa fashilmay diristoodu! Bot-ku wuu joojiyay si lambarkaaga looga badbaadiyo Ban.\n` +
                  `• ✅ La diray: *${this.active.sentCount}/${payloads.length} qof*\n` +
                  `• ❌ Fashilmay: *${this.active.failedCount} qof*`
              );
            }
            break;
          }
        }

        // Wait anti-ban randomized delay BEFORE next recipient (never after the last one)
        if (i < payloads.length - 1 && !this.active.isAborted) {
          const sentSoFar = i + 1;
          const isMidBatchPause =
            this.safety.midBatchPauseAfter > 0 &&
            sentSoFar === this.safety.midBatchPauseAfter &&
            this.safety.midBatchPauseMaxMs > 0;

          if (isMidBatchPause) {
            const pauseMs =
              this.safety.midBatchPauseMinMs +
              Math.floor(Math.random() * Math.max(1, this.safety.midBatchPauseMaxMs - this.safety.midBatchPauseMinMs));
            console.log(`☕ [GroupDmBroadcast:${groupName}] Anti-Ban mid-batch pause (${Math.round(pauseMs / 1000)}s)...`);
            await this.sleepAbortable(pauseMs);
          } else if (this.safety.maxDelayMs > 0) {
            const delayMs =
              this.safety.minDelayMs +
              Math.floor(Math.random() * Math.max(1, this.safety.maxDelayMs - this.safety.minDelayMs));
            await this.sleepAbortable(delayMs);
          }
        }
      }

      if (!this.active.isAborted && !emergencyStopped && reportChatId) {
        const totalSentAllTime = this.getSentCountForGroup(groupJid);
        const nextHint =
          remainingAfterBatch > 0
            ? `\n\n💡 Waxaa weli hadhay *${remainingAfterBatch} qof* oo aan la gaadhsiin. Markaad nasato, qor mar kale \`!dir-group ${groupName} | <fariinta>\` si loogu diro 20-ka xiga!`
            : `\n\n🎉 Dhammaan xubnaha group-kan waa la dhammeeyay!`;

        await transport.sendMessage(
          reportChatId,
          `✅ *[DIR-GROUP DUFCAD DHAMMAATAY — ${groupName}]*\n\n` +
            `• 📤 Dufcaddan la diray: *${this.active.sentCount}/${payloads.length} qof*\n` +
            (this.active.failedCount > 0 ? `• ⚠️ Fashilmay: *${this.active.failedCount} qof*\n` : '') +
            `• 📊 Wadarta guud ee group-kan la gaadhsiiyay: *${totalSentAllTime} qof*` +
            nextHint
        );
      }
      // Always flush latest sent state urgently to CloudStateSync when batch finishes or aborts!
      if (this.active.sentCount > 0) {
        this.saveState(true);
      }
    } finally {
      this.active.isActive = false;
      this.sleepCancel = null;
    }
  }

  private sleepAbortable(ms: number): Promise<void> {
    if (ms <= 0 || this.active.isAborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.sleepCancel = null;
        resolve();
      }, ms);
      this.sleepCancel = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  private loadState(): void {
    try {
      if (!fs.existsSync(this.storagePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.storagePath, 'utf8')) as PersistedGroupDmState;
      if (raw && raw.sentByGroup && typeof raw.sentByGroup === 'object') {
        for (const [gJid, arr] of Object.entries(raw.sentByGroup)) {
          if (Array.isArray(arr)) {
            this.sentByGroup.set(gJid, new Set(arr.map((x) => String(x || '').trim()).filter(Boolean)));
          }
        }
      }
      if (Array.isArray(raw?.lastGroupList)) {
        this.lastGroupList = raw.lastGroupList
          .filter((x) => x && x.jid)
          .map((x) => ({
            jid: String(x.jid),
            name: String(x.name || x.jid),
            participantsCount: typeof x.participantsCount === 'number' ? x.participantsCount : undefined,
          }));
      }
    } catch {}
  }

  private saveState(urgentSync: boolean = false): void {
    try {
      const dir = path.dirname(this.storagePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const sentByGroupObj: Record<string, string[]> = {};
      for (const [gJid, set] of this.sentByGroup.entries()) {
        if (set.size > 0) {
          sentByGroupObj[gJid] = Array.from(set);
        }
      }
      const data: PersistedGroupDmState = {
        sentByGroup: sentByGroupObj,
        lastGroupList: this.lastGroupList,
      };
      const tmp = `${this.storagePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
      fs.renameSync(tmp, this.storagePath);
      this.onStateChanged?.(urgentSync);
    } catch {}
  }
}
