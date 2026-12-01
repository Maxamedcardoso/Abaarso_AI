import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg';

const execFileAsync = promisify(execFile);

export type PhotoEditEngine = 'gemini_ai' | 'ffmpeg_studio';

export type LocalStudioPreset =
  | 'studio_beautify'
  | 'portrait_blur'
  | 'brighten'
  | 'bw_portrait'
  | 'cinematic_warm'
  | 'cool_studio'
  | 'vivid_hdr';

export interface PhotoEditDetectionContext {
  /** Photo is directly attached to this message OR quoted/replied-to in this message */
  hasDirectImage?: boolean;
  /** User recently shared/received a photo in this same chat (follow-up without quoting) */
  hasRecentImage?: boolean;
  /** User directly replied/quoted a photo previously edited by this bot (iterative multi-turn editing!) */
  isReplyingToEditedPhoto?: boolean;
  /** Optional caption/text of the quoted message being replied to */
  quotedText?: string;
}

export interface PhotoEditInput {
  imageBase64: string;
  mimeType?: string;
  instruction: string;
  language?: string;
  apiKeys?: string[];
  /** True when replying in a group via personal @tag (keep human cover, never mention CARDOSO AI) */
  isStealthGroup?: boolean;
  /** Optional custom fetch implementation (useful for unit tests) */
  fetcher?: typeof fetch;
  /** Optional override for candidate Gemini image-editing models */
  geminiModels?: string[];
}

export interface PhotoEditResult {
  buffer: Buffer;
  mimeType: string;
  engine: PhotoEditEngine;
  caption: string;
  modelUsed?: string;
  studioPreset?: LocalStudioPreset;
  aiNote?: string;
}

export interface GeminiPhotoEditOutput {
  buffer: Buffer;
  mimeType: string;
  modelUsed: string;
  aiNote?: string;
}

export interface LocalFfmpegEditOutput {
  buffer: Buffer;
  mimeType: string;
  preset: LocalStudioPreset;
}

const DEFAULT_GEMINI_IMAGE_EDIT_MODELS = [
  'gemini-2.5-flash-image',
  'gemini-2.5-flash-image-preview',
  'gemini-2.0-flash-exp-image-generation',
  'gemini-2.0-flash-preview-image-generation',
];

const PAYMENT_RECEIPT_PATTERN =
  /\b(?:zaad|edahab|e-?dahab|evc|evc\s*plus|sahal|premier\s*wallet|waafi|rasiid|rasiidka|rasiidkan|receipt|invoice|payment|paid|lacag\s*bixin|lacagtaan\s*diray|lacag\s*diray|waxaan\s*soo\s*diray\s*lacag)\b/i;

const EXPLICIT_EDIT_VERB_PATTERN =
  /(?:qurux(?:i|in|iy|iya|iyo|san)?|hagaaj(?:i|in|iy|iya|iyo)?|edit(?:\s*(?:garee|garay|ii\s*samee|iiga\s*samee|samee|this|my|the|photo|pic|image))?|retouch|beautif(?:y|ied)|enhance|upscale|photoshop|remaster|sharpen|denoise|color\s*grade|filter\s*saar|bokeh|\b(?:blur|bluer|bluur|baluur)(?:red|ry)?\b|studio\s*(?:ka\s*dhig|portrait|photo)|passport\s*photo|(?:background|bg|dhabar(?:ka)?\s*dambe|gadaal(?:ka)?|gadaasha)(?:-?ka)?\s*(?:ka\s*)?(?:beddel|badal|badel|ka\s*saar|saar|blur|bluer|bluur|baluur|bokeh|gali|geli|ka\s*dhig|madoowee|caddee|qari|change|replace|remove|soften)|(?:change|replace|remove|blur|soften)\s+(?:the\s+)?background|dharka\s*(?:ka\s*)?(?:beddel|badal|badel)|(?:suit|suud|shaadh|khamiis|koofiyad|ookiyaale|muraayad|xijaab|dirac|guntiino|koodh|jaakad)\s*(?:madow|cad|buluug|cas|cagaar|qurux\s*badan)?\s*(?:ii\s*)?(?:gali|geli|saar|u\s*gali|u\s*geli|xidh)|put\s+(?:me|him|her|us|them)\s+in\b|(?:inta(?:\s+kale)?|wax(?:\s+yar)?|qaybta(?:\s+kale)?|halkan|halkaa|meeshan|midabka|iftiin(?:ka)?|wejiga|timaha|garka)\s*(?:ka\s*(?:sax|badal|beddel|bedel|saar|dhig|hagaaji|quruxi)|ii\s*(?:sax|badal|beddel|hagaaji|quruxi))|عدّ?ل\s*الصورة|جمّ?ل\s*الصورة|حسّ?ن\s*الصورة|غيّ?ر\s*الخلفية|احذف\s*الخلفية|أزل\s*الخلفية|عزل\s*الخلفية)/i;

