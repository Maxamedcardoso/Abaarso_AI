export type AdvisorIntent =
  | 'academic'
  | 'programming'
  | 'homework'
  | 'motivation'
  | 'privacy_forget'
  | 'help'
  | 'greeting'
  | 'creator'
  | 'owner_inquiry'
  | 'gibberish'
  | 'general';

export interface ClassifiedIntent {
  intent: AdvisorIntent;
  confidence: number;
  tags: string[];
}

export class IntentClassifier {
  public static isGibberish(text: string): boolean {
    const clean = text.trim().toLowerCase();
    if (clean.length === 0) return true;
    if (clean.length > 25) return false;

    // Messages containing ANY emoji (😂, ❤️, 👍, 🔥, 😭, 🤒, etc.) are real conversational signals — NEVER gibberish!
    if (/\p{Extended_Pictographic}/u.test(clean)) return false;

    // Real everyday Somali & English texting laughs/reactions/slang (kk, kkkk, hhh, hmm, wll, wlhi, sxp, hye, mcn, etc.)
    const naturalSlangRegex = /^(?:k{2,}|h{2,}|m{2,}|a{2,}|o{2,}|e{2,}|h+m+|m+h+m+|o+k+|w+l+h+i*|w+l+a*|w+l+o+|s+x+[bp]o*|h+y+e*|m+c+n+k*|b+l+|m+x+a+|w+r+y*a*|s+d+e+|a+l+x+m*|a+l+h+|i+n+s+h+|m+s+h+a*|c+j+b+|t+h+x+|t+n+x+|p+l+[sz]+|b+r+b+|d+m+|g+[mn]|i+d+k+|n+v+m+|o+m+g+|w+t+f+|f+r+|n+g+l+|t+b+h+|t+y+|y+w+|n+p+|y+e+|y+a+|y+u+p+|n+a+h+|s+c+w+|a+s+c+|w+c+s+|n+n+k+h+)$/i;
    if (naturalSlangRegex.test(clean)) return false;

    // Punctuation/symbols only without emojis (e.g. "...", "???", ";;--")
    if (/^[^\p{L}\p{N}]+$/u.test(clean)) return true;

    // Single repeated letter (e.g. "j", "jj", "jjj", "g", "ggg", "zzz") — excludes natural laughs handled above
    if (/^(.)\1*$/.test(clean) && clean.length <= 15) {
      if (clean === 'a' || clean === 'i' || clean === 'u' || clean === 'o' || clean === 'k' || clean === 'y' || clean === 'n') return false;
      return true;
    }

    // Short consonant-only string with no vowels (e.g. "jj", "ggg", "hjk", "sdfg", "bcdf", "zzz")
    if (clean.length >= 2 && clean.length <= 8 && !/[aeiouy]/i.test(clean)) {
      const allowedShort = new Set([
        'wcs', 'asc', 'scw', 'nnkh', 'sxb', 'sxp', 'sxbo', 'wll', 'wlo', 'wlla', 'wlhi', 'wllhi',
        'hye', 'mcn', 'bll', 'bl', 'wr', 'wry', 'mxa', 'sde', 'cjb', 'alx', 'alxm', 'alh', 'msh',
        'kk', 'kkk', 'kkkk', 'hhh', 'hmm', 'mhm', 'pls', 'plz', 'thx', 'tnx', 'brb', 'dm', 'gm', 'gn',
        'idk', 'nvm', 'omg', 'wtf', 'fr', 'ngl', 'tbh', 'ty', 'yw', 'np', 'bro', 'js', 'ai', 'ok', 'cv', 'tv', 'dj',
      ]);
      if (!allowedShort.has(clean)) {
        return true;
      }
    }

    // Common keyboard home-row mash patterns (e.g. "asdf", "asdfgh", "zxcvb", "qwer", "teeddf")
    const mashPatterns = [
      /^asdf/i,
      /^zxcv/i,
      /^qwer/i,
      /^hjkl/i,
      /^teeddf/i,
      /^kjkj/i,
      /^fghj/i,
    ];
    if (mashPatterns.some(p => p.test(clean))) {
      return true;
    }

    return false;
  }

