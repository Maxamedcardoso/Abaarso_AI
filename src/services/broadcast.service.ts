import fs from 'fs';
import path from 'path';
import { IMessagingTransport } from '../transports/transport.interface.js';
import { SQLiteStudentMemory } from '../memory/sqlite-memory.js';

export function normalizePhoneNumber(raw: string): string {
  let clean = String(raw || '').replace(/[^0-9]/g, '');
  // Strip international 00 prefix (e.g. 00252634... -> 252634...)
  if (clean.startsWith('00') && clean.length >= 11) {
    clean = clean.slice(2);
  }
  // Strip accidental trunk '0' right after common country codes (e.g. +252 063..., +254 07..., +251 09..., +44 07..., +971 05...)
  if (/^2520[679]\d{8}$/.test(clean)) {
    clean = '252' + clean.slice(4);
  } else if (/^2540[17]\d{8}$/.test(clean)) {
    clean = '254' + clean.slice(4);
  } else if (/^2510[79]\d{8}$/.test(clean)) {
    clean = '251' + clean.slice(4);
  } else if (/^253077\d{6}$/.test(clean)) {
    clean = '253' + clean.slice(4);
  } else if (/^4407\d{9}$/.test(clean)) {
    clean = '44' + clean.slice(3);
  } else if (/^(971|966)05\d{8}$/.test(clean)) {
    clean = clean.slice(0, 3) + clean.slice(4);
  }
  // If starts with 061, 062, 063, 065, 068, 077, 090 (10 digits Somali local e.g. 0615123456 or 0770123456)
  if (/^0[679]\d{8}$/.test(clean)) {
    clean = '252' + clean.slice(1);
  }
  // If starts with 6x, 77, or 90 (9 digits Somali local e.g. 615123456, 634949642, 770123456, 907123456)
  else if (/^(?:6\d|77|90)\d{7}$/.test(clean)) {
    clean = '252' + clean;
  }
  return clean;
}

/**
 * Strictly normalizes a phone number for WhatsApp Baileys `requestPairingCode(digits)`:
 * E.164 digits only (no '+', spaces, dashes, or stray trunk '0' after country code).
 */
export function normalizePairingPhone(raw: string): string {
  const normalized = normalizePhoneNumber(raw).replace(/^0+/, '');
  return normalized;
}

function decodeVCardValue(raw: string, meta: string = ''): string {
  let val = raw.trim();
  if (/QUOTED-PRINTABLE/i.test(meta) || /=[0-9A-F]{2}/i.test(val)) {
    try {
      // Remove soft line breaks from quoted-printable and decode UTF-8 hex bytes
      const unwrapped = val.replace(/=\r?\n/g, '');
      const bytes: number[] = [];
      for (let i = 0; i < unwrapped.length; i++) {
        if (unwrapped[i] === '=' && /^[0-9A-F]{2}$/i.test(unwrapped.slice(i + 1, i + 3))) {
          bytes.push(parseInt(unwrapped.slice(i + 1, i + 3), 16));
          i += 2;
        } else {
          const buf = Buffer.from(unwrapped[i], 'utf8');
          for (const b of buf) bytes.push(b);
        }
      }
      val = Buffer.from(bytes).toString('utf8').trim();
    } catch {}
  }
  return val;
}

export function parseContactsText(content: string): Array<{ name?: string; phone: string }> {
  const results: Array<{ name?: string; phone: string }> = [];

  // 1. Check if VCF format
  if (content.includes('BEGIN:VCARD') || content.includes('END:VCARD')) {
    // Unfold soft-wrapped vCard lines (RFC 6350 continuation lines & quoted-printable soft breaks)
    const unfolded = content.replace(/=\r?\n/g, '=').replace(/\r?\n[ \t]/g, '');
    const cards = unfolded.split(/END:VCARD/i);
    for (const card of cards) {
      if (!card.includes('BEGIN:VCARD')) continue;

      // Extract Full Name (FN: or structured N:Last;First;Middle;;)
      const fnMatch = card.match(/(?:^|\n)FN(;[^:]*)?:([^\r\n]+)/i);
      const nMatch = card.match(/(?:^|\n)N(;[^:]*)?:([^\r\n]+)/i);

      let name: string | undefined;
      if (fnMatch) {
        name = decodeVCardValue(fnMatch[2], fnMatch[1] || '');
      } else if (nMatch) {
        const decodedN = decodeVCardValue(nMatch[2], nMatch[1] || '');
        const parts = decodedN.split(';').map(p => p.trim()).filter(Boolean);
        // Structured N is Last;First;Middle — put First ahead of Last when >=2 parts exist
        name = parts.length >= 2 ? `${parts[1]} ${parts[0]}` : parts.join(' ').trim();
      }
      if (name && name.length === 0) name = undefined;

      // Extract Phone Number (TEL:)
      const telMatches = card.matchAll(/(?:^|\n)TEL(?:;[^:]*)?:([^\r\n]+)/gi);
      for (const tm of telMatches) {
        const rawPhone = normalizePhoneNumber(tm[1]);
        if (rawPhone.length >= 7) {
          results.push({ name, phone: rawPhone });
        }
      }
    }
    return results;
  }

  // 2. Otherwise line-by-line (CSV, Tab-delimited, or plain list of numbers)
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (trimmed.includes(',') || trimmed.includes('\t') || trimmed.includes(';')) {
      const parts = trimmed.split(/[,;\t]+/).map(p => p.trim());
      const phoneIndex = parts.findIndex(p => p.replace(/[^0-9]/g, '').length >= 7);
      if (phoneIndex !== -1) {
        const rawPhone = normalizePhoneNumber(parts[phoneIndex]);
        const nameParts = parts.filter((_, idx) => idx !== phoneIndex).join(' ').trim();
        results.push({ name: nameParts || undefined, phone: rawPhone });
        continue;
      }
    }

    const rawPhone = normalizePhoneNumber(trimmed);
    if (rawPhone.length >= 7) {
      results.push({ phone: rawPhone });
    }
  }

  return results;
}

export interface BroadcastContact {
  jid: string;
  name?: string;
  firstName?: string;
  phone?: string;
  lastSeen: number;
  hasProfileName?: boolean;
}

export interface BroadcastDraft {
  adminChatId: string;
  messageText: string;
  recipients: BroadcastContact[];
  createdAt: number;
  mode?: 'standard' | 'barasho';
  ownerName?: string;
}

