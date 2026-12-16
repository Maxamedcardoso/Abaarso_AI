/**
 * Technical Vocabulary Dictionary: English to Simple Somali Explanations
 * Designed to bridge technical concepts for Somali-speaking learners.
 */

export interface TechnicalTermExplanation {
  term: string;
  somaliName: string;
  simpleExplanation: string;
  practicalExample: string;
}

export const TECHNICAL_GLOSSARY: Record<string, TechnicalTermExplanation> = {
  variable: {
    term: 'Variable',
    somaliName: 'Wax-bedelme / Weel Xogeed',
    simpleExplanation: 'Waa sida sanduuq ama weel aad magac u bixisay oo aad xog ku kaydiso si aad dib ugu isticmaasho una bedesho markii loo baahdo.',
    practicalExample: 'Tusaale: age = 20 (Sanduuqa "age" waxaa ku jira lambarka 20).',
  },
  function: {
    term: 'Function',
    somaliName: 'Shaqo-qabte / Hab-fulineed',
    simpleExplanation: 'Waa koox tilmaamo ama amarro ah oo leh hal magac. Markasta oo aad magaceeda wacdo, shaqadaas ayey si toos ah kuu qabataa adigoon koodhkii dib u qorin.',
    practicalExample: 'Tusaale: def salaam(): print("Asc walaal") — mar kasta oo aad tiraahdo salaam() waxay daabacaysaa salaanta.',
  },
  loop: {
    term: 'Loop',
    somaliName: 'Ku-celcelin / Soo-noqnoqosho',
    simpleExplanation: 'Waa amar koodhka ku celceliya tiro go’an ama inta shardi gaar ahi run ka yahay, adigoo ka badbaadaya inaad koodhka 100 jeer gacanta ku qorto.',
    practicalExample: 'Tusaale: for i in range(5) — wuxuu shaqada ku celinayaa 5 jeer.',
  },
  array: {
    term: 'Array / List',
    somaliName: 'Liis / Saf Xogeed',
    simpleExplanation: 'Waa hal weel oo xog badan oo isku xigta lagu kaydiyo, iyadoo xog kasta lagu heli karo lambarka booskeeda (index) oo ka bilaabma 0.',
    practicalExample: 'Tusaale: arday = ["Ali", "Hodan", "Farah"].',
  },
  database: {
    term: 'Database',
    somaliName: 'Kaydka Xogta',
    simpleExplanation: 'Waa nidaam xisaabiyeed si habaysan oo sugan u kaydiya xogta barnaamijka (sida magacyada, siraha, iyo natiijooyinka) si loogu kaydiyo loona helo xitaa marka kombuyuutarku damo.',
    practicalExample: 'Tusaale: SQLite, PostgreSQL, ama MySQL.',
  },
  api: {
    term: 'API (Application Programming Interface)',
    somaliName: 'Buundo Xiriirisa Barnaamijyada',
    simpleExplanation: 'Waa buundo ama dilaal u oggolaanaya laba barnaamij oo kala duwan inay si nabadgelyo leh xog isu weydaarsadaan.',
    practicalExample: 'Tusaale: Sida CARDOSO AI u weydiisto xogta maskaxda Google Gemini.',
  },
  async: {
    term: 'Asynchronous / Async',
    somaliName: 'Hawl-wadaag Waqti-madax-bannaan',
    simpleExplanation: 'Waa hab u ogolaanaya barnaamijka inuu shaqooyin kale qabto inta uu sugayo xog ka imaanaysa internet-ka ama kaydka, halkii uu koodhku dhan istaagi lahaa.',
    practicalExample: 'Tusaale: fetch() ama async/await JavaScript-ka.',
  },
  recursion: {
    term: 'Recursion',
    somaliName: 'Shaqo Is-wacaysa',
    simpleExplanation: 'Waa function shaqadiisa ku dhammaystira isagoo nafsaddiisa dib u wacaya ilaa xaalad joogsi (base condition) laga gaaro.',
    practicalExample: 'Tusaale: Xisaabinta Factorial (5! = 5 * 4!).',
  },
  algorithm: {
    term: 'Algorithm',
    somaliName: 'Hab-xisaabeed / Tallaabooyin Xallineed',
    simpleExplanation: 'Waa tallaabooyin isxiga oo cad kuwaas oo loo raaco xallinta dhibaato gaar ah ama gaaridda natiijo go’an.',
    practicalExample: 'Tusaale: Cuntada sida loo karsado oo kale, tallaabo 1 ilaa dhammaad.',
  },
  debugging: {
    term: 'Debugging',
    somaliName: 'Khalad-raadinta iyo Saxidda Koodhka',
    simpleExplanation: 'Waa habka aad u baarto sababta koodhkaagu u shaqayn waayey, aad u hesho khaladka (bug), kadibna aad u saxdo.',
    practicalExample: 'Tusaale: Akhrinta fariinta error-ka iyo baaritaanka line-ka uu ku yaal.',
  },
};

