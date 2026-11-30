import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { decryptPollVote, jidNormalizedUser, proto } from '@whiskeysockets/baileys';
import { AIOrchestrator } from '../ai/ai-orchestrator.js';
import { IMessagingTransport } from '../transports/transport.interface.js';

export interface QuizPollQuestion {
  index: number;
  question: string;
  options: string[];
  /** SHA-256 hex digest for each option text (matches WhatsApp PollVoteMessage.selectedOptions) */
  optionHashes: string[];
  correctIndex: number;
  pollMsgId?: string;
  pollEncKey?: Buffer;
}

export interface QuizVoterRecord {
  voterKey: string;
  voterJid: string;
  phone: string;
  name: string;
  /** Map<questionIndex, selectedOptionIndices[]> */
  answers: Map<number, number[]>;
  lastVoteAt: number;
}

export interface ActiveQuizPollSession {
  id: string;
  groupJid: string;
  topic: string;
  questions: QuizPollQuestion[];
  /** Quick lookup: pollMsgId -> questionIndex */
  pollMsgIndex: Map<string, number>;
  voters: Map<string, QuizVoterRecord>;
  creatorJids: string[];
  startedAt: number;
  durationMs: number;
  endsAt: number;
  timer: NodeJS.Timeout | null;
  transport?: IMessagingTransport;
  finished: boolean;
}

export interface PendingPollResult {
  id: string;
  groupJid: string;
  topic: string;
  reportText: string;
  mentions?: string[];
  createdAt: number;
  attempts: number;
  lastAttemptAt: number;
}

export interface CompletedPollSummary {
  groupJid: string;
  topic: string;
  reportText: string;
  finishedAt: number;
}

export interface PollQuizServiceOptions {
  authDir?: string;
  storagePath?: string;
  watchdogIntervalMs?: number;
}

interface SerializedQuizQuestion {
  index: number;
  question: string;
  options: string[];
  optionHashes: string[];
  correctIndex: number;
  pollMsgId?: string;
  pollEncKeyBase64?: string;
}

interface SerializedVoterRecord {
  voterKey: string;
  voterJid: string;
  phone: string;
  name: string;
  answers: Array<[number, number[]]>;
  lastVoteAt: number;
}

interface SerializedQuizSession {
  id: string;
  groupJid: string;
  topic: string;
  questions: SerializedQuizQuestion[];
  voters: SerializedVoterRecord[];
  creatorJids: string[];
  startedAt: number;
  durationMs: number;
  endsAt: number;
}

interface PersistedPollQuizState {
  version: 1;
  activeSessions: SerializedQuizSession[];
  pendingResults: PendingPollResult[];
  lastCompletedByGroup: Record<string, CompletedPollSummary>;
}

export interface ParsedPollCommand {
  mode: 'help' | 'manual' | 'auto_quiz' | 'stop' | 'status';
  // Manual poll fields
  manualTitle?: string;
  manualOptions?: string[];
  // Auto AI quiz fields
  topic?: string;
  questionCount?: number;
  durationMs?: number;
}

export interface WinnerEntry {
  rank: number;
  voterKey: string;
  voterJid: string;
  name: string;
  phone: string;
  correctCount: number;
  answeredCount: number;
  totalQuestions: number;
  lastVoteAt: number;
}

export const DEFAULT_QUIZ_QUESTION_COUNT = 5;
export const MAX_QUIZ_QUESTION_COUNT = 10;
export const DEFAULT_QUIZ_DURATION_MS = 10 * 60 * 1000; // 10 daqiiqo default!

export function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

/**
 * Formats a friendly Somali duration string (e.g. "10 daqiiqo", "45 ilbiriqsi", "1 daqiiqo iyo 30 ilbiriqsi").
 */
export function formatSomaliCountdown(ms: number): string {
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) {
    return `${totalSec} ilbiriqsi`;
  }
  const mins = Math.floor(totalSec / 60);
  const remSec = totalSec % 60;
  if (remSec === 0) {
    return `${mins} daqiiqo`;
  }
  return `${mins} daqiiqo iyo ${remSec} ilbiriqsi`;
}

/**
 * Formats HH:MM wall-clock time in East Africa Time (UTC+3 / Mogadishu-Hargeisa) cleanly.
 */
export function formatEastAfricaClock(epochMs: number): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Mogadishu',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(epochMs));
  } catch {
    const d = new Date(epochMs);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
}

/**
 * Parses all `!poll` command syntaxes cleanly:
 * 1. `!poll` -> help
 * 2. `!poll stop` / `!poll natiijo` / `!poll end` -> finish active quiz & announce winners
 * 3. `!poll status` -> check remaining time & votes
 * 4. `!poll Su'aal | Opt1 | Opt2` (or `,` / `\n` with >= 3 parts) -> manual poll
 * 5. `!poll +Taariikhda` / `!poll Diinta +5` / `!poll +Sayniska +10 10m` -> AI auto quiz poll
 */
export function parsePollCommand(rawArgs: string): ParsedPollCommand {
  const trimmed = (rawArgs || '').trim();
  if (!trimmed) {
    return { mode: 'help' };
  }

  const lower = trimmed.toLowerCase();
  if (/^(?:stop|end|finish|natiijo|results?|xidh|dhamee)$/i.test(lower)) {
    return { mode: 'stop' };
  }
  if (/^(?:status|xaalad|waqti|time)$/i.test(lower)) {
    return { mode: 'status' };
  }

  // Manual poll: explicitly uses `|`, or comma/newline with 3+ parts (question + >=2 options)
  if (trimmed.includes('|') || trimmed.includes('\n') || (trimmed.includes(',') && !trimmed.startsWith('+'))) {
    const parts = trimmed.split(/[|,\n]/).map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 3) {
      return {
        mode: 'manual',
        manualTitle: parts[0],
        manualOptions: parts.slice(1),
      };
    }
  }

  // Otherwise -> Autonomous AI Quiz Poll Mode!
  // Supports:
  //   !poll +Diinta Islaamka
  //   !poll Diinta Islaamka +5
  //   !poll +Taariikhda Soomaalida +10
  //   !poll +Sayniska +5 10m
  //   !poll Xisaab 5 3m
  let work = trimmed;
  let durationMs = DEFAULT_QUIZ_DURATION_MS;
  let questionCount = DEFAULT_QUIZ_QUESTION_COUNT;

  // 1. Extract optional duration token anywhere at end/middle: e.g. `10m`, `5min`, `30s`, `15daqiiqo`
  const durRe = /(?:^|\s)\+?(\d{1,3})\s*(?:(m|min|mins|minute|minutes|daqiiqo|daq)|(s|sec|secs|second|seconds|ilbiriqsi))(?=$|\s)/i;
  const durMatch = work.match(durRe);
  if (durMatch) {
    const val = parseInt(durMatch[1], 10);
    if (val > 0) {
      if (durMatch[2]) {
        // Minutes: clamp 1..120 min
        durationMs = Math.min(Math.max(val, 1), 120) * 60 * 1000;
      } else if (durMatch[3]) {
        // Seconds: clamp 10..3600 sec
        durationMs = Math.min(Math.max(val, 10), 3600) * 1000;
      }
    }
    work = work.replace(durMatch[0], ' ').trim();
  }

  // 2. Extract question count: `+5`, `+ 5`, or trailing standalone number `1..10`
  const plusCountMatch = work.match(/(?:^|\s)\+\s*(\d{1,2})(?=$|\s)/);
  if (plusCountMatch) {
    const n = parseInt(plusCountMatch[1], 10);
    if (n >= 1) {
      questionCount = Math.min(n, MAX_QUIZ_QUESTION_COUNT);
    }
    work = work.replace(plusCountMatch[0], ' ').trim();
  } else {
    const trailingNumMatch = work.match(/\s+(\d{1,2})\s*$/);
    if (trailingNumMatch) {
      const n = parseInt(trailingNumMatch[1], 10);
      if (n >= 1 && n <= 20) {
        questionCount = Math.min(n, MAX_QUIZ_QUESTION_COUNT);
        work = work.slice(0, work.length - trailingNumMatch[0].length).trim();
      }
    }
  }

  // Strip leading `+` from topic (e.g. `+Diinta Islaamka` -> `Diinta Islaamka`)
  const topic = work.replace(/^\+\s*/, '').replace(/\s+/g, ' ').trim();
  if (!topic) {
    return { mode: 'help' };
  }

  return {
    mode: 'auto_quiz',
    topic,
    questionCount,
    durationMs,
  };
}

