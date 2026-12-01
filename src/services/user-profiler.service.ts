/**
 * UserProfiler — Extracts personal information the user voluntarily shares
 * (name, occupation, interests) from their messages.
 * All extraction is regex-based, 100% free, no external API calls.
 */
export class UserProfiler {
  /**
   * Extracts the user's first name if they mention it.
   * Handles Somali ("magacaygu waa X") and English ("my name is X") patterns.
   */
  public static extractName(text: string): string | null {
    const patterns = [
      // Somali
      /magacayg[au]\s+(?:waa|waxaa\s+la\s+(?:yidhaa|yiraahdaa|dhahaa))\s+([A-Za-zÀ-ÖØ-öø-ÿ]{2,30})/i,
      /magacayg[au]\s+([A-Za-zÀ-ÖØ-öø-ÿ]{2,30})/i,
      /waxaa\s+la\s+ii?\s+(?:yidhaa|yiraahdaa|dhahaa)\s+([A-Za-zÀ-ÖØ-öø-ÿ]{2,30})/i,
      /waxaa\s+la\s+yidhaa\s+([A-Za-zÀ-ÖØ-öø-ÿ]{2,30})/i,
      /(?:anigu|aniga)\s+waa\s+([A-Za-zÀ-ÖØ-öø-ÿ]{2,30})(?:\.|,|!|\s|$)/i,
      // English
      /my\s+name\s+is\s+([A-Za-zÀ-ÖØ-öø-ÿ]{2,30})/i,
      /(?:call\s+me|i\s+am\s+called|i\s+go\s+by)\s+([A-Za-zÀ-ÖØ-öø-ÿ]{2,30})/i,
      /(?:i'?m|i\s+am)\s+([A-Z][a-z]{1,29})(?:\s|$|,)/,  // "I'm Ahmed" — capitalized name only
    ];

    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match && match[1]) {
        const name = match[1].trim();
        // Filter out common words that are not names
        const stopWords = new Set(['a', 'an', 'the', 'going', 'not', 'just', 'very', 'really', 'student', 'doctor', 'teacher', 'engineer']);
        if (!stopWords.has(name.toLowerCase()) && name.length >= 2) {
          return name.charAt(0).toUpperCase() + name.slice(1);
        }
      }
    }
    return null;
  }

  /**
   * Extracts the user's occupation/profession if they mention it.
   */
  public static extractOccupation(text: string): string | null {
    const patterns = [
      // Somali
      /waxaan\s+ahay\s+([a-zA-ZÀ-ÖØ-öø-ÿ\s]{3,40}?)(?:\.|,|$)/i,
      /shaqadaydu\s+waa\s+([a-zA-ZÀ-ÖØ-öø-ÿ\s]{3,40}?)(?:\.|,|$)/i,
      // English
      /i\s+(?:am\s+a|am\s+an|work\s+as\s+a|work\s+as\s+an|'?m\s+a|'?m\s+an)\s+([a-zA-ZÀ-ÖØ-öø-ÿ\s]{3,40}?)(?:\.|,|$|\s+at\s+)/i,
      /(?:my\s+job|my\s+profession|my\s+career|my\s+work)\s+is\s+([a-zA-ZÀ-ÖØ-öø-ÿ\s]{3,40}?)(?:\.|,|$)/i,
    ];

    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match && match[1]) {
        const occupation = match[1].trim();
        if (occupation.length >= 3 && occupation.length <= 40) {
          return occupation;
        }
      }
    }
    return null;
  }

  /**
   * Merges a new topic/interest keyword into the existing interests string.
   * Keeps the total under 200 characters to avoid bloat.
   */
  public static mergeInterests(existingInterests: string | undefined, newTopics: string[]): string {
    const existing = existingInterests ? existingInterests.split(',').map(s => s.trim()).filter(Boolean) : [];
    const all = [...existing];

    for (const topic of newTopics) {
      const clean = topic.trim().toLowerCase();
      if (clean.length > 1 && !all.some(e => e.toLowerCase() === clean)) {
        all.push(clean);
      }
    }

    // Keep under 200 chars
    let result = all.join(', ');
    while (result.length > 200 && all.length > 1) {
      all.shift(); // remove oldest
      result = all.join(', ');
    }
    return result;
  }

  /**
   * Detects broad topic keywords mentioned in a message for interest tracking.
   */
  public static detectTopics(text: string): string[] {
    const topicMap: Record<string, string> = {
      // Tech
      'python|javascript|java|coding|programming|software|developer|code': 'programming',
      'ai|artificial intelligence|machine learning|robot': 'AI',
      // Science & academia
      'math|xisaab|mathematics|algebra|calculus': 'mathematics',
      'physics|fiziks|chemistry|biology': 'science',
      // Health
      'health|caafimaad|doctor|dhakhtarka|medicine': 'health',
      // Sports
      'football|soccer|basketball|sports|cayaar': 'sports',
      // Business
      'business|business|ganacsi|money|lacag|investment|invest': 'business',
      // Religion
      'quran|quraan|islam|religion|diinta|prayer|salah': 'religion',
      // Travel
      'travel|safar|country|dalka|city': 'travel',
    };

    const detected: string[] = [];
    const lowerText = text.toLowerCase();
    for (const [pattern, topic] of Object.entries(topicMap)) {
      if (new RegExp(pattern, 'i').test(lowerText)) {
        detected.push(topic);
      }
    }
    return detected;
  }

  /**
   * Detects whether the user is male or female from their name or explicit self-identification.
   * Returns 'male' | 'female' | 'unknown'.
   *
   * CRITICAL SOMALI NAMING RULE (Patronymics):
   * Somali full names are `[OwnFirstName] [FatherMaleName] [GrandfatherMaleName]`
   * (e.g., "Safa Mohamed", "Filsan Abdi", "Qamar Hassan").
   * Checking `maleNamesList` on words #2 or #3 FALSELY classifies Somali women as MALE!
   * Therefore:
   * - Only `words[0]` (or `words[1]` after a title like Dr/Eng/Mrs/Ms/Ustaad/Sheekh) can classify MALE.
   * - `Dr` and `Eng` are unisex titles — inspect the given name right after them.
   * - Female names or explicit female markers ("gabadh baan ahay", "nin ma ihi", "hooyo", "ummu", "bintu")
   *   take priority and NEVER fall back to father's male surname.
   * - When uncertain, ALWAYS return `'unknown'` so the bot uses gender-neutral Somali (`walaal`).
   */
  public static detectGender(name?: string, text?: string): 'male' | 'female' | 'unknown' {
    // 1. Check EXPLICIT self-identification in text (not mere address words like 'abaayo ii sheeg')
    if (text) {
      const lowerText = text.toLowerCase();
      // Female self-identification / unambiguous female life cues
      if (
        /\b(gabadh\s+baan\s+ahay|naag\s+baan\s+ahay|dumar\s+baan\s+ahay|anigoo\s+gabadh\s+ah|anigu\s+waxaan\s+ahay\s+(?:gabadh|naag|hooyo|dumar)|waxaan\s+ahay\s+(?:gabadh|naag|hooyo)|nin\s+ma\s+ihi|wiil\s+ma\s+ihi|hablaha\s+baan\s+ka\s+mid\s+ahay|ninkayg[au]|saygayg[au]|i\s+am\s+(?:a\s+)?(?:girl|woman|female|lady|mother|wife)|i'?m\s+(?:a\s+)?(?:girl|woman|female|lady|mother|wife))\b/i.test(
          lowerText
        )
      ) {
        return 'female';
      }
      // Male self-identification
      if (
        /\b(nin\s+baan\s+ahay|wiil\s+baan\s+ahay|anigoo\s+wiil\s+ah|anigoo\s+nin\s+ah|anigu\s+waxaan\s+ahay\s+(?:wiil|nin)|waxaan\s+ahay\s+(?:wiil|nin)|gabadh\s+ma\s+ihi|xaaskayg[au]|i\s+am\s+(?:a\s+)?(?:boy|man|male|guy|husband)|i'?m\s+(?:a\s+)?(?:boy|man|male|guy|husband))\b/i.test(
          lowerText
        )
      ) {
        return 'male';
      }
    }

    // 2. Check name if available (Latin + Arabic script)
    if (name) {
      const rawTrimmed = name.trim();
      if (!rawTrimmed) return 'unknown';

      // Arabic-script first-word check (e.g., "فاطمة محمد" -> female, NOT father's name!)
      const arabicWords = rawTrimmed.split(/\s+/).filter(Boolean);
      if (arabicWords.length > 0) {
        const firstAr = arabicWords[0].replace(/[^\u0600-\u06FF]/g, '');
        if (firstAr && arabicFemaleNamesList.has(firstAr)) return 'female';
        if (firstAr && arabicMaleNamesList.has(firstAr)) return 'male';
      }

      const cleanName = rawTrimmed.toLowerCase().replace(/[^a-z\s]/g, ' ');
      const words = cleanName.split(/\s+/).filter(Boolean);
      if (words.length === 0) return 'unknown';

      // Explicit female prefixes/honorifics (e.g. "Ummu Mohamed", "Bintu Ali", "Hooyo Xaawo", "Mrs Ahmed")
      const femaleTitles = new Set([
        'mrs', 'ms', 'miss', 'sister', 'sis', 'marwo', 'abaayo', 'abayo',
        'hooyo', 'hoyo', 'ummu', 'umm', 'umu', 'bintu', 'bint', 'binti',
        'habo', 'eedo', 'ayeeyo', 'princess', 'queen', 'lady', 'girl', 'hijabi', 'malika',
      ]);
      // Unisex academic/professional titles — NEVER assume male; check the person's own name right after!
      const unisexTitles = new Set(['dr', 'eng', 'prof', 'adv', 'hon', 'macalin', 'macallin', 'teacher', 'coach']);
      // Strictly male-only honorifics
      const maleTitles = new Set(['sheekh', 'sheikh', 'sh', 'ustad', 'ustaad', 'mr', 'bro', 'brother', 'odey', 'xaaji', 'haji', 'mudane', 'suldaan', 'sultan', 'boqor', 'ugaas']);

      let givenNameIndex = 0;
      if (femaleTitles.has(words[0])) {
        return 'female';
      }
      if (unisexTitles.has(words[0])) {
        givenNameIndex = 1;
      } else if (maleTitles.has(words[0])) {
        if (words[1] && femaleNamesList.has(words[1])) return 'female';
        return 'male';
      }

      const givenWord = words[givenNameIndex];
      if (!givenWord) return 'unknown';

      // Check ONLY the person's OWN given name (never father's/grandfather's patronymic!)
      if (femaleNamesList.has(givenWord)) return 'female';
      if (maleNamesList.has(givenWord)) return 'male';

      // Handle compound female names like "Umul Khayr", "Umu Salma" or "Noora-..." where first word wasn't caught
      if (givenWord === 'umul' || givenWord === 'umal' || givenWord.startsWith('umul') || givenWord.startsWith('umal') || givenWord.startsWith('bintu')) {
        return 'female';
      }
    }

    return 'unknown';
  }
}