/**
 * Common Somali Slang, Contractions and Conversational Normalization
 */
export const SOMALI_SLANG_MAP: Record<string, string> = {
  'asc': 'Assalaamu Calaykum',
  'wcs': 'Wa Calaykum Salaam',
  'sxb': 'saaxiib',
  'sxp': 'saaxiib',
  'sxbo': 'saaxiibayaal',
  'wll': 'walaal',
  'wlla': 'walaal',
  'wlo': 'walaalo',
  'i caawi': 'fadlan wax i bar ama i caawi',
  'iga caawi': 'fadlan i caawi',
  'ii sharax': 'ii faahfaahi',
  'ii sheeg': 'ii sheeg',
  'ma garanayo': 'ma fahmin',
  'ma fahmin': 'wax faham ah kama haysto',
  'see tahay': 'sidee tahay',
  'see tahy': 'sidee tahay',
  'sideed tahay': 'sidee tahay',
  'khayr': 'khayr Allaha ku siiyo',
  'waxan': 'waxaan',
  'waxaan raba': 'waxaan rabaa',
  'waxan raba': 'waxaan rabaa',
  'manta': 'maanta',
  'maxa': 'maxaa',
  'maxaad': 'maxaad',
  'waayahay': 'waayahay',
  'haye': 'haye',
  'ii waran': 'ii waran',
  'iwaran': 'ii waran',
  'iska warran': 'iska warran',
  'maxaa cusub': 'maxaa cusub',
  'maanta maxaa': 'maanta maxaa',
  'xalay': 'xalay',
  'shalay': 'shalay',
  'berri': 'berri',
  'sacado': 'saacado',
  'daqiiqad': 'daqiiqo',
  'pls': 'fadlan',
  'plz': 'fadlan',
  'tnx': 'mahadsanid',
  'thx': 'mahadsanid',
};

/**
 * Light spelling / informal Somali normalization for better AI understanding.
 * Does not rewrite the user's message for display — used as AI context aid.
 */
export function normalizeSomaliSpelling(text: string): string {
  let out = text;
  const fixes: Array<[RegExp, string]> = [
    [/\bwaxan\b/gi, 'waxaan'],
    [/\braba\b(?!\w)/gi, 'rabaa'],
    [/\btahy\b/gi, 'tahay'],
    [/\bsee\s+tahy\b/gi, 'sidee tahay'],
    [/\bhadii\b/gi, 'haddii'],
    [/\blaakin\b/gi, 'laakiin'],
    [/\bmaxa\b/gi, 'maxaa'],
    [/\biwaran\b/gi, 'ii waran'],
    [/\biskawarran\b/gi, 'iska warran'],
    [/\bsuaal\b/gi, 'su\'aal'],
    [/\bfaahfaah\b/gi, 'faahfaahi'],
    [/\biga\s+caawi\b/gi, 'i caawi'],
  ];
  for (const [re, rep] of fixes) {
    out = out.replace(re, rep);
  }
  return out;
}

/**
 * Post-process AI Somali replies: strip robotic / poorly translated English-Somali.
 */
