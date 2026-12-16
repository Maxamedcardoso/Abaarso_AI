import { IStudentMemory } from '../memory/memory.interface.js';
import { AIOrchestrator } from '../ai/ai-orchestrator.js';
import { LanguageDetector } from './language-detector.js';
import { IntentClassifier } from './intent-classifier.js';
import { PromptBuilder, WhatsAppLiveContext } from './prompt-builder.js';
import { MotivationCoach } from './motivation-coach.js';
import { ConversationMessage } from '../ai/ai-provider.interface.js';
import { WebSearchService } from '../services/web-search.service.js';
import { ReminderService, reminderService } from '../services/reminder.service.js';
import { MessageMedia, OutgoingMedia } from '../transports/transport.interface.js';
import { UserProfiler } from '../services/user-profiler.service.js';
import { ImageGeneratorService } from '../services/image-generator.service.js';
import { PhotoEditorService } from '../services/photo-editor.service.js';
import { VoiceReplyService } from '../services/voice-reply.service.js';
import { ResponseCacheService } from '../services/response-cache.service.js';
import { EmotionDetector } from './emotion-detector.js';
import { detectInstantGreetingReply, enforceRomanceGenderSomali, polishSomaliReply, sanitizeDiinSomaliReply, sanitizeGenderedSomaliReply } from './somali-dictionary.js';
import { evaluateNaturalSilence, detectMoneyRequestReply } from './conversation-filter.js';
import { SQLiteStudentMemory } from '../memory/sqlite-memory.js';
import { BroadcastService, broadcastService } from '../services/broadcast.service.js';
import { BotCategory, PlanGuard } from '../tenants/plan-catalog.js';
import { inspectCustomerImageForPayment, ReceiptVerificationOutcome } from './receipt-verifier.js';

export interface AdvisorEngineOptions {
  broadcast?: BroadcastService;
  reminderService?: ReminderService;
  cacheScope?: string;
  tenantCategory?: BotCategory;
  ownerDisplayName?: string;
  isAwayMode?: () => boolean;
  planGuard?: PlanGuard;
}

export interface ProcessMessageInput {
  rawSenderId: string;
  chatId: string;
  isGroup: boolean;
  content: string;
  timestamp?: number;
  media?: MessageMedia;
  forceVoiceReply?: boolean;
  forbidVoiceReply?: boolean;
  hasCardosoMention?: boolean;
  isDirectGroupTag?: boolean;
  isReplyingToEditedPhoto?: boolean;
  quotedText?: string;
  isSticker?: boolean;
  rawContent?: string;
  senderName?: string;
  whatsappContext?: WhatsAppLiveContext;
  preferredVoiceSpeaker?: 'mohamed' | 'safa';
  botPeerGuidance?: {
    isBotPeer: boolean;
    turnIndex: number;
    maxTurns: number;
    recentOwnTexts: string[];
    recentPeerTexts: string[];
    romanceMode?: boolean;
    diinMode?: boolean;
    diinRole?: 'macallin' | 'arday';
    currentChapter?: string;
    diinSessionKey?: string;
    myPersona?: 'safa' | 'mohamed';
    peerPersona?: 'safa' | 'mohamed';
    storySpark?: string;
    forceFreshPivot?: boolean;
    forceFreshRewrite?: boolean;
    suggestedVoiceMode?: 'sing' | 'compliment' | 'chat';
  };
}

export interface ProcessMessageOutput {
  replyText: string;
  studentId: string;
  intent: string;
  language: string;
  latencyMs: number;
  voiceSpeaker?: 'mohamed' | 'safa';
  replyMedia?: OutgoingMedia;
  /** Optional secondary media replies (e.g. uncompressed 4K Master Document right after inline preview photo) */
  extraReplyMedia?: OutgoingMedia[];
}

export class StudentAdvisorEngine {
  private memory: IStudentMemory;
  private ai: AIOrchestrator;
  private detector: LanguageDetector;
  private broadcast: BroadcastService;
  private reminders: ReminderService;
  private cacheScope: string;
  private tenantCategory?: BotCategory;
  private ownerDisplayName?: string;
  private isAwayMode?: () => boolean;
  private planGuard?: PlanGuard;
  /** Bounded per-chat recent photo cache (15-min TTL) so follow-up "sawirkan ii quruxi" works even without quoting */
  private recentChatImages = new Map<string, { dataBase64: string; mimeType: string; savedAt: number }>();

  constructor(memory: IStudentMemory, ai: AIOrchestrator, options?: AdvisorEngineOptions) {
    this.memory = memory;
    this.ai = ai;
    this.detector = new LanguageDetector();
    this.broadcast = options?.broadcast || broadcastService;
    this.reminders = options?.reminderService || reminderService;
    this.cacheScope = options?.cacheScope || 'default';
    this.tenantCategory = options?.tenantCategory;
    this.ownerDisplayName = options?.ownerDisplayName;
    this.isAwayMode = options?.isAwayMode;
    this.planGuard = options?.planGuard;
  }

  public getAIOrchestrator(): AIOrchestrator {
    return this.ai;
  }

  public setTenantCategory(category: BotCategory, ownerDisplayName?: string): void {
    this.tenantCategory = category;
    if (ownerDisplayName !== undefined) {
      this.ownerDisplayName = ownerDisplayName;
    }
  }

  private rememberChatImage(chatId: string, dataBase64: string, mimeType: string = 'image/jpeg'): void {
    if (!chatId || !dataBase64) return;
    this.recentChatImages.delete(chatId);
    this.recentChatImages.set(chatId, {
      dataBase64,
      mimeType,
      savedAt: Date.now(),
    });
    if (this.recentChatImages.size > 40) {
      const oldestKey = this.recentChatImages.keys().next().value;
      if (oldestKey) this.recentChatImages.delete(oldestKey);
    }
  }

  private getRecentChatImage(chatId: string): { dataBase64: string; mimeType: string } | undefined {
    const entry = this.recentChatImages.get(chatId);
    if (!entry) return undefined;
    const TTL_MS = 60 * 60 * 1000; // 60 minutes (supports multi-round iterative photo editing)
    if (Date.now() - entry.savedAt > TTL_MS) {
      this.recentChatImages.delete(chatId);
      return undefined;
    }
    return { dataBase64: entry.dataBase64, mimeType: entry.mimeType };
  }

  /**
   * Keeps casual WhatsApp text replies naturally short (1-3 short lines max)
   * without cutting off Gemini's internal thinking tokens or mid-word sentences.
   */
  public static enforceCasualBrevity(text: string, maxLines: number = 3, maxChars: number = 340): string {
    const clean = (text || '').trim();
    if (!clean) return clean;
    const lines = clean
      .split(/\n+/)
      .map((l) => l.trim())
      .filter(Boolean);
    let trimmed = lines.slice(0, maxLines).join('\n');
    if (trimmed.length <= maxChars) {
      return trimmed;
    }
    const slice = trimmed.slice(0, maxChars);
    // Prefer cutting cleanly at the last complete sentence boundary (. ! ? 😂)
    const lastSentenceEnd = Math.max(
      slice.lastIndexOf('.'),
      slice.lastIndexOf('!'),
      slice.lastIndexOf('?'),
      slice.lastIndexOf('؟')
    );
    if (lastSentenceEnd >= Math.floor(maxChars * 0.45)) {
      return slice.slice(0, lastSentenceEnd + 1).trim();
    }
    const lastSpace = slice.lastIndexOf(' ');
    return (lastSpace > 40 ? slice.slice(0, lastSpace) : slice).trim();
  }