const arabicFemaleNamesList = new Set([
  'فاطمة', 'فاطمه', 'آمنة', 'امنة', 'امنه', 'خديجة', 'خديجه', 'عائشة', 'عائشه', 'حليمة', 'حليمه',
  'مريم', 'سارة', 'ساره', 'صفاء', 'صفا', 'سعاد', 'حبيبة', 'حبيبه', 'نعيمة', 'نعيمه', 'نجمة', 'نجمه',
  'سمية', 'سميه', 'سلمى', 'أمل', 'امل', 'إيمان', 'ايمان', 'هدى', 'زينب', 'حفصة', 'حفصه', 'نورة', 'نوره',
  'يسرى', 'إسراء', 'اسراء', 'إلهام', 'الهام', 'رحمة', 'رحمه', 'قمر', 'ياسمين', 'منى', 'نجاة', 'سميرة',
  'نوال', 'أسماء', 'اسماء', 'مروة', 'مروه', 'زهراء', 'زهرة', 'رقية', 'رقيه', 'حواء', 'سندوس', 'سندس',
  'أميرة', 'اميرة', 'نفيسة', 'بشرى', 'صفية', 'زمزم', 'ليلى', 'هند', 'كوثر', 'جميلة', 'وردة', 'وفاء',
]);

const arabicMaleNamesList = new Set([
  'محمد', 'أحمد', 'احمد', 'علي', 'حسن', 'حسين', 'عمر', 'عثمان', 'عبدالله', 'عبدالرحمن', 'إبراهيم',
  'ابراهيم', 'إسماعيل', 'اسماعيل', 'يوسف', 'خالد', 'مصطفى', 'محمود', 'ياسين', 'بشير', 'طارق', 'يونس',
  'زكريا', 'حمزة', 'فيصل', 'سعيد', 'ناصر', 'جمال', 'آدم', 'موسى', 'هارون', 'مختار', 'رضوان', 'عبدي',
]);