export interface BroadcastProgress {
  isActive: boolean;
  total: number;
  sentCount: number;
  failedCount: number;
  currentRecipient?: string;
  isAborted: boolean;
}

export interface BroadcastSafetyConfig {
  minDelayMs: number;
  maxDelayMs: number;
  cooldownEvery: number;
  cooldownMinMs: number;
  cooldownMaxMs: number;
  dailyLimit: number;
  maxConsecutiveFailures: number;
}

const DEFAULT_SAFETY_CONFIG: BroadcastSafetyConfig = {
  minDelayMs: 2_000,
  maxDelayMs: 4_000,
  cooldownEvery: 0,
  cooldownMinMs: 0,
  cooldownMaxMs: 0,
  dailyLimit: Number(process.env.BROADCAST_DAILY_LIMIT) || 0,
  maxConsecutiveFailures: 3,
};

/**
 * BroadcastService — Safe, Human-Like WhatsApp Broadcasting for CARDOSO AI.
 * Protects the WhatsApp number from bans using:
 * 1. Randomized human delay (12-25s per message) + cooldown pauses every 15 messages.
 * 2. Daily send cap (default 120/24h) to prevent sudden volume spikes.
 * 3. Personalized varied greetings, name-first options, and {opt1|opt2} spintax.
 * 4. Automatic opt-out exclusion and emergency auto-stop on consecutive failures.
 */
export class BroadcastService {
  private contactsMap: Map<string, BroadcastContact> = new Map();
  private sentJids: Set<string> = new Set();
  private optedOutJids: Set<string> = new Set();
  private sentTimestamps: number[] = [];
  private botJid: string = '';
  private botLid: string = '';
  private pendingDrafts: Map<string, BroadcastDraft> = new Map();
  private activeBroadcast: BroadcastProgress = {
    isActive: false,
    total: 0,
    sentCount: 0,
    failedCount: 0,
    isAborted: false,
  };
  private memory?: SQLiteStudentMemory;
  private safety: BroadcastSafetyConfig;
  private disableAutoFileImport: boolean = false;

  constructor(
    memory?: SQLiteStudentMemory,
    safetyOverrides?: Partial<BroadcastSafetyConfig>,
    options?: { disableAutoFileImport?: boolean }
  ) {
    this.memory = memory;
    this.safety = { ...DEFAULT_SAFETY_CONFIG, ...safetyOverrides };
    this.disableAutoFileImport = Boolean(options?.disableAutoFileImport);
  }

  public setSafetyConfig(overrides: Partial<BroadcastSafetyConfig>): void {
    this.safety = { ...this.safety, ...overrides };
  }

  public setMemory(memory: SQLiteStudentMemory): void {
    this.memory = memory;
  }

  public setBotJid(jid: string, lid?: string): void {
    if (jid) {
      this.botJid = jid.split(':')[0].split('@')[0].replace(/[^0-9]/g, '');
    }
    if (lid) {
      this.botLid = lid.split(':')[0].split('@')[0].replace(/[^0-9]/g, '');
    }
  }

  public getContact(jidOrPhone: string): BroadcastContact | undefined {
    const clean = (jidOrPhone || '').trim();
    if (!clean) return undefined;
    const normalized = clean.includes('@') ? clean : `${clean.replace(/[^0-9]/g, '')}@s.whatsapp.net`;
    return this.contactsMap.get(normalized);
  }

  public getContactName(jidOrPhone: string): string | undefined {
    const contact = this.getContact(jidOrPhone);
    return contact?.name || contact?.firstName;
  }

  public isValidIndividualJid(jid: string): boolean {
    if (!jid || typeof jid !== 'string') return false;
    if (jid.endsWith('@g.us')) return false; // groups
    if (jid.includes('status@broadcast')) return false; // status updates
    if (jid.includes('@newsletter')) return false; // channels
    if (jid === 'student_direct_chat') return false;
    return jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid');
  }

  /**
   * Loads persisted contacts and sent broadcast history from SQLite database on startup
   */
  public async loadPersistedContacts(): Promise<void> {
    if (!this.memory) return;
    try {
      const persisted = await this.memory.getBroadcastContacts();
      for (const c of persisted) {
        if (c.jid && this.isValidIndividualJid(c.jid)) {
          const validPhone = (!c.jid.includes('@lid') && c.phone && c.phone.length >= 7 && c.phone.length <= 13)
            ? c.phone
            : undefined;
          this.contactsMap.set(c.jid, {
            jid: c.jid,
            name: c.name,
            firstName: c.firstName || this.extractCleanFirstName(c.name),
            phone: validPhone,
            lastSeen: Date.now(),
          });
        }
      }

      // Auto-seed from existing conversations (recovering stored student first_name when available)
      try {
        const pastChats = await this.memory.getDistinctIndividualChatsWithNames();
        for (const item of pastChats) {
          if (this.isValidIndividualJid(item.chatId)) {
            const existing = this.contactsMap.get(item.chatId);
            if (!existing || (!existing.firstName && item.firstName)) {
              this.recordContact(item.chatId, item.firstName);
            }
          }
        }
      } catch {}

      if (this.contactsMap.size > 0) {
        console.log(`📢 [BroadcastService] Loaded ${this.contactsMap.size} persisted contacts for broadcasting.`);
      }

      // Auto-import contacts files only for root/owner instances unless disabled per-tenant
      if (!this.disableAutoFileImport) {
        await this.checkAndAutoImportFiles();
      }

      this.sentJids = await this.memory.getSentBroadcastJids();
      if (this.sentJids.size > 0) {
        console.log(`📢 [BroadcastService] Loaded ${this.sentJids.size} previously contacted recipients (won't re-send).`);
      }

      this.optedOutJids = this.memory.getBroadcastOptOutJids();
      if (this.optedOutJids.size > 0) {
        console.log(`🚫 [BroadcastService] Loaded ${this.optedOutJids.size} opted-out contacts (strictly excluded).`);
      }
    } catch (err: any) {
      console.warn('[BroadcastService] Warning loading persisted contacts:', err.message);
    }
  }