  /**
   * Keeps bot-to-bot WhatsApp messages strictly ultra-short and indistinguishable from a real
   * human texting quickly with one thumb: 1 line, no markdown/bullets/em-dashes, ~3-15 words.
   */
  public static enforceBotPeerHumanBrevity(text: string, maxChars: number = 110, maxWords: number = 15): string {
    let clean = (text || '')
      .replace(/\*\*/g, '')
      .replace(/[*_`~]/g, '')
      .replace(/^\s*[-•]\s+/gm, '')
      .replace(/\s*[—–]\s*/g, ', ')
      .replace(/^["'“”]+|["'“”]+$/g, '')
      .trim();
    if (!clean) return clean;
    // Collapse to the first non-empty line (real WhatsApp quick text)
    const firstLine = clean
      .split(/\n+/)
      .map((l) => l.trim())
      .find(Boolean) || clean;
    clean = firstLine.replace(/\s+/g, ' ').trim();

    // If multiple sentences exceed the soft limit, keep just the punchy first complete thought (avoid chopping right after a tiny 2-word opener like "Kkkk Safa!")
    if (clean.length > maxChars || clean.split(' ').length > maxWords) {
      const sentenceMatch = clean.match(/^(.{28,}?[.!?؟](?:\s*[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]+)*)(?:\s+|$)/u);
      if (sentenceMatch && sentenceMatch[1].trim().length <= maxChars + 10) {
        clean = sentenceMatch[1].trim();
      }
    }

    // Hard word cap (never cut mid-word)
    const words = clean.split(' ').filter(Boolean);
    if (words.length > maxWords) {
      clean = words.slice(0, maxWords).join(' ').replace(/[,;:]+$/, '').trim();
    }

    // Hard character cap at clean boundary
    if (clean.length > maxChars) {
      const slice = clean.slice(0, maxChars);
      const punctEnd = Math.max(slice.lastIndexOf('!'), slice.lastIndexOf('?'), slice.lastIndexOf('.'), slice.lastIndexOf('؟'));
      if (punctEnd >= Math.floor(maxChars * 0.4)) {
        clean = slice.slice(0, punctEnd + 1).trim();
      } else {
        const commaEnd = slice.lastIndexOf(',');
        const spaceEnd = slice.lastIndexOf(' ');
        const cut = commaEnd >= Math.floor(maxChars * 0.55) ? commaEnd : spaceEnd > 20 ? spaceEnd : maxChars;
        clean = slice.slice(0, cut).replace(/[,;:]+$/, '').trim();
      }
    }

    return clean;
  }

  public async processMessage(input: ProcessMessageInput): Promise<ProcessMessageOutput> {
    const startTime = Date.now();
    const { rawSenderId, chatId, isGroup, content, timestamp = Date.now(), media } = input;

    // 1. Get or create secure, isolated user profile
    const student = await this.memory.getOrCreateStudent(rawSenderId);

    // 2. Classify intent
    const intentResult = IntentClassifier.classify(content);

    // 3. Detect language (Somali, English, Arabic, French, Turkish, mixed, or other)
    const langResult = this.detector.detect(content);
    const lang = langResult.language;

    // 3b. Resolve identity from memory + synced WhatsApp phonebook contacts
    const savedContactName = this.broadcast.getContactName(chatId) || this.broadcast.getContactName(rawSenderId);
    const knownUserName = student.firstName || input.senderName || savedContactName;
    let knownGender = UserProfiler.detectGender(knownUserName, content);
    if (knownGender === 'unknown' && savedContactName && savedContactName !== knownUserName) {
      knownGender = UserProfiler.detectGender(savedContactName);
    }
    if (knownGender === 'unknown' && input.senderName && input.senderName !== knownUserName) {
      knownGender = UserProfiler.detectGender(input.senderName);
    }
    const isReturning = student.totalMessagesCount > 2;
    let cachedCustomConfig: { botName?: string; businessName?: string; systemRole?: string; knowledgeBase?: string; voiceSpeaker?: 'mohamed' | 'safa' } | undefined;
    if (this.memory instanceof SQLiteStudentMemory) {
      try {
        cachedCustomConfig = await this.memory.getBotConfig();
      } catch {}
    }
    const isDiinBotChat = Boolean(input.botPeerGuidance?.isBotPeer && input.botPeerGuidance?.diinMode);
    const isRomanceBotChat = Boolean(input.botPeerGuidance?.isBotPeer && input.botPeerGuidance?.romanceMode && !isDiinBotChat);
    const isStructuredBotChat = isRomanceBotChat || isDiinBotChat;
    let activeVoiceSpeaker: 'mohamed' | 'safa' =
      input.preferredVoiceSpeaker ||
      (isStructuredBotChat && input.botPeerGuidance?.myPersona ? input.botPeerGuidance.myPersona : undefined) ||
      (input.botPeerGuidance?.isBotPeer ? cachedCustomConfig?.voiceSpeaker : student.preferredVoice) ||
      cachedCustomConfig?.voiceSpeaker ||
      'mohamed';

    // 3c. Fetch recent isolated conversation history early so silence & greeting closure are context-aware
    // Fetch deeper history (20 turns) in structured bot-to-bot modes (romance / diin) so the dialogue stays 100% connected!
    const storedHistory = await this.memory.getConversationHistory(student.studentId, isStructuredBotChat ? 20 : 14);
    const lastBotMsgObj = [...storedHistory].reverse().find((m) => m.role === 'model');
    const lastBotMessage = lastBotMsgObj?.content;

    // 3d. Natural Human Silence Filter:
    // - Stickers -> NEVER reply with text
    // - Meaningless noise ("w", "w,", "w,w,ri", "ri", "...", "asdfgh") -> SILENT
    // - "I'm fine / Alx" with NO follow-up question -> SILENT (stops endless loops!)
    // - Pure acknowledgments/laughs/casual reaction emojis (unless answering an active substantive question) -> SILENT
    const silenceDecision = evaluateNaturalSilence({
      text: content,
      isSticker: Boolean(input.isSticker),
      hasMedia: Boolean(media && !input.isSticker),
      mediaMimeType: media?.mimeType,
      lastBotMessage,
      roleCategory: this.tenantCategory,
      isExplicitMention: Boolean(input.hasCardosoMention || input.isDirectGroupTag),
    });
    if (
      silenceDecision.silent &&
      !(isStructuredBotChat && (silenceDecision.reason === 'wellbeing_closure' || silenceDecision.reason === 'pure_acknowledgment'))
    ) {
      if (silenceDecision.reason === 'wellbeing_closure' || silenceDecision.reason === 'pure_acknowledgment') {
        await this.memory.saveMessage({
          studentId: student.studentId,
          chatId,
          role: 'user',
          content,
          languageDetected: lang,
          timestamp,
        });
      }
      return {
        replyText: '[SILENCE]',
        studentId: student.studentId,
        intent: 'general',
        language: lang,
        latencyMs: Date.now() - startTime,
      };
    }

    // 3e. Personal/Group Money-Request Guard:
    // Whenever someone asks for money, a loan, Zaad/eDahab/EVC, or airtime in Personal/Group chat,
    // immediately reply briefly ("Ma hayo sxb, hadda ma heli karo") without invoking AI.
    if (!media) {
      const moneyRefusal = detectMoneyRequestReply({
        text: content,
        userGender: knownGender,
        roleCategory: this.tenantCategory,
        isGroup,
      });
      if (moneyRefusal) {
        await this.memory.saveMessage({ studentId: student.studentId, chatId, role: 'user', content, languageDetected: lang, timestamp });
        await this.memory.saveMessage({ studentId: student.studentId, chatId, role: 'model', content: moneyRefusal, languageDetected: lang, timestamp: Date.now() });
        return {
          replyText: moneyRefusal,
          studentId: student.studentId,
          intent: 'general',
          language: lang,
          latencyMs: Date.now() - startTime,
        };
      }
    }

    // 1.5. Instant Islamic/Somali greeting shortcut — ultra-short natural WhatsApp replies (0 AI quota!)
    const instantReply = detectInstantGreetingReply(content, {
      userName: knownUserName,
      userGender: knownGender,
      roleCategory: this.tenantCategory,
      businessName: cachedCustomConfig?.businessName || this.ownerDisplayName,
      isReturning,
    });
    if (instantReply && !media && !input.botPeerGuidance?.isBotPeer) {
      // Still learn vocab & save message for context
      if (this.memory instanceof SQLiteStudentMemory) {
        this.memory.learnVocabFromText(content);
      }
      await this.memory.saveMessage({ studentId: student.studentId, chatId, role: 'user', content, languageDetected: lang, timestamp });
      await this.memory.saveMessage({ studentId: student.studentId, chatId, role: 'model', content: instantReply, languageDetected: lang, timestamp: Date.now() });
      return {
        replyText: instantReply,
        studentId: student.studentId,
        intent: 'greeting',
        language: lang,
        latencyMs: Date.now() - startTime,
      };
    }

    // 1.5. Handle Gibberish / Keyboard Smash Guard — Stay 100% SILENT like a real human (Zero AI Quota Burn)
    if (intentResult.intent === 'gibberish' && !media) {
      return {
        replyText: '[SILENCE]',
        studentId: student.studentId,
        intent: 'gibberish',
        language: lang,
        latencyMs: Date.now() - startTime,
      };
    }

    // 1.6. Learn Somali vocabulary from every incoming user message (background, non-blocking)
    if (this.memory instanceof SQLiteStudentMemory) {
      this.memory.learnVocabFromText(content);
    }

    // 3.5. Detect emotional tone — used to shape empathetic AI responses
    const emotionResult = EmotionDetector.detect(content);
    if (emotionResult.tone !== 'neutral') {
      console.log(`💚 [Emotion] Detected: ${emotionResult.tone} (${emotionResult.intensity}) — keywords: [${emotionResult.keywords.join(', ')}]`);
    }

    // 4. Handle Privacy / Right-to-be-Forgotten command
    if (intentResult.intent === 'privacy_forget') {
      await this.memory.deleteStudentHistory(student.studentId);
      const reply = lang === 'en'
        ? '🗑️ *[Privacy Confirmation]*: All your conversation history has been permanently deleted from CARDOSO AI memory.'
        : '🗑️ *[Xaqiijinta Xog-tirtiridda]*: Dhammaan taariikhdii wada-hadalkaaga waxaa si rasmi ah looga tirtiray kaydka CARDOSO AI.';

      return {
        replyText: reply,
        studentId: student.studentId,
        intent: 'privacy_forget',
        language: lang,
        latencyMs: Date.now() - startTime,
      };
    }

    // 5. Handle Distress / Mental Health Safety Check
    if (MotivationCoach.hasDistressSignals(content)) {
      const crisisReply = MotivationCoach.getCrisisSupportMessage(lang);
      return {
        replyText: crisisReply,
        studentId: student.studentId,
        intent: 'motivation',
        language: lang,
        latencyMs: Date.now() - startTime,
      };
    }

    // 5.5. Handle Reminder request
    if (ReminderService.isReminderRequest(content)) {
      const parsed = ReminderService.parseReminderTime(content);
      if (parsed) {
        const minutesFromNow = Math.max(1, Math.round((parsed.fireAtMs - Date.now()) / 60000));
        this.reminders.addReminder(student.studentId, chatId, parsed.reminderText, parsed.fireAtMs);

        let timeStr = `${minutesFromNow} daqiiqo`;
        if (minutesFromNow >= 60) {
          const hrs = Math.floor(minutesFromNow / 60);
          const remMins = minutesFromNow % 60;
          timeStr = remMins > 0 ? `${hrs} saacadood iyo ${remMins} daqiiqo` : `${hrs} saacadood`;
        }

        const confirmText = lang === 'en'
          ? `⏰ *Reminder Confirmed!*\nI will remind you about:\n👉 *${parsed.reminderText}*\nIn approximately *${timeStr}*. ✅`
          : `⏰ *Xasuusiyaha Waa La Dejiyay!*\nWaxaan kugu xasuusin doonaa:\n👉 *${parsed.reminderText}*\nMuddo qiyaastii *${timeStr}* kadib. Waan kuu soo diri doonaa fariinta xilligaas saxda ah! ✅`;

        return {
          replyText: confirmText,
          studentId: student.studentId,
          intent: 'reminder',
          language: lang,
          latencyMs: Date.now() - startTime,
        };
      } else {
        // User asked for a reminder but didn't specify time
        const askTimeText = lang === 'en'
          ? `⏰ *When would you like me to remind you?*\nPlease specify a time, for example:\n• "Remind me in 15 minutes to call mom"\n• "Remind me at 8:00 PM to study"`
          : `⏰ *Goormaad jeceshahay inaan ku xasuusiyo walaal?*\nFadlan waqtiga ii sheeg, tusaale ahaan:\n• *"15 daqiiqo kadib igu xasuusi inaan wax akhriyo"*\n• *"8:00 fiidnimo igu xasuusi shaqada"*\n• *"1 saacad kadib igu xasuusi"*`;

        return {
          replyText: askTimeText,
          studentId: student.studentId,
          intent: 'reminder',
          language: lang,
          latencyMs: Date.now() - startTime,
        };
      }
    }

    // 5.54. Natural Somali/English Voice Speaker Switcher (Safa 👩 <-> Maxamed 👨)
    // Allows ANY user to switch between Safa (so-SO-UbaxNeural) and Maxamed (so-SO-MuuseNeural) naturally!
    if (!media) {
      const switchClean = content.trim();
      const wantsSwitchToSafa =
        /\b(?:(?:codka|cod|voice|botka|kaaliyaha)?\s*(?:safa|ubax|gabadh(?:a)?)\s+(?:ka\s+dhig|ku\s+badal|ku\s+beddel|dooro|iigu\s+hadal|ii\s+daar|iigu\s+jawaab)|(?:waxaan\s+rabaa|iigu\s+badal|iigu\s+beddel|ku\s+badal|ku\s+beddel|ka\s+dhig|dooro|switch\s+to|change\s+(?:voice\s+)?to|use)\s+(?:codka\s+)?(?:safa|ubax|gabadh(?:a)?|female\s+voice))\b/i.test(
          switchClean
        );
      const wantsSwitchToMohamed =
        !wantsSwitchToSafa &&
        /\b(?:(?:codka|cod|voice|botka|kaaliyaha)?\s*(?:maxamed|mohamed|muuse|wiil(?:ka)?)\s+(?:ka\s+dhig|ku\s+badal|ku\s+beddel|dooro|iigu\s+hadal|ii\s+daar|iigu\s+jawaab)|(?:waxaan\s+rabaa|iigu\s+badal|iigu\s+beddel|ku\s+badal|ku\s+beddel|ka\s+dhig|dooro|switch\s+to|change\s+(?:voice\s+)?to|use)\s+(?:codka\s+)?(?:maxamed|mohamed|muuse|wiil(?:ka)?|male\s+voice))\b/i.test(
          switchClean
        );

      if (wantsSwitchToSafa || wantsSwitchToMohamed) {
        const chosenSpeaker: 'mohamed' | 'safa' = wantsSwitchToSafa ? 'safa' : 'mohamed';
        activeVoiceSpeaker = chosenSpeaker;
        await this.memory.updateUserProfile(student.studentId, { preferredVoice: chosenSpeaker });

        const confirmText =
          chosenSpeaker === 'safa'
            ? (lang === 'en'
                ? 'Done! I switched your voice to Safa. From now on, whenever I send you a voice note, you will hear Safa speaking. You can switch back to Maxamed anytime by typing !maxamed.'
                : 'Haye walaal! Hadda waxaan kuu beddelay codka Safa. Wixii hadda ka dambeeya marka aad cod i waydiiso ama voice note ii soo dirto, codka Safa ayaad maqlaysaa! Haddii aad mar kale rabto Maxamed, qor !maxamed.')
            : (lang === 'en'
                ? 'Done! I switched your voice to Maxamed. From now on, whenever I send you a voice note, you will hear Maxamed speaking. You can switch to Safa anytime by typing !safa.'
                : 'Haye walaal! Hadda waxaan kuu beddelay codka Maxamed. Wixii hadda ka dambeeya marka aad cod i waydiiso ama voice note ii soo dirto, codka Maxamed ayaad maqlaysaa! Haddii aad mar kale rabto Safa, qor !safa.');

        const voiceConfirm = !input.forbidVoiceReply
          ? await VoiceReplyService.synthesizeVoice(confirmText, lang, { speaker: chosenSpeaker, humanMaster: true })
          : null;

        return {
          replyText: confirmText,
          studentId: student.studentId,
          intent: 'general',
          language: lang,
          voiceSpeaker: chosenSpeaker,
          latencyMs: Date.now() - startTime,
          replyMedia: voiceConfirm
            ? {
                type: 'audio',
                dataBuffer: voiceConfirm.buffer,
                mimeType: voiceConfirm.mimeType || 'audio/ogg; codecs=opus',
                ptt: true,
                seconds: voiceConfirm.seconds,
                waveform: voiceConfirm.waveform,
              }
            : undefined,
        };
      }
    }

    // 5.55. Handle pure Voice-Note request (e.g. "@cod", "!cod", "@cardoso cod isoo duub")
    // If user asked a specific question with @cod (e.g. "@cod sidee wax loo bartaa?"),
    // we want Gemini to answer the actual question, then synthesize voice at step 11.5!
    // We only trigger this pure greeting reply if there is NO specific question attached.
    const cleanNoCod = content.replace(/@?cod\b/gi, '').replace(/[!.,?،\s]/g, '').trim();
    const isPureVoiceRequest =
      !media &&
      (!cleanNoCod ||
       /^(?:@?cod|!cod|cod\s+i[si]oo?\s+duub|cod\s+ii?\s+duub|cod\s+ahaan\s*(?:ku\s+jawaab)?|cod\s+iigu\s+(?:soo\s+)?jawaab|codka?\s*(?:ah\s+ku\s+jawaab)?|voice\s+note|send\s+(?:a\s+)?voice(?:\s+note)?)[.!،\s]*$/i.test(content.trim()));
    if (isPureVoiceRequest) {
      const speakerDisplay = activeVoiceSpeaker === 'safa' ? 'Safa' : 'Maxamed';
      const voicePrompt = lang === 'en'
        ? `You are recording a rich, warm, engaging spoken WhatsApp voice note welcoming the user (duration around 45 to 60 seconds) as ${speakerDisplay} on CARDOSO AI. Greet them with great warmth and respect, describe the wide range of questions and topics you can help with, ask how their day is going, and invite them to speak or ask about anything on their mind.`
        : `Waxaad duubaysaa cod WhatsApp ah oo diirran, qoto dheer oo soconaya muddo fiican adigoo ku hadlaya codka ${speakerDisplay} ee CARDOSO AI. Qofka si heer sare ah oo saaxiibtinimo leh u soo dhawee, u sharax waxyaabaha ballaadhan ee aad qaban karto (su'aalo kasta, cilmiga, waxbarashada, talooyinka, sawirrada), weydii sida uu maanta yahay, kuna dhiirrigeli inuu su'aal kasta cod ama qoraal kuula wadaago.`;
      const sysInstruction = PromptBuilder.buildSystemInstruction({
        detectedLanguage: lang,
        isGroupChat: isGroup,
        isVoiceReply: true,
        voiceSpeaker: activeVoiceSpeaker,
        emotionResult,
      });
      const aiVoiceResult = await this.ai.generateResponse(voicePrompt, [], { systemInstruction: sysInstruction, studentId: student.studentId });
      const voiceReply = await VoiceReplyService.synthesizeVoice(aiVoiceResult.text, lang, {
        speaker: activeVoiceSpeaker,
        humanMaster: true,
      });
      return {
        replyText: aiVoiceResult.text,
        studentId: student.studentId,
        intent: 'general',
        language: lang,
        voiceSpeaker: activeVoiceSpeaker,
        latencyMs: Date.now() - startTime,
        replyMedia: voiceReply
          ? {
              type: 'audio',
              dataBuffer: voiceReply.buffer,
              mimeType: voiceReply.mimeType || 'audio/ogg; codecs=opus',
              ptt: true,
              seconds: voiceReply.seconds,
              waveform: voiceReply.waveform,
            }
          : undefined,
      };
    }

    // 5.56. Handle Voice Capability Question (e.g. "cod ma ku hadli kartaa?", "ma ila hadli kartaa?", "can you speak?")
    // NEVER say "I cannot speak" — explain how to use @cod or voice notes, AND respond with a voice note demonstration!
    const isVoiceCapabilityQuery =
      /(?:cod\s+ma\s+(?:ku\s+)?(?:hadli\s+kartaa|heli\s+karaa|diri\s+kartaa|yeelan\s+kartaa)|ma\s+ila\s+hadli\s+kartaa(?:\s+cod)?|can\s+you\s+(?:speak|talk|send\s+voice)|halagu\s+hadlo|cod\s+ma\s+leedahay|sida\s+cod\s+loogu\s+hadlo|sidee\s+cod\s+(?:kuugu\s+duubaa|kuula\s+hadlaa)|waxaan\s+rabaa\s+inaad\s+cod\s+iigu\s+jawaabto)/i.test(content);

    if (isVoiceCapabilityQuery) {
      const guidanceText = lang === 'en'
        ? `🎙️ *Yes, absolutely! I can speak with voice!* ✨\n\nTo talk with me using voice:\n1. *Use \`@cod\`*: Type \`@cod\` followed by your question.\n2. *Send a Voice Note*: Record a WhatsApp voice note directly, and I will reply in voice!\n3. *Choose Safa or Maxamed*: Type \`!safa\` for Safa 👩 or \`!maxamed\` for Maxamed 👨 anytime! 🔊✅`
        : `🎙️ *Dabcan, waan kula hadli karaa cod ahaan!* ✨\n\nSi aan cod kuugu soo duubo:\n1. *Isticmaal *@cod*:* Qor *@cod* iyo wixii aad doonayso (tusaale: *@cod ii sharax mawduucan*).\n2. *Toos Cod Ii Soo Duub:* WhatsApp-ka cod iigu soo dir, aniguna markiiba cod baan kuugu soo jawaabayaa!\n3. *Dooro Safa ama Maxamed:* Qor \`!safa\` (codka Safa 👩) ama \`!maxamed\` (codka Maxamed 👨) mar kasta! 🔊✅`;

      // Demonstrate voice capability by synthesizing this response in the active chosen voice!
      const demoVoice = await VoiceReplyService.synthesizeVoice(guidanceText, lang, {
        speaker: activeVoiceSpeaker,
        humanMaster: true,
      });
      return {
        replyText: guidanceText,
        studentId: student.studentId,
        intent: 'general',
        language: lang,
        voiceSpeaker: activeVoiceSpeaker,
        latencyMs: Date.now() - startTime,
        replyMedia: demoVoice
          ? {
              type: 'audio',
              dataBuffer: demoVoice.buffer,
              mimeType: demoVoice.mimeType || 'audio/ogg; codecs=opus',
              ptt: true,
              seconds: demoVoice.seconds,
              waveform: demoVoice.waveform,
            }
          : undefined,
      };
    }

    // 5.55. Remember any incoming photo in short-lived per-chat cache & handle Photo Editing / Beautification!
    //       Supports: (a) photo + caption ("sawir i quruxi", "background-ka xeeb ka dhig"),
    //       (b) reply/quote to an existing photo in DM or Group (when @tagged or @cardoso),
    //       (c) follow-up edit ("sawirkan ii quruxi" right after sending a photo, or iterative tweaks!).
    const isDirectImageMedia = Boolean(
      media?.dataBase64 &&
        (media.type === 'image' ||
          (media.type === 'document' &&
            (/^image\/(jpeg|jpg|png|webp)/i.test(media.mimeType || '') ||
              /\.(?:jpe?g|png|webp)$/i.test(media.fileName || ''))))
    );
    const directImage = isDirectImageMedia && media?.dataBase64
      ? {
          dataBase64: media.dataBase64,
          mimeType:
            media.mimeType && media.mimeType.startsWith('image/')
              ? media.mimeType
              : /\.png$/i.test(media.fileName || '')
                ? 'image/png'
                : /\.webp$/i.test(media.fileName || '')
                  ? 'image/webp'
                  : 'image/jpeg',
        }
      : undefined;
    if (directImage) {
      this.rememberChatImage(chatId, directImage.dataBase64, directImage.mimeType);
    }
    const recentImage = !directImage ? this.getRecentChatImage(chatId) : undefined;
    const isStealthGroup = Boolean(isGroup && input.isDirectGroupTag);
    const isReplyingToEditedPhoto = Boolean(
      input.isReplyingToEditedPhoto || PhotoEditorService.isEditedPhotoCaption(input.quotedText)
    );

    if (
      PhotoEditorService.isPhotoEditRequest(content, {
        hasDirectImage: Boolean(directImage),
        hasRecentImage: Boolean(recentImage),
        isReplyingToEditedPhoto,
        quotedText: input.quotedText,
      })
    ) {
      const sourceImage = directImage || recentImage;
      if (!sourceImage) {
        const askPhotoReply = PhotoEditorService.buildMissingPhotoPrompt(lang, isStealthGroup);
        await this.memory.saveMessage({ studentId: student.studentId, chatId, role: 'user', content, languageDetected: lang, timestamp });
        await this.memory.saveMessage({ studentId: student.studentId, chatId, role: 'model', content: askPhotoReply, languageDetected: lang, timestamp: Date.now() });
        return {
          replyText: askPhotoReply,
          studentId: student.studentId,
          intent: 'image_edit',
          language: lang,
          latencyMs: Date.now() - startTime,
        };
      }

      if (this.planGuard) {
        const imgCheck = this.planGuard.checkFeature('image');
        if (!imgCheck.allowed) {
          return {
            replyText: `⏳ ${imgCheck.reason}`,
            studentId: student.studentId,
            intent: 'image_edit',
            language: lang,
            latencyMs: Date.now() - startTime,
          };
        }
      }

      const geminiKeys =
        typeof (this.ai as any).getGeminiApiKeys === 'function'
          ? (this.ai as any).getGeminiApiKeys()
          : [];

      const edited = await PhotoEditorService.editPhoto({
        imageBase64: sourceImage.dataBase64,
        mimeType: sourceImage.mimeType,
        instruction: content,
        language: lang,
        apiKeys: geminiKeys,
        isStealthGroup,
      });

      if (edited) {
        this.planGuard?.recordUsage('image');
        // Cache the compact high-res edited image so iterative follow-up edits ("hadda iftiin yar ku dar") stay fast!
        const cacheBuf = edited.cacheBuffer || edited.buffer;
        this.rememberChatImage(chatId, cacheBuf.toString('base64'), edited.mimeType);
        await this.memory.saveMessage({ studentId: student.studentId, chatId, role: 'user', content, languageDetected: lang, timestamp });
        await this.memory.saveMessage({ studentId: student.studentId, chatId, role: 'model', content: edited.caption, languageDetected: lang, timestamp: Date.now() });

        const extraReplyMedia: OutgoingMedia[] = [];
        if (edited.deliverAs4kDocument && edited.master4kBuffer && edited.master4kBuffer.length > 0) {
          extraReplyMedia.push({
            type: 'document',
            dataBuffer: edited.master4kBuffer,
            mimeType: 'image/jpeg',
            fileName: edited.master4kFileName || 'CARDOSO_4K_Photoshop.jpg',
            caption: edited.master4kCaption,
          });
        }

        return {
          replyText: edited.caption,
          studentId: student.studentId,
          intent: 'image_edit',
          language: lang,
          latencyMs: Date.now() - startTime,
          replyMedia: {
            type: 'image',
            dataBuffer: edited.buffer,
            mimeType: edited.mimeType,
            caption: edited.caption,
          },
          ...(extraReplyMedia.length > 0 ? { extraReplyMedia } : {}),
        };
      }

      const failReply =
        lang === 'en'
          ? 'Could not process that photo right now — please resend the photo clearly and try again.'
          : lang === 'ar'
            ? 'تعذرت معالجة هذه الصورة الآن — أرسلها مرة أخرى من فضلك وحاول مجدداً.'
            : 'Sawirkaas lama furi karin hadda walaal — fadlan sawirka mar kale ii soo dir si aan kuugu qurxiyo.';

      return {
        replyText: failReply,
        studentId: student.studentId,
        intent: 'image_edit',
        language: lang,
        latencyMs: Date.now() - startTime,
      };
    }

    // 5.6. Handle Image Generation request ("@sawir...", "!sawir...", "ii samee sawir...")
    //      Do NOT hijack a message that directly attaches a photo (e.g. "sawirkan maxaa ku jira?")
    //      unless the user explicitly triggered text-to-image with @sawir / !sawir / @image / !image.
    const explicitTextToImageTrigger = /^(?:@?sawir|!sawir|@?image|!image)\b/i.test(content.trim());
    if ((!directImage || explicitTextToImageTrigger) && ImageGeneratorService.isImageRequest(content)) {
      const prompt = ImageGeneratorService.extractPrompt(content);

      // If user typed only "@sawir" without a description, guide them warmly with examples
      if (!prompt || prompt.length < 2) {
        const guideText = lang === 'en'
          ? `🎨 *How to create AI Images with CARDOSO AI:*\nType *@sawir* followed by what you want to see!\n\n*Examples:*\n• *@sawir a majestic lion in the savanna*\n• *@sawir a futuristic red sports car*\n• *@sawir Berbera coastal city sunset*\n• *@sawir cute kitten playing*\n\nTry it right now! ✨`
          : `🎨 *Sida Sawir Loogu Sameeyo CARDOSO AI:*\nQor *@sawir* iyo waxa aad rabto in laguu sawiro!\n\n*Tusaalayaal:*\n• *@sawir libaax weyn oo duurka jooga*\n• *@sawir baabuur cas oo xawaare ku socda*\n• *@sawir xeebta Berbera xilliga qorrax-u-dhaca*\n• *@sawir arday buug akhrinaya*\n\nToos hadda u tijaabi! ✨`;

        return {
          replyText: guideText,
          studentId: student.studentId,
          intent: 'image_generation',
          language: lang,
          latencyMs: Date.now() - startTime,
        };
      }

      if (this.planGuard) {
        const imgCheck = this.planGuard.checkFeature('image');
        if (!imgCheck.allowed) {
          return {
            replyText: `⏳ ${imgCheck.reason}`,
            studentId: student.studentId,
            intent: 'image_generation',
            language: lang,
            latencyMs: Date.now() - startTime,
          };
        }
      }
      // Send prompt directly to Pollinations — Somali/Arabic text works without translation.
      // Translation step removed: saves 2-4s latency and Pollinations handles non-English well.
      const generated = await ImageGeneratorService.generateImage(prompt);
      if (generated) {
        this.planGuard?.recordUsage('image');
        const caption = lang === 'en'
          ? `🎨 *Generated Image:* "${prompt}"\nCreated by CARDOSO AI ✨`
          : `🎨 *Sawirka aad codsatay:* "${prompt}"\nWaxa soo saaray CARDOSO AI ✨`;

        return {
          replyText: caption,
          studentId: student.studentId,
          intent: 'image_generation',
          language: lang,
          latencyMs: Date.now() - startTime,
          replyMedia: {
            type: 'image',
            dataBuffer: generated.buffer,
            mimeType: generated.mimeType,
            caption,
          },
        };
      } else {
        // All 4 attempts failed — show a friendly soft message, NO scary error text.
        const softRetry = lang === 'en'
          ? `🎨 *CARDOSO AI*: Your image is on its way! The artist is still painting... 🖨️ Please send your request again in a moment and it will appear! ✨`
          : `🎨 *CARDOSO AI*: Sawirkaagu wuu socday! Ressaamaha weli wuu rinjiyeynayaa... 🖨️ Daqiiqad yar kadib mar kale iiga dir codsigaaga, si degdeg ah ayuu kuu soo muuqan doonaa! ✨`;

        return {
          replyText: softRetry,
          studentId: student.studentId,
          intent: 'image_generation',
          language: lang,
          latencyMs: Date.now() - startTime,
        };
      }
    }

    // 6. Map isolated conversation history fetched above (strip error banners & raw placeholder voice stubs in romance mode)
    const aiHistory: ConversationMessage[] = storedHistory
      .filter((m) => {
        if (!m.content || !m.content.trim()) return false;
        if (isStructuredBotChat && /^🎙️?\s*\[(?:View Once )?Voice Note\]$/i.test(m.content.trim())) return false;
        if (isStructuredBotChat && /(?:CARDOSO AI Error|Zero-Cost Safeguard|API key is missing)/i.test(m.content)) return false;
        return true;
      })
      .map(m => ({
        role: m.role,
        content: m.content,
      }));

    // 7. Handle pure greeting intent — ultra-short natural everyday WhatsApp replies
    // Skip canned robotic greeting replies during bot-to-bot chats so Safa & Mohamed stay 100% in character & connected!
    if (intentResult.intent === 'greeting' && !input.botPeerGuidance?.isBotPeer) {
      const clean = content.toLowerCase().trim();
      const pick = (arr: string[]) => arr[Math.floor(Math.random() * arr.length)];
      let greetingReply: string;

      if (/^(s[\s.]*c[\s.]*w|scw|sallallahu\s*calayhi\s*wasallam|calayhi\s*salaatu\s*wasalaam|nnkh)/i.test(clean)) {
        greetingReply = 'Sallallaahu Calayhi Wasallam ﷺ';
      } else if (/^(hello|hi|hey|how\s+are\s+you|good\s+(morning|afternoon|evening)|wassup|whats\s*up|howdy)/i.test(clean)) {
        greetingReply = pick(['Hey', 'Hi', "Yo, what's up?"]);
      } else if (/^(asc|assalamu|assalaamu|salaam|salaan)/i.test(clean)) {
        greetingReply = 'Wcs';
      } else if (/^(iska\s*warr?an|iskawarr?an|ii?\s*warr?an|iwaran|sidee?d?\s*tahay|see\s*tahay)/i.test(clean)) {
        greetingReply = pick(['Alx adna?', 'Alx, adna?', 'Nabad, adna?']);
      } else {
        greetingReply = pick(['Alx adna?', 'Nabad wll']);
      }

      await this.memory.saveMessage({ studentId: student.studentId, chatId, role: 'user', content, languageDetected: lang, timestamp });
      await this.memory.saveMessage({ studentId: student.studentId, chatId, role: 'model', content: greetingReply, languageDetected: lang, timestamp: Date.now() });

      return {
        replyText: greetingReply,
        studentId: student.studentId,
        intent: 'greeting',
        language: lang,
        latencyMs: Date.now() - startTime,
      };
    }

    // 7.5. Handle Creator / Author inquiry — natural & concise WhatsApp reply in user's language
    // In stealth human group tag mode (no @cardoso), never break character with a bot creator bio!
    if (intentResult.intent === 'creator' && !(isGroup && input.isDirectGroupTag) && !input.botPeerGuidance?.isBotPeer) {
      if (lang === 'so') {
        const isLocationQuery = /(halkee|meelkee|halkuu|xaggee|xagguu)/i.test(content);
        const creatorReply = isLocationQuery
          ? `Maxamed Daahir wuxuu joogaa Berbera, gaar ahaan Xaafadda Jamalaaye wll.`
          : `Waxaa i sameeyay Maxamed Daahir wll — waa Software Engineer ka qalin-jabiyay Abaarso Tech University (Honors, Computer Science), wuxuuna deggan yahay Berbera (Xaafadda Jamalaaye).`;
        return { replyText: creatorReply, studentId: student.studentId, intent: 'creator', language: 'so', latencyMs: Date.now() - startTime };
      }
      if (lang === 'en') {
        const isLocationQuery = /(where\s+(does|is)|located|live)/i.test(content);
        const creatorReply = isLocationQuery
          ? `Mohamed Dahir lives in Berbera, in the Jamalaaye neighborhood.`
          : `I was built by Mohamed Dahir — a Software Engineer who graduated with Honors in Computer Science from Abaarso Tech University, based in Berbera (Jamalaaye).`;
        return { replyText: creatorReply, studentId: student.studentId, intent: 'creator', language: 'en', latencyMs: Date.now() - startTime };
      }
      if (lang === 'ar') {
        const isLocationQuery = /(أين|فين|مكان|يسكن|يقيم|يعيش)/i.test(content);
        const creatorReply = isLocationQuery
          ? `محمد داهر يعيش في مدينة بربرة، في حي جمالية.`
          : `صمّمني محمد داهر، مهندس برمجيات تخرّج بمرتبة الشرف في علوم الحاسوب من جامعة Abaarso Tech University، ويعيش في بربرة (حي جمالية).`;
        return { replyText: creatorReply, studentId: student.studentId, intent: 'creator', language: 'ar', latencyMs: Date.now() - startTime };
      }
      const creatorSys = PromptBuilder.buildSystemInstruction({ detectedLanguage: lang, isGroupChat: isGroup, emotionResult });
      const creatorPrompt = `The user asked who created you. Reply casually and concisely (1-2 natural WhatsApp sentences, no headings) in the user's language (${lang}): Mohamed Dahir, Software Engineer, Computer Science Honors graduate from Abaarso Tech University, lives in Berbera (Jamalaaye).`;
      const aiCreator = await this.ai.generateResponse(creatorPrompt, [], { systemInstruction: creatorSys, studentId: student.studentId });
      return { replyText: aiCreator.text, studentId: student.studentId, intent: 'creator', language: lang, latencyMs: Date.now() - startTime };
    }

    // 7.6. Handle WhatsApp Owner inquiry — 100% phone owner identity (only mention away when awayMode is explicitly ON)
    if (intentResult.intent === 'owner_inquiry') {
      const ownerLabel = this.ownerDisplayName?.trim() || cachedCustomConfig?.businessName?.trim() || 'Mohamed Dahir';
      const isAway = Boolean(this.isAwayMode?.());
      let ownerReply: string;
      if (isAway) {
        ownerReply =
          lang === 'en'
            ? `Hey, ${ownerLabel} is a bit busy right now — leave a note and they'll get back to you.`
            : lang === 'ar'
              ? `أهلاً، ${ownerLabel} مشغول حالياً — اترك رسالتك هنا وسيرد عليك.`
              : `Wll ${ownerLabel} hadda wuu mashquulsan yahay, fariinta ii reeb.`;
      } else {
        ownerReply =
          lang === 'en'
            ? `It's ${ownerLabel}, what's up?`
            : lang === 'ar'
              ? `أنا ${ownerLabel}، تفضل؟`
              : `Waa aniga ${ownerLabel} wll, maxaa dhacay?`;
      }
      if (isAway && this.memory.recordLead && (!this.planGuard || this.planGuard.checkFeature('leads').allowed)) {
        await this.memory.recordLead({
          chatId,
          senderName: knownUserName || '',
          senderPhone: chatId.split('@')[0].split(':')[0],
          category: 'owner_inquiry',
          summary: `${knownUserName || rawSenderId} asked for owner (${content.slice(0, 120)})`,
        });
      }
      await this.memory.saveMessage({ studentId: student.studentId, chatId, role: 'user', content, languageDetected: lang, timestamp });
      await this.memory.saveMessage({ studentId: student.studentId, chatId, role: 'model', content: ownerReply, languageDetected: lang, timestamp: Date.now() });
      return {
        replyText: ownerReply,
        studentId: student.studentId,
        intent: 'owner_inquiry',
        language: lang,
        latencyMs: Date.now() - startTime,
      };
    }

    // 8. Handle Help command — reply in user's language
    // In stealth human group tag mode (no @cardoso), never dump a bot command menu into a group!
    if (intentResult.intent === 'help' && !(isGroup && input.isDirectGroupTag) && !input.botPeerGuidance?.isBotPeer) {
      if (lang === 'so') {
        const helpText = `*🌟 CARDOSO AI — La-Taliyahaaga Caqliga*\nWaxaad i weydiin kartaa wax kasta — xoriyad buuxda!\n• Su'aalo, talo, sharaxaad mawduuc kasta ah.\n• Sayniska, xisaabta, taariikhda, diinta, teknoolajiyada, caafimaadka, xiriirka, iwm.\n• 🎙️ Codadka, 🖼️ Sawirrada (eegista & qurxinta/edit-ka sawirrada), iyo 📄 Dukumentiyada — waan akhriyaa oo waxaan kuu qurxiyaa sawirrada!\n• 🌐 Baadhi tooska ah wararka, cayaaraha, sarifka lacagta, iwm.\n• ⏰ Xasuusin-dejin (dheh "i xasuusi 30 daqiiqo gudahood").\n• Af-Soomaali, Ingiriis, Carabi — waxaan kuu qabsadaa.\n\n*Awaamiirta:*\n• \`!tirtir\` ama \`!clear\` — Si aad u tirtirto dhammaan xogtaada wada-hadalka.`;
        return { replyText: helpText, studentId: student.studentId, intent: 'help', language: lang, latencyMs: Date.now() - startTime };
      }
      if (lang === 'en') {
        const helpText = `*🌟 CARDOSO AI — Your Intelligent Assistant*\nI can help you with anything — ask me freely!\n• Questions, advice, explanations on any topic.\n• Science, math, history, religion, technology, health, relationships, and more.\n• 🎙️ Voice notes, 🖼️ images (viewing & photo editing/beautifying), and 📄 documents — I can read & edit them!\n• 🌐 Live web search for news, sports scores, exchange rates and more.\n• ⏰ Set reminders (say "remind me in 30 minutes to study").\n• Somali, English, Arabic, French — I adapt to you.\n\n*Commands:*\n• \`!tirtir\` or \`!clear\` — Delete your conversation history.`;
        return { replyText: helpText, studentId: student.studentId, intent: 'help', language: lang, latencyMs: Date.now() - startTime };
      }
      if (lang === 'ar') {
        const helpText = `*🌟 CARDOSO AI — مساعدك الذكي*\nيمكنك أن تسألني عن أي شيء — بحرية تامة!\n• أسئلة، نصائح، شرح لأي موضوع.\n• العلوم، الرياضيات، التاريخ، الدين، التقنية، الصحة، العلاقات، وأكثر.\n• 🎙️ الرسائل الصوتية، 🖼️ الصور، و📄 المستندات — أستطيع قراءتها!\n• 🌐 بحث مباشر عن الأخبار، المباريات، أسعار الصرف.\n• ⏰ تذكيرات — قل "ذكّرني بعد 30 دقيقة".\n• العربية، الصومالية، الإنجليزية — أتكيّف معك.\n\n*الأوامر:*\n• \`!tirtir\` أو \`!clear\` — لحذف سجل محادثتك.`;
        return { replyText: helpText, studentId: student.studentId, intent: 'help', language: lang, latencyMs: Date.now() - startTime };
      }
      // Other language — Gemini generates help in that language
      const helpSys = PromptBuilder.buildSystemInstruction({ detectedLanguage: lang, isGroupChat: isGroup, emotionResult });
      const helpPrompt = `Generate a WhatsApp-formatted help/feature list for CARDOSO AI in the user's language (detected: ${lang}). Include: answers any question, reads voice notes/images/documents, live web search, reminders, multi-language. Use bullet points and bold headers. Keep it clean and friendly.`;
      const aiHelp = await this.ai.generateResponse(helpPrompt, [], { systemInstruction: helpSys, studentId: student.studentId });
      return { replyText: aiHelp.text, studentId: student.studentId, intent: 'help', language: lang, latencyMs: Date.now() - startTime };
    }

    // 8.5. Detect and persist user profile data from this message
    const detectedName = UserProfiler.extractName(content);
    const detectedOccupation = UserProfiler.extractOccupation(content);
    const detectedTopics = UserProfiler.detectTopics(content);

    const profileUpdates: { firstName?: string; interests?: string; occupation?: string } = {};
    let currentStudent = student;

    if (detectedName && detectedName !== student.firstName && !isStructuredBotChat) {
      profileUpdates.firstName = detectedName;
      // Also update the user's real name in the broadcast contacts list
      if (!isGroup) {
        this.broadcast.recordContact(chatId, detectedName, false);
      }
    }
    if (detectedOccupation && detectedOccupation !== student.occupation) {
      profileUpdates.occupation = detectedOccupation;
    }
    if (detectedTopics.length > 0) {
      profileUpdates.interests = UserProfiler.mergeInterests(student.interests, detectedTopics);
    }

    if (Object.keys(profileUpdates).length > 0) {
      await this.memory.updateUserProfile(student.studentId, profileUpdates);
      // Merge updates into local copy for use in this response
      currentStudent = { ...student, ...profileUpdates };
    }

    // Determine effective user name & inferred gender (nin mise naag), checking profile, WhatsApp name,
    // saved contact name, current message, AND recent user turns in memory so we NEVER misgender a woman!
    const effectiveUserName = currentStudent.firstName || input.senderName || savedContactName;
    let detectedGender = UserProfiler.detectGender(effectiveUserName, content);
    if (detectedGender === 'unknown' && savedContactName && savedContactName !== effectiveUserName) {
      detectedGender = UserProfiler.detectGender(savedContactName);
    }
    if (detectedGender === 'unknown' && input.senderName && input.senderName !== effectiveUserName) {
      detectedGender = UserProfiler.detectGender(input.senderName);
    }
    if (detectedGender === 'unknown' && storedHistory.length > 0) {
      for (const h of [...storedHistory].reverse()) {
        if (h.role !== 'user' || !h.content) continue;
        const histGender = UserProfiler.detectGender(undefined, h.content);
        if (histGender !== 'unknown') {
          detectedGender = histGender;
          break;
        }
      }
    }

    // 8.9. Detect early whether this response will be delivered as an audio voice note
    // STRICT USER RULE: "@cardoso hadii qoro marnaba qof cod hagu jaawibin"
    // If the message contains "@cardoso", NEVER reply with a voice note! Always text!
    const isCardosoMentioned =
      Boolean(input.hasCardosoMention) ||
      Boolean(input.forbidVoiceReply) ||
      /@cardoso\b/i.test(content) ||
      /@cardoso\b/i.test(input.rawContent || '');

    // Ordinary conversations remain text-only unless explicitly requested with @cod, !cod, voice note, or forceVoiceReply
    const isExplicitVoiceCmd =
      Boolean(input.forceVoiceReply) ||
      /(?:@?cod\b|!cod\b|cod\s+i[si]oo?\s+duub|cod\s+ii?\s+duub|cod\s+ahaan|cod\s+ku\s+jawaab|cod\s+iigu\s+soo\s+jawaab|cod\s+iigu\s+jawaab)/i.test(content);

    const romanceSuggestedVoice = isStructuredBotChat ? input.botPeerGuidance?.suggestedVoiceMode : undefined;
    // In structured bot-to-bot modes (romance / diin), naturally mix crisp text & spontaneous voice notes
    // instead of getting locked into 100% voice forever once one voice note is sent!
    let wantsVoice = !isCardosoMentioned && (
      isStructuredBotChat
        ? Boolean(isExplicitVoiceCmd || romanceSuggestedVoice)
        : (isExplicitVoiceCmd || media?.type === 'audio')
    );

    // 9. Build system instruction (includes language directive + role behavior + people recognition + custom knowledge)
    let learnedVocab: Array<{ word: string; frequency: number }> | undefined;
    let vocabCount: number | undefined;
    let recentPhrases: string[] | undefined;
    const customConfig = cachedCustomConfig;
    if (this.memory instanceof SQLiteStudentMemory) {
      learnedVocab = this.memory.getTopVocab(60);
      vocabCount = this.memory.getVocabCount();
      recentPhrases = this.memory.getRecentPhrases(chatId, 12);
    }

    const effectivePromptUserName =
      isStructuredBotChat && input.botPeerGuidance?.peerPersona
        ? (input.botPeerGuidance.peerPersona === 'safa' ? 'Safa' : 'Mohamed')
        : effectiveUserName;
    const effectivePromptGender: 'male' | 'female' | 'unknown' =
      isStructuredBotChat && input.botPeerGuidance?.peerPersona
        ? (input.botPeerGuidance.peerPersona === 'safa' ? 'female' : 'male')
        : isDiinBotChat
          ? 'unknown'
          : detectedGender;

    const systemInstruction = PromptBuilder.buildSystemInstruction({
      detectedLanguage: isStructuredBotChat ? 'so' : lang,
      isGroupChat: isGroup,
      isDirectGroupTag: Boolean(input.isDirectGroupTag),
      userName: effectivePromptUserName,
      savedContactName: isStructuredBotChat ? undefined : savedContactName,
      userGender: effectivePromptGender,
      userInterests: currentStudent.interests,
      userOccupation: currentStudent.occupation,
      isReturningUser: isReturning || storedHistory.length > 0,
      totalMessagesCount: currentStudent.totalMessagesCount,
      roleCategory: this.tenantCategory,
      ownerDisplayName: this.ownerDisplayName,
      awayMode: this.isAwayMode?.(),
      emotionResult,
      isVoiceReply: wantsVoice,
      voiceSpeaker: activeVoiceSpeaker,
      botPeerGuidance: input.botPeerGuidance,
      learnedVocab,
      vocabCount,
      recentPhrases,
      chatId,
      whatsappContext: input.whatsappContext,
      customConfig,
    });

    // 10. Preserve user's raw everyday texting vibe (slang, typos, multi-line bursts) so AI matches their energy naturally!
    let enrichedPrompt = PromptBuilder.enrichUserPrompt(
      content,
      isStructuredBotChat ? 'so' : lang,
      isStructuredBotChat ? '' : (customConfig?.knowledgeBase || '')
    );
    if (isGroup && input.quotedText && input.quotedText.trim()) {
      enrichedPrompt = `[Group context — message being replied to: "${input.quotedText.trim().slice(0, 220)}"]\n${enrichedPrompt}`;
    }
    if (content.includes('\n') && content.split('\n').filter((l) => l.trim().length > 0).length >= 2) {
      enrichedPrompt = `[Note: The user sent these lines together in one quick burst — reply naturally once to the whole thought.]\n${enrichedPrompt}`;
    }

    const romanceMyName = input.botPeerGuidance?.myPersona === 'safa' ? 'Safa' : 'Mohamed';
    const romancePeerName = input.botPeerGuidance?.peerPersona === 'safa' ? 'Safa' : 'Mohamed';
    const romanceGenderCue =
      input.botPeerGuidance?.myPersona === 'mohamed'
        ? 'You are Mohamed (MAN) replying to Safa (WOMAN) — use feminine words (macaanto/quruxlay/doqonyahay/beenlay), NEVER doqonoow/doqonyahow/beenlow/mcn!'
        : 'You are Safa (WOMAN) replying to Mohamed (MAN) — use masculine words (macaanow/quruxlow/doqonyahow/beenlow), NEVER doqonyahay/macaanto/beenlay/mcn!';
    const isRawAudioPlaceholder = Boolean(media?.type === 'audio' && /^🎙️?\s*\[(?:View Once )?Voice Note\]$/i.test(content.trim()));

    const isDiinTeacher = isDiinBotChat && input.botPeerGuidance?.diinRole === 'macallin';
    const diinMyLabel = isDiinTeacher ? 'Macallin' : 'Arday';
    const diinPeerLabel = isDiinTeacher ? 'Arday' : 'Macallin';

    // Spoken Voice Note Natural & Proportional Guidance:
    if (wantsVoice) {
      if (isDiinBotChat) {
        const lenHint = isDiinTeacher ? '1-2 calm, clear spoken Somali sentences (14-36 words)' : '1 short, clear spoken Somali question (7-18 words)';
        enrichedPrompt = `[${diinMyLabel} -> ${diinPeerLabel} | CALM VOICE REPLY]: Start with [VOICE] then answer ${diinPeerLabel}'s exact message below in ${lenHint} (NO emojis, NO markdown, NO robotic praise, full spoken words, NEVER [SING]).\n${diinPeerLabel}: ${enrichedPrompt}`;
      } else if (isRomanceBotChat && romanceSuggestedVoice === 'sing') {
        enrichedPrompt = `[${romanceMyName} -> ${romancePeerName} | SINGING VOICE NOTE]: First react directly in 2-4 words to what ${romancePeerName} JUST said, then write [SING] + an original, sweet, rhythmic 2-line Somali love lyric (14-26 words, NO emojis, NO markdown, NO "mcn"). Start your ENTIRE reply with [SING]. ${romanceGenderCue}\n${romancePeerName}: ${enrichedPrompt}`;
      } else if (isRomanceBotChat && romanceSuggestedVoice === 'compliment') {
        enrichedPrompt = `[${romanceMyName} -> ${romancePeerName} | COMPLIMENT VOICE NOTE]: Start with [VOICE] then answer ${romancePeerName}'s EXACT message below with ONE warm, heartfelt spoken Somali compliment (7-16 words, NO emojis, NO markdown, full words — never "mcn"). ${romanceGenderCue}\n${romancePeerName}: ${enrichedPrompt}`;
      } else if (isRomanceBotChat) {
        enrichedPrompt = `[${romanceMyName} -> ${romancePeerName} | QUICK VOICE REPLY]: Start with [VOICE] then directly answer ${romancePeerName}'s EXACT message below in ONE lively, teasing spoken Somali sentence (6-14 words, NO emojis, NO markdown, never "mcn"). ${romanceGenderCue}\n${romancePeerName}: ${enrichedPrompt}`;
      } else if (input.botPeerGuidance?.isBotPeer) {
        enrichedPrompt = `[🎙️ QUICK VOICE REPLY]: Reply directly to what they just said in ONE ultra-short, natural spoken Somali sentence (5-13 words max, 3-6 seconds, no emojis/markdown).\n\n${enrichedPrompt}`;
      } else {
        enrichedPrompt = `[🎙️ SPOKEN VOICE NOTE MODE — NATURAL & PROPORTIONAL DIRECTIVE]:
The user is listening to your answer as a SPOKEN AUDIO VOICE NOTE on WhatsApp.
1. Answer ONLY what the user asked — do NOT bring in other topics or unasked background ("wixii la waydiiya kaliya ka jawaaba oo aan mowduuc kale dhex galin").
2. Match your spoken answer length to the length/scope of their question ("hadalka aad ugu jawaabayso wuxuu ku waydiiyey intuu leeg yahay ugu jawaab"):
   - If they gave a simple question or greeting, give a short, warm spoken reply (1-2 sentences).
   - If they asked a moderate question, give a clear, direct spoken answer (approx. 20-45 seconds of speech).
   - If they asked an in-depth question or asked for detail, give a well-structured spoken answer.
   - Do NOT artificially inflate, repeat, or pad your answer.
3. Speak naturally like a real human caring friend on WhatsApp (no emojis, no markdown asterisks or bullet points, smooth spoken sentences).

${enrichedPrompt}`;
      }
    } else if (isDiinBotChat) {
      const lenHint = isDiinTeacher ? '1-2 clear, warm Somali sentences (12-34 words, NO markdown, NO bullets, NO numbered lists, NO "su\'aal aad u wanaagsan")' : '1 short, natural, curious Somali sentence (6-18 words, NO markdown, NO bullets)';
      const pivotTag = input.botPeerGuidance?.storySpark ? ' Briefly wrap up/answer first, then transition smoothly to the next lesson in your system instruction.' : ' STAY INSIDE THIS EXACT LESSON — do NOT jump to a different topic!';
      enrichedPrompt = `[${diinMyLabel} -> ${diinPeerLabel} | ANSWER DIRECTLY]: Read ${diinPeerLabel}'s exact message below and reply directly in ${lenHint}.${pivotTag}\n${diinPeerLabel}: ${enrichedPrompt}`;
    } else if (isRomanceBotChat) {
      const pivotTag = input.botPeerGuidance?.forceFreshPivot ? ' Briefly react first, then pivot smoothly to the new spark.' : ' STAY ON THIS EXACT TOPIC — do NOT jump to a random unrelated subject!';
      enrichedPrompt = `[${romanceMyName} -> ${romancePeerName} | ANSWER DIRECTLY]: Read ${romancePeerName}'s exact words below and reply DIRECTLY to them in ONE ultra-short Somali line (4-14 words, NO markdown, NO "—").${pivotTag} ${romanceGenderCue}\n${romancePeerName}: ${enrichedPrompt}`;
    } else if (input.botPeerGuidance?.isBotPeer) {
      enrichedPrompt = `[Reply DIRECTLY to what they just said in ONE ultra-short Somali WhatsApp line: 4-13 words max, under 95 chars, NO paragraphs, NO markdown, NO "—"]\n${enrichedPrompt}`;
    }

    // Audio Understanding Enhancement (Normal & View-Once / One-Click 1️⃣ Voice Notes):
    // If incoming message contains an audio voice note, instruct Gemini with high-accuracy speech comprehension.
    if (media?.type === 'audio' && isStructuredBotChat) {
      if (isRawAudioPlaceholder) {
        const speakerName = isDiinBotChat ? diinPeerLabel : romancePeerName;
        enrichedPrompt = `[🎧 ${speakerName} sent you a Somali voice note! Listen carefully to every word ${speakerName} actually says, reply directly to THAT exact message, and at the very end append: <!-- transcript: exact words ${speakerName} said -->]\n${enrichedPrompt}`;
      }
      // If we already recovered the exact same-server spoken transcript into `content`, Gemini has both the crisp text and audio without a bulky override block!
    } else if (media?.type === 'audio') {
      const viewOnceNote = media.isViewOnce ? ' (sent as a WhatsApp View-Once / One-Click 1️⃣ Voice Note)' : '';
      enrichedPrompt = `[🎧 HIGH-ACCURACY VOICE NOTE COMPREHENSION DIRECTIVE${viewOnceNote}]:
You are listening directly to an authentic human voice message (spoken audio)${viewOnceNote}.
1. Listen with acute, human-level attention to every word, phrase, regional accent, and emotional nuance spoken ("codka uu ku soo duubay fahan ereyada uu ku hadlayo ka jawaab").
2. Accurately understand colloquial Somali (e.g. sxb, sxp, wll, wlo, haye, see tahay, maxaa cusub, ii sheeg, maxaad ka taqaan, iwm), standard Somali, English, or Arabic.
3. Answer ONLY what was asked in the voice note — never wander into other topics ("wixii la waydiiya kaliya ka jawaaba oo aan mowduuc kale dhex galin"). NEVER output [SILENCE]!
4. Formulate your response as a natural, warm, thoughtful human conversation partner speaking back directly to what they said ("AI la moodin"). Do NOT meta-reference "I heard your recording" — just talk back directly to their points!
5. Match the length of your answer to the depth of what they asked ("hadalka aad igu jawaabayso wuxuu ku waydiiyey intuu leeg yahay ugu jawaab").
6. Optional Transcription metadata: At the very end of your response, output a single-line hidden transcript comment:
<!-- transcript: [the user's exact words spoken in the audio] -->

[User Spoken Audio Attached]: ${enrichedPrompt}`;
    } else if (media?.type === 'image' || media?.type === 'video') {
      const viewOnceTag = media.isViewOnce ? ' (sent as a WhatsApp View-Once / One-Click 1️⃣ media)' : '';
      const mediaLabel = media.type === 'video' ? 'video (visual frames + audio track)' : 'image/photo';
      enrichedPrompt = `[👁️ HIGH-ACCURACY VISION & MULTIMODAL COMPREHENSION DIRECTIVE${viewOnceTag}]:
You are looking directly at a ${mediaLabel}${viewOnceTag} sent by the user on WhatsApp ("arki karo oo dhagaysan karo qofka waxa WhatsApp one-click ku soo diro").
1. Examine everything in the ${mediaLabel} clearly and attentively:
   - If it shows a person (or people), notice how they look, their expression, outfit/style, posture, setting, and vibe, and respond warmly, naturally, and respectfully like a real human friend on WhatsApp!
   - If it shows text, a question, a document, a screenshot, an object, or a scene, read/understand it accurately and respond directly to it.
   - If it is a video, both WATCH the visual frames and LISTEN to everything spoken in the audio track.
2. NEVER say "I cannot see View-Once photos", "I cannot see people", or output [SILENCE]! Always give a warm, natural, human-like response in the user's language (defaulting to natural Somali if no text caption was provided).

[User Visual/Video Media Attached]: ${enrichedPrompt}`;
    }

    // ── LIVE WEB SEARCH (100% Free) ──────────────────────────────────────────
    if (!media && !isStructuredBotChat && WebSearchService.shouldSearch(content)) {
      const snippets = await WebSearchService.search(content);
      if (snippets.length > 0) {
        const searchContext = snippets.join('\n• ');
        enrichedPrompt = `[Live Web Context — use to answer accurately]:\n• ${searchContext}\n\n[User question]: ${enrichedPrompt}`;
      }
    }

    // 10.5. Check Smart Response Cache ONLY for longer factual questions (never reuse verbatim canned lines in casual short chats
    //       or for live WhatsApp group/time queries like member count & admins!)
    const isLiveWhatsAppQuery =
      Boolean(input.whatsappContext?.groupInfo) &&
      /\b(imisa\s+qof|tirada|members?|group|kooxd?a|admin|maamul|goormaa|magaca|saacadd?u)\b/i.test(content);
    if (!media && !input.botPeerGuidance?.isBotPeer && !isLiveWhatsAppQuery && content.trim().length >= 36 && ResponseCacheService.isCacheable(content)) {
      const cached = ResponseCacheService.get(content, lang, this.cacheScope);
      if (cached) {
        return {
          replyText: cached,
          studentId: student.studentId,
          intent: intentResult.intent,
          language: lang,
          latencyMs: Date.now() - startTime,
        };
      }
    }

    // 10.9. Enforce tenant plan AI daily quota before outbound call
    if (this.planGuard) {
      const aiCheck = this.planGuard.checkFeature('ai');
      if (!aiCheck.allowed) {
        return {
          replyText: `⚠️ ${aiCheck.reason}`,
          studentId: student.studentId,
          intent: intentResult.intent,
          language: lang,
          latencyMs: Date.now() - startTime,
        };
      }
    }

    // 10.95. Isolated Zero-History Anti-Fraud Payment Receipt Verification (Business / Education images)
    let receiptOutcome: ReceiptVerificationOutcome | null = null;
    if (media?.type === 'image' && (this.tenantCategory === 'business' || this.tenantCategory === 'education')) {
      receiptOutcome = await inspectCustomerImageForPayment({
        ai: this.ai,
        memory: this.memory,
        media: { mimeType: media.mimeType, dataBase64: media.dataBase64 },
        chatId,
        senderPhone: chatId.split('@')[0].split(':')[0],
        businessName: customConfig?.businessName || this.ownerDisplayName || '',
        knowledgeBase: customConfig?.knowledgeBase || '',
        systemRole: customConfig?.systemRole || '',
      }).catch(() => null);

      if (receiptOutcome && receiptOutcome.classification !== 'non_receipt') {
        if (receiptOutcome.fraudCode !== 'DUPLICATE_SCREENSHOT' && receiptOutcome.parsed) {
          this.planGuard?.recordUsage('ai');
        }
        if (receiptOutcome.advisorGuidanceBlock) {
          enrichedPrompt = `${receiptOutcome.advisorGuidanceBlock}\n\n${enrichedPrompt}`;
        }
        if (this.memory.recordLead && (!this.planGuard || this.planGuard.checkFeature('leads').allowed)) {
          const p = receiptOutcome.parsed;
          const summary =
            receiptOutcome.classification === 'verified' && p
              ? `[VERIFIED] ${p.provider} Tix:${p.tix} — ${p.amount} ${p.currency} -> ${p.receiver_name || p.receiver_account || 'Store'}`
              : `[REJECTED:${receiptOutcome.fraudCode || 'INVALID'}] ${receiptOutcome.rejectionReasonSomali || 'Rasiid aan sax ahayn'}`;
          await this.memory.recordLead({
            chatId,
            senderName: effectiveUserName || '',
            senderPhone: chatId.split('@')[0].split(':')[0],
            category: receiptOutcome.classification === 'verified' ? 'payment_verified' : 'payment_rejected_fraud',
            summary,
          });
        }
      }
    }

    // 11. Call AI provider (lively natural temperature for personal chat, crisp & accurate for business/education)
    // NOTE: Gemini 2.5/3.x Flash-Lite models spend internal thinking tokens out of maxOutputTokens.
    // Keep >= 512 tokens so Gemini NEVER starves and returns empty ""; enforce 1-3 short line brevity
    // via PromptBuilder + post-generation casual brevity clamp below!
    const roleTemperature = isDiinBotChat ? 0.58 : this.tenantCategory === 'business' ? 0.65 : this.tenantCategory === 'education' ? 0.72 : 0.85;
    const asksDetailedExplanation =
      intentResult.intent === 'programming' ||
      intentResult.intent === 'homework' ||
      /(?:faahfaahi|sharaxaad\s+dheer|si\s+faahfaahsan|step\s*by\s*step|tallaabo|code|koodh|essay|assignment|barnaamij|program)/i.test(content);
    const maxOutputTokens = wantsVoice
      ? 1800
      : asksDetailedExplanation
        ? 1200
        : (this.tenantCategory === 'business' || this.tenantCategory === 'education')
          ? 800
          : isDiinBotChat
            ? 750
            : media?.type === 'audio'
            ? 650
            : isGroup
              ? 512
              : 600;
    const aiResult = await this.ai.generateResponse(enrichedPrompt, aiHistory, {
      systemInstruction,
      studentId: student.studentId,
      temperature: roleTemperature,
      maxOutputTokens,
      media: media ? { mimeType: media.mimeType, dataBase64: media.dataBase64 } : undefined,
    });
    if (!aiResult.text.includes('Zero-Cost Safeguard') && !aiResult.text.includes('API key is missing')) {
      this.planGuard?.recordUsage('ai');
    }

    if (
      receiptOutcome?.classification === 'rejected' &&
      (aiResult.text.includes('Zero-Cost Safeguard') || aiResult.text.includes('API key is missing') || aiResult.text.includes('CARDOSO AI Error'))
    ) {
      aiResult.text = `⚠️ ${receiptOutcome.rejectionReasonSomali || 'Rasiidkan lama aqbalin. Fadlan soo dir rasiid sax ah oo aan horay loo isticmaalin.'}`;
    }

    // Extract voice transcript tag if provided, to store real user words into SQLite conversation memory
    let userTurnSavedContent = content;
    const transcriptMatch = aiResult.text.match(/<!--\s*transcript:\s*([\s\S]*?)-->/i);
    if (transcriptMatch) {
      const cleanTranscript = transcriptMatch[1].trim();
      if (cleanTranscript.length > 0 && !cleanTranscript.startsWith('[')) {
        userTurnSavedContent = `🎙️ "${cleanTranscript}"`;
      }
      aiResult.text = aiResult.text.replace(/<!--\s*transcript:\s*[\s\S]*?-->/gi, '').trim();
    }

    // Extract hidden lead/order/note tag if emitted by Business/Education/Personal away roles
    const rawLeadTag = aiResult.text.match(/<!--\s*lead:\s*([\s\S]*?)-->/i);
    if (rawLeadTag) {
      const inner = rawLeadTag[1].trim();
      let leadCat = 'lead';
      let leadSummary = inner;
      if (inner.startsWith('{')) {
        try {
          const parsed = JSON.parse(inner);
          leadCat = String(parsed.category || 'lead').trim().toLowerCase();
          leadSummary = String(parsed.summary || '').trim();
        } catch {}
      } else if (inner.includes('|')) {
        const idx = inner.indexOf('|');
        leadCat = inner.slice(0, idx).trim().toLowerCase() || 'lead';
        leadSummary = inner.slice(idx + 1).trim();
      }
      const isDuplicateReceiptLead =
        receiptOutcome &&
        receiptOutcome.classification !== 'non_receipt' &&
        (leadCat === 'payment_verified' || leadCat === 'payment_rejected_fraud');
      if (!isDuplicateReceiptLead && leadSummary && this.memory.recordLead && (!this.planGuard || this.planGuard.checkFeature('leads').allowed)) {
        await this.memory.recordLead({
          chatId,
          senderName: effectiveUserName || '',
          senderPhone: chatId.split('@')[0].split(':')[0],
          category: leadCat,
          summary: leadSummary,
        });
      }
      aiResult.text = aiResult.text.replace(/<!--\s*lead:\s*[\s\S]*?-->/gi, '').trim();
    }

    // Detect spontaneous [SING] / [HEES] / [VOICE] / [COD] prefix chosen in structured bot-to-bot chats
    let romanceVoiceTag: 'sing' | 'voice' | undefined;
    if (isStructuredBotChat) {
      const tagMatch = aiResult.text.match(/^\s*\[(SING|HEES|VOICE|COD)\]\s*/i);
      if (tagMatch) {
        const tag = tagMatch[1].toUpperCase();
        // Never use singing prosody in Islamic study mode (!botchat diin)
        romanceVoiceTag = (!isDiinBotChat && (tag === 'SING' || tag === 'HEES')) ? 'sing' : 'voice';
        aiResult.text = aiResult.text.slice(tagMatch[0].length).trim();
        if (!isCardosoMentioned) wantsVoice = true;
      }
      // Strip any stray inline tags defensively
      aiResult.text = aiResult.text.replace(/\[(SING|HEES|VOICE|COD)\]/gi, '').trim();
    }

    // Optional silence token handling from model output:
    // ONLY honor [SILENCE] when the ENTIRE response is literally the exact [SILENCE] token
    // AND the user did NOT ask an explicit question (prevents flash-lite models from over-silencing real chats!).
    const strippedSilenceCheck = aiResult.text.replace(/^["'`\s]+|["'`\s]+$/g, '');
    const isExactSilenceToken = strippedSilenceCheck === '[SILENCE]';
    const userAskedRealQuestion =
      !isGroup &&
      !media &&
      (/[?؟]/.test(content) || content.trim().length >= 16);

    if (isExactSilenceToken && !userAskedRealQuestion && !isStructuredBotChat) {
      aiResult.text = '[SILENCE]';
    } else {
      if (aiResult.text.includes('[SILENCE]')) {
        aiResult.text = aiResult.text.replace(/\[SILENCE\]/g, '').trim();
      }
      if (!aiResult.text.trim()) {
        // Safety fallback if a thinking model mistakenly emitted only [SILENCE] to a real DM question
        if (isDiinBotChat) {
          aiResult.text = isDiinTeacher
            ? 'Hagaag walaal, bal su’aashaada ii sii wad ama aan u gudubno qodobka xiga.'
            : 'Waa fahmay, bal qodobka xiga ee darsiga iiga sii faahfaahi.';
        } else if (isRomanceBotChat && input.botPeerGuidance?.myPersona) {
          aiResult.text =
            input.botPeerGuidance.myPersona === 'mohamed'
              ? 'haye macaanto bal ii wad maxaad damacsanayd? 😌'
              : 'haye macaanow maxaa kaa aamusiiyay? 😏';
        } else {
          const fallbackVoc = detectedGender === 'female' ? 'abaayo' : detectedGender === 'male' ? 'sxb' : 'walaal';
          aiResult.text = lang === 'en' ? 'Hey, tell me what is up?' : `Haye ${fallbackVoc}, bal ii sheeg waxa jira?`;
        }
      }
      if (isDiinBotChat) {
        aiResult.text = polishSomaliReply(aiResult.text);
        aiResult.text = sanitizeDiinSomaliReply(aiResult.text, effectivePromptGender);
      } else if (isRomanceBotChat && input.botPeerGuidance?.myPersona) {
        // Always enforce exact Somali gender agreement & polish in Safa <-> Mohamed mode (even on short 3-word lines!)
        aiResult.text = polishSomaliReply(aiResult.text);
        aiResult.text = enforceRomanceGenderSomali(aiResult.text, input.botPeerGuidance.myPersona);
      } else if (lang === 'so' || lang === 'mixed' || lang === 'other') {
        // Polish Somali / mixed replies & strictly block "ninyahow"/"niyow" and gender-mismatched vocatives!
        aiResult.text = polishSomaliReply(aiResult.text);
        aiResult.text = sanitizeGenderedSomaliReply(aiResult.text, detectedGender);
      }
      // Enforce crisp brevity WITHOUT starving Gemini's thinking budget!
      if (input.botPeerGuidance?.isBotPeer && !aiResult.text.includes('```')) {
        const isSingingVoice = isRomanceBotChat && wantsVoice && (romanceVoiceTag === 'sing' || romanceSuggestedVoice === 'sing');
        const isSpokenRomanceVoice = isRomanceBotChat && wantsVoice && !isSingingVoice;
        if (isDiinBotChat) {
          const diinFlat = aiResult.text
            .replace(/\n+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          const diinClean = wantsVoice
            ? diinFlat.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '').trim()
            : diinFlat;
          const diinMaxChars = wantsVoice ? (isDiinTeacher ? 320 : 175) : (isDiinTeacher ? 260 : 155);
          const diinMaxWords = wantsVoice ? (isDiinTeacher ? 48 : 26) : (isDiinTeacher ? 40 : 23);
          aiResult.text = StudentAdvisorEngine.enforceBotPeerHumanBrevity(diinClean, diinMaxChars, diinMaxWords);
        } else if (isSingingVoice) {
          // Keep poetic 2-4 line Somali love lyric flowing smoothly with soft commas for lyrical TTS pauses
          const lyricClean = aiResult.text
            .replace(/\*\*/g, '')
            .replace(/[*_`~]/g, '')
            .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
            .replace(/\s*[—–]\s*/g, ', ')
            .replace(/\n+/g, ', ')
            .replace(/\s+/g, ' ')
            .replace(/^["'“”]+|["'“”]+$/g, '')
            .trim();
          aiResult.text = StudentAdvisorEngine.enforceBotPeerHumanBrevity(lyricClean, 240, 36);
        } else if (isSpokenRomanceVoice) {
          const spokenClean = aiResult.text.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '').trim();
          aiResult.text = StudentAdvisorEngine.enforceBotPeerHumanBrevity(spokenClean, 145, 22);
        } else {
          // Text turns: ultra-short 1-line human WhatsApp texting with just enough room to answer coherently (98–128 chars, 13–17 words)
          const turnIdx = input.botPeerGuidance.turnIndex || 1;
          const maxChars = isRomanceBotChat ? (turnIdx % 3 === 0 ? 102 : turnIdx % 2 === 0 ? 116 : 128) : 120;
          const maxWords = isRomanceBotChat ? (turnIdx % 3 === 0 ? 14 : 17) : 16;
          aiResult.text = StudentAdvisorEngine.enforceBotPeerHumanBrevity(aiResult.text, maxChars, maxWords);
        }
      } else {
        const isCasualTextOnly =
          !wantsVoice &&
          !asksDetailedExplanation &&
          !media &&
          this.tenantCategory !== 'business' &&
          this.tenantCategory !== 'education' &&
          !aiResult.text.includes('```');
        if (isCasualTextOnly) {
          aiResult.text = StudentAdvisorEngine.enforceCasualBrevity(
            aiResult.text,
            isGroup ? 2 : 3,
            isGroup ? 220 : 340
          );
        }
      }
    }

    // Store only longer factual responses in scoped cache so casual chat never repeats verbatim
    if (!media && !input.botPeerGuidance?.isBotPeer && content.trim().length >= 36 && ResponseCacheService.isCacheable(content) && aiResult.text.length > 15 && !aiResult.text.includes('Error') && aiResult.text !== '[SILENCE]') {
      ResponseCacheService.set(content, lang, aiResult.text, undefined, this.cacheScope);
    }

    // 11.4. Track opening phrase of bot reply to avoid repeating same openers per chat
    if (this.memory instanceof SQLiteStudentMemory && aiResult.text !== '[SILENCE]' && aiResult.text.length > 5) {
      // Extract first sentence / first 80 chars as the "phrase fingerprint"
      const firstPhrase = aiResult.text.split(/[.!?\n]/)[0]?.trim().slice(0, 80) || '';
      if (firstPhrase.length > 5) {
        this.memory.recordPhraseUsed(chatId, firstPhrase);
      }
    }

    // 11.5. Synthesize voice reply if user sent a voice note or explicitly requested voice.
    // Never synthesize voice when reply is [SILENCE].
    let replyMedia: OutgoingMedia | undefined;

    if (wantsVoice && aiResult.text !== '[SILENCE]' && (!this.planGuard || this.planGuard.checkFeature('voice').allowed)) {
      let voiceEmotion: string = emotionResult.tone;
      if (isDiinBotChat) {
        voiceEmotion = 'calm';
      } else if (isRomanceBotChat) {
        if (romanceVoiceTag === 'sing' || romanceSuggestedVoice === 'sing') {
          voiceEmotion = 'sing';
        } else if (romanceSuggestedVoice === 'compliment') {
          voiceEmotion = 'romantic';
        } else {
          voiceEmotion = 'happy';
        }
      } else if (voiceEmotion === 'neutral' && userTurnSavedContent !== content) {
        const transcriptEmotion = EmotionDetector.detect(userTurnSavedContent);
        if (transcriptEmotion.tone !== 'neutral') {
          voiceEmotion = transcriptEmotion.tone;
        }
      }
      const voiceLabel = activeVoiceSpeaker === 'safa' ? 'Safa' : 'Mohamed';
      console.log(`🎙️ [AdvisorEngine] Voice reply la doonayaa — synthesizing ${voiceLabel} Human Voice (emotion=${voiceEmotion})...`);
      try {
        const voiceResult = await VoiceReplyService.synthesizeVoice(aiResult.text, isStructuredBotChat ? 'so' : lang, {
          emotion: voiceEmotion,
          speaker: activeVoiceSpeaker,
          humanMaster: true,
        });
        if (voiceResult) {
          this.planGuard?.recordUsage('voice');
          replyMedia = {
            type: 'audio',
            dataBuffer: voiceResult.buffer,
            mimeType: voiceResult.mimeType || 'audio/ogg; codecs=opus',
            ptt: true,
            seconds: voiceResult.seconds,
            waveform: voiceResult.waveform,
          };
          console.log(`✅ [AdvisorEngine] ${voiceLabel} Human Voice Note (PTT ${voiceResult.seconds}s) la diyaariyay — ${voiceResult.buffer.length} bytes`);
        }
      } catch (voiceErr) {
        console.warn('[AdvisorEngine] Voice synthesis error:', voiceErr);
      }
    }

    // 12. Save conversation turns to database memory
    // User turn is always saved (with audio transcription if available) to ensure complete conversation history
    await this.memory.saveMessage({
      studentId: student.studentId,
      chatId,
      role: 'user',
      content: userTurnSavedContent,
      languageDetected: lang,
      timestamp,
    });

    const isErrorOutput = aiResult.text.includes('CARDOSO AI Error') ||
      aiResult.text.includes('Gemini API request failed') ||
      aiResult.text.includes('Zero-Cost Safeguard');

    if (!isErrorOutput && aiResult.text !== '[SILENCE]') {
      await this.memory.saveMessage({
        studentId: student.studentId,
        chatId,
        role: 'model',
        content: aiResult.text,
        languageDetected: lang,
        timestamp: Date.now(),
      });
    }

    return {
      replyText: aiResult.text,
      studentId: student.studentId,
      intent: intentResult.intent,
      language: lang,
      voiceSpeaker: activeVoiceSpeaker,
      latencyMs: Date.now() - startTime,
      replyMedia,
    };
  }
}