export function polishSomaliReply(text: string): string {
  if (!text || text.trim().length < 2) return text;

  let out = text;

  // Remove common robotic openers / canned AI Somali & customer-support closers
  const roboticPatterns: Array<[RegExp, string]> = [
    [/^Waxaan ahay CARDOSO AI[^.!?\n]*[.!?]?\s*/i, ''],
    [/^Waxaan ahay caqli macmal ah[^.!?\n]*[.!?]?\s*/i, ''],
    [/^Sida ku cad xogtayda[^.!?\n]*[.!?]?\s*/i, ''],
    [/^Maxaan kugu caawin karaa(?:\s+maanta)?\??\s*/i, ''],
    [/^Sideen kuu caawin karaa(?:\s+maanta)?\??\s*/i, ''],
    [/^Waan diyaar u ahay inaan ku caawiyo[^.!?\n]*[.!?]?\s*/i, ''],
    [/\s*Haddii aad qabto su['’]?aalo kale(?:\s+oo\s+dheeraad\s+ah)?,?\s*fadlan\s+i\s+weydii[.!😊✨]*$/i, ''],
    [/\s*Maxaan\s+(?:kale\s+oo\s+aan\s+)?kugu\s+caawin\s+karaa(?:\s+maanta)?\??\s*[😊✨]*$/i, ''],
    [/\bAdigichi\b/gi, 'Adiguna'],
    [/\bWaan ahay diyaar inaan ku caawiyo\b/gi, 'Haye wll'],
    [/\bBased on (my|the) (knowledge|information)\b/gi, ''],
    [/\bAs an AI\b/gi, ''],
    [/\bI am an AI assistant\b/gi, ''],
  ];

  for (const [re, rep] of roboticPatterns) {
    out = out.replace(re, rep);
  }

  // Collapse excessive blank lines
  out = out.replace(/\n{3,}/g, '\n\n').trim();
  return out;
}

/**
 * Deterministic Somali gender-safety sanitizer:
 * 1. ALWAYS removes/replaces "ninyahow" / "niyow" / "ninyow" / "nin yahow" / "nin yahoow" across ALL replies
 *    so a woman/girl is NEVER called "niyow" or "ninyahow" even if the LLM slips.
 * 2. When `gender` is `'female'` or `'unknown'`, ALSO neutralizes male-only vocatives
 *    (`sxb`, `sxp`, `bro`, `dude`, `waar sxb`, `war sxb`, `nin rag ah`) into warm respectful Somali
 *    (`abaayo` for confirmed female, `walaal` for unknown).
 * 3. When `gender` is `'male'`, strips accidental `'abaayo'` -> `'walaal'`.
 */
export function sanitizeGenderedSomaliReply(
  text: string,
  gender: 'male' | 'female' | 'unknown' = 'unknown'
): string {
  if (!text || text.trim().length < 2) return text;
  const safeTerm = gender === 'female' ? 'walaal' : 'walaal';
  const femaleVoc = gender === 'female' ? 'abaayo' : 'walaal';

  let out = text;

  // 1. Universally eliminate ALL variants of "ninyahow" / "niyow" / "ninyow" / "nin yahow" / "nin yahoow"
  out = out.replace(
    /\b(?:waa?r\s+)?(?:nin[\s-]*yaho+w|nin[\s-]*yo+w|niyo+w|niyaho+w)\b/gi,
    (_m, offset) => (offset === 0 ? (gender === 'female' ? 'Walaal' : 'Walaal') : safeTerm)
  );

  // 2. For female or unknown gender: NEVER allow male-only vocatives ("sxb", "bro", "nin rag ah", "waar ...", "doqonoow", "beenlow", etc.)
  if (gender === 'female' || gender === 'unknown') {
    out = out.replace(/\b(?:waa?r)\s+(?:sxb|sxp|bro|dude|walaal|wll)\b/gi, femaleVoc);
    out = out.replace(/\bnin\s+rag\s+ah\b/gi, 'qof fiican');
    out = out.replace(/\b(?:sxb|sxp|sxbo|saaxiibow)\b/gi, femaleVoc);
    out = out.replace(/\b(?:bro|dude)\b/gi, safeTerm);
    if (gender === 'female') {
      out = out
        .replace(/\bdoqon(?:yaho+w|yo+w|o+w)\b/gi, 'doqonyahay')
        .replace(/\bbeen(?:lo+w|alyo+w)\b/gi, 'beenlay')
        .replace(/\bquruxlo+w\b/gi, 'quruxlay')
        .replace(/\bmacaano+w\b/gi, 'macaanto')
        .replace(/\bxabiibi+\b/gi, 'xabiibti')
        .replace(/\baboowe\b/gi, 'macaanto');
    }
  } else if (gender === 'male') {
    // Never accidentally call a confirmed man "abaayo" or female-only vocatives
    out = out
      .replace(/\babaayo(?:\s+macaan)?\b/gi, 'walaal')
      .replace(/\bdoqon(?:yahay|e+y)\b/gi, 'doqonyahow')
      .replace(/\bbeen(?:lay|le+y)\b/gi, 'beenlow')
      .replace(/\bqurux(?:lay|le+y)\b/gi, 'quruxlow')
      .replace(/\bmacaanto+y?\b/gi, 'macaanow')
      .replace(/\bxabiibti+\b/gi, 'xabiibi');
  }

  // Clean up accidental double/adjacent vocatives ("walaal walaal", "walaal abaayo", "walaal sxb") and spacing
  out = out
    .replace(/\b(walaal|wll|abaayo|sxb)\s+\1\b/gi, '$1')
    .replace(/\b(?:walaal|wll)\s+(abaayo|sxb)\b/gi, '$1')
    .replace(/\b(abaayo|sxb)\s+(?:walaal|wll)\b/gi, '$1')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,!?.،؟])/g, '$1')
    .trim();

  return out;
}

