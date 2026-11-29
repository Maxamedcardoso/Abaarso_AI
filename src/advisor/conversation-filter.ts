/**
 * Natural Human Conversation Closure, Sticker Silence & Trivial Noise Filter
 *
 * Makes WhatsApp chats end and pause like two real humans:
 * - Stickers -> NEVER reply with text (100% silent).
 * - Meaningless typos / random fragments ("w", "w,", "w,w,ri", "ri", "...", "asdfgh") -> 100% silent.
 * - "I'm fine / Alx" replies with NO follow-up question or topic -> 100% silent (stops endless chat loops!).
 * - Pure acknowledgments / laughs / casual reaction emojis ("ok", "kk", "haye", "mahadsanid", "👍", "😂")
 *   when NOT answering an active substantive question from the bot -> 100% silent.
 * - Repeated goodbyes -> 100% silent so farewells never ping-pong.
 */

export interface SilenceCheckInput {
  text: string;
  isSticker?: boolean;
  hasMedia?: boolean;
  mediaMimeType?: string;
  lastBotMessage?: string;
  roleCategory?: 'personal' | 'business' | 'education';
  isExplicitMention?: boolean;
}

export interface SilenceDecision {
  silent: boolean;
  reason?:
    | 'sticker'
    | 'trivial_noise'
    | 'wellbeing_closure'
    | 'pure_acknowledgment'
    | 'casual_emoji_only'
    | 'repeated_goodbye';
}

const GOODBYE_RE =
  /^(?:macasalaam[ao]|macasalaama|nabad[\s-]?gelyo|is\s*arag\s*dambe|ha\s*isku\s*aragno|bye+|goodbye|good\s*bye|bye\s*bye|ok\s*bye|okay\s*bye|haye\s*bye|hye\s*bye|haye\s*nabad[\s-]?gelyo|hye\s*nabad[\s-]?gelyo|haye\s*macasalaam[ao]|hye\s*macasalaam[ao]|good\s*night|gn|habeen\s*wanaagsan)(?:\s+(?:sxb|sxp|wll|walaal|walaalo|abaayo|abti|inaadeer|saaxiib|bro))?[.!👋🤍❤️\s]*$/i;