const femaleNamesList = new Set([
  'fadumo', 'faadumo', 'faaduma', 'faadima', 'fatima', 'fatuma', 'fatma', 'amina', 'aamina', 'amiina',
  'sahra', 'sahro', 'zara', 'zahra', 'zahro', 'hodan', 'hodon', 'maryan', 'maryam', 'mariam', 'marian',
  'xaawo', 'xaawa', 'hawo', 'hawa', 'leyla', 'leylo', 'leila', 'laila', 'layla', 'laylo', 'hani', 'hana',
  'hanan', 'xanaan', 'deeqa', 'deeqo', 'deqa', 'fardowsa', 'fardowso', 'fardows', 'farduus', 'fardus',
  'asma', 'asmaa', 'asmo', 'nimco', 'nimca', 'muna', 'muno', 'munira', 'muniira', 'safiya', 'safiyo', 'safia',
  'safa', 'safaa', 'samsam', 'zamzam', 'nasra', 'nasro', 'ruun', 'raxma', 'raxmo', 'rahma', 'rahmo',
  'khadra', 'khadro', 'ubax', 'ubah', 'canab', 'anab', 'idil', 'hibaaq', 'hibo', 'hiba', 'fartuun', 'fartun',
  'shukri', 'shugri', 'ikraan', 'ikran', 'sacdiyo', 'sacdiya', 'sadiya', 'sadia', 'suhuur', 'suhur', 'zuhuur',
  'shamsi', 'shamsa', 'shamso', 'shamis', 'yasmiin', 'yaasmiin', 'yasmin', 'yasmine', 'falxado',
  'kaltuun', 'kaltun', 'kaltuum', 'shankaroon', 'warsan', 'barni', 'barno', 'cibaado', 'saynab', 'seynab',
  'zainab', 'zaynab', 'zeynab', 'zeinab', 'xamdi', 'hamdi', 'xamda', 'xamdo', 'hamda', 'naciimo', 'naciima',
  'naima', 'najma', 'najmo', 'hinda', 'hind', 'najax', 'rooda', 'roda', 'rhoda', 'sumaya', 'sumayo', 'sumayya',
  'samira', 'samiira', 'samiiro', 'samiya', 'saamiya', 'hafsa', 'hafso', 'xafsa', 'xafso', 'marwa', 'marwo',
  'salma', 'salmo', 'ayaan', 'ayan', 'nasteexo', 'nasteexa', 'nasteha', 'sundus', 'sondos', 'jawaahir',
  'dunia', 'dunya', 'luul', 'lul', 'lula', 'sabiriin', 'saabiriin', 'sabrin', 'sabirin', 'malyuun', 'malyun',
  'kinsi', 'ifraax', 'ifrax', 'ifrah', 'sagal', 'bilane', 'bilan', 'farxiyo', 'farxiya', 'farhiya', 'farhia',
  'aniso', 'anisa', 'hoodo', 'huda', 'hudo', 'xaliimo', 'xaliima', 'halimo', 'halima', 'caasha', 'caasho',
  'aisha', 'aysha', 'caysha', 'khadija', 'khadijo', 'khadiija', 'khadiijo', 'sucaad', 'sucaado', 'suad', 'suaad',
  'filsan', 'umalkhayr', 'umalkheyr', 'umulkhayr', 'qamar', 'miski', 'xayaat', 'hayaat', 'hayat', 'yusra', 'yusro',
  'nawal', 'nawaal', 'ilhaan', 'ilhan', 'isra', 'israa', 'fawsiyo', 'fawziya', 'fowsiya', 'fowsiyo', 'asli',
  'bisharo', 'bishaaro', 'amaal', 'amal', 'nadia', 'naadiya', 'naadiro', 'nadira', 'rayan', 'rayaan', 'iimaan',
  'iman', 'ruqiya', 'ruqiyo', 'nafisa', 'nafiiso', 'nafiisa', 'amira', 'amiira', 'amiro', 'kowsar', 'kawsar',
  'kawthar', 'jamilo', 'jamiila', 'jamila', 'warda', 'wardo', 'kafiya', 'kaafiyo', 'kaafiya', 'ruweyda',
  'ruwayda', 'ruweydo', 'nuura', 'nura', 'noora', 'nuuro', 'faiso', 'faaiso', 'faiza', 'faysa', 'fayza', 'fayso',
  'cadar', 'adar', 'cadna', 'adna', 'mulki', 'milgo', 'raaxo', 'raho', 'raha', 'raxo', 'suweys', 'suways',
  'barwaaqo', 'barwaqo', 'bashiira', 'dagan', 'degan', 'dheeman', 'dhudi', 'geelo', 'gobaad', 'guuleedo',
  'haweeya', 'haweeyo', 'xaweeyo', 'huudo', 'iido', 'jiijo', 'kiin', 'kiina', 'ladan', 'maandeeq', 'mako',
  'muraayad', 'qalanjo', 'qorax', 'saado', 'saada', 'saciido', 'saciida', 'saida', 'saharla', 'shacni',
  'siraad', 'sirad', 'suuban', 'suubban', 'taysiir', 'tusmo', 'ugbaad', 'xabiibo', 'xabiiba', 'habibo', 'habiba',
  'xalwo', 'halwo', 'xareedo', 'hareedo', 'xusni', 'husni', 'zakiya', 'zakiyo', 'sakiya', 'sakiyo',
  'zuleekha', 'suleekha', 'suleekho', 'ramla', 'ramlo', 'bushra', 'bushro', 'malak', 'malika', 'maliika',
  'tasniim', 'tasnim', 'arwa', 'arwo', 'aya', 'aaya', 'aayah', 'dalia', 'daaliya', 'iqra', 'iqro', 'jannah',
  'jannat', 'khulood', 'lina', 'liina', 'lubna', 'lubno', 'maimuna', 'maymuun', 'maymuuna', 'maymuuno',
  'nayla', 'nisreen', 'nisriin', 'rania', 'raaniya', 'reem', 'riim', 'ruba', 'sara', 'saara', 'saaro', 'sarah',
  'shadia', 'shaadiya', 'shahad', 'shaima', 'shayma', 'shaymaa', 'suha', 'suhaa', 'tala', 'wafa', 'wafaa',
  'yara', 'yaara', 'yumna', 'zoya', 'sooya',
]);