/**
 * Generates authentic, human-written Somali multiple-choice quiz questions for ANY topic.
 * Never sounds robotic or mentions AI — feels like a sharp human Somali teacher/host.
 */
export async function generateTopicQuizQuestions(
  topic: string,
  count: number,
  ai?: AIOrchestrator
): Promise<QuizPollQuestion[]> {
  const safeCount = Math.min(Math.max(count || DEFAULT_QUIZ_QUESTION_COUNT, 1), MAX_QUIZ_QUESTION_COUNT);

  if (ai) {
    const prompt =
      `Diyaari ${safeCount} su'aalood oo tartanka aqoonta ah (multiple-choice quiz) oo ku saabsan mawduuca: "${topic}".\n\n` +
      `XEERARKA ADAG:\n` +
      `1. Ku qor Af-Soomaali 100% dabiici ah, cad, oo xiiso leh sidii macallin ama qof caadi ah oo group WhatsApp ah su'aalo ku weydiinaya — marnaba ha u ekaan robot ama AI!\n` +
      `2. Su'aal walba waa inay leedahay 4 doorasho oo gaagaaban (ugu badnaan 55 xaraf doorashadiiba) oo kala duwan, hal jawaab oo 100% sax ah leh.\n` +
      `3. Hubi in xaqiiqooyinka (taariikh, diin, cilmi, xisaab, juqraafi, tech, iwm) ay 100% sax yihiin.\n` +
      `4. Kala beddel booska jawaabta saxda ah (correctIndex: 0, 1, 2, ama 3) si aysan mar walba mid isku mid ah u noqon.\n` +
      `5. Soo celi JSON array KELIYA (wax qoraal kale ah ama markdown ha ku darin):\n` +
      `[{"question":"Su'aal?","options":["A","B","C","D"],"correctIndex":2}]`;

    try {
      const res = await ai.generateResponse(prompt, [], {
        systemInstruction:
          'You are a knowledgeable Somali quiz master creating crisp, factually accurate multiple-choice trivia questions in natural Somali. Output ONLY valid JSON array with no markdown or extra prose.',
        temperature: 0.7,
        maxOutputTokens: Math.min(2400, 350 * safeCount + 300),
      });

      const parsed = extractQuizJsonArray(res.text || '', safeCount);
      if (parsed.length > 0) {
        return parsed;
      }
    } catch (err: any) {
      console.warn(`⚠️ [PollQuizService] AI question generation failed, using curated fallback: ${err?.message || err}`);
    }
  }

  return buildFallbackTopicQuestions(topic, safeCount);
}

/**
 * Safely parses and sanitizes a JSON array of quiz questions returned by the AI.
 */
export function extractQuizJsonArray(rawText: string, maxCount: number): QuizPollQuestion[] {
  const cleaned = String(rawText || '')
    .replace(/```json/gi, '')
    .replace(/```/g, '')
    .trim();

  const start = cleaned.indexOf('[');
  const end = cleaned.lastIndexOf(']');
  if (start === -1 || end <= start) return [];

  let arr: any[];
  try {
    arr = JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(arr)) return [];

  const result: QuizPollQuestion[] = [];
  for (const item of arr) {
    if (result.length >= maxCount) break;
    const qText = String(item?.question || '').trim().slice(0, 210);
    const rawOpts: string[] = Array.isArray(item?.options)
      ? item.options.map((o: any) => String(o || '').trim().slice(0, 95)).filter(Boolean)
      : [];

    // Deduplicate options while tracking correct option string
    const rawCorrectIdx = Number(item?.correctIndex);
    const correctOptionText =
      Number.isInteger(rawCorrectIdx) && rawCorrectIdx >= 0 && rawCorrectIdx < rawOpts.length
        ? rawOpts[rawCorrectIdx]
        : rawOpts[0];

    const uniqueOpts: string[] = [];
    const seen = new Set<string>();
    for (const o of rawOpts) {
      const key = o.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        uniqueOpts.push(o);
      }
    }

    if (!qText || uniqueOpts.length < 2) continue;
    const finalOpts = uniqueOpts.slice(0, 4);
    let finalCorrectIdx = finalOpts.findIndex((o) => o === correctOptionText);
    if (finalCorrectIdx === -1) finalCorrectIdx = 0;

    result.push({
      index: result.length,
      question: qText,
      options: finalOpts,
      optionHashes: finalOpts.map((o) => sha256Hex(o)),
      correctIndex: finalCorrectIdx,
    });
  }

  return result;
}

/**
 * Curated topic-aware fallback Somali quiz bank if AI is temporarily offline.
 */