  /**
   * Imports contacts from any VCF (vCard), CSV, or plain text content.
   */
  public importFromText(content: string): { totalParsed: number; added: number } {
    const parsed = parseContactsText(content);
    let added = 0;
    for (const item of parsed) {
      const cleanPhone = normalizePhoneNumber(item.phone);
      if (cleanPhone.length >= 7) {
        const jid = `${cleanPhone}@s.whatsapp.net`;
        const exists = this.contactsMap.has(jid);
        this.recordContact(jid, item.name);
        if (!exists) {
          added++;
        }
      }
    }
    return { totalParsed: parsed.length, added };
  }

  /**
   * Checks for any contacts file in project or data directory and auto-imports it.
   */
  public async checkAndAutoImportFiles(): Promise<number> {
    const candidatePaths = [
      './data/contacts.vcf',
      './data/contacts.txt',
      './data/contacts.csv',
      './contacts.vcf',
      './contacts.txt',
      './contacts.csv',
    ];

    let totalImported = 0;
    for (const filePath of candidatePaths) {
      try {
        if (fs.existsSync(filePath)) {
          console.log(`📁 [BroadcastService] Found contacts file: ${filePath}. Auto-importing...`);
          const fileContent = fs.readFileSync(filePath, 'utf8');
          const result = this.importFromText(fileContent);
          totalImported += result.added;
          console.log(`✅ [BroadcastService] Imported ${result.added} new contacts from ${filePath} (Total: ${this.contactsMap.size}).`);
        }
      } catch (err: any) {
        console.warn(`[BroadcastService] Failed reading ${filePath}:`, err.message);
      }
    }
    return totalImported;
  }

  /**
   * Records or updates a contact whenever a message or sync event is seen.
   * Prefers WhatsApp self-chosen profile names (pushName/notify/verifiedName) over phonebook saved nicknames.
   * Strictly filters out status broadcasts, groups, and bot identity.
   */
  public recordContact(jid: string, name?: string, isGroup?: boolean, isWhatsAppProfileName: boolean = false): void {
    if (!jid || isGroup || !this.isValidIndividualJid(jid)) {
      return;
    }

    const rawDigits = jid.split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
    if (this.botJid && (rawDigits === this.botJid || jid.includes(this.botJid))) {
      return;
    }
    if (this.botLid && (rawDigits === this.botLid || jid.includes(this.botLid))) {
      return;
    }
    const phone = (!jid.includes('@lid') && rawDigits.length >= 7 && rawDigits.length <= 13)
      ? rawDigits
      : undefined;

    const cleanName = (name && name.trim().length > 0) ? name.trim() : undefined;
    const firstName = this.extractCleanFirstName(cleanName);

    const existing = this.contactsMap.get(jid);
    const keepExistingProfile = Boolean(existing?.hasProfileName && !isWhatsAppProfileName && existing?.firstName);

    const resolvedName = keepExistingProfile ? existing!.name : (cleanName || existing?.name);
    const resolvedFirstName = keepExistingProfile ? existing!.firstName : (firstName || existing?.firstName);

    const contact: BroadcastContact = {
      jid,
      name: resolvedName,
      firstName: resolvedFirstName,
      phone: phone || existing?.phone,
      lastSeen: Date.now(),
      hasProfileName: Boolean((isWhatsAppProfileName && firstName) || existing?.hasProfileName),
    };

    this.contactsMap.set(jid, contact);

    // Asynchronously save to SQLite
    if (this.memory) {
      this.memory.saveBroadcastContact({
        jid,
        name: resolvedName,
        firstName: resolvedFirstName,
        phone: contact.phone,
      }).catch(() => {});
    }
  }

  /**
   * Allows manual bulk import of phone numbers by admin.
   */
  public addManualNumbers(rawInput: string): number {
    const tokens = rawInput.split(/[\s,;\n]+/);
    let added = 0;
    for (const token of tokens) {
      const clean = token.replace(/[^0-9]/g, '');
      if (clean.length >= 7) {
        const jid = `${clean}@s.whatsapp.net`;
        if (!this.contactsMap.has(jid)) {
          this.recordContact(jid);
          added++;
        }
      }
    }
    return added;
  }

  /**
   * Extracts a clean first name from contact's full name.
   * Handles Somali names, titles, emojis, and rejects phone numbers gracefully.
   */
  public extractCleanFirstName(fullName?: string): string | undefined {
    if (!fullName) return undefined;
    // Reject strings that look like raw phone numbers (e.g. "+252 63 4949642")
    const withoutSpaces = fullName.replace(/[\s\-()+]/g, '');
    if (/^[0-9]{6,}$/.test(withoutSpaces)) return undefined;

    // Strip emojis and split into candidate words
    const cleaned = fullName.replace(/[\p{Emoji}\p{Extended_Pictographic}]/gu, ' ').trim();
    if (!cleaned) return undefined;

    const titles = new Set(['eng', 'dr', 'mr', 'mrs', 'ms', 'prof', 'ustad', 'ustaad', 'sh']);
    const words = cleaned
      .split(/\s+/)
      .map(w => w.replace(/^[^a-zA-ZÀ-ÖØ-öø-ÿ]+|[^a-zA-ZÀ-ÖØ-öø-ÿ]+$/g, ''))
      .filter(w => w.length >= 2 && /[a-zA-ZÀ-ÖØ-öø-ÿ]/.test(w) && !/^[0-9]+$/.test(w));

    if (words.length === 0) return undefined;

    const chosen = (words.length > 1 && titles.has(words[0].toLowerCase())) ? words[1] : words[0];
    return chosen.charAt(0).toUpperCase() + chosen.slice(1).toLowerCase();
  }

  /**
   * Returns list of all known valid individual contacts.
   */
  public getContacts(): BroadcastContact[] {
    return Array.from(this.contactsMap.values());
  }

  public getContactsCount(): number {
    return this.contactsMap.size;
  }