  public static classify(text: string): ClassifiedIntent {
    const lower = text.toLowerCase().trim();

    // 0. Gibberish & Keyboard Smash Guard ("jj", "ggg", "teeddf", "asdfgh", ".....")
    // Prevents burning daily Gemini AI quota on random key presses and test spam!
    if (IntentClassifier.isGibberish(lower)) {
      return { intent: 'gibberish', confidence: 0.99, tags: ['gibberish', 'spam_guard'] };
    }

    // 1. Privacy / Right-to-be-Forgotten commands
    if (
      lower === '!tirtir' ||
      lower === '!clear' ||
      lower.includes('tirtir taariikhdayda') ||
      lower.includes('delete my history') ||
      lower.includes('clear my data') ||
      lower.includes('isoo tirtir xogta')
    ) {
      return { intent: 'privacy_forget', confidence: 0.99, tags: ['privacy', 'gdpr'] };
    }

    // 2. Help commands
    if (lower === '!help' || lower === '!caawi' || lower === 'help' || lower === 'caawimaad') {
      return { intent: 'help', confidence: 0.95, tags: ['system'] };
    }

    // 3. Creator / Author questions ("Yaa ku sameeyey?", "Who created you?", "Halkee buu joogaa?")
    const isCreatorQuery = /(yaa\s+(ku\s+)?(sameey[aey]|dhis[ay]|abuur[ay]|furt[ay])|kumaa\s+(ku\s+)?(sameey[aey]|dhis[ay])|who\s+(created|made|built|programmed|developed)\s+you|who\s+is\s+your\s+(creator|developer|maker|author|owner)|yaa\s+iska\s*leh|yaa\s+sameeyay\s+(cardoso|bot)|yaa\s+dhisay\s+(cardoso|bot)|(halkee?|meelkee?|halkuu|xaggee|xagguu)\s+(buu\s+|uu\s+)?(joogaa?|deggan\s*yahay|ku\s*nool\s*yahay)|where\s+(does|is)\s+(he|mohamed|the\s+creator)\s+(live|located|stay))/i.test(lower);
    if (isCreatorQuery) {
      return { intent: 'creator', confidence: 0.98, tags: ['creator', 'developer'] };
    }

    // 3.5. WhatsApp Owner inquiries ("Qofkii WhatsApp-ka lahaa aaway?", "Ninkii lambarka lahaa aaway?", "Owner-ka aaway?", etc.)
    const isOwnerQuery = /(?:qofki[ti]\s+(?:whatsapp(?:-?ka)?|lambark?a|number(?:-?ka)?|phone(?:-?ka)?|telefoonka)\s+lahaa(?:\s+(?:aaway|mee[hd]?|xaggee|halkee|ma\s+joogaa))?|(?:ninkii|qofkii|ruuxii)\s+(?:lambarka|number(?:-?ka)?)\s+lahaa(?:\s+(?:aaway|mee[hd]?|xaggee|halkee|ma\s+joogaa))?|owner(?:-?k[aiei])?(?:\s+(?:lambarka|number(?:-?ka)?|whatsapp(?:-?ka)?))?\s*(?:aaway|mee[hd]?|where|ma\s+joogaa)|(?:qofkii|ninkii)\s+lambarka\s+(?:aaway|mee[hd]?|ma\s+joogaa)|yaa\s+(?:leh|iska\s*leh|haya|maamul[aey]|haysta)\s+(?:lambark?a|number(?:-?kan?)?|whatsapp(?:-?kan?)?)|(?:number(?:-?kan?)?|lambark?a)\s+yaa\s+(?:leh|iska\s*leh|haya)|where\s+is\s+the\s+owner|who\s+(?:is\s+the\s+owner|owns\s+this\s+number|owns\s+this\s+phone|owns\s+this\s+whatsapp)|is\s+the\s+owner\s+(?:here|around)|whose\s+(?:number|phone|whatsapp)\s+is\s+this|qofkii\s+number\s+lahaa\s+aaway)/i.test(lower);
    if (isOwnerQuery) {
      return { intent: 'owner_inquiry', confidence: 0.98, tags: ['owner', 'whatsapp_manager'] };
    }

    // 4. Pure Greetings — Somali & English casual greetings (all common variants)
    const cleanGreeting = lower.replace(/[^a-z0-9\s]/g, '').trim();
    const isPureGreeting = /^(asc|wcs|salaam|salaan|assalaamu\s*calaykum|assalamu\s*alaykum|hello|hi|hey|ii?\s*waran|iwaran|iska\s*warr?an|iskawarr?an|sidee?d?\s*tahay|see\s*tahay|maxaa?\s*cusub|nabad(\s*miyaa?)?|how\s+are\s+you|good\s+(morning|afternoon|evening)|howdy|wassup|whats?\s*up)(\s+(sxb|wll|walaal|saaxiib|saaxib|sxbo|abwaan|ai|cardoso|dhammaan|guys|there|man|bro))*$/i.test(cleanGreeting);
    if (isPureGreeting) {
      return { intent: 'greeting', confidence: 0.98, tags: ['greeting'] };
    }

    // 4. Programming keywords (tagging only)
    const progKeywords = [
      'python', 'javascript', 'js', 'react', 'node', 'nodejs', 'flutter', 'dart',
      'html', 'css', 'sql', 'database', 'koodh', 'code', 'error', 'bug', 'loop',
      'function', 'variable', 'array', 'api', 'class', 'github', 'debug', 'git',
      'frontend', 'backend', 'syntax', 'terminal', 'compile', 'exception',
    ];
    const progMatches = progKeywords.filter(k => lower.includes(k));
    if (progMatches.length > 0) {
      return { intent: 'programming', confidence: Math.min(0.95, 0.7 + (progMatches.length * 0.1)), tags: progMatches };
    }

    // 5. Homework keywords (tagging only)
    const hwKeywords = [
      'homework', 'howl-guri', 'shaqo-guri', 'suaal', 'exercise', 'assignment',
      'quiz', 'problem', 'solve', 'calculate', 'xisaabi', 'jawaab', 'answer this',
      'ii xalli', 'suaashan', 'question',
    ];
    const hwMatches = hwKeywords.filter(k => lower.includes(k));
    if (hwMatches.length > 0) {
      return { intent: 'homework', confidence: Math.min(0.95, 0.65 + (hwMatches.length * 0.1)), tags: hwMatches };
    }

    // 6. Academic advice keywords (tagging only)
    const academicKeywords = [
      'imtixaan', 'exam', 'test', 'study', 'baro', 'jaamacad', 'university', 'iskuul',
      'schedule', 'jadwal', 'time management', 'waqti', 'maareyn', 'revision',
      'semester', 'major', 'kulliyad', 'gpa', 'degree', 'degree course',
    ];
    const academicMatches = academicKeywords.filter(k => lower.includes(k));
    if (academicMatches.length > 0) {
      return { intent: 'academic', confidence: Math.min(0.95, 0.7 + (academicMatches.length * 0.1)), tags: academicMatches };
    }

    // 7. Motivation & wellbeing keywords
    const motivationKeywords = [
      'dhiirigelin', 'motivation', 'caajis', 'quus', 'stress', 'tired', 'daallan',
      'walwal', 'anxiety', 'worried', 'hopeless', 'encouragement', 'dhiiri-geli',
      'kalsoni', 'confidence', 'bilaabid', 'burnout',
    ];
    const motMatches = motivationKeywords.filter(k => lower.includes(k));
    if (motMatches.length > 0) {
      return { intent: 'motivation', confidence: Math.min(0.95, 0.7 + (motMatches.length * 0.1)), tags: motMatches };
    }

    return { intent: 'general', confidence: 0.5, tags: [] };
  }
}