function buildFallbackTopicQuestions(topic: string, count: number): QuizPollQuestion[] {
  const lower = topic.toLowerCase();
  const islamicBank: Array<{ q: string; opts: string[]; ans: number }> = [
    { q: 'Suuradda ugu dheer Quraanka Kariimka ah waa tee?', opts: ['Al-Baqarah', 'Al-Cimraan', 'Al-Nisaa', 'Al-Maa\'idah'], ans: 0 },
    { q: 'Imisa rukni ayuu ka kooban yahay Islaamku?', opts: ['3 rukni', '5 rukni', '6 rukni', '7 rukni'], ans: 1 },
    { q: 'Nabi Muxammed (NNKH) magaaladee ayuu ku dhashay?', opts: ['Madiina', 'Makkah', 'Daa\'if', 'Qudus'], ans: 1 },
    { q: 'Suuradda loo yaqaan "Qalbiga Quraanka" waa tee?', opts: ['Al-Faatixa', 'Yaasiin', 'Al-Mulk', 'Al-Kahf'], ans: 1 },
    { q: 'Bilaha Hijriga bisha soonku waa tee?', opts: ['Shacbaan', 'Ramadaan', 'Shawaal', 'Rajab'], ans: 1 },
    { q: 'Khaliifkii ugu horreeyay ee Islaamka waa kuma?', opts: ['Cumar bin Khadaab', 'Abuubakar Al-Siddiiq', 'Cismaan bin Caffaan', 'Cali bin Abii Daalib'], ans: 1 },
    { q: 'Imisa salaadood ayaa waajib ah maalin iyo habeen?', opts: ['3 salaadood', '4 salaadood', '5 salaadood', '6 salaadood'], ans: 2 },
    { q: 'Suuradda bilaa Bismillaahi ku bilaabanta waa tee?', opts: ['Al-Tawbah', 'Al-Anfaal', 'Al-Naml', 'Al-Ikhlaas'], ans: 0 },
    { q: 'Nabigii doonta weyn dhisay waa kuma?', opts: ['Nabi Muuse (CS)', 'Nabi Nuux (CS)', 'Nabi Ibraahiim (CS)', 'Nabi Yuusuf (CS)'], ans: 1 },
    { q: 'Qiblada Muslimiinta ee maanta waa xaggee?', opts: ['Masjidul Aqsaa', 'Kacbada (Makkah)', 'Masjidul Nabawi', 'Buurta Tuur'], ans: 1 },
  ];

  const somaliHistoryBank: Array<{ q: string; opts: string[]; ans: number }> = [
    { q: 'Sanadkee la qoray farta rasmiga ah ee Af-Soomaaliga?', opts: ['1960', '1972', '1969', '1975'], ans: 1 },
    { q: 'Magaalada dekedda qadiimiga ah ee Berbera gobolkee ku taallaa?', opts: ['Awdal', 'Saaxil', 'Togdheer', 'Sanaag'], ans: 1 },
    { q: 'Xiddigta shanta gees leh ee calanka maxay astaan u tahay?', opts: ['5-ta baddood', '5-ta gobol ee Soomaaliyeed', '5-ta webi', '5-ta buurood'], ans: 1 },
    { q: 'Webiga ugu dheer ee mara dhulka Soomaaliyeed waa kee?', opts: ['Jubba', 'Shabeelle', 'Daawa', 'Tug Wajaale'], ans: 1 },
    { q: 'Magaalada Laas Geel ee farshaxanka qadiimiga ah waxay u dhowdahay?', opts: ['Hargeysa', 'Boosaaso', 'Kismaayo', 'Garoowe'], ans: 0 },
    { q: 'Buurta ugu dheer dhulka Soomaaliyeed waa tee?', opts: ['Buurta Surud (Shimbiris)', 'Buurta Daallo', 'Buurta Gacan Libaax', 'Buurta Golis'], ans: 0 },
    { q: 'Geeska Afrika baddaa u dhow ee caanka ah waa tee?', opts: ['Badda Cas & Badweynta Hindiya', 'Badda Madow', 'Badda Dhexe', 'Badweynta Atlantik'], ans: 0 },
    { q: 'Hal-abuurkii weynaa ee Hadraawi magaciisa rasmiga ah waa kuma?', opts: ['Maxamed Ibraahim Warsame', 'Cabdullaahi Suldaan', 'Axmed Faarax Idaajaa', 'Cali Sugulle'], ans: 0 },
    { q: 'Goormaa la aasaasay ururkii SYL?', opts: ['1943', '1950', '1960', '1938'], ans: 0 },
    { q: 'Magaca qadiimiga ah ee dhulka Soomaaliyeed lagu yaqaanay xilligii Faraaciinta?', opts: ['Dhulka Bunt (Punt)', 'Mesopotamia', 'Carthage', 'Nubia'], ans: 0 },
  ];

  const techBank: Array<{ q: string; opts: string[]; ans: number }> = [
    { q: 'HTML waxaa loo adeegsadaa?', opts: ['Dhismaha qaabka bogga web-ka', 'Keydinta database-ka', 'Sameynta Wi-Fi', 'Xawaaraha RAM-ka'], ans: 0 },
    { q: 'CPU kombiyuutarka dhexdiisa maxay u tahay?', opts: ['Maskaxda fulisa amarrada', 'Kaydka joogtada ah', 'Shaashadda', 'Batariga'], ans: 0 },
    { q: 'Luuqadda Python waxaa caan ku ah?', opts: ['AI, Data Science & fudeyd', 'Kaliya browser CSS', 'Hardware soldering', 'Sim card design'], ans: 0 },
    { q: 'Git waxaa loo isticmaalaa?', opts: ['Maamulka noocyada koodhka (Version Control)', 'Tafatirka sawirrada', 'Dirista SMS', 'Daabacaadda PDF'], ans: 0 },
    { q: 'HTTPS xarafka "S" wuxuu u taagan yahay?', opts: ['Secure (Amni)', 'Speed', 'Server', 'Simple'], ans: 0 },
    { q: '1 Kilobyte (KB) waa imisa Bytes qiyaastii?', opts: ['100 Bytes', '1024 Bytes', '500 Bytes', '10,000 Bytes'], ans: 1 },
    { q: 'API waxay u dhaxaysaa?', opts: ['Laba barnaamij si ay xog isugu gudbiyaan', 'Keyboard iyo Mouse', 'Batariga iyo Charger', 'Monitor iyo Cable'], ans: 0 },
    { q: 'SQL waxaa loo isticmaalaa maamulka?', opts: ['Database-yada', 'Muuqaallada Video', 'Codka MP3', 'Sawirrada PNG'], ans: 0 },
    { q: 'RAM kombiyuutarka maxay qabataa?', opts: ['Kayd ku-meel-gaar ah oo degdeg ah', 'Keyd weligiis jira', 'Internet router', 'Printer driver'], ans: 0 },
    { q: 'JavaScript markii hore waxaa loo sameeyay?', opts: ['Browser-yada Web-ka', 'Daabacaadda wargeysyada', 'Satellites', 'Telefoonada gacanta ee hore'], ans: 0 },
  ];

  let chosen = somaliHistoryBank;
  if (/(?:diin|islaam|islam|quraan|xadiis|nabi|sunnah|fiqhi|siir)/i.test(lower)) {
    chosen = islamicBank;
  } else if (/(?:tech|code|coding|program|computer|ai|web|software|it\b|cyber)/i.test(lower)) {
    chosen = techBank;
  } else {
    chosen = [...somaliHistoryBank.slice(0, 4), ...islamicBank.slice(0, 3), ...techBank.slice(0, 3)];
  }

  return chosen.slice(0, count).map((item, idx) => ({
    index: idx,
    question: item.q,
    options: item.opts,
    optionHashes: item.opts.map((o) => sha256Hex(o)),
    correctIndex: item.ans,
  }));
}