// Reciprocal check-ins or real requests that MUST receive a reply (never silence!)
const HAS_QUESTION_OR_REQUEST_RE =
  /[?؟]|\b(?:adna|adigu|adiguna|xaggaaga|xagaaga|see\s*tahay|sidee\s*tahay|sideed\s*tahay|maxaa|maxaad|maxay|maxaynu|ii?\s*warr?an|iwaran|iska\s*warr?an|ii\s*sheeg|i\s*sheeg|i\s*caawi|iga\s*caawi|ii\s*sharax|ii\s*soo|i\s*soo|xaggee|halkee|goorma|imisa|qiim(?:aha|uhu|e)|su['’]?aal|waxaan\s+rabaa?|waxan\s+raba|ma\s+haysaa|ma\s+haysaan|ma\s+joogtaa|ma\s+joogaa|ma\s+tahay|miyaa|miyaad|and\s+you|how\s+are\s+you|how\s+about\s+you|what\s+about\s+you|wbu|hbu|help|please|price|order|course|koorso|cashar|cod|sawir)\b/i;

// Optional casual Somali/English vocatives/fillers allowed around wellbeing or ack phrases
const VOCATIVE = '(?:sxb|sxp|wll|wlo|walaal|walaalo|abaayo|saaxiib|saaxib|bro|man|dude|wlhi|wallaahi|wallahi|alla|haa|haye|hye|ok|okay)';

// Pure "I'm fine / Alx / Good" closure phrases (no follow-up question or topic)
const WELLBEING_CORE =
  '(?:alx(?:m|amdulill?a+h)?|alhamd?ulill?a+h|waan\\s+(?:fiican?ahay|fiicnahay|ladnahay|wanaagsanahay|ficanahay)|waa\\s+(?:fiican?ahay|ladnahay|nabad|khayr|kheyr|caadi|iska\\s+caadi|bash[\\s-]?bash|caafimaad|barwaaqo)|fiican|fican|ladnahay|nabad(?:\\s+iyo\\s+khayr|\\s+alx)?|khayr(?:\\s+alx)?|kheyr|caadi(?:\\s+weeye)?|bash[\\s-]?bash|i[\'’]?m\\s+(?:good|fine|okay|ok|well|great)|i\\s+am\\s+(?:good|fine|okay|ok|well|great)|doing\\s+(?:good|fine|well|great)|all\\s+good|im\\s+(?:good|fine|ok|okay)|good\\s+(?:alx|thanks|thx)|fine\\s+(?:thanks|thx)|الحمد\\s*لله(?:\\s+بخير)?|بخير|تمام(?:\\s+الحمد\\s*لله)?|طيب|زين)';

const WELLBEING_CLOSURE_RE = new RegExp(
  `^(?:${VOCATIVE}\\s+){0,2}${WELLBEING_CORE}(?:\\s+(?:${WELLBEING_CORE}|${VOCATIVE}))*\\s*$`,
  'i'
);

// Pure short acknowledgments, laughs, thanks, duco (no new topic or question)
const PURE_ACK_CORE =
  '(?:ok(?:ay|ey|i)?|k+|kk+|haye|hye|waa\\s*yahay|waayahay|waa\\s*hagaag|hagaag|waa\\s*sax|sax|mahadsanid|waad\\s+(?:ku\\s+)?mahadsantahay|thanks?|thx|tnx|ty|thank\\s+you|shukran(?:\\s+jaziilan)?|jaza?kallah(?:u\\s+khayr)?|a+mi+n(?:\\s+yaa\\s+rabbi)?|haha+|h+a+h+a+|h{2,}|hehe+|lol+|lmao+|hmm+|mhm+|mm+|aha+|ohh?|cool|nice|alright|aight|noted|bet|sure|true|facts|runtaa|waa\\s+runtaa|waa\\s+run|cajib|yaab|wlhi|wallaahi|masha\\s*allah|mashallah|insha\\s*allah|inshallah|subhanallah)';

const PURE_ACK_RE = new RegExp(
  `^(?:${VOCATIVE}\\s+){0,2}${PURE_ACK_CORE}(?:\\s+(?:${PURE_ACK_CORE}|${VOCATIVE}))*\\s*$`,
  'i'
);

// Short confirmations that COULD be meaningful ONLY when replying to a real non-greeting question from bot
const SHORT_CONFIRMATION_RE = new RegExp(
  `^(?:haa+|ha|yes|yeah|yep|yup|maya+|may|no+|nah|ok(?:ay|ey|i)?|haye|hye|waa\\s*yahay|waayahay|sax|done|sure|bet)(?:\\s+${VOCATIVE})?\\s*$`,
  'i'
);

// Non-meaningful casual micro-fragments ("w", "w,", "w,w,ri", "ri", "q", "e", "x", "z", "ww", "rr", "asdfgh", "...")
const MEANINGLESS_FRAGMENT_RE =
  /^(?:[\s,.;:_-]*[a-z]{1,2}(?:[\s,.;:_-]+[a-z]{1,2})*[\s,.;:_-]*|[^\p{L}\p{N}\p{Extended_Pictographic}]+)$/iu;

// Valid short 1-2 letter words that ARE real meaningful greetings/commands/questions (NEVER treat as random letter noise)
const REAL_SHORT_WORDS = new Set([
  'hi', 'yo', 'ai', 'ok', 'no', 'ha', 'ya', 'wa', 'sc', 'gm', 'gn', 'ma',
]);

// Casual reaction emojis that do NOT need a text reply (excludes distress/sad/sick emojis like 😭😢🤒💔)
const DISTRESS_OR_QUESTION_EMOJI_RE = /[🤒🤧🤮🤕😭😢😥😰😱😨💔❓❔]/u;

// Check if a bot's previous message asked a real substantive question (not just "Alx adna?" / "See tahay?")
function isSubstantiveBotQuestion(lastBotMessage?: string): boolean {
  if (!lastBotMessage) return false;
  const trimmed = lastBotMessage.trim();
  if (!trimmed.includes('?') && !trimmed.includes('؟')) return false;

  const lower = trimmed.toLowerCase();
  // Pure greeting/check-in questions ("Alx adna?", "See tahay?", "Nabad, adna?", "How's it going?")
  const pureCheckinOnly =
    /^(?:wcs|wa\s*calaykum\s*salaam|alx|nabad|fiican|waan\s+fiicanahay|hey|hi|yo)[,!.\s]*(?:wll|sxb|walaal|abaayo|bro)?[,!.\s]*(?:adna|adigu|xaggaaga|see\s*tahay|sidee\s*tahay|maxaa\s*cusub|what'?s\s*up|how'?s\s*it\s*going|how\s+are\s+you|all\s+good)\??\s*$/i;
  if (pureCheckinOnly.test(lower)) {
    return false;
  }
  return true;
}

function isBotGoodbye(lastBotMessage?: string): boolean {
  if (!lastBotMessage) return false;
  return /(?:nabad[\s-]?gelyo|macasalaam|is\s*arag\s*dambe|\bbye\b|good\s*night)/i.test(lastBotMessage);
}

/**
 * Strips emojis and trailing punctuation to inspect the underlying text words cleanly.
 */
function stripEmojisAndPunctuation(text: string): string {
  return text
    .replace(/\p{Extended_Pictographic}/gu, ' ')
    .replace(/[\uFE0F\u200D]/g, '')
    .replace(/[.!،,;:~…'"`\-_/\\()\[\]{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Main silence decision engine.
 * Returns { silent: true, reason } when a real human on WhatsApp would simply
 * stay quiet instead of replying with text.
 */
export function evaluateNaturalSilence(input: SilenceCheckInput): SilenceDecision {
  const raw = (input.text || '').trim();

  // 1. STICKERS: User explicitly requested NEVER replying with text to stickers!
  if (
    input.isSticker ||
    raw.startsWith('🏷️ [WhatsApp Sticker') ||
    (input.mediaMimeType === 'image/webp' && (!raw || raw.startsWith('🏷️')))
  ) {
    return { silent: true, reason: 'sticker' };
  }

  // Never silence non-sticker media (photos, voice notes, videos, documents) or explicit @cardoso / !commands
  if (input.hasMedia || input.isExplicitMention) {
    return { silent: false };
  }
  // Never silence explicit commands like "!help", ".status", "/start", "@cardoso" (but DO silence pure punctuation like "...")
  if (/^[!./#@][a-zA-Z0-9_-]+/.test(raw)) {
    return { silent: false };
  }

  // Empty text without media -> silent
  if (!raw) {
    return { silent: true, reason: 'trivial_noise' };
  }

  // 2. Emoji-only messages (no letters or digits): stay silent for casual reaction emojis (👍, 👌, 😂, ❤️, 🔥, etc.)
  const textWithoutEmojis = stripEmojisAndPunctuation(raw);
  const hasEmoji = /\p{Extended_Pictographic}/u.test(raw);
  if (!textWithoutEmojis && hasEmoji) {
    if (DISTRESS_OR_QUESTION_EMOJI_RE.test(raw)) {
      return { silent: false };
    }
    return { silent: true, reason: 'casual_emoji_only' };
  }

  // 3. Repeated goodbye prevention (if bot already said goodbye, don't bounce farewells forever!)
  if (GOODBYE_RE.test(raw) && isBotGoodbye(input.lastBotMessage)) {
    return { silent: true, reason: 'repeated_goodbye' };
  }

  // 4. If user asks ANY question or makes ANY request, NEVER silence!
  if (HAS_QUESTION_OR_REQUEST_RE.test(raw)) {
    return { silent: false };
  }

  const cleanLower = textWithoutEmojis.toLowerCase();

  // 5. Meaningless micro-fragments & typos: "w", "w,", "w,w,ri", "ri", "q", "jj", "...", "asdfgh"
  if (!cleanLower) {
    return { silent: true, reason: 'trivial_noise' };
  }

  // Explicit check for short comma/space-separated letter fragments like "w", "w,w,ri", "ri", "r", "x", "e"
  if (
    raw.length <= 16 &&
    MEANINGLESS_FRAGMENT_RE.test(raw.toLowerCase()) &&
    !REAL_SHORT_WORDS.has(cleanLower)
  ) {
    // Allow genuine short confirmations only if replying to a substantive question
    if (!(SHORT_CONFIRMATION_RE.test(cleanLower) && isSubstantiveBotQuestion(input.lastBotMessage))) {
      return { silent: true, reason: 'trivial_noise' };
    }
  }

  // Keyboard smash / repeated single letter ("jjj", "ggg", "asdfgh", "zxcvb", "qwert")
  if (
    cleanLower.length <= 25 &&
    (/^(?:asdf|zxcv|qwer|hjkl|teeddf|kjkj|fghj)/i.test(cleanLower) ||
      (/^(.)\1{2,}$/i.test(cleanLower) && !/^(?:h+|k+|a+|o+)$/i.test(cleanLower)))
  ) {
    return { silent: true, reason: 'trivial_noise' };
  }

  // 6. Wellbeing / "I'm fine / Alx" closure with NO question and NO new topic!
  // Example: Bot asked "Alx adna?" -> User replies "waan fiicanahay alx" -> SILENT!
  if (WELLBEING_CLOSURE_RE.test(cleanLower)) {
    return { silent: true, reason: 'wellbeing_closure' };
  }

  // 7. Short confirmation ("haa", "maya", "ok", "haye") when replying to a real question -> DO NOT silence!
  if (SHORT_CONFIRMATION_RE.test(cleanLower) && isSubstantiveBotQuestion(input.lastBotMessage)) {
    return { silent: false };
  }

  // 8. Pure acknowledgments / laughs / thanks ("ok", "kk", "haye", "waa yahay", "mahadsanid", "haha", "hmm")
  if (PURE_ACK_RE.test(cleanLower)) {
    return { silent: true, reason: 'pure_acknowledgment' };
  }

  // 9. Standalone "haa"/"maya"/"no"/"yes" with NO pending substantive question -> stay silent
  if (SHORT_CONFIRMATION_RE.test(cleanLower)) {
    return { silent: true, reason: 'pure_acknowledgment' };
  }

  return { silent: false };
}

/**
 * Fast transport-level check used before showing "Typing..." presence on WhatsApp,
 * so stickers and obvious noise/closures never awkwardly flash "Typing..." then go silent.
 */
export function isPreTypingSilent(text: string, isSticker: boolean = false): boolean {
  if (isSticker) return true;
  const trimmed = (text || '').trim();
  if (!trimmed) return true;
  if (/^[!./#@][a-zA-Z0-9_-]+/.test(trimmed)) return false;
  const decision = evaluateNaturalSilence({ text: trimmed });
  return decision.silent;
}