const EXPLICIT_EDIT_COMMAND_PATTERN =
  /^(?:[!./#@](?:edit|quruxi|qurux|hagaaji|retouch|beautify|enhance|blur))\b/i;

const GENERIC_VISION_QUESTION_PATTERN =
  /(?:🖼️\s*\[sawir|waa\s+maxay\s+sawir|maxaa\s+ku\s+jira|ii\s+akhri|iigu\s+akhri|ii\s+tarjun|ii\s+turjun|sheeg\s+waxa\s+ku\s+jira|sharax\s+sawir|what\s+is\s+(?:in\s+)?this\s+(?:photo|image|pic)|describe\s+this|read\s+this\s+(?:photo|image|screenshot)|explain\s+this\s+(?:photo|image|screenshot))/i;

const PURE_BLUR_ONLY_PATTERN =
  /(?:blur|bluer|bluur|baluur|bokeh|عزل\s*الخلفية|ضبابية)/i;

const GENERATIVE_SCENE_EDIT_PATTERN =
  /(?:xeeb|beach|badda|buur|mountain|magaalo|city|dubai|berbera|hargeysa|hargeisa|muqdisho|london|paris|masjid|masaajid|office|xafiis|suit|suud|dhar|dharka|shaadh|khamiis|jaakad|koodh|koofiyad|ookiyaale|glasses|muraayad|xijaab|dirac|cartoon|anime|pixar|3d|oil\s*painting|sketch|ka\s*saar\s+(?:qof|dad|qoraal|watermark|background|gadaal)|remove\s+(?:person|people|text|watermark|background|object)|put\s+me\s+in|wear(?:ing)?|(?:background|bg|dhabar(?:ka)?\s*dambe|gadaal(?:ka)?)(?:-?ka)?\s*(?:ka\s*)?(?:beddel|badal|badel|ka\s*saar|replace|change|remove)|change\s+(?:background|clothes|outfit|shirt|hair|sky)|replace\s+background|خلفية\s*(?:بحر|مدينة|مكتب|شاطئ)|كارتون|انمي|ملابس|بدلة)/i;

const PURE_PRAISE_OR_CLOSURE_PATTERN =
  /^(?:mahadsanid|waad\s+mahadsan\s*tahay|waad\s+ku\s+mahadsan\s*tahay|shukran|jazaakallahu|jazakallah|khayr|thanks|thank\s*you|thx|ok|okay|haye|walaal|wll|sxb|saaxiib|abaayo|bro|aad|buu|bay|u|waa\s+fiican(?:\s+yahay)?|waa\s+qurux(?:\s+badan)?(?:\s+yahay)?|qurux\s+badan(?:\s+yahay)?|masha\s*allah|mashallah|alla\s+qurux|wow|nice|cool|awesome|great|love\s+it|perfect|alx|fiican|yahay|tahay|haha|kkkk|kk|👍|🔥|❤️|😍|👏|😂|🙏|✨|\s|[!.،?])+$/i;

const NON_EDIT_META_QUESTION_PATTERN =
  /^(?:sidee\s+baad\s+u\s+samaysay|app\s+kee|barnaamij\s+kee|waa\s+maxay\s+app|imisa\s+qof|yaa\s+ku\s+sameeyay|how\s+did\s+you\s+do\s+that|what\s+app\s+did\s+you\s+use)\b/i;

function isValidImageBuffer(buf: Buffer | null | undefined): buf is Buffer {
  if (!buf || buf.length < 256) return false;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  // PNG: 89 50 4E 47
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
  // WEBP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return true;
  }
  return false;
}

function extensionForMime(mimeType: string): string {
  const m = (mimeType || '').toLowerCase();
  if (m.includes('png')) return '.png';
  if (m.includes('webp')) return '.webp';
  return '.jpg';
}

export class PhotoEditorService {
  /**
   * Detects whether a quoted message caption was generated by CARDOSO AI's photo editor
   * so iterative replies ("inta kale ka sax", "background bluer gali") ALWAYS stay in photo-edit mode
   * even across server restarts!
   */
  public static isEditedPhotoCaption(caption?: string): boolean {
    const clean = String(caption || '').toLowerCase().trim();
    if (!clean) return false;
    return (
      clean.includes('oo la qurxiyay') ||
      clean.includes('oo kuu qurxiyay') ||
      clean.includes('sawirkan reply ku qabo') ||
      clean.includes('kuugu qurxiyay') ||
      clean.includes('kaaga qurxiyay') ||
      clean.includes('blur kaaga dhigay') ||
      clean.includes('blur kuugu galiyay') ||
      clean.includes('iftiinka iyo tayada kuu qurxiyay') ||
      clean.includes('iftiinka iyo tayada ayaan kuu hagaajiyay') ||
      clean.includes('here is your edited photo') ||
      clean.includes('here is your enhanced photo') ||
      clean.includes('enhanced your photo') ||
      clean.includes('enhanced the lighting') ||
      clean.includes('صورتك بعد التعديل') ||
      clean.includes('تحسين الإضاءة')
    );
  }

  /**
   * Determines whether an incoming message is requesting photo editing / beautification / retouching.
   *
   * Safeguards:
   * - Never hijacks Business/Education Zaad/eDahab payment receipt verification screenshots.
   * - Never hijacks ordinary vision questions ("waa maxay sawirkan?", "ii akhri sawirkan").
   * - Never hijacks text-to-image generation prompts ("@sawir libaax duurka jooga") when no edit verb is present.
   * - ALWAYS handles iterative replies to an edited photo (round #2, #3, #4+) unless pure thanks/compliment!
   */
  public static isPhotoEditRequest(
    text: string,
    context: boolean | PhotoEditDetectionContext = false
  ): boolean {
    const ctx: PhotoEditDetectionContext =
      typeof context === 'boolean'
        ? { hasDirectImage: context, hasRecentImage: false }
        : context;

    const clean = (text || '').trim();
    if (!clean) return false;

    const lower = clean.toLowerCase();

    // 1. Explicit photo-edit commands (!edit, @edit, !quruxi, @quruxi, !hagaaji, !blur)
    if (EXPLICIT_EDIT_COMMAND_PATTERN.test(lower)) {
      return true;
    }

    // 2. Never hijack payment receipt screenshots unless user explicitly used an edit verb
    if (PAYMENT_RECEIPT_PATTERN.test(lower) && !EXPLICIT_EDIT_VERB_PATTERN.test(lower)) {
      return false;
    }

    // 3. Never hijack pure vision questions, pure compliments/thanks, or the default captionless-photo placeholder
    if (GENERIC_VISION_QUESTION_PATTERN.test(lower) && !EXPLICIT_EDIT_VERB_PATTERN.test(lower)) {
      return false;
    }
    if (PURE_PRAISE_OR_CLOSURE_PATTERN.test(lower)) {
      return false;
    }

    // 3b. ITERATIVE PHOTO EDITING: User directly replied/quoted a photo the bot just edited!
    //     Unless they only wrote praise/thanks/closure ("mahadsanid", "waa qurux", "ok") or a meta question,
    //     treat ANY follow-up tweak ("background bluer gali", "inta kale ka sax", "timaha hagaaji",
    //     "shaadhka buluug", "dhabarka dambe madoowee") as an immediate photo edit!
    const replyingToEdited = Boolean(
      ctx.isReplyingToEditedPhoto || PhotoEditorService.isEditedPhotoCaption(ctx.quotedText)
    );
    if (replyingToEdited && (ctx.hasDirectImage || ctx.hasRecentImage)) {
      if (PURE_PRAISE_OR_CLOSURE_PATTERN.test(lower) || NON_EDIT_META_QUESTION_PATTERN.test(lower)) {
        return false;
      }
      return true;
    }

    // 4. Strong standalone photo-edit requests (work WITH OR WITHOUT an attached photo,
    //    so if a user asks "sawir i quruxi" without attaching a photo yet, we politely ask them
    //    to send the photo instead of mistakenly calling Pollinations text-to-image!)
    const hasPhotoNoun =
      /\b(?:sawir(?:k|ka|kan|kaas|kayga|keyga|kaan|kiisa|keeda|keenna)?|photo|pic|picture|image|selfie|portrait|صورة|الصورة|صورتي)\b/i.test(
        lower
      );

    if (hasPhotoNoun && EXPLICIT_EDIT_VERB_PATTERN.test(lower)) {
      return true;
    }

    // Somali natural edit phrases referencing a photo even without repeating "edit"
    if (
      /(?:sawir(?:k|ka|kan|kaas|kayga|keyga)?\s+(?:i|ii|iiga|noo|nooga|u)?\s*(?:qurux|quruxi|qurxin|hagaaji|hagaajin|caddee|caddeey|nadiifi|beddel|badal|badel|ka\s*beddel|ka\s*badal|ka\s*bedel|ka\s*sax|ii\s*sax|ka\s*saar|ka\s*dhig|iftiin|hd|4k|studio|cartoon|anime|blur|bluer|bluur|bokeh|background|dhabar|filter|si\s+qurux\s+badan))/i.test(
        lower
      ) ||
      /(?:(?:ii|i|iiga|noo)\s*(?:quruxi|qurux|hagaaji|sax|edit\s*garee|caddee|badal|beddel)\s+sawir(?:k|ka|kan|kaas|kayga|keyga)?)/i.test(
        lower
      ) ||
      /(?:edit\s+(?:this|my|the)\s+(?:photo|pic|picture|image|selfie)|beautify\s+(?:this|my|the)\s+(?:photo|pic|picture|image|selfie)|enhance\s+(?:this|my|the)\s+(?:photo|pic|picture|image|selfie)|retouch\s+(?:this|my|the)\s+(?:photo|pic|picture|image|selfie)|fix\s+(?:this|my|the)\s+(?:photo|pic|picture|image|selfie))/i.test(
        lower
      )
    ) {
      return true;
    }

    // 5. Contextual edit phrases when a photo is DIRECTLY attached or quoted in this message
    if (ctx.hasDirectImage) {
      if (EXPLICIT_EDIT_VERB_PATTERN.test(lower)) {
        return true;
      }

      // Concise Somali/English/Arabic photo-editing captions placed directly on or replying to a photo
      if (
        /(?:(?:i|ii|iiga|noo|nooga)?\s*(?:quruxi|qurux|hagaaji|caddee|caddeey|nadiifi|madoowee|qafiifi|sii\s*quruxi|sii\s*hagaaji|sii\s*caddee))/i.test(
          lower
        ) ||
        /(?:^|\s)(?:edit|retouch|beautify|enhance|upscale|sharpen|brighten|lighten|blur|bluer|bluur|baluur|bokeh|hd|4k|cinematic|vintage|cartoon|anime|portrait|studio|filter|crop|zoom|background|bg)\b/i.test(
          lower
        ) ||
        /(?:ka\s*dhig\b|kadhig\b|ka\s*beddel\b|kabeddel\b|ka\s*badal\b|kabadal\b|ka\s*bedel\b|kabedel\b|ka\s*sax\b|kasax\b|ii\s*sax\b|i\s*sax\b|ka\s*saar\b|kasaar\b|\b(?:gali|geli|saar|ku\s*dar)\b|dhabar(?:ka)?\s*dambe|gadaal(?:ka)?|gadaasha|iftiin\s*(?:gali|geli|ku\s*dar|sii|ka\s*dhig)|madow\s+iyo\s+cadd?aan|mar\s+kale\s+(?:samee|hagaaji|quruxi)|si\s+qurux\s+badan\s+u\s+samee|sidaan\s+ku\s+dhaho\s+u\s+samee|sidaas\s+u\s+samee|sidaas\s+ka\s+dhig)/i.test(
          lower
        ) ||
        /(?:make\s+(?:it|me|this)\s+|turn\s+(?:it|me|this)\s+into\s+|add\s+(?:a\s+|an\s+|some\s+)?|remove\s+(?:the\s+)?|black\s+and\s+white|b&w\b|fix\s+(?:the\s+)?(?:lighting|this|it)|color\s*correct)/i.test(
          lower
        ) ||
        /(?:عدّ?ل|جمّ?ل|حسّ?ن|خلفية|أبيض\s*وأسود|كارتون|انمي|ستوديو|اضاءة|إضاءة|تعديل|ضبابية|عزل)/i.test(lower)
      ) {
        return true;
      }
    }

    // 6. Follow-up edit on a RECENTLY shared photo in this chat (strict: must clearly express editing!)
    if (ctx.hasRecentImage) {
      if (EXPLICIT_EDIT_VERB_PATTERN.test(lower)) {
        return true;
      }
      if (
        /(?:^(?:quruxi|i\s*quruxi|ii\s*quruxi|i\s*qurux|ii\s*qurux|hagaaji|ii\s*hagaaji|edit\s*garee|caddee|blur|bluer|bokeh|background|dhabar(?:ka)?\s*dambe|inta\s*(?:kale\s*)?ka\s*(?:sax|badal|beddel)|wax\s*(?:yar\s*)?ka\s*(?:sax|badal|beddel)|iftiin\s*gali|madow\s+iyo\s+cadd?aan\s+ka\s+dhig|studio\s+ka\s+dhig|cartoon\s+ka\s+dhig|anime\s+ka\s+dhig|hd\s+ka\s+dhig)\b)/i.test(
          lower
        ) ||
        /(?:hadda\s+(?:background|dhabar|gadaal|blur|bluer|bokeh|iftiin|suit|suud|dhar|midab|quruxi|hagaaji|caddee|madow\s+iyo\s+cadd?aan|cartoon|anime|studio|ka\s*sax|ka\s*badal|ka\s*beddel))/i.test(
          lower
        )
      ) {
        return true;
      }
    }

    return false;
  }

  /**
   * Cleans command prefixes and extracts the human edit instruction.
   */
  public static extractEditInstruction(text: string): string {
    let clean = (text || '').trim();
    clean = clean
      .replace(/^(?:[!./#@](?:edit|quruxi|qurux|hagaaji|retouch|beautify|enhance|sawir|image|cardoso))\b\s*/gi, '')
      .replace(/@(?:edit|quruxi|qurux|hagaaji|sawir|image|cardoso)\b/gi, '')
      .replace(/^[\s,:;\-]+/, '')
      .replace(/\s+/g, ' ')
      .trim();

    return clean || 'Sawirkan si qurux badan oo studio ah u quruxi oo tayada, iftiinka, iyo midabka u hagaaji.';
  }

  /**
   * Returns true if the user asked for a full generative edit (background swap, outfit change,
   * object removal, cartoon/anime style) beyond basic lighting/color/clarity grading.
   */
  public static requiresGenerativeSceneEdit(instruction: string): boolean {
    return GENERATIVE_SCENE_EDIT_PATTERN.test((instruction || '').toLowerCase());
  }

  /**
   * Picks the best local FFmpeg studio grading preset matched to the user's Somali/English/Arabic request.
   */
  public static selectStudioPreset(instruction: string): LocalStudioPreset {
    const lower = (instruction || '').toLowerCase();

    if (PURE_BLUR_ONLY_PATTERN.test(lower)) {
      return 'portrait_blur';
    }
    if (/(?:madow\s+iyo\s+cadd?aan|black\s*(?:and|&)\s*white|\bb&w\b|monochrome|grayscale|greyscale|أبيض\s*وأسود)/i.test(lower)) {
      return 'bw_portrait';
    }
    if (/(?:cinematic|filim|sunset|qorrax|dahab|golden|warm|vintage|retro|diiran)/i.test(lower)) {
      return 'cinematic_warm';
    }
    if (/(?:cool|qabow|buluug|blue|night|habeen|moody|cyber|neon)/i.test(lower)) {
      return 'cool_studio';
    }
    if (/(?:iftiin|caddee|caddeey|madow\s+yahay|mugdi|bright|brighten|lighten|light\s+up|exposure|اضاءة|إضاءة)/i.test(lower)) {
      return 'brighten';
    }
    if (/(?:vivid|hdr|midab|colorful|shidan|vibrant|pop|\b4k\b|\bhd\b|sharp|sharpen|nadiifi)/i.test(lower)) {
      return 'vivid_hdr';
    }
    return 'studio_beautify';
  }

  /**
   * Builds a precise multimodal editing prompt for Gemini native image editing.
   * Understands Somali, English, and Arabic instructions seamlessly while preserving identity.
   */
  public static buildGeminiEditPrompt(instruction: string): string {
    const cleanInstruction = this.extractEditInstruction(instruction);
    const isGeneralBeautify = !this.requiresGenerativeSceneEdit(cleanInstruction);

    return [
      'You are a world-class professional photo editor and studio retoucher.',
      `USER EDIT REQUEST (may be in Somali, English, or Arabic): "${cleanInstruction}"`,
      '',
      'STRICT EDITING RULES:',
      '1. Edit THIS EXACT attached photograph — follow the user request accurately and creatively.',
      '2. IDENTITY PRESERVATION (CRITICAL): If there is a person (or people) in the photo, preserve their EXACT real face, facial structure, eyes, expression, skin tone, hair/hijab (unless explicitly asked to change), and natural human likeness. NEVER replace them with a different person or make them look plastic/artificial.',
      isGeneralBeautify
        ? '3. BEAUTIFY / STUDIO ENHANCEMENT: Deliver a stunning, natural, high-definition DSLR studio-quality edit — balanced warm exposure, crisp facial and clothing detail, clean noise reduction, natural vibrant colors, subtle skin polish keeping real skin texture, and gentle photographic depth/clarity.'
        : '3. CUSTOM SCENE / OUTFIT / STYLE EDIT: Execute the exact custom edit requested (such as changing the background, outfit/suit, removing unwanted objects/people, lighting/time-of-day change, or artistic style) with seamless photorealistic lighting, matching shadows, clean edges, and studio-grade sharpness.',
      '4. Output the edited photograph directly as an image.',
    ].join('\n');
  }

  /**
   * Returns candidate Gemini image-editing models (env override supported).
   */
  public static getCandidateGeminiModels(overrideModels?: string[]): string[] {
    if (overrideModels && overrideModels.length > 0) {
      return overrideModels.filter(Boolean);
    }
    const envModels = (process.env.GEMINI_IMAGE_EDIT_MODELS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return envModels.length > 0 ? envModels : [...DEFAULT_GEMINI_IMAGE_EDIT_MODELS];
  }

  /**
   * Primary Engine: Gemini Native Multimodal Image-to-Image Editing via REST API.
   * Rotates seamlessly across API keys and image-capable models with tight timeouts.
   */
  public static async editPhotoWithGemini(params: {
    imageBase64: string;
    mimeType: string;
    instruction: string;
    apiKeys: string[];
    fetcher?: typeof fetch;
    geminiModels?: string[];
  }): Promise<GeminiPhotoEditOutput | null> {
    const keys = Array.from(
      new Set(
        (params.apiKeys || [])
          .concat(
            (process.env.GEMINI_API_KEYS || '')
              .split(',')
              .map((k) => k.trim())
              .filter(Boolean)
          )
          .concat(process.env.GEMINI_API_KEY ? [process.env.GEMINI_API_KEY.trim()] : [])
          .filter(Boolean)
      )
    );

    if (keys.length === 0) {
      return null;
    }

    const fetchFn = params.fetcher || fetch;
    const models = this.getCandidateGeminiModels(params.geminiModels);
    const editPrompt = this.buildGeminiEditPrompt(params.instruction);
    const mimeType = params.mimeType || 'image/jpeg';

    const overallDeadline = Date.now() + 32_000;

    for (const model of models) {
      if (Date.now() + 2500 > overallDeadline) {
        console.warn('[PhotoEditor] Overall Gemini edit budget reached; switching to local studio fallback.');
        break;
      }

      for (let keyIdx = 0; keyIdx < keys.length; keyIdx++) {
        const remainingMs = overallDeadline - Date.now();
        if (remainingMs < 2500) break;

        const apiKey = keys[keyIdx];
        const perCallTimeoutMs = Math.min(22_000, remainingMs);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), perCallTimeoutMs);

        try {
          const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
          const response = await fetchFn(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              contents: [
                {
                  role: 'user',
                  parts: [
                    {
                      inlineData: {
                        mimeType,
                        data: params.imageBase64,
                      },
                    },
                    {
                      text: editPrompt,
                    },
                  ],
                },
              ],
              generationConfig: {
                responseModalities: ['TEXT', 'IMAGE'],
              },
            }),
          });

          clearTimeout(timer);

          if (!response.ok) {
            const errBody = await response.text().catch(() => '');
            const status = response.status;
            console.warn(
              `[PhotoEditor] Gemini ${model} (key #${keyIdx + 1}) returned HTTP ${status}: ${errBody.slice(0, 180)}`
            );

            // 404 or unsupported modality on this model -> skip straight to next model
            if (status === 404 || status === 400) {
              break;
            }
            // 429 / 503 / 403 -> try next API key on this model
            continue;
          }

          const payload: any = await response.json();
          const parts: any[] = payload?.candidates?.[0]?.content?.parts || [];
          let editedBuffer: Buffer | null = null;
          let outMime = 'image/png';
          let aiNote = '';

          for (const part of parts) {
            const inline = part?.inlineData || part?.inline_data;
            if (inline?.data && typeof inline.data === 'string') {
              const candidateBuf = Buffer.from(inline.data, 'base64');
              if (isValidImageBuffer(candidateBuf)) {
                editedBuffer = candidateBuf;
                outMime = inline.mimeType || inline.mime_type || 'image/png';
                break;
              }
            }
            if (typeof part?.text === 'string' && part.text.trim()) {
              aiNote = part.text.trim();
            }
          }

          if (editedBuffer) {
            console.log(
              `✅ [PhotoEditor] Gemini AI edit succeeded with ${model} (${(editedBuffer.length / 1024).toFixed(1)} KB, ${outMime})`
            );
            return {
              buffer: editedBuffer,
              mimeType: outMime,
              modelUsed: model,
              aiNote: aiNote || undefined,
            };
          }

          console.warn(`[PhotoEditor] Gemini ${model} returned no image data; trying fallback...`);
          break;
        } catch (err: any) {
          clearTimeout(timer);
          console.warn(`[PhotoEditor] Gemini ${model} (key #${keyIdx + 1}) request error: ${err?.message || err}`);
        }
      }
    }

    return null;
  }

  /**
   * Guaranteed Zero-Fail Fallback Engine: Local FFmpeg Studio Photo Enhancer.
   * Performs genuine high-definition lighting, color grading, clarity, denoising, and framing polish
   * using the bundled @ffmpeg-installer/ffmpeg binary (zero external APIs, works offline/quota-free).
   */
  public static async enhancePhotoLocallyWithFfmpeg(
    imageBuffer: Buffer,
    mimeType: string = 'image/jpeg',
    instruction: string = ''
  ): Promise<LocalFfmpegEditOutput | null> {
    if (!imageBuffer || imageBuffer.length < 128) {
      return null;
    }

    const ffmpegPath = ffmpegInstaller?.path || 'ffmpeg';
    const preset = this.selectStudioPreset(instruction);
    const uid = crypto.randomBytes(6).toString('hex');
    const inPath = path.join(os.tmpdir(), `cardoso-edit-in-${uid}${extensionForMime(mimeType)}`);
    const outPath = path.join(os.tmpdir(), `cardoso-edit-out-${uid}.jpg`);

    // Smart gentle HD upscale for low-resolution WhatsApp images while preserving aspect ratio
    const hdScale = "scale='if(lt(iw,720),min(1280,iw*1.5),min(1920,iw))':-2:flags=lanczos";

    const filterByPreset: Record<Exclude<LocalStudioPreset, 'portrait_blur'>, string> = {
      bw_portrait: `${hdScale},hqdn3d=1.2:1.2:3:3,hue=s=0,eq=contrast=1.18:brightness=0.03:gamma=1.03,unsharp=5:5:0.95:3:3:0.35,vignette=angle=PI/5`,
      cinematic_warm: `${hdScale},hqdn3d=1.2:1.2:3:3,colorbalance=rs=0.06:gs=0.02:bs=-0.05:rm=0.04:bm=-0.04,eq=contrast=1.10:saturation=1.18:brightness=0.02,unsharp=5:5:0.85:3:3:0.35,vignette=angle=PI/5.5`,
      cool_studio: `${hdScale},hqdn3d=1.2:1.2:3:3,colorbalance=rs=-0.04:gs=0.01:bs=0.07:bm=0.04,eq=contrast=1.12:saturation=1.15:brightness=0.02,unsharp=5:5:0.85:3:3:0.35,vignette=angle=PI/5.5`,
      brighten: `${hdScale},hqdn3d=1.5:1.5:4:4,eq=brightness=0.10:contrast=1.08:gamma=1.16:saturation=1.10,unsharp=5:5:0.85:3:3:0.35`,
      vivid_hdr: `${hdScale},hqdn3d=1.2:1.2:3:3,eq=contrast=1.14:saturation=1.26:brightness=0.02:gamma=1.04,unsharp=5:5:1.05:3:3:0.45`,
      studio_beautify: `${hdScale},hqdn3d=1.3:1.3:3:3,eq=contrast=1.09:brightness=0.03:saturation=1.16:gamma=1.05,colorbalance=rs=0.025:gs=0.01:bs=-0.015,unsharp=5:5:0.9:3:3:0.35,vignette=angle=PI/7`,
    };

    // Real feathered DSLR portrait bokeh filter: keeps center subject sharp while strongly blurring background!
    const portraitBlurFilterComplex = [
      `[0:v]${hdScale},hqdn3d=1.2:1.2:3:3,eq=contrast=1.08:brightness=0.03:saturation=1.14:gamma=1.04,unsharp=5:5:0.85:3:3:0.35,split=2[sharp][bgraw]`,
      `[bgraw]gblur=sigma=14[blurred]`,
      `[sharp]format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='255*clip(1.45-1.35*hypot((X-W/2)/(W*0.38),(Y-H*0.46)/(H*0.44)),0,1)'[fg]`,
      `[blurred][fg]overlay=0:0:format=auto,format=yuv420p[out]`,
    ].join(';');

    try {
      await fs.promises.writeFile(inPath, imageBuffer);

      const ffmpegArgs =
        preset === 'portrait_blur'
          ? [
              '-y',
              '-hide_banner',
              '-loglevel',
              'error',
              '-i',
              inPath,
              '-filter_complex',
              portraitBlurFilterComplex,
              '-map',
              '[out]',
              '-frames:v',
              '1',
              '-q:v',
              '2',
              outPath,
            ]
          : [
              '-y',
              '-hide_banner',
              '-loglevel',
              'error',
              '-i',
              inPath,
              '-vf',
              filterByPreset[preset],
              '-frames:v',
              '1',
              '-q:v',
              '2',
              outPath,
            ];

      await execFileAsync(ffmpegPath, ffmpegArgs, { timeout: 18_000, windowsHide: true });

      const enhancedBuffer = await fs.promises.readFile(outPath);
      if (isValidImageBuffer(enhancedBuffer)) {
        console.log(
          `✅ [PhotoEditor] Local FFmpeg studio enhancement succeeded (preset=${preset}, ${(enhancedBuffer.length / 1024).toFixed(1)} KB)`
        );
        return {
          buffer: enhancedBuffer,
          mimeType: 'image/jpeg',
          preset,
        };
      }
      return null;
    } catch (err: any) {
      console.error(`[PhotoEditor] Local FFmpeg studio enhancement failed: ${err?.message || err}`);
      return null;
    } finally {
      await fs.promises.unlink(inPath).catch(() => {});
      await fs.promises.unlink(outPath).catch(() => {});
    }
  }

  /**
   * Builds a natural, human, gender-safe WhatsApp caption for the edited photo.
   * Respects stealth human group mode (never mentions CARDOSO AI or bot terminology!).
   */
  public static buildResultCaption(params: {
    engine: PhotoEditEngine;
    instruction: string;
    language?: string;
    isStealthGroup?: boolean;
    studioPreset?: LocalStudioPreset;
  }): string {
    const lang = params.language || 'so';
    const isStealth = Boolean(params.isStealthGroup);
    const wantedSceneEdit = this.requiresGenerativeSceneEdit(params.instruction);

    if (params.engine === 'gemini_ai') {
      if (isStealth) {
        if (lang === 'en') return 'Here is your edited photo ✨';
        if (lang === 'ar') return 'تفضل صورتك بعد التعديل ✨';
        return 'Waa kan sawirkii oo kuu qurxiyay walaal ✨';
      }
      if (lang === 'en') {
        return 'Here is your edited photo! ✨📸\nReply to this photo anytime if you want any extra tweaks.';
      }
      if (lang === 'ar') {
        return 'تفضل صورتك بعد التعديل! ✨📸\nيمكنك الرد على هذه الصورة إذا أردت أي تعديل إضافي.';
      }
      return 'Waa kan sawirkaagii oo la qurxiyay walaal! ✨📸\nHaddii aad rabto wax kale oo laga beddelo, sawirkan reply ku qabo oo ii sheeg.';
    }

    // Honest caption when local FFmpeg Studio Enhancer ran as fallback
    if (wantedSceneEdit) {
      if (lang === 'en') {
        return isStealth
          ? 'Enhanced the lighting and quality for now ✨ (full background/outfit AI edit is busy right now — try again in a minute).'
          : 'I enhanced the lighting, colors, and sharpness for now ✨📸 (full AI background/outfit editing is temporarily busy — send it again in a moment for the full edit!).';
      }
      if (lang === 'ar') {
        return 'تم تحسين الإضاءة والألوان والجودة الآن ✨📸 (خدمة تعديل الخلفية/الملابس بالذكاء الاصطناعي مشغولة مؤقتاً، أعد المحاولة بعد دقيقة).';
      }
      return isStealth
        ? 'Iftiinka iyo tayada ayaan kuu hagaajiyay hadda walaal ✨ (qaybta beddelka background/dharka ayaa hadda yara mashquul ah, daqiiqad kadib mar kale soo dir).'
        : 'Waa kan sawirkaagii oo aan iftiinka, midabka iyo tayada kaaga qurxiyay walaal ✨📸 (qaybta AI ee beddelka background/dharka ayaa hadda yara mashquul ah, daqiiqad kadib mar kale iiga soo dir si aan beddelkaas buuxa kuugu sameeyo).';
    }

    if (params.studioPreset === 'portrait_blur') {
      if (lang === 'en') {
        return isStealth
          ? 'Added background blur to your photo ✨'
          : 'Here is your edited photo with soft portrait background blur! ✨📸\nReply to this photo anytime if you want any extra tweaks.';
      }
      if (lang === 'ar') {
        return 'تفضل صورتك بعد عزل وضبابية الخلفية! ✨📸\nيمكنك الرد على هذه الصورة إذا أردت أي تعديل إضافي.';
      }
      return isStealth
        ? 'Waa kan sawirkii oo background-ka blur kuugu galiyay walaal ✨'
        : 'Waa kan sawirkaagii oo aan dhabarka dambe (background-ka) blur kaaga dhigay walaal! ✨📸\nHaddii aad rabto wax kale oo laga saxo, sawirkan reply ku qabo oo ii sheeg.';
    }

    if (lang === 'en') {
      return isStealth
        ? 'Enhanced your photo ✨'
        : 'Here is your enhanced photo with upgraded lighting, colors, and clarity! ✨📸';
    }
    if (lang === 'ar') {
      return 'تفضل صورتك بعد تحسين الإضاءة والألوان والوضوح! ✨📸';
    }
    return isStealth
      ? 'Waa kan sawirkii oo iftiinka iyo tayada kuu qurxiyay walaal ✨'
      : 'Waa kan sawirkaagii oo aan iftiinka, midabka iyo tayada HD kuugu qurxiyay walaal! ✨📸\nHaddii aad rabto wax kale oo laga saxo, sawirkan reply ku qabo oo ii sheeg.';
  }

  /**
   * Builds a warm prompt when a user asks to edit a photo without attaching/replying to one yet.
   */
  public static buildMissingPhotoPrompt(language: string = 'so', isStealthGroup: boolean = false): string {
    if (language === 'en') {
      return isStealthGroup
        ? 'Send the photo (or reply to it) and tell me how you want it edited 📸'
        : 'Send me the photo (or reply to the photo) and tell me how you want me to edit or beautify it! 📸✨';
    }
    if (language === 'ar') {
      return 'أرسل لي الصورة (أو ردّ على الصورة) وأخبرني كيف تريد تعديلها أو تجميلها! 📸✨';
    }
    return isStealthGroup
      ? 'Sawirka ii soo dir (ama reply ku qabo) oo ii sheeg sidaad rabto inaan kuugu qurxiyo walaal 📸'
      : 'Walaal sawirka ii soo dir (ama reply ku qabo sawirka) oo ii sheeg sidaad rabto inaan kuugu qurxiyo ama kuugu edit gareeyo! 📸✨';
  }

  /**
   * High-level Photo Editing Pipeline:
   * 1. Attempts full generative multimodal editing via Gemini Native Image Editing API.
   * 2. Seamlessly falls back to local FFmpeg Studio Photo Enhancer if Gemini image models are unavailable/rate-limited.
   */
  public static async editPhoto(input: PhotoEditInput): Promise<PhotoEditResult | null> {
    if (!input.imageBase64) return null;

    let rawBuffer: Buffer;
    try {
      rawBuffer = Buffer.from(input.imageBase64, 'base64');
    } catch {
      return null;
    }

    if (rawBuffer.length < 128) {
      return null;
    }

    const mimeType = input.mimeType || 'image/jpeg';
    const cleanInstruction = this.extractEditInstruction(input.instruction);

    // 1. Primary: Gemini Native AI Photo Editing (true generative editing: backgrounds, outfits, studio retouching, styles)
    const geminiResult = await this.editPhotoWithGemini({
      imageBase64: input.imageBase64,
      mimeType,
      instruction: cleanInstruction,
      apiKeys: input.apiKeys || [],
      fetcher: input.fetcher,
      geminiModels: input.geminiModels,
    });

    if (geminiResult) {
      const caption = this.buildResultCaption({
        engine: 'gemini_ai',
        instruction: cleanInstruction,
        language: input.language,
        isStealthGroup: input.isStealthGroup,
      });
      return {
        buffer: geminiResult.buffer,
        mimeType: geminiResult.mimeType,
        engine: 'gemini_ai',
        modelUsed: geminiResult.modelUsed,
        aiNote: geminiResult.aiNote,
        caption,
      };
    }

    // 2. Guaranteed Local Fallback: FFmpeg Studio Photo Enhancer (HD clarity, lighting, color grade)
    const localResult = await this.enhancePhotoLocallyWithFfmpeg(rawBuffer, mimeType, cleanInstruction);
    if (localResult) {
      const caption = this.buildResultCaption({
        engine: 'ffmpeg_studio',
        instruction: cleanInstruction,
        language: input.language,
        isStealthGroup: input.isStealthGroup,
        studioPreset: localResult.preset,
      });
      return {
        buffer: localResult.buffer,
        mimeType: localResult.mimeType,
        engine: 'ffmpeg_studio',
        studioPreset: localResult.preset,
        caption,
      };
    }

    return null;
  }
}