/**
 * PollQuizService — Autonomous Timed Group Quiz Polls with Real WhatsApp Vote Decryption.
 *
 * Lifecycle:
 * 1. Admin runs `!poll +<mawduuc>` or `!poll <mawduuc> +<count> [time]` in a group.
 * 2. AI creates natural Somali multiple-choice questions on ANY topic.
 * 3. Posts opening announcement with exact countdown & end clock, then sends each question as a native WhatsApp Poll.
 * 4. Listens for incoming `pollUpdateMessage` votes, decrypts them with Baileys' `decryptPollVote`,
 *    handles LID/PN pairs cleanly, and tracks each participant's name, phone, and latest choice per question.
 * 5. When the countdown finishes (or admin types `!poll stop`), announces the Answer Key + Winners
 *    (names + phone numbers + scores + "Hambalyo waad guulaysateen!").
 */
export class PollQuizService {
  private sessionsByGroup: Map<string, ActiveQuizPollSession> = new Map();
  private pollMsgToGroup: Map<string, string> = new Map();
  private pendingResults: PendingPollResult[] = [];
  private lastCompletedByGroup: Map<string, CompletedPollSummary> = new Map();
  private finishingGroups: Set<string> = new Set();
  private inFlightDeliveries: Set<string> = new Set();
  private storagePath: string | null = null;
  private watchdogIntervalMs: number = 10_000;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private runtimeTransport?: IMessagingTransport;
  private runtimeOnCompleteScore?: (groupJid: string, voterJid: string, points: number) => void;
  private onStateChanged?: () => void;

  constructor(options?: PollQuizServiceOptions) {
    if (options?.storagePath) {
      this.storagePath = options.storagePath;
    } else if (options?.authDir) {
      this.storagePath = path.join(options.authDir, 'poll-quiz-sessions.json');
    }
    if (options?.watchdogIntervalMs && options.watchdogIntervalMs > 0) {
      this.watchdogIntervalMs = options.watchdogIntervalMs;
    }
    this.loadPersistedState();
  }

  /**
   * Attaches live WhatsApp transport, leaderboard callback, and cloud-sync callback.
   * Re-arms all restored quiz timers and immediately delivers any overdue or pending results!
   */
  public attachRuntime(params: {
    transport?: IMessagingTransport;
    onCompleteScore?: (groupJid: string, voterJid: string, points: number) => void;
    onStateChanged?: () => void;
  }): void {
    if (params.transport) {
      this.runtimeTransport = params.transport;
      for (const s of this.sessionsByGroup.values()) {
        s.transport = params.transport;
      }
    }
    if (params.onCompleteScore) {
      this.runtimeOnCompleteScore = params.onCompleteScore;
    }
    if (params.onStateChanged) {
      this.onStateChanged = params.onStateChanged;
    }

    // Re-arm timers for any restored active sessions from disk
    for (const s of this.sessionsByGroup.values()) {
      if (!s.finished && !s.timer) {
        this.scheduleSessionTimer(s);
      }
    }

    this.ensureWatchdog();
    if (this.runtimeTransport && this.runtimeTransport.isConnected !== false) {
      this.sweepAndFlush().catch((err) => {
        console.warn(`⚠️ [PollQuizService] Runtime attach sweep failed: ${err?.message || err}`);
      });
    }
  }

  /**
   * Called automatically when WhatsApp finishes connecting/reconnecting (`connection === 'open'`).
   * Immediately flushes any overdue sessions and retries any queued results that failed while offline!
   */
  public onTransportConnected(transport?: IMessagingTransport): void {
    if (transport) {
      this.runtimeTransport = transport;
      for (const s of this.sessionsByGroup.values()) {
        s.transport = transport;
      }
    }
    for (const s of this.sessionsByGroup.values()) {
      if (!s.finished && !s.timer) {
        this.scheduleSessionTimer(s);
      }
    }
    this.ensureWatchdog();
    this.sweepAndFlush().catch((err) => {
      console.warn(`⚠️ [PollQuizService] Reconnect sweep failed: ${err?.message || err}`);
    });
  }