const maleNamesList = new Set([
  'maxamed', 'mohamed', 'muhamed', 'ahmed', 'axmed', 'cali', 'ali', 'xasan', 'hassan', 'cabdi',
  'abdi', 'liibaan', 'liban', 'farxan', 'farhan', 'farxaan', 'mustafe', 'mustafa', 'jaamac', 'jama', 'yuusuf',
  'yusuf', 'khalid', 'khaalid', 'cumar', 'omar', 'sakariye', 'zakaria', 'zakariya', 'guuleed', 'guleed',
  'sharmarke', 'sharmaarke', 'warsame', 'mahad', 'bile', 'daahir', 'dahir', 'hamse', 'xamze', 'xamza', 'faysal',
  'feisal', 'ibraahim', 'ibrahim', 'ismaciil', 'ismail', 'rooble', 'roble', 'cabdiraxmaan', 'abdirahman',
  'cabdirisaaq', 'abdirizak', 'ayaanle', 'ayanle', 'nasir', 'naasir', 'cabdillahi', 'abdullahi',
  'cabdullaahi', 'khadar', 'muse', 'muuse', 'said', 'siciid', 'saacid', 'yaasiin', 'yasin', 'bashiir',
  'bashir', 'xuseen', 'hussein', 'cusmaan', 'osman', 'cabdinaasir', 'abdinasir', 'cabdifataax',
  'abdifatah', 'cabdishakuur', 'abdishakur', 'cabdiwali', 'abdiwali', 'nuur', 'nur', 'maxamuud',
  'mohamud', 'mahamud', 'ridwaan', 'ridwan', 'mukhtaar', 'mukhtar', 'aadan', 'adan', 'illyaas',
  'ilyas', 'haruun', 'harun', 'tariq', 'sayid', 'sayidcali', 'yoonis', 'yonis', 'saadaq', 'sadiq',
  'caydaruus', 'aweys', 'shire', 'barre', 'raage', 'geelle', 'kayse', 'kaysar', 'suhayb', 'shuceyb',
  'shucayb', 'jamaal', 'jamal', 'xaashi', 'hashi', 'calasow', 'geedi', 'cilmi', 'elmi', 'shariif',
  'sharif', 'cabdulqaadir', 'abdulqadir', 'khalif', 'khaaliq', 'samatar', 'ayaanle'
]);