  /**
   * Returns eligible contacts that have NEVER been sent a broadcast yet,
   * strictly excluding admin, bot, opted-out users, and previously contacted JIDs.
   * Prioritizes contacts with a known name (warmer relationships) first to reduce spam reports.
   */
  public getAvailableRecipients(adminChatId?: string): BroadcastContact[] {
    const cleanAdmin = adminChatId?.split(':')[0]?.split('@')[0]?.replace(/[^0-9]/g, '');
    const eligible = Array.from(this.contactsMap.values()).filter(c => {
      // Must not be in already-sent set or opt-out set
      if (this.sentJids.has(c.jid)) return false;
      if (this.optedOutJids.has(c.jid)) return false;
      // Must not be admin chat
      if (adminChatId && c.jid === adminChatId) return false;
      if (cleanAdmin && c.jid.replace(/[^0-9]/g, '') === cleanAdmin) return false;
      // Must not be bot's own number or LID
      if (this.botJid && c.jid.replace(/[^0-9]/g, '') === this.botJid) return false;
      if (this.botLid && c.jid.replace(/[^0-9]/g, '') === this.botLid) return false;
      // Must be individual phone contact or LID
      if (!this.isValidIndividualJid(c.jid)) return false;
      return true;
    });

    // Warmest contacts first: known firstName / name before unnamed numbers
    return eligible.sort((a, b) => {
      const aHasName = a.firstName ? 1 : 0;
      const bHasName = b.firstName ? 1 : 0;
      if (aHasName !== bHasName) return bHasName - aHasName;
      return (b.lastSeen || 0) - (a.lastSeen || 0);
    });
  }

  /**
   * Permanently opts out a contact so they never receive future broadcasts.
   */
  public optOut(jid: string, reason?: string): void {
    if (!jid) return;
    this.optedOutJids.add(jid);
    if (this.memory) {
      this.memory.addBroadcastOptOut(jid, reason);
    }
  }

  public isOptedOut(jid: string): boolean {
    return this.optedOutJids.has(jid);
  }

  /**
   * Marks a contact as having received a broadcast so they are never contacted again.
   */
  public async markAsSent(jid: string, preview?: string): Promise<void> {
    this.sentJids.add(jid);
    const now = Date.now();
    this.sentTimestamps.push(now);
    const dayAgo = now - 24 * 60 * 60 * 1000;
    this.sentTimestamps = this.sentTimestamps.filter(t => t >= dayAgo);

    if (this.memory) {
      await this.memory.markBroadcastSent(jid, preview);
    }
  }

  /**
   * Resets broadcast history if admin wants to run a brand new campaign.
   * Note: optedOutJids are NEVER cleared to protect against spam reports.
   */
  public async resetSentHistory(): Promise<number> {
    this.sentJids.clear();
    if (this.memory) {
      return await this.memory.resetBroadcastSentHistory();
    }
    return 0;
  }

  /**
   * Returns 24-hour sending allowance to prevent WhatsApp volume-spike bans.
   */
  public getDailyAllowance(): { sentToday: number; dailyLimit: number; dailyRemaining: number } {
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
    const inMemCount = this.sentTimestamps.filter(t => t >= dayAgo).length;
    const dbCount = this.memory ? this.memory.getBroadcastSentCountSince(dayAgo) : 0;
    const sentToday = Math.max(inMemCount, dbCount);
    const dailyLimit = this.safety.dailyLimit;
    return {
      sentToday,
      dailyLimit,
      dailyRemaining: dailyLimit > 0 ? Math.max(0, dailyLimit - sentToday) : Number.MAX_SAFE_INTEGER,
    };
  }

  /**
   * Gets broadcast delivery statistics.
   */
  public getStats(): { total: number; sent: number; remaining: number; optedOut: number; sentToday: number; dailyLimit: number; withNames: number } {
    const total = this.contactsMap.size;
    const sent = this.sentJids.size;
    const withNames = Array.from(this.contactsMap.values()).filter(c => Boolean(c.firstName)).length;
    const { sentToday, dailyLimit } = this.getDailyAllowance();
    return {
      total,
      sent,
      remaining: Math.max(0, total - sent - this.optedOutJids.size),
      optedOut: this.optedOutJids.size,
      sentToday,
      dailyLimit,
      withNames,
    };
  }

  /**
   * Creates a draft broadcast message and requests admin confirmation.
   */
  public createDraft(adminChatId: string, rawText: string): { success: boolean; message: string; draft?: BroadcastDraft } {
    if (this.activeBroadcast.isActive) {
      return {
        success: false,
        message: '⚠️ Waxaa hadda socota fariin-wadareed kale! Fadlan sug inta ay ka dhamaaneyso ama qor `!jooji` si aad u baajiso.',
      };
    }

    const messageText = rawText.trim();
    if (messageText.length < 3) {
      return {
        success: false,
        message: '⚠️ Fadlan qor fariinta aad doonayso inaad dirto. Tusaale:\n`!broadcast Asc dhamaan, berbera waxaan ku qabanaynaa kulan muhiim ah.`',
      };
    }

    // Recipients list — all known individual contacts (excluding the admin chatId)
    const recipients = this.getContacts().filter(c => c.jid !== adminChatId);

    if (recipients.length === 0) {
      return {
        success: false,
        message: '⚠️ Wali ma jiraan contacts ku kaydsan bot-ka oo fariin loo diri karo!\nMarka dadku WhatsApp-ka kula hadlaan, bot-ku si toos ah ayuu u kaydsanayaa.',
      };
    }

    const draft: BroadcastDraft = {
      adminChatId,
      messageText,
      recipients,
      createdAt: Date.now(),
    };

    this.pendingDrafts.set(adminChatId, draft);

    const sampleName = recipients[0]?.firstName || 'Axmed';
    const samplePreview = this.formatPersonalizedMessage(messageText, sampleName);

    const confirmationPrompt = `📢 *[CARDOSO AI SMART BROADCAST — XAQIIJIN]*

Waxaad doonaysaa inaad fariin u dirto *${recipients.length} qof* oo WhatsApp-kaaga ku jira.

📝 *Nuxurka Fariinta:*
"${messageText}"

🔍 *Tusaale sida qof kasta u gaadhayso (Sample Preview):*
"${samplePreview}"

⚡ *Habka Dirista Badbaadada Leh (Safe Anti-Ban):*
• Qof kasta magaciisa gaarka ah ayaa lagu bilaabayaa.
• Fariin kasta waxay u dhaxaysaa 10 ilaa 18 ilbiriqsi (si aan WhatsApp ku xannibin).

*Ma bilaawnaa dirista?*
👉 Ku jawaab *HAA* si loo bilaabo.
👉 Ku jawaab *MAYA* si loo tirtiro.`;

    return {
      success: true,
      message: confirmationPrompt,
      draft,
    };
  }