  /**
   * Stops active timers cleanly on process/transport shutdown WITHOUT deleting persisted state from disk.
   */
  public disposeTimersOnly(): void {
    for (const s of this.sessionsByGroup.values()) {
      if (s.timer) {
        clearTimeout(s.timer);
        s.timer = null;
      }
    }
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  public getActiveSession(groupJid: string): ActiveQuizPollSession | undefined {
    const s = this.sessionsByGroup.get(groupJid);
    return s && !s.finished ? s : undefined;
  }

  public getActiveSessionsCount(): number {
    return this.sessionsByGroup.size;
  }

  public getPendingResultsCount(): number {
    return this.pendingResults.length;
  }

  public getLastCompletedReport(groupJid: string): CompletedPollSummary | undefined {
    const item = this.lastCompletedByGroup.get(groupJid);
    if (!item) return undefined;
    // Keep available for 24 hours
    if (Date.now() - item.finishedAt > 24 * 60 * 60 * 1000) {
      this.lastCompletedByGroup.delete(groupJid);
      return undefined;
    }
    return item;
  }

  public isTrackedPollMessage(pollMsgId: string): boolean {
    return this.pollMsgToGroup.has(pollMsgId);
  }

  private scheduleSessionTimer(session: ActiveQuizPollSession): void {
    if (session.timer) {
      clearTimeout(session.timer);
      session.timer = null;
    }
    const delayMs = Math.max(0, session.endsAt - Date.now());
    session.timer = setTimeout(() => {
      session.timer = null;
      this.finishSession(session.groupJid).catch((err) => {
        console.error(`❌ [PollQuizService] Failed finishing session for ${session.groupJid}:`, err);
      });
    }, delayMs);
    this.ensureWatchdog();
  }

  private ensureWatchdog(): void {
    const needsWatchdog = this.sessionsByGroup.size > 0 || this.pendingResults.length > 0;
    if (!needsWatchdog) {
      if (this.watchdogTimer) {
        clearInterval(this.watchdogTimer);
        this.watchdogTimer = null;
      }
      return;
    }
    if (!this.watchdogTimer) {
      this.watchdogTimer = setInterval(() => {
        this.sweepAndFlush().catch((err) => {
          console.warn(`⚠️ [PollQuizService] Watchdog sweep error: ${err?.message || err}`);
        });
      }, this.watchdogIntervalMs);
    }
  }

  /**
   * Periodic & reconnect safety sweep:
   * 1. Finishes any active quiz whose wall-clock `endsAt` has elapsed.
   * 2. Retries delivery of any queued quiz result that couldn't be sent earlier.
   */
  public async sweepAndFlush(): Promise<void> {
    const now = Date.now();
    const expiredGroups: string[] = [];
    for (const s of this.sessionsByGroup.values()) {
      if (!s.finished && now >= s.endsAt) {
        expiredGroups.push(s.groupJid);
      }
    }

    for (const gJid of expiredGroups) {
      try {
        await this.finishSession(gJid);
      } catch (err: any) {
        console.error(`❌ [PollQuizService] Watchdog finish error for ${gJid}:`, err?.message || err);
      }
    }

    const pendingSnapshot = [...this.pendingResults];
    for (const item of pendingSnapshot) {
      try {
        await this.deliverPendingResult(item);
      } catch (err: any) {
        console.warn(`⚠️ [PollQuizService] Pending delivery retry failed for ${item.groupJid}:`, err?.message || err);
      }
    }

    this.ensureWatchdog();
  }

  private async deliverPendingResult(
    item: PendingPollResult,
    overrideTransport?: IMessagingTransport
  ): Promise<boolean> {
    if (this.inFlightDeliveries.has(item.id)) {
      return false;
    }
    const transport = overrideTransport || this.runtimeTransport;
    const isTransportReady = (): boolean =>
      Boolean(transport && (transport.isConnected as boolean | undefined) !== false);
    if (!isTransportReady()) {
      return false;
    }

    this.inFlightDeliveries.add(item.id);
    try {
      const validMentions = (item.mentions || []).filter((j) => j.endsWith('@s.whatsapp.net'));
      let sent = false;
      try {
        sent = await transport!.sendMessage(
          item.groupJid,
          item.reportText,
          validMentions.length > 0 ? { mentions: validMentions } : undefined
        );
      } catch (err: any) {
        console.warn(
          `⚠️ [PollQuizService] sendMessage threw for ${item.groupJid} (attempt ${item.attempts + 1}): ${err?.message || err}`
        );
        sent = false;
      }

      // Fallback without mentions in case a group rejects mention payload
      if (!sent && validMentions.length > 0 && isTransportReady()) {
        try {
          console.warn(`⚠️ [PollQuizService] Retrying quiz result for ${item.groupJid} without mentions...`);
          sent = await transport!.sendMessage(item.groupJid, item.reportText);
        } catch {
          sent = false;
        }
      }

      if (sent) {
        this.pendingResults = this.pendingResults.filter((p) => p.id !== item.id);
        this.persistState();
        this.ensureWatchdog();
        console.log(`✅ [PollQuizService] Delivered quiz results ("${item.topic}") to ${item.groupJid}.`);
        return true;
      }

      // Delivery returned false (e.g. brief socket blip): keep queued for automatic retry!
      item.attempts += 1;
      item.lastAttemptAt = Date.now();
      const expiredRetryWindow = item.attempts >= 720 || Date.now() - item.createdAt > 6 * 60 * 60 * 1000;
      if (expiredRetryWindow) {
        console.error(
          `❌ [PollQuizService] Dropping undelivered quiz result for ${item.groupJid} after ${item.attempts} attempts.`
        );
        this.pendingResults = this.pendingResults.filter((p) => p.id !== item.id);
      } else {
        console.warn(
          `⏳ [PollQuizService] Quiz result delivery deferred for ${item.groupJid} (attempt ${item.attempts}) — will retry automatically.`
        );
      }
      this.persistState();
      this.ensureWatchdog();
      return false;
    } finally {
      this.inFlightDeliveries.delete(item.id);
    }
  }

  private loadPersistedState(): void {
    if (!this.storagePath) return;
    try {
      if (!fs.existsSync(this.storagePath)) return;
      const raw = fs.readFileSync(this.storagePath, 'utf8');
      if (!raw.trim()) return;
      const parsed: PersistedPollQuizState = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;

      if (Array.isArray(parsed.activeSessions)) {
        for (const s of parsed.activeSessions) {
          if (!s?.groupJid || !Array.isArray(s.questions) || s.questions.length === 0) continue;
          const questions: QuizPollQuestion[] = s.questions.map((q) => ({
            index: q.index,
            question: q.question,
            options: q.options,
            optionHashes: q.optionHashes,
            correctIndex: q.correctIndex,
            pollMsgId: q.pollMsgId,
            pollEncKey: q.pollEncKeyBase64 ? Buffer.from(q.pollEncKeyBase64, 'base64') : undefined,
          }));
          const pollMsgIndex = new Map<string, number>();
          for (const q of questions) {
            if (q.pollMsgId) {
              pollMsgIndex.set(q.pollMsgId, q.index);
              this.pollMsgToGroup.set(q.pollMsgId, s.groupJid);
            }
          }
          const voters = new Map<string, QuizVoterRecord>();
          if (Array.isArray(s.voters)) {
            for (const v of s.voters) {
              if (!v?.voterKey) continue;
              voters.set(v.voterKey, {
                voterKey: v.voterKey,
                voterJid: v.voterJid,
                phone: v.phone || '',
                name: v.name || '',
                answers: new Map(Array.isArray(v.answers) ? v.answers : []),
                lastVoteAt: v.lastVoteAt || s.startedAt,
              });
            }
          }
          const session: ActiveQuizPollSession = {
            id: s.id,
            groupJid: s.groupJid,
            topic: s.topic,
            questions,
            pollMsgIndex,
            voters,
            creatorJids: Array.isArray(s.creatorJids) ? s.creatorJids : [],
            startedAt: s.startedAt,
            durationMs: s.durationMs,
            endsAt: s.endsAt,
            timer: null,
            transport: this.runtimeTransport,
            finished: false,
          };
          this.sessionsByGroup.set(s.groupJid, session);
        }
      }

      if (Array.isArray(parsed.pendingResults)) {
        this.pendingResults = parsed.pendingResults.filter(
          (p) => p && p.id && p.groupJid && p.reportText && Date.now() - (p.createdAt || 0) <= 6 * 60 * 60 * 1000
        );
      }

      if (parsed.lastCompletedByGroup && typeof parsed.lastCompletedByGroup === 'object') {
        const cutoff = Date.now() - 24 * 60 * 60 * 1000;
        for (const [gJid, summary] of Object.entries(parsed.lastCompletedByGroup)) {
          if (summary && summary.reportText && (summary.finishedAt || 0) >= cutoff) {
            this.lastCompletedByGroup.set(gJid, summary);
          }
        }
      }

      if (this.sessionsByGroup.size > 0 || this.pendingResults.length > 0) {
        console.log(
          `🔄 [PollQuizService] Restored ${this.sessionsByGroup.size} active quiz(zes) and ${this.pendingResults.length} pending result(s) from disk.`
        );
      }
    } catch (err: any) {
      console.warn(`⚠️ [PollQuizService] Failed loading persisted poll state: ${err?.message || err}`);
    }
  }

  private persistState(): void {
    if (!this.storagePath) return;
    try {
      const dir = path.dirname(this.storagePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }

      const activeSessions: SerializedQuizSession[] = [];
      for (const s of this.sessionsByGroup.values()) {
        if (s.finished) continue;
        activeSessions.push({
          id: s.id,
          groupJid: s.groupJid,
          topic: s.topic,
          questions: s.questions.map((q) => ({
            index: q.index,
            question: q.question,
            options: q.options,
            optionHashes: q.optionHashes,
            correctIndex: q.correctIndex,
            pollMsgId: q.pollMsgId,
            pollEncKeyBase64: q.pollEncKey ? q.pollEncKey.toString('base64') : undefined,
          })),
          voters: Array.from(s.voters.values()).map((v) => ({
            voterKey: v.voterKey,
            voterJid: v.voterJid,
            phone: v.phone,
            name: v.name,
            answers: Array.from(v.answers.entries()),
            lastVoteAt: v.lastVoteAt,
          })),
          creatorJids: s.creatorJids,
          startedAt: s.startedAt,
          durationMs: s.durationMs,
          endsAt: s.endsAt,
        });
      }

      const lastCompletedObj: Record<string, CompletedPollSummary> = {};
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      for (const [gJid, summary] of this.lastCompletedByGroup.entries()) {
        if (summary.finishedAt >= cutoff) {
          lastCompletedObj[gJid] = summary;
        }
      }

      const payload: PersistedPollQuizState = {
        version: 1,
        activeSessions,
        pendingResults: this.pendingResults,
        lastCompletedByGroup: lastCompletedObj,
      };

      const tmpPath = `${this.storagePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmpPath, this.storagePath);
      this.onStateChanged?.();
    } catch (err: any) {
      console.warn(`⚠️ [PollQuizService] Failed persisting poll state: ${err?.message || err}`);
    }
  }

  /**
   * Starts a timed AI Quiz Poll session inside a group chat.
   */
  public async startQuizSession(params: {
    groupJid: string;
    topic: string;
    questionCount: number;
    durationMs: number;
    creatorJids: string[];
    transport: IMessagingTransport;
    ai?: AIOrchestrator;
    sendPollFn: (
      chatId: string,
      title: string,
      options: string[],
      selectableCount: number
    ) => Promise<{ success: boolean; msgId?: string; messageSecret?: Buffer; message: string }>;
    onCompleteScore?: (groupJid: string, voterJid: string, points: number) => void;
    pollSendSpacingMs?: number;
  }): Promise<{ success: boolean; message: string; session?: ActiveQuizPollSession }> {
    const {
      groupJid,
      topic,
      questionCount,
      durationMs,
      creatorJids,
      transport,
      ai,
      sendPollFn,
      onCompleteScore,
      pollSendSpacingMs = 700,
    } = params;

    // Bind live transport & leaderboard callback if not already set
    if (transport) {
      this.runtimeTransport = transport;
    }
    if (onCompleteScore) {
      this.runtimeOnCompleteScore = onCompleteScore;
    }

    // If an old session in this group already passed its endsAt, flush it first instead of blocking!
    const existing = this.getActiveSession(groupJid);
    if (existing) {
      if (Date.now() >= existing.endsAt) {
        await this.finishSession(groupJid, onCompleteScore, transport);
      } else {
        const remMs = Math.max(0, existing.endsAt - Date.now());
        return {
          success: false,
          message:
            `⏳ Tartan codbixin ah (*${existing.topic}*) ayaa hadda ka socda group-kan (waxaa hadhay ${formatSomaliCountdown(remMs)}).\n` +
            `Qor \`!poll stop\` haddii aad rabto inaad hadda soo xidho oo natiijada la shaaciyo.`,
        };
      }
    }