/**
 * Strict Somali gender-agreement guard for Safa (female) <-> Mohamed (male) romance/banter mode.
 * Guarantees Mohamed (speaking in Muuse's male voice) NEVER addresses Safa with male vocatives
 * ("doqonoow", "doqonyahow", "beenlow", "xabiibi", "boqor", "macaanow", "sxb", "man"), and
 * Safa (speaking in Ubax's female voice) NEVER addresses Mohamed with female vocatives
 * ("doqonyahay", "beenlay", "xabiibti", "boqorad", "macaanto", "abaayo").
 */
export function enforceRomanceGenderSomali(text: string, speakerPersona: 'safa' | 'mohamed'): string {
  if (!text || text.trim().length < 2) return text;
  let out = text;

  if (speakerPersona === 'mohamed') {
    // Mohamed (MAN) talking to Safa (WOMAN) — strictly feminine vocatives only!
    out = out
      .replace(/\b(?:waa?r\s+)?(?:nin[\s-]*yaho+w|nin[\s-]*yo+w|niyo+w|niyaho+w)\b/gi, 'macaanto')
      .replace(/\bdoqon(?:yaho+w|yo+w|o+w)\b/gi, 'doqonyahay')
      .replace(/\bnacas(?:yaho+w|yo+w|o+w)\b/gi, 'doqonyahay')
      .replace(/\bbeen(?:lo+w|alyo+w|ale)\b/gi, 'beenlay')
      .replace(/\bquruxlo+w\b/gi, 'quruxlay')
      .replace(/\bfaanlo+w\b/gi, 'faanlay')
      .replace(/\bkibirlo+w\b/gi, 'kibirlay')
      .replace(/\b(?:macaano+w|mcno+w|mcn)\b/gi, 'macaanto')
      .replace(/\bboqoro+w\b/gi, 'boqorad')
      .replace(/\bboqor\b/gi, 'boqorad')
      .replace(/\bxabiibi+(?:gayga)?\b/gi, 'xabiibti')
      .replace(/\baboowe(?:\s+macaan)?\b/gi, 'macaanto')
      .replace(/\bgacaliye(?:hayga)?\b/gi, 'gacaliso')
      .replace(/\bgeesiyo+w\b/gi, 'quruxlay')
      .replace(/\binaadeero+w\b/gi, 'quruxlay')
      .replace(/\bwiilyaho+w\b/gi, 'gabadhyahay')
      .replace(/\b(?:sxb|sxp|sxbo|saaxiibow|saaxiib|bro|dude|man)\b/gi, 'macaanto')
      .replace(/\b(?:walaal|wll|wlo)\b/gi, 'macaanto');
  } else {
    // Safa (WOMAN) talking to Mohamed (MAN) — strictly masculine vocatives only!
    out = out
      .replace(/\b(?:waa?r\s+)?(?:nin[\s-]*yaho+w|nin[\s-]*yo+w|niyo+w|niyaho+w)\b/gi, 'macaanow')
      .replace(/\bdoqon(?:yahay|e+y)\b/gi, 'doqonyahow')
      .replace(/\bnacas(?:yahay|e+y)\b/gi, 'doqonyahow')
      .replace(/\bbeen(?:lay|le+y)\b/gi, 'beenlow')
      .replace(/\bqurux(?:lay|le+y)\b/gi, 'quruxlow')
      .replace(/\bfaan(?:lay|le+y)\b/gi, 'faanlow')
      .replace(/\bkibir(?:lay|le+y)\b/gi, 'kibirlow')
      .replace(/\bindha[\s-]*deeralay\b/gi, 'quruxlow')
      .replace(/\b(?:macaanto+y?|macaane+y|mcnto|mcn)\b/gi, 'macaanow')
      .replace(/\bboqorad(?:dayda|da)?\b/gi, 'boqor')
      .replace(/\bxabiibti+(?:gayda|dayda)?\b/gi, 'xabiibi')
      .replace(/\babaayo(?:\s+macaan)?\b/gi, 'macaanow')
      .replace(/\bgacaliso(?:dayda)?\b/gi, 'gacaliye')
      .replace(/\bgacalisadayda\b/gi, 'gacaliyahayga')
      .replace(/\b(?:gabadhyahay|gabaryahay|gabareey)\b/gi, 'wiilyahow')
      .replace(/\b(?:sxb|sxp|walaal|wll|wlo)\b/gi, 'macaanow');
  }

  return out
    .replace(/\b(macaanto|macaanow|quruxlay|quruxlow|doqonyahay|doqonyahow)\s+\1\b/gi, '$1')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,!?.،؟])/g, '$1')
    .trim();
}