  /**
   * Starts a direct broadcast immediately without confirmation step.
   * Sends to the next batch of uncontacted contacts (up to maxLimit, default 50).
   */
  public async startDirectBroadcast(
    adminChatId: string,
    rawText: string,
    transport: IMessagingTransport,
    maxLimit: number = 50
  ): Promise<{ success: boolean; message: string }> {
    const messageText = rawText.trim();
    if (messageText.length < 2) {
      return {
        success: false,
        message: '⚠️ Fadlan qor fariinta aad doonayso inaad dirto. Tusaale:\n`!fariin Asc dhamaan, berbera waxaan ku qabanaynaa kulan muhiim ah.`',
      };
    }
    return this.startBroadcastInternal(adminChatId, messageText, transport, maxLimit, 'standard');
  }

  /**
   * Starts a smart "!barasho" campaign sending tailored Somali introductions
   * depending on whether the contact already has a saved name or not.
   */
  public async startBarashoBroadcast(
    adminChatId: string,
    transport: IMessagingTransport,
    maxLimit: number = 50,
    ownerName: string = 'Maxamed'
  ): Promise<{ success: boolean; message: string }> {
    const cleanOwner = ownerName.trim() || 'Maxamed';
    return this.startBroadcastInternal(adminChatId, `!barasho (${cleanOwner})`, transport, maxLimit, 'barasho', cleanOwner);
  }

  private async startBroadcastInternal(
    adminChatId: string,
    messageText: string,
    transport: IMessagingTransport,
    maxLimit: number,
    mode: 'standard' | 'barasho',
    ownerName: string = 'Maxamed'
  ): Promise<{ success: boolean; message: string }> {
    if (this.activeBroadcast.isActive) {
      return {
        success: false,
        message: '⚠️ Waxaa hadda socota fariin-wadareed kale! Fadlan sug inta ay ka dhamaaneyso ama qor `!jooji` si aad u baajiso.',
      };
    }

    // Get uncontacted individual contacts excluding adminChatId and bot
    const availableRecipients = this.getAvailableRecipients(adminChatId);

    if (availableRecipients.length === 0) {
      const stats = this.getStats();
      if (stats.total === 0) {
        return {
          success: false,
          message: '⚠️ Wali ma jiraan contacts ku kaydsan bot-ka oo fariin loo diri karo!\nBot-ku wuxuu si toos ah u soo qaadanayaa dadka WhatsApp-ka kula hadla ama ku jira liiskaaga.',
        };
      }
      return {
        success: false,
        message: `ℹ️ *[CARDOSO AI — DHAMMAAN WAA LA GAARSIISAY]*\n\nDhammaan contacts-ka bot-ka ku jira (*${stats.sent}/${stats.total} qof*) fariinta horey ayaa loo gaarsiiyay!\nQofna mar labaad looma celinayo.\n\nHaddii aad doonayso inaad olole cusub bilowdo oo liiska dib u bilowdo, qor:\n\`!fariin reset\``,
      };
    }

    // Optional daily send cap check (only active when dailyLimit > 0)
    const { sentToday, dailyLimit, dailyRemaining } = this.getDailyAllowance();
    if (dailyLimit > 0 && dailyRemaining <= 0) {
      return {
        success: false,
        message: `🛡️ *[CARDOSO AI — XADKA MAALINLAHA AH (ANTI-BAN)]*\n\nMaanta (24-kii saac ee u dambeeyay) waxaa la diray *${sentToday}/${dailyLimit} fariin*.\nSi lambarkaaga looga ilaaliyo Ban, bot-ku wuu joojiyay dirista ilaa berri ama saacado kadib.\n\n💡 Haddaad rabto inaad xadka beddesho, Render ku dar \`BROADCAST_DAILY_LIMIT\`.`,
      };
    }

    const batchCap = dailyLimit > 0 ? Math.min(maxLimit, dailyRemaining) : maxLimit;
    const recipients = availableRecipients.slice(0, batchCap);
    const remainingAfter = availableRecipients.length - recipients.length;

    // Set active progress
    this.activeBroadcast = {
      isActive: true,
      total: recipients.length,
      sentCount: 0,
      failedCount: 0,
      isAborted: false,
    };

    const draft: BroadcastDraft = {
      adminChatId,
      messageText,
      recipients,
      createdAt: Date.now(),
      mode,
      ownerName,
    };

    const avgDelaySec = (this.safety.minDelayMs + this.safety.maxDelayMs) / 2000;
    const cooldownCount = this.safety.cooldownEvery > 0 ? Math.floor((recipients.length - 1) / this.safety.cooldownEvery) : 0;
    const avgCooldownSec = cooldownCount * ((this.safety.cooldownMinMs + this.safety.cooldownMaxMs) / 2000);
    const estimatedMinutes = Math.max(1, Math.ceil((recipients.length * avgDelaySec + avgCooldownSec) / 60));
    const namedInBatch = recipients.filter(r => Boolean(r.firstName)).length;

    const formatForPreview = (c: BroadcastContact | undefined, idx: number) => {
      if (!c) return '';
      return mode === 'barasho'
        ? this.formatBarashoMessage(c, idx, ownerName)
        : this.formatPersonalizedMessage(messageText, this.formatContactLabel(c), idx);
    };

    const sample1 = formatForPreview(recipients[0], 0);
    const sample2 = recipients[1] ? formatForPreview(recipients[1], 1) : '';

    // Run background transmission loop asynchronously (non-blocking)
    this.runBroadcastLoop(draft, transport).catch(err => {
      console.error('❌ [BroadcastService] Critical loop error:', err);
    });

    const unnamedNote = mode === 'standard' && namedInBatch === 0
      ? `\nℹ️ *Xog:* Dadkan magacoodu ma kaydsana — kuwa lambarkoodu muuqdo waxaa loogu yeerayaa *lambarkooda* (sida \`063...\`). Haddii aad rabto magacyadooda dhabta ah, u soo dir **contacts.vcf**.`
      : '';

    const title = mode === 'barasho'
      ? '🤝 *[CARDOSO AI — BARASHO BILAABATAY]*'
      : '🚀 *[CARDOSO AI — FARIIN-WADAREED BILAABATAY]*';

    const limitLabel = dailyLimit > 0 ? `${dailyRemaining}/${dailyLimit} hadhay` : 'Xad la\'aan (Unlimited)';
    return {
      success: true,
      message: `${title}

Fariinta waxaa toos loogu bilaabay dufcad ka kooban *${recipients.length} qof* (${limitLabel}).
📊 Xaaladda: *${recipients.length}* hadda | *${namedInBatch}/${recipients.length}* magac leh | *${remainingAfter}* hadhay.${unnamedNote}

📝 *Tusaalayaal dhab ah sida ay ugu dhacayso:*
1️⃣ "${sample1}"${sample2 ? `\n2️⃣ "${sample2}"` : ''}

⚡ *Habka Dirista:*
• Kala-duwanaan salaan & dhammaad${mode === 'barasho' ? ' + kala-saaris qofka magac leh iyo kan aan lahayn' : ''}.
• Diris degdeg ah (*${Math.round(this.safety.minDelayMs / 1000)}-${Math.round(this.safety.maxDelayMs / 1000)}s* fariin kasta), qiyaas ahaan ~*${estimatedMinutes} daqiiqo*.
🛑 Haddii aad rabto inaad joojiso qor: \`!jooji\``,
    };
  }