    const questions = await generateTopicQuizQuestions(topic, questionCount, ai);
    if (questions.length === 0) {
      return { success: false, message: '⚠️ Su\'aalo lama diyaarin karin hadda, fadlan mar kale isku day.' };
    }

    const startedAt = Date.now();
    const estimatedPostMs = Math.max(0, (questions.length - 1) * pollSendSpacingMs);
    const provisionalEndsAt = startedAt + durationMs + estimatedPostMs;
    const durationLabel = formatSomaliCountdown(durationMs);
    const endClock = formatEastAfricaClock(provisionalEndsAt);

    // 1. Send warm, natural opening announcement (zero robotic/AI branding!)
    await transport.sendMessage(
      groupJid,
      `📊 *TARTANKA AQOONTA — ${topic.toUpperCase()}* 🔥\n\n` +
        `Asxaabta soo dhowaada! Waxaa idiin diyaar ah *${questions.length} su'aalood* oo ku saabsan *${topic}*.\n` +
        `⏰ *Waqtiga aad haysataan:* *${durationLabel}* (wuxuu dhammaanayaa *${endClock}*).\n` +
        `✅ Poll kasta hal jawaab oo sax ah ka dooro — markuu waqtigu dhammaado waxaa la shaacinayaa cidda saxday & kuwa ugu sareeya! 👇🏆`
    );

