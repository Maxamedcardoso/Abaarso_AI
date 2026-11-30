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

export interface MoneyRequestCheckInput {
  text: string;
  userGender?: 'male' | 'female' | 'unknown';
  roleCategory?: 'personal' | 'business' | 'education';
  isGroup?: boolean;
}

// Informational / educational / exchange-rate / earning-online questions that mention money (NOT asking you for cash)
const MONEY_INFO_OR_HOWTO_RE =
  /(?:sarif(?:ka)?|exchange\s+rate|waa\s+maxay\s+lacag|sidee\s+(?:lacag|doolar|dollar)|sida\s+(?:lacag|doolar|dollar)\s+loo|how\s+to\s+(?:make|earn|save|invest)\s+money|looga\s+sameey|loo\s+shaqeyst|loo\s+kaydsad|loo\s+maalgash|adduunka\s+ugu\s+qaalisan|taariikhda\s+lacag|currency\s+of|forex|bitcoin|crypto|inflation|sicir[\s-]?barar)/i;

// Money / loan / mobile-money / airtime nouns in Somali & English
const MONEY_NOUN_RE =
  /(?:\blacag(?:ta|tii|aa|o|ba|baan)?\b|\bshilin\b|\bdoolar\b|\bdolar\b|\bdollars?\b|\$\s*\d+|\d+\s*\$|\bzaad(?:ka)?\b|\bedahab\b|\be-dahab\b|\bevc(?:\s*plus)?\b|\bsahal\b|\bdeyn\b|\bdayn\b|\bamaah\b|\bbiil(?:ka)?\b|\bkharash(?:ka)?\b|\bku\s*shubasho\b|\bkushubasho\b|\bkaadh(?:ka)?\b|\bkadh(?:ka)?\b|\bqaaraan\b|\bmoney\b|\bcash\b|\bloan\b|\bairtime\b|\bcredit\b|\bbucks\b)/i;

// Somali & English verbs/phrases indicating someone is asking YOU to give/lend/send them money
const MONEY_ASK_ACTION_RE =
  /(?:\b(?:ii|i|igu|iigu)\s*(?:soo\s*)?(?:dir|tuur|shub|sii|dhiib|keen|amaah[io]?|deym[io]?|daym[io]?|caawi|caawin|hay|haysaa|haysa|heli\s*kartaa|siin\s*kartaa|diri\s*kartaa|tuuri\s*kartaa|shubi\s*kartaa)\b|\b(?:isoo|iguso|ituur|idir|ishub|idhiib|isii)\b|\b(?:iga|i)\s*(?:caawi|caawin|amaah[io]?)\b|\bma\s+(?:haysaa|haysa|haystaa|haysataa|ii\s*haysaa|igu\s*haysaa|ii\s*haystaa|heli\s*kartaa|ii\s*heli\s*kartaa|i\s*siin\s*kartaa|ii\s*siin\s*kartaa|ii\s*soo\s*diri\s*kartaa|igu\s*soo\s*tuuri\s*kartaa|igu\s*caawin\s*kartaa|ii\s*amaahin\s*kartaa)\b|\b(?:baan|ban|waan|wan)\s+(?:u\s*baahan(?:ahay)?|u\s*baahnaa|rabaa|raba|doonay(?:aa|a))\b|\b(?:send\s+me|lend\s+me|loan\s+me|give\s+me|spot\s+me|borrow|wire\s+me|transfer\s+me|cashapp\s+me|paypal\s+me|help\s+me\s+with|do\s+you\s+have|got\s+any|need\s+(?:some\s+)?(?:money|cash|dollars?))\b)/i;

// Direct Somali loan-request verbs that unambiguously mean asking to borrow money even without "lacag"
const DIRECT_LOAN_ASK_RE =
  /(?:\b(?:ii|i|iga)\s*(?:amaah[io]|amaahin|deym[io]|daym[io])\b|\bdeyn\s+(?:ii|i)\s*(?:sii|amaah)|\bdayn\s+(?:ii|i)\s*(?:sii|amaah)|\bcan\s+i\s+borrow\b|\blend\s+me\s+(?:\$?\d+|some))/i;

// Ultra-short direct money prompts like "sxb lacag?", "wll 5 dollar", "sxb 10$ zaad", "wll ku shubasho"
const SHORT_DIRECT_MONEY_ASK_RE =
  /^(?:(?:sxb|sxp|wll|walaal|walaalo|bro|war|bal|abaayo|saaxiib|hey|hi)\s+)?(?:(?:\$?\d+(?:\.\d+)?\s*(?:dollar|doolar|dolar|\$|shilin)?\s*)?(?:lacag|deyn|dayn|biil|kharash|zaad|zaadka|edahab|e-dahab|evc|sahal|ku\s*shubasho|kushubasho|kaadh|kadh|airtime)|\$?\d+(?:\.\d+)?\s*(?:dollar|doolar|dolar|\$))(?:\s+(?:yar|zaad|zaadka|edahab|evc|sahal|sxb|sxp|wll|walaal|bro|please|pls|plz))*\s*[?؟!]*$/i;

// Messages where the SENDER is sending/paying money TO you (never refuse those!)
const SENDER_GIVING_MONEY_RE =
  /(?:\b(?:kuu|kugu)\s*(?:soo\s*)?(?:dir(?:ay|aa|ayaa)?|tuur(?:ay|aa|ayaa)?|shub(?:ay|aa|ayaa)?|dhiib(?:ay|aa|ayaa)?|hay(?:aa|o|staa)?)\b|\b(?:i\s+sent\s+(?:you|u)|sending\s+(?:you|u)|paid\s+(?:you|u)|sent\s+(?:you|u)\s+(?:the\s+)?money)\b)/i;

/**
 * Detects personal/group requests asking the phone owner for money, a loan, Zaad/eDahab/EVC, or airtime,
 * and returns a crisp human Somali refusal ("Ma hayo sxb, hadda ma heli karo").
 *
 * Strictly skipped for Business & Education roles so customer pricing/payment queries are never affected.
 */
export function detectMoneyRequestReply(input: MoneyRequestCheckInput): string | null {
  if (input.roleCategory === 'business' || input.roleCategory === 'education') {
    return null;
  }

  const raw = (input.text || '').trim();
  if (!raw) return null;
  // Never intercept explicit bot commands (!, /, ., #)
  if (/^[!./#][a-zA-Z0-9_-]+/.test(raw)) return null;

  // Strip @mentions (e.g. "@cardoso", "@25263...") before analyzing
  const cleaned = raw.replace(/@[\w.+-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;

  // Ignore general-knowledge / exchange-rate / how-to-earn-money questions
  if (MONEY_INFO_OR_HOWTO_RE.test(cleaned)) {
    return null;
  }

  const hasAskAction = MONEY_ASK_ACTION_RE.test(cleaned);
  const hasDirectLoan = DIRECT_LOAN_ASK_RE.test(cleaned);

  // If the sender is telling you THEY sent/hold money for YOU (and not asking for a loan/send), don't trigger
  if (SENDER_GIVING_MONEY_RE.test(cleaned) && !hasAskAction && !hasDirectLoan) {
    return null;
  }

  const hasMoneyNoun = MONEY_NOUN_RE.test(cleaned);
  const isShortDirectMoneyAsk = SHORT_DIRECT_MONEY_ASK_RE.test(cleaned);

  if (hasDirectLoan || (hasMoneyNoun && hasAskAction) || isShortDirectMoneyAsk) {
    return input.userGender === 'female'
      ? 'Ma hayo wll, hadda ma heli karo'
      : 'Ma hayo sxb, hadda ma heli karo';
  }

  return null;
}