/**
 * Respectful Somali gender & register guard for Islamic teacher/student study mode (!botchat diin).
 * Blocks accidental romance/flirt vocatives and ensures male/female teacher titles match the peer's gender.
 */
export function sanitizeDiinSomaliReply(text: string, peerGender: 'male' | 'female' | 'unknown'): string {
  if (!text || text.trim().length < 2) return text;
  let out = sanitizeGenderedSomaliReply(text, peerGender);

  // Strip any accidental flirt/romance/slang terms from Islamic study dialogue
  out = out.replace(
    /\b(?:macaanto+y?|macaane+y|macaano+w|mcnto|mcno+w|mcn|quruxlay|quruxlow|xabiibi+(?:gayga)?|xabiibti+(?:dayda|gayda)?|gacaliso(?:dayda)?|gacaliye(?:hayga)?|boqorad|doqonyahay|doqonyahow|doqonow|doqonoow|beenlay|beenlow|faanlay|faanlow|aboowe)\b/gi,
    'walaal'
  );

  if (peerGender === 'female') {
    out = out
      .replace(/\bustaad(?:ow)?\b/gi, 'macallimad')
      .replace(/\bmacall?inow\b/gi, 'macallimad')
      .replace(/\bsheekhow\b/gi, 'macallimad')
      .replace(/\bardayow\b/gi, 'walaal');
  } else if (peerGender === 'male') {
    out = out
      .replace(/\bmacall?imad(?:ay)?\b/gi, 'macallin')
      .replace(/\bustaadad\b/gi, 'ustaad')
      .replace(/\bardayad(?:ay)?\b/gi, 'walaal');
  }

  return out
    .replace(/\b(walaal|macallin|macallimad|ustaad)\s+\1\b/gi, '$1')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,!?.،؟])/g, '$1')
    .trim();
}