    const session: ActiveQuizPollSession = {
      id: `quiz_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      groupJid,
      topic,
      questions,
      pollMsgIndex: new Map(),
      voters: new Map(),
      creatorJids: Array.from(new Set(creatorJids.filter(Boolean))),
      startedAt,
      durationMs,
      endsAt: provisionalEndsAt,
      timer: null,
      transport,
      finished: false,
    };

    // Register session BEFORE posting polls so early votes on Q#1 while Q#2..Q#N are sending are NEVER lost!
    this.sessionsByGroup.set(groupJid, session);

    // 2. Post every question as a native WhatsApp Poll & capture msgId + messageSecret
    let postedCount = 0;
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      const pollTitle = questions.length > 1 ? `${i + 1}/${questions.length}. ${q.question}` : q.question;
      const pollRes = await sendPollFn(groupJid, pollTitle, q.options, 1);
      if (pollRes.success) {
        postedCount++;
        if (pollRes.msgId) {
          q.pollMsgId = pollRes.msgId;
          q.pollEncKey = pollRes.messageSecret;
          session.pollMsgIndex.set(pollRes.msgId, i);
          this.pollMsgToGroup.set(pollRes.msgId, groupJid);
        }
      }
      if (i < questions.length - 1 && pollSendSpacingMs > 0) {
        await new Promise((r) => setTimeout(r, pollSendSpacingMs));
      }
    }

    if (postedCount === 0) {
      this.sessionsByGroup.delete(groupJid);
      return { success: false, message: '⚠️ Polls-kii lama diri karin (hubi xidhiidhka WhatsApp).' };
    }

    // 3. Anchor countdown from the moment all polls are live, persist to disk, and arm timer + watchdog!
    session.endsAt = Date.now() + durationMs;
    this.persistState();
    this.scheduleSessionTimer(session);

    console.log(
      `📊 [PollQuizService] Started quiz "${topic}" (${postedCount} polls, ${durationLabel}, endsAt=${new Date(session.endsAt).toISOString()}) in ${groupJid}.`
    );
    return { success: true, message: `✅ Tartankii (${topic}) wuu bilaabmay!`, session };
  }

  /**
   * Handles a raw encrypted WhatsApp `pollUpdateMessage` from Baileys `messages.upsert`.
   * Decrypts the vote using Baileys' `decryptPollVote` (trying PN/LID creator & voter candidates)
   * and records the voter's name, phone number, and chosen option(s).
   */
  public handleEncryptedPollUpdate(params: {
    pollMsgId: string;
    vote: proto.Message.IPollEncValue;
    voterJids: string[];
    voterPhone?: string;
    voterName?: string;
    pollCreatorCandidates?: string[];
    timestampMs?: number;
  }): { recorded: boolean; questionIndex?: number; selectedIndices?: number[] } {
    const groupJid = this.pollMsgToGroup.get(params.pollMsgId);
    if (!groupJid) return { recorded: false };

    const session = this.getActiveSession(groupJid);
    if (!session) return { recorded: false };

    const qIdx = session.pollMsgIndex.get(params.pollMsgId);
    if (qIdx === undefined) return { recorded: false };

    const question = session.questions[qIdx];
    if (!question?.pollEncKey) return { recorded: false };

    const creatorPool = Array.from(
      new Set(
        [...(params.pollCreatorCandidates || []), ...session.creatorJids]
          .filter(Boolean)
          .map((j) => {
            try {
              return jidNormalizedUser(j);
            } catch {
              return j;
            }
          })
      )
    );
    const voterPool = Array.from(
      new Set(
        (params.voterJids || [])
          .filter(Boolean)
          .map((j) => {
            try {
              return jidNormalizedUser(j);
            } catch {
              return j;
            }
          })
      )
    );

    let decryptedVote: proto.Message.PollVoteMessage | null = null;
    for (const pollCreatorJid of creatorPool) {
      for (const voterJid of voterPool) {
        try {
          decryptedVote = decryptPollVote(params.vote, {
            pollCreatorJid,
            pollMsgId: params.pollMsgId,
            pollEncKey: question.pollEncKey,
            voterJid,
          });
          if (decryptedVote) break;
        } catch {
          // Try next LID/PN JID pair
        }
      }
      if (decryptedVote) break;
    }

    if (!decryptedVote) {
      console.warn(
        `⚠️ [PollQuizService] Could not decrypt poll vote for msg=${params.pollMsgId} (creators=${creatorPool.join(',')}, voters=${voterPool.join(',')})`
      );
      return { recorded: false };
    }

    const selectedHashes = (decryptedVote.selectedOptions || []).map((opt) =>
      Buffer.from(opt).toString('hex')
    );
    const selectedIndices: number[] = [];
    for (const h of selectedHashes) {
      const matchIdx = question.optionHashes.indexOf(h);
      if (matchIdx !== -1 && !selectedIndices.includes(matchIdx)) {
        selectedIndices.push(matchIdx);
      }
    }

    const primaryVoterJid =
      voterPool.find((j) => j.endsWith('@s.whatsapp.net')) || voterPool[0] || '';
    return this.recordDecryptedVote({
      groupJid,
      questionIndex: qIdx,
      voterJid: primaryVoterJid,
      voterPhone: params.voterPhone,
      voterName: params.voterName,
      selectedIndices,
      timestampMs: params.timestampMs,
    });
  }

  /**
   * Records a decrypted vote for a question in an active quiz session (also usable directly in tests).
   */
  public recordDecryptedVote(params: {
    groupJid: string;
    questionIndex: number;
    voterJid: string;
    voterPhone?: string;
    voterName?: string;
    selectedIndices: number[];
    timestampMs?: number;
  }): { recorded: boolean; questionIndex?: number; selectedIndices?: number[] } {
    const session = this.getActiveSession(params.groupJid);
    if (!session) return { recorded: false };
    if (params.questionIndex < 0 || params.questionIndex >= session.questions.length) {
      return { recorded: false };
    }

    const cleanPhone =
      (params.voterPhone || '').replace(/\D/g, '') ||
      (params.voterJid.endsWith('@s.whatsapp.net')
        ? params.voterJid.split('@')[0].split(':')[0].replace(/\D/g, '')
        : '');
    const voterKey = cleanPhone || params.voterJid.split('@')[0].split(':')[0];
    if (!voterKey) return { recorded: false };

    let rec = session.voters.get(voterKey);
    if (!rec) {
      rec = {
        voterKey,
        voterJid: cleanPhone ? `${cleanPhone}@s.whatsapp.net` : params.voterJid,
        phone: cleanPhone,
        name: (params.voterName || '').trim(),
        answers: new Map(),
        lastVoteAt: params.timestampMs || Date.now(),
      };
      session.voters.set(voterKey, rec);
    } else {
      if (params.voterName && params.voterName.trim() && !rec.name) {
        rec.name = params.voterName.trim();
      }
      if (cleanPhone && !rec.phone) {
        rec.phone = cleanPhone;
        rec.voterJid = `${cleanPhone}@s.whatsapp.net`;
      }
      rec.lastVoteAt = Math.max(rec.lastVoteAt, params.timestampMs || Date.now());
    }

    if (params.selectedIndices.length === 0) {
      rec.answers.delete(params.questionIndex);
    } else {
      rec.answers.set(params.questionIndex, [...params.selectedIndices]);
    }

    this.persistState();

    return {
      recorded: true,
      questionIndex: params.questionIndex,
      selectedIndices: params.selectedIndices,
    };
  }

  /**
   * Computes ranked winners (highest correct score first, then earliest completion time).
   */
  public computeRankings(session: ActiveQuizPollSession): WinnerEntry[] {
    const totalQuestions = session.questions.length;
    const entries: WinnerEntry[] = [];

    for (const voter of session.voters.values()) {
      let correctCount = 0;
      let answeredCount = 0;
      for (const q of session.questions) {
        const chosen = voter.answers.get(q.index);
        if (chosen && chosen.length > 0) {
          answeredCount++;
          if (chosen.includes(q.correctIndex)) {
            correctCount++;
          }
        }
      }
      if (answeredCount === 0) continue;
      entries.push({
        rank: 0,
        voterKey: voter.voterKey,
        voterJid: voter.voterJid,
        name: voter.name || (voter.phone ? `+${voter.phone}` : 'Xubin'),
        phone: voter.phone,
        correctCount,
        answeredCount,
        totalQuestions,
        lastVoteAt: voter.lastVoteAt,
      });
    }

    entries.sort((a, b) => {
      if (b.correctCount !== a.correctCount) return b.correctCount - a.correctCount;
      return a.lastVoteAt - b.lastVoteAt;
    });

    entries.forEach((e, idx) => {
      e.rank = idx + 1;
    });
    return entries;
  }

  /**
   * Closes the active quiz session, computes scores, persists the finished report into the
   * guaranteed delivery queue, and announces the winners + answer key in the group (with automatic
   * reconnect/retry if WhatsApp is momentarily offline).
   */
  public async finishSession(
    groupJid: string,
    onCompleteScore?: (groupJid: string, voterJid: string, points: number) => void,
    transportOverride?: IMessagingTransport
  ): Promise<{ finished: boolean; delivered: boolean; winners: WinnerEntry[]; reportText: string }> {
    if (this.finishingGroups.has(groupJid)) {
      return { finished: false, delivered: false, winners: [], reportText: '' };
    }
    const session = this.sessionsByGroup.get(groupJid);
    if (!session || session.finished) {
      return { finished: false, delivered: false, winners: [], reportText: '' };
    }

    this.finishingGroups.add(groupJid);
    try {
      session.finished = true;
      if (session.timer) {
        clearTimeout(session.timer);
        session.timer = null;
      }

      // Clean lookup indexes
      for (const msgId of session.pollMsgIndex.keys()) {
        this.pollMsgToGroup.delete(msgId);
      }
      this.sessionsByGroup.delete(groupJid);

      const rankings = this.computeRankings(session);
      const winners = rankings.filter((r) => r.correctCount > 0);
      const top10Winners = winners.slice(0, 10);

      // Sync points with GroupGovernor leaderboard if callback provided
      const scoreCb = onCompleteScore || this.runtimeOnCompleteScore;
      if (scoreCb) {
        for (const w of winners) {
          try {
            scoreCb(groupJid, w.voterJid, w.correctCount);
          } catch {}
        }
      }

      // Build Answer Key
      const answerKeyLines = session.questions.map(
        (q, idx) => `${idx + 1}. ${q.question}\n   ✅ *Jawaabta saxda ah:* ${q.options[q.correctIndex]}`
      );

      const mentionJids: string[] = [];
      let winnersSection = '';

      if (top10Winners.length > 0) {
        const topScore = top10Winners[0].correctCount;
        const winnerLines = top10Winners.map((w, idx) => {
          const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}.`;
          const phoneStr = w.phone ? `+${w.phone}` : '';
          const isValidPhoneJid = w.voterJid.endsWith('@s.whatsapp.net');
          const tagPart = isValidPhoneJid ? `@${w.voterJid.split('@')[0]}` : '';
          if (isValidPhoneJid) mentionJids.push(w.voterJid);
          const crown = w.correctCount === topScore ? ' 👑' : '';
          const namePart = w.name && w.name !== phoneStr ? `*${w.name}*` : `*${phoneStr || 'Xubin'}*`;
          const numDisplay = phoneStr ? ` (${phoneStr}${tagPart ? ` • ${tagPart}` : ''})` : tagPart ? ` (${tagPart})` : '';
          return `${medal} ${namePart}${numDisplay} — *${w.correctCount}/${w.totalQuestions} sax*${crown}`;
        });

        winnersSection =
          `🏆 *GUULAYSTAYAASHA & CIDDA SAXDAY (TOP ${top10Winners.length}):*\n\n` +
          winnerLines.join('\n') +
          `\n\n🎉 *Hambalyo waad guulaysateen!* 👏🏆✨`;
      } else if (rankings.length > 0) {
        winnersSection =
          `📊 *${rankings.length} qof* ayaa codeeyay, laakiin markan qofna ma helin jawaabta saxda ah.\n` +
          `💪 Ha niyad-jabin — markan xiga waad heli doontaan insha Allah!`;
      } else {
        winnersSection =
          `📊 Waqtigii codbixintu wuu dhammaaday, welina cod lama diiwaangelin.\n` +
          `💡 Jawaabaha saxda ah hoos ka eega si aad uga faa'iidaysataan!`;
      }

      const reportText =
        `⏰ *WAQTIGII TARTANKU WUU DHAMMAADAY — ${session.topic.toUpperCase()}!* 🔔\n\n` +
        `${winnersSection}\n\n` +
        `📚 *JAWAABAHA SAXDA AH:*\n` +
        answerKeyLines.join('\n');

      const uniqueMentions = mentionJids.length > 0 ? Array.from(new Set(mentionJids)) : undefined;

      // Save last completed report so `!poll result` / `!poll natiijo` still works after auto-expiry!
      this.lastCompletedByGroup.set(groupJid, {
        groupJid,
        topic: session.topic,
        reportText,
        finishedAt: Date.now(),
      });

      // Enqueue into persistent pending delivery queue BEFORE sending so a disconnect/crash NEVER drops results!
      const pendingItem: PendingPollResult = {
        id: `res_${session.id}_${Date.now()}`,
        groupJid,
        topic: session.topic,
        reportText,
        mentions: uniqueMentions,
        createdAt: Date.now(),
        attempts: 0,
        lastAttemptAt: 0,
      };
      this.pendingResults.push(pendingItem);
      this.persistState();
      this.ensureWatchdog();

      const targetTransport = transportOverride || this.runtimeTransport || session.transport;
      const delivered = await this.deliverPendingResult(pendingItem, targetTransport);

      return { finished: true, delivered, winners, reportText };
    } finally {
      this.finishingGroups.delete(groupJid);
    }
  }

  /**
   * Formats live status of an active quiz poll in a group (`!poll status`).
   */
  public formatActiveStatus(groupJid: string): string {
    const s = this.getActiveSession(groupJid);
    if (!s) {
      return 'ℹ️ Ma jiro tartan `!poll` ah oo hadda ka socda group-kan.';
    }
    const remMs = Math.max(0, s.endsAt - Date.now());
    return (
      `📊 *XAALADDA TARTANKA SOCDA — ${s.topic}*\n` +
      `• Su'aalaha: *${s.questions.length}*\n` +
      `• Dadka illaa hadda codeeyay: *${s.voters.size} qof*\n` +
      `• Waqtiga hadhay: *${formatSomaliCountdown(remMs)}* (wuxuu dhammaanayaa ${formatEastAfricaClock(s.endsAt)})\n\n` +
      `💡 Si aad hadda u xidho oo natiijada u shaaciso qor: \`!poll stop\``
    );
  }
}