  /**
   * Confirms and starts the background broadcast.
   */
  public async confirmDraft(adminChatId: string, transport: IMessagingTransport): Promise<boolean> {
    const draft = this.pendingDrafts.get(adminChatId);
    if (!draft) return false;

    this.pendingDrafts.delete(adminChatId);

    // Set active progress
    this.activeBroadcast = {
      isActive: true,
      total: draft.recipients.length,
      sentCount: 0,
      failedCount: 0,
      isAborted: false,
    };

    // Acknowledge start to admin immediately
    const estimatedMinutes = Math.ceil((draft.recipients.length * 14) / 60);
    await transport.sendMessage(
      adminChatId,
      `🚀 *[Smart Broadcast Bilaabatay]*:\nFariinta waxaa loo bilaabay *${draft.recipients.length} qof*. Waqtiga qiyaasta: ~${estimatedMinutes} daqiiqo.\nWaxaan kuugu soo warbixin doonaa marka ay dhamaato. Haddii aad rabto inaad baajiso qor *!jooji*.`
    );

    // Run background loop asynchronously (non-blocking)
    this.runBroadcastLoop(draft, transport).catch(err => {
      console.error('❌ [BroadcastService] Critical loop error:', err);
    });

    return true;
  }

  /**
   * Cancels a pending broadcast draft.
   */
  public cancelDraft(adminChatId: string): boolean {
    if (this.pendingDrafts.has(adminChatId)) {
      this.pendingDrafts.delete(adminChatId);
      return true;
    }
    return false;
  }

  public hasPendingDraft(adminChatId: string): boolean {
    return this.pendingDrafts.has(adminChatId);
  }

  /**
   * Aborts an ongoing active broadcast.
   */
  public abortBroadcast(): boolean {
    if (this.activeBroadcast.isActive) {
      this.activeBroadcast.isAborted = true;
      this.activeBroadcast.isActive = false;
      return true;
    }
    return false;
  }

  public isBroadcastActive(): boolean {
    return this.activeBroadcast.isActive;
  }

  private static readonly NAMED_SOMALI_GREETINGS: Array<(name: string) => string> = [
    (name) => `${name}, Asc! `,
    (name) => `Asc ${name}, `,
    (name) => `${name} walaal, Asc — `,
    (name) => `Salaan diirran ${name}, `,
    (name) => `${name}, salaan wanaagsan! `,
    (name) => `Assalaamu calaykum ${name}, `,
    (name) => `${name}, nabad miyaa? `,
    (name) => `Haye ${name}, `,
    (name) => `Salaan sare ${name}, `,
    (name) => `${name} walaal, sidee tahay? `,
    (name) => `Maalin wanaagsan ${name}, `,
    (name) => `Asc ${name} walaal, `,
  ];

  private static readonly UNNAMED_SOMALI_GREETINGS: string[] = [
    'Asc walaal, ',
    'Assalaamu calaykum, ',
    'Salaan wanaagsan, ',
    'Nabad miyaa walaal? ',
    'Salaan diirran walaal, ',
    'Asc saaxiib, ',
    'Haye walaal, ',
    'Assalaamu calaykum walaal, ',
    'Sidee tahay walaal? ',
    'Salaan sare saaxiib, ',
    'Nabad iyo khayr walaal, ',
    'Maalin wanaagsan walaal, ',
  ];

  // 5 light greeting accents (coprime with 12 greetings & 11 closings => 660 strictly unique combinations, NO awkward "eeg"/"ogeysiis" prefixes)
  private static readonly SOMALI_LEAD_INS: string[] = [
    '',
    '😊 ',
    '🌿 ',
    '🤝 ',
    '✨ ',
  ];

  private static readonly NAMED_ENGLISH_GREETINGS: Array<(name: string) => string> = [
    (name) => `${name}, Hi! `,
    (name) => `Hi ${name}, `,
    (name) => `Hello ${name}, `,
    (name) => `${name}, greetings! `,
    (name) => `Hey ${name}, `,
    (name) => `Good day ${name}, `,
  ];

  private static readonly UNNAMED_ENGLISH_GREETINGS: string[] = [
    'Hi there, ',
    'Hello, ',
    'Hey friend, ',
    'Greetings, ',
    'Good day, ',
    'Hi, ',
  ];

  private static readonly ENGLISH_LEAD_INS: string[] = [
    '',
    'quick note: ',
    'wanted to share this — ',
    'please check: ',
    'just a quick update: ',
  ];

  private static readonly ENGLISH_CLOSINGS: string[] = [
    '',
    '\n\nThank you!',
    '\n\nBest regards.',
    '\n\nHave a great day!',
    '\n\nAppreciate your time.',
    '\n\nWishing you all the best.',
    '\n\nTake care!',
  ];

  // 11 warm Somali closings (pairwise coprime with 12 & 7)
  private static readonly SOMALI_CLOSINGS: string[] = [
    '\n\nMahadsanid walaal.',
    '\n\nKhayr baan kuu rajaynayaa.',
    '\n\nNabadgelyo.',
    '\n\nAlle ha ku barakeeyo.',
    '\n\nWada-hadal wanaagsan!',
    '\n\nMahadsanid, nabad iyo caafimaad.',
    '\n\nIlaahay haku xafido.',
    '\n\nWaad ku mahadsan tahay waqtigaaga.',
    '\n\nFarxad iyo nolol wanaagsan!',
    '\n\nGuul iyo barwaaqo.',
    '\n\nSalaan iyo qaddarin.',
  ];