/**
 * Looks up technical terms mentioned in user input to provide instant Somali clarifications.
 */
export function findTechnicalTermsInText(text: string): TechnicalTermExplanation[] {
  const lower = text.toLowerCase();
  const found: TechnicalTermExplanation[] = [];

  for (const [key, explanation] of Object.entries(TECHNICAL_GLOSSARY)) {
    const regex = new RegExp(`\\b${key}\\b`, 'i');
    if (regex.test(lower)) {
      found.push(explanation);
    }
  }

  return found;
}

export interface GreetingContext {
  userName?: string;
  userGender?: 'male' | 'female' | 'unknown';
  roleCategory?: 'personal' | 'business' | 'education';
  businessName?: string;
  isReturning?: boolean;
}

/**
 * Checks whether a message is a pure Islamic / Somali greeting that deserves
 * an instant scripted reply instead of sending it through the AI engine.
 * Adapts warmly to known person names, gender, returning status, and bot role.
 */
export function detectInstantGreetingReply(text: string, context?: GreetingContext): string | null {
  const t = text.trim().toLowerCase().replace(/[.!،؟?،\s]+/g, ' ').trim();

  const firstName = context?.userName ? context.userName.split(/\s+/)[0]?.trim() : undefined;
  const nameTag = firstName && firstName.length >= 2 && !/^\d+$/.test(firstName) ? ` ${firstName}` : '';
  const politeTerm = context?.userGender === 'female' ? 'abaayo' : context?.userGender === 'male' ? 'sxb' : 'wll';
  const brand = context?.businessName?.trim();

  const pick = (arr: string[]) => arr[Math.floor(Math.random() * arr.length)];

  // Role-tailored ultra-short natural WhatsApp greetings across Personal, Business (Ganacsi) & Education (Waxbarasho)
  if (context && !/^(s[\s.]*c[\s.]*w|scw|sallallahu|calayhi\s*salaatu|nnkh)/i.test(t)) {
    const isGoodbye = /^(?:macasalaam[ao]|macasalaama|nabad[\s-]?gelyo|is\s*arag\s*dambe|ha\s*isku\s*aragno|bye+|goodbye|good\s*bye|bye\s*bye|ok\s*bye|okay\s*bye|haye\s*bye|hye\s*bye|haye\s*nabad[\s-]?gelyo|hye\s*nabad[\s-]?gelyo|haye\s*macasalaam[ao]|hye\s*macasalaam[ao])(?:\s+(?:sxb|sxp|wll|walaal|walaalo|abaayo|abti|inaadeer|saaxiib|bro))?[.!👋]*$/i.test(t);
    if (isGoodbye) {
      return pick(['Nabad gelyo 👋', 'Haye 👋', 'Macasalaama']);
    }

    const optVocative = '(?:\\s+(?:sxb|sxp|wll|wlo|walaal|walaalo|abaayo|saaxiib|bro|abti|inaadeer))?';
    const isIslamicSalam = new RegExp(
      `^(?:assalaamu?\\s*calaykum|asalamu?\\s*calaykum|a[\\s.]*s[\\s.]*c|asc|salaam(?:u?\\s*(?:calaykum)?)?|al[\\s-]?salaam[\\s-]?calaykum|alsalamu\\s+alaykum)(?:\\s+warahmatullahi(?:\\s+wabarakaatuh)?)?${optVocative}$`,
      'i'
    ).test(t);
    const isSalamPlusCheckin = new RegExp(
      `^(?:assalaamu?\\s*calaykum|asalamu?\\s*calaykum|a[\\s.]*s[\\s.]*c|asc|salaam)${optVocative}\\s+(?:iska\\s*warr?an|iskawarr?an|iska\\s*wrn|ii?\\s*warr?an|iwaran|iwrn|sidee?d?\\s*tahay|see\\s*tahy|see\\s*tahay|nabad\\s*miyaa)${optVocative}$`,
      'i'
    ).test(t);
    const isSomaliCheckin = new RegExp(
      `^(?:iska\\s*warr?an|iskawarr?an|iska\\s*wrn|warr?an|ii?\\s*warr?an|iwaran|iwrn|sidee?d?\\s*tahay|see\\s*tahy|see\\s*tahay|nabad\\s*miyaa)${optVocative}$`,
      'i'
    ).test(t);
    const isEnglishHi = /^(?:hi+|hey+|hello+|helo|howdy)(?:\s+(?:there|bro|man|dude))?[.!]?$/i.test(t);

    if (context.roleCategory === 'business' && brand) {
      if (isSalamPlusCheckin) {
        return pick([
          `Wcs${nameTag}, alx. Waa ${brand}, maxaad rabtay ${politeTerm}?`,
          `Wcs, alx waa nabad. Waa ${brand}, bal maxaa alaab ah oo aad eegaysay?`,
        ]);
      }
      if (isIslamicSalam) {
        return pick([
          `Wcs${nameTag}, waa ${brand} — maxaa alaab ah oo aad eegaysay ${politeTerm}?`,
          `Wcs${nameTag}, waa ${brand}. Bal ii sheeg waxaad rabto`,
        ]);
      }
      if (isSomaliCheckin) {
        return pick([
          `Alx adna? Waa ${brand}, maxaa alaab ah oo aad rabtay ${politeTerm}?`,
          `Alx waa nabad, waa ${brand}. Maxaad raadinaysay?`,
        ]);
      }
      if (isEnglishHi) {
        return pick([
          `Hey${nameTag}, ${brand} here — what are you looking for?`,
          `Hi, ${brand} here. How can we sort you out?`,
        ]);
      }
    }

    if (context.roleCategory === 'education' && brand) {
      if (isSalamPlusCheckin) {
        return pick([
          `Wcs${nameTag}, alx. Waa ${brand}, bal ma koorso mise cashar baad rabtay ${politeTerm}?`,
          `Wcs, alx waa nabad. Waa ${brand}, maxaan kuu hayaa?`,
        ]);
      }
      if (isIslamicSalam) {
        return pick([
          `Wcs${nameTag}, waa ${brand} — ma koorso mise cashar baad rabtay ${politeTerm}?`,
          `Wcs ${politeTerm}, waa ${brand}. Bal ii sheeg`,
        ]);
      }
      if (isSomaliCheckin) {
        return pick([
          `Alx adna? Waa ${brand}, ma koorso mise su'aal waxbarasho baad qabtay ${politeTerm}?`,
          `Alx waa nabad, waa ${brand}. Bal ii sheeg`,
        ]);
      }
      if (isEnglishHi) {
        return pick([
          `Hey${nameTag}, ${brand} here — looking for a course or study help?`,
          `Hi, ${brand} here. What do you need help with?`,
        ]);
      }
    }

    // Personal / Owner mode: 100% real Somali WhatsApp ultra-short texting!
    // "qof asc dhaho wcs kaliya hadho, iwaran hadii dhahana alx adna ha dhaho"
    if (isSalamPlusCheckin) {
      return pick(['Wcs, alx adna?', 'Wcs, nabad adna?']);
    }
    if (isIslamicSalam) {
      return /^asc\b/i.test(t) ? 'Wcs' : pick(['Wcs', 'Wa Calaykum Salaam']);
    }
    if (isSomaliCheckin) {
      return pick(['Alx adna?', 'Alx, adna?', 'Nabad, adna?']);
    }
    if (isEnglishHi) {
      return pick(['Hey', 'Hi', 'Yo']);
    }
  }

  // Fallback ultra-short everyday WhatsApp greetings
  const GREETING_PAIRS: Array<[RegExp, string[]]> = [
    // Saliga Nabiga (SCW - Sallallaahu Calayhi Wasallam) — STRICT: Never reply with WCS!
    [/^(s[\s.]*c[\s.]*w|scw|sallallahu\s*calayhi\s*wasallam|calayhi\s*salaatu\s*wasalaam|nnkh)(\s+(sxb|wll|walaal|nabiga|rasuulka))?$/i,
      ['Sallallaahu Calayhi Wasallam ﷺ', 'SCW ﷺ', 'SCW — Calayhi Salaatu Wasalaam ﷺ']],

    // Combined salam + check-in ("asc sxb iska wrn")
    [/^(?:assalaamu?\s*calaykum|asalamu?\s*calaykum|a[\s.]*s[\s.]*c|asc|salaam)(?:\s+(?:sxb|sxp|wll|wlo|walaal|abaayo|bro))?\s+(?:iska\s*warr?an|iskawarr?an|iska\s*wrn|ii?\s*warr?an|iwaran|iwrn|sidee?d?\s*tahay|see\s*tahy|see\s*tahay)$/i,
      ['Wcs, alx adna?', 'Wcs, nabad adna?']],

    // Islamic greetings ("asc" -> "Wcs")
    [/^(?:assalaamu?\s*calaykum|asalamu?\s*calaykum|a[\s.]*s[\s.]*c|asc|salaam(?:u?\s*(?:calaykum)?)?|al[\s-]?salaam[\s-]?calaykum|alsalamu\s+alaykum)(?:\s+warahmatullahi(?:\s+wabarakaatuh)?)?(?:\s+(?:sxb|sxp|wll|wlo|walaal|abaayo|bro))?$/i,
      ['Wcs']],

    // Reply to wcs
    [/^(?:wa[\s.]*calaykum[\s.]*salaam?|w[\s.]*c[\s.]*s|wcs)(?:\s+warahmatullahi.*)?(?:\s+(?:sxb|wll|walaal))?$/i,
      ['Iwaran?', 'See tahay?', 'Alx, adna?']],

    // Goodbyes / Farewells (ultra-short, zero trailing questions)
    [/^(?:macasalaam[ao]|macasalaama|nabad[\s-]?gelyo|is\s*arag\s*dambe|ha\s*isku\s*aragno|bye+|goodbye|good\s*bye|bye\s*bye|ok\s*bye|okay\s*bye|haye\s*bye|hye\s*bye|haye\s*nabad[\s-]?gelyo|hye\s*nabad[\s-]?gelyo|haye\s*macasalaam[ao]|hye\s*macasalaam[ao])(?:\s+(?:sxb|sxp|wll|walaal|abaayo|abti|inaadeer|saaxiib|bro))?[.!👋]*$/i,
      ['Nabad gelyo 👋', 'Haye 👋', 'Macasalaama']],

    // Somali check-ins ("iwaran" -> "Alx adna?")
    [/^(?:nabad[\s-]?miyaa)$/i,
      ['Alx adna?', 'Nabad, adna?']],

    [/^(?:iska\s*warr?an|iskawarr?an|iska\s*wrn|warr?an|ii?\s*warr?an|iwaran|iwrn|sidee?d?\s*tahay|see\s*tahy|see\s*tahay)(?:\s+(?:sxb|sxp|wll|wlo|walaal|abaayo|bro))?(\?)?$/i,
      ['Alx adna?', 'Alx, adna?', 'Nabad, adna?']],

    // Hi / Hello / Hey
    [/^(?:hi+|hey+|hello+|helo|howdy)(?:\s+(?:there|bro|man))?[.!]?$/i,
      ['Hey', 'Hi', 'Yo']],

    // Somali time-of-day greetings
    [/^(?:subax\s*wanaagsan|subax[\s-]?nabad)$/i,
      ['Subax wanaagsan', 'Subax nabad']],
    [/^(?:galab\s*wanaagsan|galab[\s-]?nabad)$/i,
      ['Galab wanaagsan']],
    [/^(?:habeenimo\s*wanaagsan|habeenkii\s*wanaagsan)$/i,
      ['Habeen wanaagsan']],
  ];

  for (const [pattern, replies] of GREETING_PAIRS) {
    if (pattern.test(t)) {
      // Pick a random reply from the list
      return replies[Math.floor(Math.random() * replies.length)];
    }
  }
  return null;
}