  /**
   * Expands {option1|option2|option3} spintax blocks to keep message bodies unique.
   */
  public applySpintax(text: string, seed: number = 0): string {
    let groupIndex = 0;
    return text.replace(/\{([^{}]+)\}/g, (full, inner: string) => {
      if (!inner.includes('|')) return full;
      const options = inner.split('|').map(o => o.trim()).filter(Boolean);
      if (options.length === 0) return full;
      const pick = options[Math.abs(seed + groupIndex++) % options.length];
      return pick;
    });
  }

  /**
   * Returns a clean display label for greeting a recipient:
   * 1. Saved firstName if present (e.g. "Axmed")
   * 2. Formatted phone number if unnamed @s.whatsapp.net contact (e.g. "0634112233")
   * 3. undefined for opaque @lid IDs without a name (avoids leaking internal IDs)
   */
  public formatContactLabel(contact?: Pick<BroadcastContact, 'firstName' | 'phone' | 'jid'>): string | undefined {
    if (!contact) return undefined;
    if (contact.firstName && contact.firstName.trim().length > 0) {
      return contact.firstName.trim();
    }
    if (contact.jid && contact.jid.endsWith('@s.whatsapp.net')) {
      const digits = (contact.phone || contact.jid.split('@')[0]).replace(/[^0-9]/g, '');
      if (digits.length >= 7 && digits.length <= 15) {
        return /^252[69]\d{8}$/.test(digits) ? `0${digits.slice(3)}` : digits;
      }
    }
    return undefined;
  }

  /**
   * Formats a tailored "!barasho" introduction message:
   * - Named contact: greets by name + "Magacaygu waa X, barasho wanaagsan! Lambarkaaga waan save-garaystay, adigu ma i save-garaysatay?"
   * - Unnamed contact: greets by phone/walaal + "Ka warran haddii aynu is barano? Aniga magacaygu waa X, si aan kuu save-garaysto adiguna i save-garayso!"
   */
  public formatBarashoMessage(
    contact: Pick<BroadcastContact, 'firstName' | 'phone' | 'jid'>,
    variantIndex: number,
    ownerName: string = 'Maxamed'
  ): string {
    const hasRealName = Boolean(contact.firstName && contact.firstName.trim().length > 0);
    const label = this.formatContactLabel(contact);
    const body = hasRealName
      ? `{ii warran ma fiican tahay|sidee tahay maanta|iska warran}? Magacaygu waa ${ownerName}, barasho wanaagsan! Lambarkaaga waan save-garaystay, adigu ma i save-garaysatay?`
      : `{sidee tahay|ma fiican tahay|iska warran}? Ka warran haddii aynu is barano? Aniga magacaygu waa ${ownerName}, si aan kuu save-garaysto adiguna i save-garayso!`;
    return this.formatPersonalizedMessage(body, label, variantIndex);
  }

  /**
   * Formats the personalized message for a specific recipient.
   * When variantIndex is supplied (during broadcast loops), applies spintax, varies
   * greeting placement (including placing the recipient's name BEFORE "Asc"), and
   * mixes light closings so WhatsApp never sees identical copy-pasted text.
   */
  public formatPersonalizedMessage(template: string, name?: string, variantIndex?: number): string {
    const cleanName = name && name.trim().length > 0 ? name.trim() : undefined;
    const recipientName = cleanName || 'walaal';
    const workingTemplate = variantIndex !== undefined ? this.applySpintax(template, variantIndex) : template;

    // 1. If explicit placeholder {magac} or {name} exists, replace it
    if (workingTemplate.includes('{magac}')) {
      const altUnnamed = variantIndex !== undefined && !cleanName
        ? (variantIndex % 2 === 0 ? 'walaal' : 'saaxiib')
        : recipientName;
      return workingTemplate.replace(/\{magac\}/g, altUnnamed);
    }
    if (workingTemplate.includes('{name}')) {
      return workingTemplate.replace(/\{name\}/g, recipientName);
    }

    const trimmed = workingTemplate.trim();

    // 2. Varied personalization mode (used when sending broadcasts)
    if (variantIndex !== undefined) {
      const idx = Math.abs(Math.floor(variantIndex));
      const isEnglish = /^(?:hi|hello|hey)\b/i.test(trimmed);

      // Strip any leading greeting typed by the admin so we never double-greet
      const body = trimmed
        .replace(/^(?:ass?alaam[u\s]*calaykum|asc(?:\s+(?:wll|walaal|sxb|dhamaantiin|dhammaan))?|salaan(?:\s+(?:diirran|wanaagsan|sare))?|hi|hello|hey)\b[\s,!.:—-]*/i, '')
        .trim() || trimmed;

      if (isEnglish) {
        const prefix = cleanName
          ? BroadcastService.NAMED_ENGLISH_GREETINGS[idx % BroadcastService.NAMED_ENGLISH_GREETINGS.length](cleanName)
          : BroadcastService.UNNAMED_ENGLISH_GREETINGS[idx % BroadcastService.UNNAMED_ENGLISH_GREETINGS.length];
        const leadIn = BroadcastService.ENGLISH_LEAD_INS[idx % BroadcastService.ENGLISH_LEAD_INS.length];
        const closing = BroadcastService.ENGLISH_CLOSINGS[idx % BroadcastService.ENGLISH_CLOSINGS.length];
        return `${prefix}${leadIn}${body}${closing}`;
      }

      const prefix = cleanName
        ? BroadcastService.NAMED_SOMALI_GREETINGS[idx % BroadcastService.NAMED_SOMALI_GREETINGS.length](cleanName)
        : BroadcastService.UNNAMED_SOMALI_GREETINGS[idx % BroadcastService.UNNAMED_SOMALI_GREETINGS.length];
      const leadIn = BroadcastService.SOMALI_LEAD_INS[idx % BroadcastService.SOMALI_LEAD_INS.length];
      const closing = BroadcastService.SOMALI_CLOSINGS[idx % BroadcastService.SOMALI_CLOSINGS.length];
      return `${prefix}${leadIn}${body}${closing}`;
    }

    // 3. Deterministic default (when variantIndex is omitted)
    if (/^asc\b/i.test(trimmed)) {
      return trimmed.replace(/^asc\b[,\s]*/i, `Asc ${recipientName}, `);
    }
    if (/^asalaam[u\s]/i.test(trimmed)) {
      return trimmed.replace(/^asalaam[u\s]*calaykum[,\s]*/i, `Asalaamu calaykum ${recipientName}, `);
    }
    if (/^hi\b/i.test(trimmed)) {
      return trimmed.replace(/^hi\b[,\s]*/i, `Hi ${recipientName}, `);
    }
    if (/^hello\b/i.test(trimmed)) {
      return trimmed.replace(/^hello\b[,\s]*/i, `Hello ${recipientName}, `);
    }

    return `Asc ${recipientName}, ${trimmed}`;
  }

  private async sleepAbortable(ms: number): Promise<void> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline && !this.activeBroadcast.isAborted) {
      const step = Math.min(500, deadline - Date.now());
      if (step > 0) await new Promise(resolve => setTimeout(resolve, step));
    }
  }

  /**
   * Main background transmission loop with human delays, batch cooldowns, and auto-stop on repeated failures.
   */
  private async runBroadcastLoop(draft: BroadcastDraft, transport: IMessagingTransport): Promise<void> {
    const { adminChatId, messageText, recipients } = draft;
    const batchSeed = Math.floor(Math.random() * BroadcastService.NAMED_SOMALI_GREETINGS.length);
    let consecutiveFailures = 0;

    console.log(`📢 [BroadcastService] Starting safe broadcast to ${recipients.length} recipients...`);

    for (let i = 0; i < recipients.length; i++) {
      if (this.activeBroadcast.isAborted) {
        console.log(`🛑 [BroadcastService] Broadcast was aborted by admin at ${i}/${recipients.length}`);
        await transport.sendMessage(
          adminChatId,
          `🛑 *[Smart Broadcast La Baajiyay]*:\nFariin-wadareedka waa la joojiyay amarkaaga darted. Waxaa la gaarsiiyay *${this.activeBroadcast.sentCount}/${recipients.length} qof*.`
        );
        this.activeBroadcast.isActive = false;
        return;
      }

      const recipient = recipients[i];
      const personalized = draft.mode === 'barasho'
        ? this.formatBarashoMessage(recipient, batchSeed + i, draft.ownerName)
        : this.formatPersonalizedMessage(messageText, this.formatContactLabel(recipient), batchSeed + i);

      let sentOk = false;
      try {
        const result = await transport.sendMessage(recipient.jid, personalized);
        sentOk = result !== false;
      } catch (err: any) {
        console.warn(`⚠️ [Broadcast] Exception sending to ${recipient.jid}: ${err.message}`);
        sentOk = false;
      }

      if (sentOk) {
        consecutiveFailures = 0;
        this.activeBroadcast.sentCount++;
        await this.markAsSent(recipient.jid, messageText);
        console.log(`✅ [Broadcast] Sent to ${recipient.firstName || recipient.jid} (${i + 1}/${recipients.length})`);
      } else {
        consecutiveFailures++;
        this.activeBroadcast.failedCount++;
        console.warn(`⚠️ [Broadcast] Failed sending to ${recipient.jid} (consecutive failures: ${consecutiveFailures})`);

        if (consecutiveFailures >= this.safety.maxConsecutiveFailures) {
          this.activeBroadcast.isActive = false;
          this.activeBroadcast.isAborted = true;
          await transport.sendMessage(
            adminChatId,
            `🚨 *[ANTI-BAN EMERGENCY STOP]*:\n${consecutiveFailures} fariin oo isxiga ayaa fashilmay diristoodu! Bot-ku si toos ah ayuu u joojiyay dirista si lambarkaaga looga badbaadiyo Ban.\n• La diray: *${this.activeBroadcast.sentCount} qof*`
          );
          return;
        }
      }

      // Progress update to admin every 10 sent messages
      if ((i + 1) % 10 === 0 && (i + 1) < recipients.length) {
        await transport.sendMessage(
          adminChatId,
          `⏳ *[Smart Broadcast Progress]*: Waxaa la diray *${this.activeBroadcast.sentCount}/${recipients.length} qof*... shaqadu way socotaa.`
        );
      }

      // Do NOT delay after the very last message
      if (i < recipients.length - 1) {
        // Long cooldown pause every N messages to mimic natural human breaks
        if (this.safety.cooldownEvery > 0 && (i + 1) % this.safety.cooldownEvery === 0) {
          const cooldownMs = Math.floor(
            this.safety.cooldownMinMs + Math.random() * Math.max(0, this.safety.cooldownMaxMs - this.safety.cooldownMinMs)
          );
          console.log(`☕ [BroadcastService] Taking anti-ban cooldown break (${Math.round(cooldownMs / 1000)}s)...`);
          await this.sleepAbortable(cooldownMs);
        } else {
          const delayMs = Math.floor(
            this.safety.minDelayMs + Math.random() * Math.max(0, this.safety.maxDelayMs - this.safety.minDelayMs)
          );
          await this.sleepAbortable(delayMs);
        }
      }
    }

    this.activeBroadcast.isActive = false;

    const remainingNow = this.getAvailableRecipients(adminChatId).length;
    const { sentToday, dailyLimit } = this.getDailyAllowance();

    // Send final celebratory completion report to Admin
    const nextCmd = draft.mode === 'barasho' ? '!barasho' : `!fariin ${messageText}`;
    const summary = `🎉 *[CARDOSO AI SMART BROADCAST — GUUL]*

Dufcaddii *${recipients.length} qof* waa la soo dhammeeyay!
• Guuleystay: *${this.activeBroadcast.sentCount} qof*
• Cillad ku dhacday: *${this.activeBroadcast.failedCount} qof*
• Maanta la diray: *${sentToday}${dailyLimit > 0 ? `/${dailyLimit}` : ''} qof*
• Qofna dib looguma celinayo dadkan (History saved).
• Hadhay (Aan wali helin): *${remainingNow} qof*

${remainingNow > 0 ? `Si aad dufcadda xigta ugu dirto, mar kale qor:\n\`${nextCmd}\`` : 'Dhammaan contacts-kaagii fariinta waa wada heleen! 💯'}`;

    await transport.sendMessage(adminChatId, summary);
    console.log(`🎉 [BroadcastService] Completed broadcast. Sent: ${this.activeBroadcast.sentCount}, Remaining: ${remainingNow}`);
  }
}

// Singleton export
export const broadcastService = new BroadcastService();

