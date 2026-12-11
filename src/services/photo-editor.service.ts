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
  | 'vivid_hdr'
  | 'restore_clarity';

export type PhotoshopEditStyle =
  | 'photoshop_4k_pro'
  | 'passport_id'
  | 'portrait_blur'
  | 'restore_old'
  | 'cinematic_luxury'
  | 'product_commercial'
  | 'lighting_rescue'
  | 'bw_fineart'
  | 'cool_studio'
  | 'custom_scene';

export interface ImageDimensions {
  width: number;
  height: number;
}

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
  /** Optional target long-edge pixel size for 4K mastering (default 3840) */
  target4kLongEdge?: number;
}

export interface PhotoEditResult {
  /** Crisp preview JPEG buffer sent inline in WhatsApp chat (fast load & great for reply chains) */
  buffer: Buffer;
  mimeType: string;
  /** Optional true uncompressed 4K UHD master buffer (3840px long edge, zero WhatsApp compression) */
  master4kBuffer?: Buffer;
  master4kFileName?: string;
  master4kCaption?: string;
  /** True when router should also deliver the uncompressed 4K master file as a WhatsApp Document */
  deliverAs4kDocument?: boolean;
  /** Compact high-res JPEG buffer (<=2048px) cached for fast multi-turn Round #2/#3 edits */
  cacheBuffer?: Buffer;
  width?: number;
  height?: number;
  is4kMastered?: boolean;
  engine: PhotoEditEngine;
  photoshopStyle: PhotoshopEditStyle;
  caption: string;
  modelUsed?: string;
  studioPreset?: LocalStudioPreset;
  aiNote?: string;
}

export interface GeminiPhotoEditOutput {
  buffer: Buffer;
  mimeType: string;
  modelUsed: string;
  requestedImageSize?: '4K' | '2K' | '1K';
  aiNote?: string;
}

export interface LocalFfmpegEditOutput {
  buffer: Buffer;
  mimeType: string;
  preset: LocalStudioPreset;
  width?: number;
  height?: number;
  is4k?: boolean;
}

/**
 * 2026 State-of-the-Art Gemini Native Image-Editing Model Cascade:
 * 1. gemini-3.1-flash-image-preview (Nano Banana 2) — fast, native 4K UHD, elite multi-turn retouching
 * 2. gemini-3-pro-image-preview (Nano Banana Pro) — flagship studio Photoshop quality, native 4K UHD
 * 3. gemini-2.5-flash-image — fast 1K image-to-image (automatically elevated to 4K via Photoshop Mastering pass!)
 * 4. gemini-2.5-flash-image-preview & gemini-2.0-flash-exp-image-generation — reliable legacy fallbacks
 */
export const DEFAULT_GEMINI_IMAGE_EDIT_MODELS = [
  'gemini-3.1-flash-image-preview',
  'gemini-3-pro-image-preview',
  'gemini-2.5-flash-image',
  'gemini-2.5-flash-image-preview',
  'gemini-2.0-flash-exp-image-generation',
];

const SUPPORTED_ASPECT_RATIOS: Array<{ label: string; ratio: number }> = [
  { label: '1:1', ratio: 1 },
  { label: '4:5', ratio: 4 / 5 },
  { label: '5:4', ratio: 5 / 4 },
  { label: '3:4', ratio: 3 / 4 },
  { label: '4:3', ratio: 4 / 3 },
  { label: '2:3', ratio: 2 / 3 },
  { label: '3:2', ratio: 3 / 2 },
  { label: '9:16', ratio: 9 / 16 },
  { label: '16:9', ratio: 16 / 9 },
];

const PAYMENT_RECEIPT_PATTERN =
  /\b(?:zaad|edahab|e-?dahab|evc|evc\s*plus|sahal|premier\s*wallet|waafi|rasiid|rasiidka|rasiidkan|receipt|invoice|payment|paid|lacag\s*bixin|lacagtaan\s*diray|lacag\s*diray|waxaan\s*soo\s*diray\s*lacag)\b/i;

const EXPLICIT_EDIT_VERB_PATTERN =
  /(?:qurux(?:i|in|iy|iya|iyo|san)?|hagaaj(?:i|in|iy|iya|iyo)?|edit(?:\s*(?:garee|garay|ii\s*samee|iiga\s*samee|samee|this|my|the|photo|pic|image))?|retouch|beautif(?:y|ied)|enhance|upscale|photoshop|remaster|sharpen|denoise|color\s*grade|colorize|restore|filter\s*saar|bokeh|\b(?:blur|bluer|bluur|baluur)(?:red|ry)?\b|\b4k\b|\buhd\b|\bultra\s*hd\b|studio\s*(?:ka\s*dhig|portrait|photo)|passport\s*(?:photo|ka\s*dhig)|baasaboor\s*(?:sawir|ka\s*dhig)|sawir\s*aqoonsi|tayada\s*(?:sare\s*u\s*qaad|kordhi|hagaaji)|dib\s*u\s*soo\s*noolee|shiiqsan\s*(?:ka\s*saar|nadiifi)|(?:background|bg|dhabar(?:ka)?\s*dambe|gadaal(?:ka)?|gadaasha)(?:-?ka)?\s*(?:ka\s*)?(?:beddel|badal|badel|ka\s*saar|saar|blur|bluer|bluur|baluur|bokeh|gali|geli|ka\s*dhig|madoowee|caddee|qari|change|replace|remove|soften)|(?:change|replace|remove|blur|soften)\s+(?:the\s+)?background|dharka\s*(?:ka\s*)?(?:beddel|badal|badel)|(?:suit|suud|shaadh|khamiis|koofiyad|ookiyaale|muraayad|xijaab|dirac|guntiino|koodh|jaakad)\s*(?:madow|cad|buluug|cas|cagaar|qurux\s*badan)?\s*(?:ii\s*)?(?:gali|geli|saar|u\s*gali|u\s*geli|xidh)|put\s+(?:me|him|her|us|them)\s+in\b|(?:inta(?:\s+kale)?|wax(?:\s+yar)?|qaybta(?:\s+kale)?|halkan|halkaa|meeshan|midabka|iftiin(?:ka)?|wejiga|timaha|garka)\s*(?:ka\s*(?:sax|badal|beddel|bedel|saar|dhig|hagaaji|quruxi)|ii\s*(?:sax|badal|beddel|hagaaji|quruxi))|عدّ?ل\s*الصورة|جمّ?ل\s*الصورة|حسّ?ن\s*الصورة|غيّ?ر\s*الخلفية|احذف\s*الخلفية|أزل\s*الخلفية|عزل\s*الخلفية|فوتوشوب|جودة\s*4k)/i;

const EXPLICIT_EDIT_COMMAND_PATTERN =
  /^(?:[!./#@](?:edit|quruxi|qurux|hagaaji|retouch|beautify|enhance|blur|4k|photoshop|ps|hd|upscale|restore|passport|studio))\b/i;

const GENERIC_VISION_QUESTION_PATTERN =
  /(?:🖼️\s*\[sawir|📄\s*\[dukumenti|waa\s+maxay\s+sawir|maxaa\s+ku\s+jira|ii\s+akhri|iigu\s+akhri|ii\s+tarjun|ii\s+turjun|sheeg\s+waxa\s+ku\s+jira|sharax\s+sawir|what\s+is\s+(?:in\s+)?this\s+(?:photo|image|pic)|describe\s+this|read\s+this\s+(?:photo|image|screenshot)|explain\s+this\s+(?:photo|image|screenshot))/i;

const PURE_BLUR_ONLY_PATTERN =
  /(?:blur|bluer|bluur|baluur|bokeh|portrait\s*mode|عزل\s*الخلفية|ضبابية)/i;

const PASSPORT_PHOTO_PATTERN =
  /(?:passport|baasaboor|id\s*photo|sawir\s*aqoonsi|visa\s*photo|جواز\s*سفر)/i;

const RESTORE_OLD_PHOTO_PATTERN =
  /(?:restore|old\s*photo|sawir\s*duug|qadiimi|blurry|shiiqsan|dib\s*u\s*soo\s*noolee|colorize|midab\s*u\s*gali|xariiq|jeexan|ترميم\s*الصورة|توضيح\s*الصورة)/i;

const PRODUCT_COMMERCIAL_PATTERN =
  /(?:product\s*photo|commercial|alaab(?:ta|tan)?|dukaan|xayeysiis|iib\s*geyn|ecommerce|e-commerce|catalog|تصوير\s*منتج)/i;

const CINEMATIC_LUXURY_PATTERN =
  /(?:cinematic|filim|sunset|qorrax|dahab|golden\s*hour|golden|warm|vintage|retro|diiran|vogue|magazine|editorial|luxury|hollywood)/i;

const EXPLICIT_4K_DOCUMENT_PATTERN =
  /(?:\b4k\b|\buhd\b|\bultra\s*hd\b|\bphotoshop\b|\bps\b|\bhd\s*file\b|\b4k\s*file\b|\bfile\s*4k\b|\bdocument\b|\bdoc\b|\boriginal\s*(?:quality|file|size)\b|\bfull\s*(?:quality|res|resolution|hd)\b|\bprint\b|\bpassport\b|baasaboor|tayada\s*ugu\s*sarreysa|tayada\s*sare|aan\s*la\s*yarayn|فوتوشوب|جودة\s*عالية|ملف\s*4k)/i;

const GENERATIVE_SCENE_EDIT_PATTERN =
  /(?:xeeb|beach|badda|buur|mountain|magaalo|city|dubai|berbera|hargeysa|hargeisa|muqdisho|london|paris|masjid|masaajid|office|xafiis|suit|suud|dhar|dharka|shaadh|khamiis|jaakad|koodh|koofiyad|ookiyaale|glasses|muraayad|xijaab|dirac|cartoon|anime|pixar|3d|oil\s*painting|sketch|passport|baasaboor|ka\s*saar\s+(?:qof|dad|qoraal|watermark|background|gadaal)|remove\s+(?:person|people|text|watermark|background|object)|put\s+me\s+in|wear(?:ing)?|(?:background|bg|dhabar(?:ka)?\s*dambe|gadaal(?:ka)?)(?:-?ka)?\s*(?:ka\s*)?(?:beddel|badal|badel|ka\s*saar|cad\s*ka\s*dhig|buluug\s*ka\s*dhig|replace|change|remove)|change\s+(?:background|clothes|outfit|shirt|hair|sky)|replace\s+background|خلفية\s*(?:بحر|مدينة|مكتب|شاطئ|بيضاء|زرقاء)|كارتون|انمي|ملابس|بدلة)/i;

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

function makeEven(n: number): number {
  const rounded = Math.max(2, Math.round(n));
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

export class PhotoEditorService {
  /**
   * Pure-Node instant image header parser (JPEG, PNG, WEBP) with zero external dependencies.
   * Returns exact pixel dimensions in <0.1ms for aspect-ratio locking & 4K scaling math.
   */
  public static readImageDimensions(buf: Buffer | null | undefined): ImageDimensions | null {
    if (!buf || buf.length < 24) return null;

    // PNG: 89 50 4E 47 0D 0A 1A 0A ... IHDR width@16, height@20
    if (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47
    ) {
      const width = buf.readUInt32BE(16);
      const height = buf.readUInt32BE(20);
      if (width > 0 && height > 0 && width <= 32768 && height <= 32768) {
        return { width, height };
      }
      return null;
    }

    // WEBP: RIFF....WEBP
    if (
      buf.length >= 30 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      const chunk = buf.subarray(12, 16).toString('ascii');
      if (chunk === 'VP8X' && buf.length >= 30) {
        const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
        const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (chunk === 'VP8 ' && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
        const width = buf.readUInt16LE(26) & 0x3fff;
        const height = buf.readUInt16LE(28) & 0x3fff;
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (chunk === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
        const b0 = buf[21];
        const b1 = buf[22];
        const b2 = buf[23];
        const b3 = buf[24];
        const width = 1 + (((b1 & 0x3f) << 8) | b0);
        const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
        return width > 0 && height > 0 ? { width, height } : null;
      }
      return null;
    }

    // JPEG: scan SOF markers (0xC0..0xC3, 0xC5..0xC7, 0xC9..0xCB, 0xCD..0xCF)
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let offset = 2;
      while (offset + 9 < buf.length) {
        if (buf[offset] !== 0xff) {
          offset++;
          continue;
        }
        while (offset < buf.length && buf[offset] === 0xff) offset++;
        if (offset >= buf.length) break;
        const marker = buf[offset++];
        if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
        if (offset + 2 > buf.length) break;
        const segmentLen = buf.readUInt16BE(offset);
        if (segmentLen < 2 || offset + segmentLen > buf.length) break;

        const isSof =
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf);
        if (isSof && offset + 7 <= buf.length) {
          const height = buf.readUInt16BE(offset + 3);
          const width = buf.readUInt16BE(offset + 5);
          if (width > 0 && height > 0) {
            return { width, height };
          }
          return null;
        }
        offset += segmentLen;
      }
    }

    return null;
  }

  /**
   * Computes closest supported Gemini imageConfig aspect ratio so portraits/landscapes
   * NEVER get awkwardly cropped into a 1:1 square.
   */
  public static resolveClosestAspectRatio(dims: ImageDimensions | null): string | undefined {
    if (!dims || dims.width <= 0 || dims.height <= 0) return undefined;
    const actual = dims.width / dims.height;
    let best = SUPPORTED_ASPECT_RATIOS[0];
    let minDiff = Math.abs(Math.log(actual / best.ratio));
    for (const candidate of SUPPORTED_ASPECT_RATIOS) {
      const diff = Math.abs(Math.log(actual / candidate.ratio));
      if (diff < minDiff) {
        minDiff = diff;
        best = candidate;
      }
    }
    return best.label;
  }

  /**
   * Computes orientation-aware target pixel dimensions targeting a specified long edge (e.g. 3840 for 4K UHD)
   * while strictly preserving original aspect ratio and guaranteeing even dimensions for yuv420p JPEG.
   */
  public static computeScaledDimensions(
    dims: ImageDimensions | null,
    targetLongEdge: number = 3840,
    allowDownscale: boolean = false
  ): ImageDimensions {
    const safeTarget = makeEven(Math.max(512, Math.min(4096, targetLongEdge)));
    if (!dims || dims.width <= 0 || dims.height <= 0) {
      return { width: safeTarget, height: makeEven(Math.round(safeTarget * 0.75)) };
    }
    const longEdge = Math.max(dims.width, dims.height);
    if (!allowDownscale && longEdge >= safeTarget) {
      return { width: makeEven(dims.width), height: makeEven(dims.height) };
    }
    if (allowDownscale && longEdge <= safeTarget) {
      return { width: makeEven(dims.width), height: makeEven(dims.height) };
    }
    const scale = safeTarget / longEdge;
    return {
      width: makeEven(dims.width * scale),
      height: makeEven(dims.height * scale),
    };
  }

  /**
   * Returns true if the given Gemini model natively supports imageConfig.imageSize ("4K" / "2K").
   * gemini-2.5-flash-image and gemini-2.0-* reject imageSize with HTTP 400, so we exclude them!
   */
  public static supportsNative4KImageConfig(model: string): boolean {
    const m = (model || '').toLowerCase().trim();
    return (
      m.startsWith('gemini-3-pro-image') ||
      m.startsWith('gemini-3.1-flash-image') ||
      m.startsWith('gemini-3-flash-image') ||
      m.startsWith('gemini-nano-banana')
    );
  }

  /**
   * Determines whether the user wants the uncompressed 4K Master Document file
   * delivered right alongside the instant inline WhatsApp preview.
   */
  public static wantsUncompressed4KFile(instruction: string, isStealthGroup: boolean = false): boolean {
    const lower = (instruction || '').toLowerCase();
    if (EXPLICIT_4K_DOCUMENT_PATTERN.test(lower)) {
      return true;
    }
    // Keep casual stealth group tags natural (single message) unless user explicitly asked for 4K/Photoshop/file!
    if (isStealthGroup) {
      return false;
    }
    return false;
  }

  /**
   * Detects whether a quoted message caption was generated by CARDOSO AI's photo editor
   * so iterative replies ("inta kale ka sax", "background bluer gali", "4k file") ALWAYS stay in photo-edit mode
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
      clean.includes('photoshop 4k') ||
      clean.includes('4k ultra-hd') ||
      clean.includes('faylka 4k') ||
      clean.includes('here is your edited photo') ||
      clean.includes('here is your enhanced photo') ||
      clean.includes('4k studio') ||
      clean.includes('enhanced your photo') ||
      clean.includes('enhanced the lighting') ||
      clean.includes('صورتك بعد التعديل') ||
      clean.includes('تحسين الإضاءة')
    );
  }

  /**
   * Determines whether an incoming message is requesting photo editing / beautification / 4K Photoshop mastering.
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

    // 1. Explicit photo-edit commands (!edit, @edit, !quruxi, !4k, !photoshop, !ps, !passport, !restore, !blur)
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
    const replyingToEdited = Boolean(
      ctx.isReplyingToEditedPhoto || PhotoEditorService.isEditedPhotoCaption(ctx.quotedText)
    );
    if (replyingToEdited && (ctx.hasDirectImage || ctx.hasRecentImage)) {
      if (PURE_PRAISE_OR_CLOSURE_PATTERN.test(lower) || NON_EDIT_META_QUESTION_PATTERN.test(lower)) {
        return false;
      }
      return true;
    }

    // 4. Strong standalone photo-edit requests (work WITH OR WITHOUT an attached photo)
    const hasPhotoNoun =
      /\b(?:sawir(?:k|ka|kan|kaas|kayga|keyga|kaan|kiisa|keeda|keenna)?|photo|pic|picture|image|selfie|portrait|صورة|الصورة|صورتي)\b/i.test(
        lower
      );

    if (hasPhotoNoun && EXPLICIT_EDIT_VERB_PATTERN.test(lower)) {
      return true;
    }

    // Somali natural edit phrases referencing a photo even without repeating "edit"
    if (
      /(?:sawir(?:k|ka|kan|kaas|kayga|keyga)?\s+(?:i|ii|iiga|noo|nooga|u)?\s*(?:qurux|quruxi|qurxin|hagaaji|hagaajin|caddee|caddeey|nadiifi|beddel|badal|badel|ka\s*beddel|ka\s*badal|ka\s*bedel|ka\s*sax|ii\s*sax|ka\s*saar|ka\s*dhig|iftiin|hd|4k|uhd|photoshop|studio|passport|baasaboor|restore|cartoon|anime|blur|bluer|bluur|bokeh|background|dhabar|filter|si\s+qurux\s+badan|sida\s+photoshop))/i.test(
        lower
      ) ||
      /(?:(?:ii|i|iiga|noo)\s*(?:quruxi|qurux|hagaaji|sax|edit\s*garee|caddee|badal|beddel|4k\s*ka\s*dhig|photoshop\s*u\s*samee)\s+sawir(?:k|ka|kan|kaas|kayga|keyga)?)/i.test(
        lower
      ) ||
      /(?:edit\s+(?:this|my|the)\s+(?:photo|pic|picture|image|selfie)|beautify\s+(?:this|my|the)\s+(?:photo|pic|picture|image|selfie)|enhance\s+(?:this|my|the)\s+(?:photo|pic|picture|image|selfie)|retouch\s+(?:this|my|the)\s+(?:photo|pic|picture|image|selfie)|upscale\s+(?:this|my|the)\s+(?:photo|pic|picture|image|selfie)|restore\s+(?:this|my|the)\s+(?:photo|pic|picture|image)|fix\s+(?:this|my|the)\s+(?:photo|pic|picture|image|selfie))/i.test(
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

      if (
        /(?:(?:i|ii|iiga|noo|nooga)?\s*(?:quruxi|qurux|hagaaji|caddee|caddeey|nadiifi|madoowee|qafiifi|sii\s*quruxi|sii\s*hagaaji|sii\s*caddee))/i.test(
          lower
        ) ||
        /(?:^|\s)(?:edit|retouch|beautify|enhance|upscale|photoshop|ps|restore|passport|baasaboor|sharpen|brighten|lighten|blur|bluer|bluur|baluur|bokeh|hd|4k|uhd|cinematic|vintage|cartoon|anime|portrait|studio|filter|crop|zoom|background|bg)\b/i.test(
          lower
        ) ||
        /(?:ka\s*dhig\b|kadhig\b|ka\s*beddel\b|kabeddel\b|ka\s*badal\b|kabadal\b|ka\s*bedel\b|kabedel\b|ka\s*sax\b|kasax\b|ii\s*sax\b|i\s*sax\b|ka\s*saar\b|kasaar\b|\b(?:gali|geli|saar|ku\s*dar)\b|dhabar(?:ka)?\s*dambe|gadaal(?:ka)?|gadaasha|iftiin\s*(?:gali|geli|ku\s*dar|sii|ka\s*dhig)|madow\s+iyo\s+cadd?aan|mar\s+kale\s+(?:samee|hagaaji|quruxi)|si\s+qurux\s+badan\s+u\s+samee|sidaan\s+ku\s+dhaho\s+u\s+samee|sidaas\s+u\s+samee|sidaas\s+ka\s+dhig|sida\s+photoshop)/i.test(
          lower
        ) ||
        /(?:make\s+(?:it|me|this)\s+|turn\s+(?:it|me|this)\s+into\s+|add\s+(?:a\s+|an\s+|some\s+)?|remove\s+(?:the\s+)?|black\s+and\s+white|b&w\b|fix\s+(?:the\s+)?(?:lighting|this|it)|color\s*correct)/i.test(
          lower
        ) ||
        /(?:عدّ?ل|جمّ?ل|حسّ?ن|فوتوشوب|خلفية|أبيض\s*وأسود|كارتون|انمي|ستوديو|اضاءة|إضاءة|تعديل|ضبابية|عزل|ترميم)/i.test(lower)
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
        /(?:^(?:quruxi|i\s*quruxi|ii\s*quruxi|i\s*qurux|ii\s*qurux|hagaaji|ii\s*hagaaji|edit\s*garee|caddee|blur|bluer|bokeh|4k|4k\s*file|file\s*4k|photoshop|passport|restore|background|dhabar(?:ka)?\s*dambe|inta\s*(?:kale\s*)?ka\s*(?:sax|badal|beddel)|wax\s*(?:yar\s*)?ka\s*(?:sax|badal|beddel)|iftiin\s*gali|madow\s+iyo\s+cadd?aan\s+ka\s+dhig|studio\s+ka\s+dhig|cartoon\s+ka\s+dhig|anime\s+ka\s+dhig|hd\s+ka\s+dhig)\b)/i.test(
          lower
        ) ||
        /(?:hadda\s+(?:background|dhabar|gadaal|blur|bluer|bokeh|4k|photoshop|passport|restore|iftiin|suit|suud|dhar|midab|quruxi|hagaaji|caddee|madow\s+iyo\s+cadd?aan|cartoon|anime|studio|ka\s*sax|ka\s*badal|ka\s*beddel))/i.test(
          lower
        )
      ) {
        return true;
      }
    }

    return false;
  }

  /**
   * Cleans command prefixes while preserving explicit Photoshop mode hints (!4k, !photoshop, !passport, !restore, !blur).
   */
  public static extractEditInstruction(text: string): string {
    const raw = (text || '').trim();
    const lower = raw.toLowerCase();

    let modeHint = '';
    if (/^[!./#@](?:4k|uhd|upscale)\b/i.test(lower)) {
      modeHint = '4K Ultra-HD Photoshop studio retouch and upscale';
    } else if (/^[!./#@](?:photoshop|ps)\b/i.test(lower)) {
      modeHint = 'Adobe Photoshop 4K pro studio retouching, frequency-separation skin polish, dodge and burn, rich magazine color grade';
    } else if (/^[!./#@]passport\b/i.test(lower)) {
      modeHint = 'Official 4K studio passport ID photo with clean solid bright white or soft blue background and shadowless studio lighting';
    } else if (/^[!./#@]restore\b/i.test(lower)) {
      modeHint = 'Restore old, blurry, or damaged photo into a crystal-clear sharp 4K modern studio photograph';
    } else if (/^[!./#@]blur\b/i.test(lower)) {
      modeHint = '4K DSLR 85mm f/1.4 portrait background bokeh blur keeping subject razor-sharp';
    }

    let clean = raw
      .replace(
        /^(?:[!./#@](?:edit|quruxi|qurux|hagaaji|retouch|beautify|enhance|4k|uhd|photoshop|ps|hd|upscale|restore|passport|blur|studio|sawir|image|cardoso))\b\s*/gi,
        ''
      )
      .replace(/@(?:edit|quruxi|qurux|hagaaji|4k|photoshop|ps|passport|restore|blur|sawir|image|cardoso)\b/gi, '')
      .replace(/^[\s,:;\-]+/, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (modeHint && clean) {
      return `${modeHint}: ${clean}`;
    }
    if (modeHint) {
      return modeHint;
    }
    return (
      clean ||
      'Sawirkan 4K Ultra-HD sida Adobe Photoshop Studio oo kale u quruxi: iftiin studio, midab qani ah, maqaarka oo dabiici loo sifeeyay, iyo tayo fiiqan.'
    );
  }

  /**
   * Detects the exact Photoshop retouching style requested by the user (Somali, English, or Arabic).
   */
  public static detectPhotoshopStyle(instruction: string): PhotoshopEditStyle {
    const lower = (instruction || '').toLowerCase();

    if (PASSPORT_PHOTO_PATTERN.test(lower)) return 'passport_id';
    if (RESTORE_OLD_PHOTO_PATTERN.test(lower)) return 'restore_old';
    if (this.requiresGenerativeSceneEdit(lower)) return 'custom_scene';
    if (PURE_BLUR_ONLY_PATTERN.test(lower)) return 'portrait_blur';
    if (/(?:madow\s+iyo\s+cadd?aan|black\s*(?:and|&)\s*white|\bb&w\b|monochrome|grayscale|greyscale|أبيض\s*وأسود)/i.test(lower)) {
      return 'bw_fineart';
    }
    if (PRODUCT_COMMERCIAL_PATTERN.test(lower)) return 'product_commercial';
    if (CINEMATIC_LUXURY_PATTERN.test(lower)) return 'cinematic_luxury';
    if (/(?:cool|qabow|buluug|moody|cyber|neon)/i.test(lower)) return 'cool_studio';
    if (/(?:iftiin|caddee|caddeey|madow\s+yahay|mugdi|habeen|bright|brighten|lighten|light\s+up|exposure|اضاءة|إضاءة)/i.test(lower)) {
      return 'lighting_rescue';
    }
    return 'photoshop_4k_pro';
  }

  /**
   * Returns true if the user asked for a full generative edit (background swap, outfit change,
   * object removal, passport background, cartoon/anime style) beyond pure color/lighting/clarity grading.
   */
  public static requiresGenerativeSceneEdit(instruction: string): boolean {
    return GENERATIVE_SCENE_EDIT_PATTERN.test((instruction || '').toLowerCase());
  }

  /**
   * Picks the best local FFmpeg Photoshop 4K grading preset matched to the user's request.
   */
  public static selectStudioPreset(instruction: string): LocalStudioPreset {
    const lower = (instruction || '').toLowerCase();

    if (RESTORE_OLD_PHOTO_PATTERN.test(lower)) {
      return 'restore_clarity';
    }
    if (PURE_BLUR_ONLY_PATTERN.test(lower)) {
      return 'portrait_blur';
    }
    if (/(?:madow\s+iyo\s+cadd?aan|black\s*(?:and|&)\s*white|\bb&w\b|monochrome|grayscale|greyscale|أبيض\s*وأسود)/i.test(lower)) {
      return 'bw_portrait';
    }
    if (CINEMATIC_LUXURY_PATTERN.test(lower)) {
      return 'cinematic_warm';
    }
    if (/(?:cool|qabow|buluug|blue|night|habeen|moody|cyber|neon)/i.test(lower)) {
      return 'cool_studio';
    }
    if (/(?:iftiin|caddee|caddeey|madow\s+yahay|mugdi|bright|brighten|lighten|light\s+up|exposure|اضاءة|إضاءة)/i.test(lower)) {
      return 'brighten';
    }
    if (/(?:vivid|hdr|midab|colorful|shidan|vibrant|pop|\b4k\b|\buhd\b|\bhd\b|photoshop|sharp|sharpen|nadiifi)/i.test(lower)) {
      return 'vivid_hdr';
    }
    return 'studio_beautify';
  }

  /**
   * Builds a world-class Adobe Photoshop & Lightroom 4K retouching directive for Gemini Native Image Editing.
   * Tailors surgical instructions to the detected Photoshop mode while locking 100% real human identity.
   */
  public static buildGeminiEditPrompt(instruction: string): string {
    const cleanInstruction = this.extractEditInstruction(instruction);
    const style = this.detectPhotoshopStyle(cleanInstruction);

    const styleDirectives: Record<PhotoshopEditStyle, string> = {
      photoshop_4k_pro: [
        '3. ADOBE PHOTOSHOP 4K MASTER RETOUCHING:',
        '   - Shot-on-Sony-A7R-V + 85mm f/1.4 GM look: transform this into a breathtaking 4K Ultra-HD commercial magazine-quality photograph.',
        '   - Frequency-separation skin retouching: cleanly remove acne, temporary blemishes, excess oil shine, uneven harsh shadows, and JPEG compression noise while STRICTLY keeping authentic fine skin pores and natural micro-texture (NEVER waxy, smooth-plastic, or over-filtered!).',
        '   - Subtle Photoshop Dodge & Burn sculpting: gently lift highlights on cheekbones, nose bridge, and eyes (add natural crisp eye catchlights), deepen shadows softly for 3D depth.',
        '   - Balanced commercial studio lighting & gentle creamy optical depth-of-field separation from the background.',
        '   - Lightroom Editorial Color Grade: rich luminous skin tones, clean whites, deep velvety blacks, razor-sharp hair strands, eyelashes, and clothing fabric texture.',
      ].join('\n'),
      passport_id: [
        '3. OFFICIAL 4K STUDIO PASSPORT / ID PHOTO:',
        '   - Replace the background cleanly with a uniform, shadowless pure studio white background (or royal studio blue ONLY if explicitly requested).',
        '   - Center head and shoulders neatly with natural posture and balanced, even commercial studio softbox lighting on both sides of the face.',
        '   - Clean crisp hair/hijab edges, zero haloing, natural true-to-life skin texture, 4K print-ready sharpness.',
      ].join('\n'),
      portrait_blur: [
        '3. 4K DSLR 85mm f/1.2 OPTICAL PORTRAIT BOKEH:',
        '   - Keep the main subject (person/foreground) 100% tack-sharp in 4K Ultra-HD with clean Photoshop studio retouching and precise hair/shoulder edge separation.',
        '   - Render the background with rich, creamy, authentic optical shallow depth-of-field bokeh (natural circular light orbs, smooth depth gradient — zero rough cutout edges).',
      ].join('\n'),
      restore_old: [
        '3. 4K PHOTO RESTORATION & SUPER-RESOLUTION REMASTERING:',
        '   - Completely remove motion blur, out-of-focus softness, scratches, creases, grain, haze, and heavy compression artifacts.',
        '   - Reconstruct crisp, authentic 4K facial details, eyelashes, hair, fabric textures, and natural lighting faithfully matching the original person.',
        '   - If the original photo is faded or black-and-white and the user requested color, apply realistic period-accurate natural colors and balanced skin tones.',
      ].join('\n'),
      cinematic_luxury: [
        '3. 4K CINEMATIC / VOGUE EDITORIAL LUXURY GRADE:',
        '   - Apply high-end Hollywood/Vogue editorial color grading: warm golden key light, subtle cool atmospheric shadows, soft volumetric rim light separating the subject, crisp 4K micro-contrast, and luxury magazine skin retouching keeping authentic pores.',
      ].join('\n'),
      product_commercial: [
        '3. 4K COMMERCIAL PRODUCT STUDIO PHOTOGRAPHY:',
        '   - Upgrade lighting to crisp studio softbox reflections, clean rich colors, tack-sharp product labels/textures/materials, zero distractions, magazine-ready commercial advertising finish.',
      ].join('\n'),
      lighting_rescue: [
        '3. 4K LOW-LIGHT / NIGHT PHOTO RESCUE:',
        '   - Recover dark underexposed shadows cleanly and evenly like a 14-stop RAW file in Adobe Lightroom without washing out blacks or blowing out bright highlights.',
        '   - Eliminate high-ISO color noise completely, restore accurate natural skin tones, and sharpen facial & clothing details to true 4K clarity.',
      ].join('\n'),
      bw_fineart: [
        '3. 4K LEICA MONOCHROM FINE-ART BLACK & WHITE:',
        '   - Convert to timeless high-contrast fine-art monochrome with rich silver-halide midtones, luminous skin highlights, deep dramatic blacks, crisp eye catchlights, and 4K editorial sharpness.',
      ].join('\n'),
      cool_studio: [
        '3. 4K EDITORIAL COOL STUDIO PORTRAIT:',
        '   - Clean modern cool-toned studio lighting (crisp highlights, subtle slate-cyan shadows while keeping natural warm healthy skin tones), razor-sharp 4K detail, and subtle depth separation.',
      ].join('\n'),
      custom_scene: [
        '3. CUSTOM PHOTOSHOP 4K SCENE / OUTFIT / OBJECT EDIT:',
        '   - Execute the EXACT custom edit requested (background replacement, outfit/suit/hijab/dirac change, object/person removal, lighting/time-of-day swap, or artistic transformation) at full 4K Ultra-HD photorealistic quality.',
        '   - Match directional lighting, color temperature, ambient reflections, ground/contact shadows, perspective, and hair/clothing edge blending seamlessly so it looks 100% photographed in-camera — never pasted.',
      ].join('\n'),
    };

    return [
      'You are an elite Adobe Photoshop Master Retoucher and 4K Commercial Studio Photographer.',
      `USER EDIT REQUEST (may be in Somali, English, or Arabic): "${cleanInstruction}"`,
      '',
      'STRICT PHOTOSHOP MASTERING RULES:',
      '1. Edit THIS EXACT attached photograph — execute the user request accurately and artistically at maximum 4K Ultra-HD clarity.',
      '2. 100% IDENTITY LOCK (NON-NEGOTIABLE): Preserve EVERY person’s EXACT real face, eye shape, nose, lips, jawline, natural skin tone, age, expression, and hair/hijab (unless explicitly asked to change). NEVER morph them into a different person, NEVER lighten/alter their natural skin ethnicity, and NEVER create an artificial AI/plastic face.',
      styleDirectives[style],
      '4. Preserve original framing and composition cleanly with zero unintended cropping, watermarks, borders, or text overlays.',
      '5. Output the finished 4K master photograph directly as an image.',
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
   * Primary Engine: Gemini Native Multimodal 4K Image-to-Image Editing via REST API.
   * - Uses Nano Banana 2 (gemini-3.1-flash-image-preview) & Nano Banana Pro (gemini-3-pro-image-preview) with native imageConfig: { imageSize: "4K", aspectRatio }.
   * - Automatically retries with "2K" / no-imageConfig if a preview model returns 400 on imageSize.
   * - Rotates seamlessly across API keys on 429/503/403 and fails over across models cleanly.
   */
  public static async editPhotoWithGemini(params: {
    imageBase64: string;
    mimeType: string;
    instruction: string;
    apiKeys: string[];
    fetcher?: typeof fetch;
    geminiModels?: string[];
    aspectRatio?: string;
    prefer4K?: boolean;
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
    const prefer4K = params.prefer4K !== false;

    const overallDeadline = Date.now() + 55_000;

    for (const model of models) {
      if (Date.now() + 3000 > overallDeadline) {
        console.warn('[PhotoEditor] Overall Gemini 4K edit budget reached; switching to local 4K studio fallback.');
        break;
      }

      const supports4K = this.supportsNative4KImageConfig(model);
      // For native 4K models, try "4K" first; if a specific tier rejects "4K" with HTTP 400, gracefully retry once with "2K"
      const sizeTiers: Array<'4K' | '2K' | undefined> = supports4K
        ? prefer4K
          ? ['4K', '2K']
          : ['2K']
        : [undefined];

      let modelUnavailable = false;

      for (const requestedSize of sizeTiers) {
        if (modelUnavailable || Date.now() + 3000 > overallDeadline) break;
        let shouldDowngrade4kTo2k = false;

        for (let keyIdx = 0; keyIdx < keys.length; keyIdx++) {
          const remainingMs = overallDeadline - Date.now();
          if (remainingMs < 3000) break;

          const apiKey = keys[keyIdx];
          const perCallTimeoutMs = Math.min(36_000, remainingMs);
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), perCallTimeoutMs);

          const generationConfig: Record<string, any> = {
            responseModalities: ['TEXT', 'IMAGE'],
          };
          if (requestedSize) {
            generationConfig.imageConfig = {
              imageSize: requestedSize,
              ...(params.aspectRatio ? { aspectRatio: params.aspectRatio } : {}),
            };
          } else if (params.aspectRatio && model.toLowerCase().includes('2.5-flash-image')) {
            generationConfig.imageConfig = {
              aspectRatio: params.aspectRatio,
            };
          }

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
                generationConfig,
              }),
            });

            clearTimeout(timer);

            if (!response.ok) {
              const errBody = await response.text().catch(() => '');
              const status = response.status;
              console.warn(
                `[PhotoEditor] Gemini ${model}${requestedSize ? ` (${requestedSize})` : ''} (key #${keyIdx + 1}) returned HTTP ${status}: ${errBody.slice(0, 180)}`
              );

              if (status === 404) {
                modelUnavailable = true;
                break;
              }
              if (status === 400) {
                // Only downgrade 4K -> 2K on HTTP 400; otherwise skip model immediately
                if (requestedSize === '4K') {
                  shouldDowngrade4kTo2k = true;
                  break;
                }
                modelUnavailable = true;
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
              const dims = this.readImageDimensions(editedBuffer);
              console.log(
                `✅ [PhotoEditor] Gemini AI 4K edit succeeded with ${model}${requestedSize ? ` [${requestedSize}]` : ''} (${dims ? `${dims.width}x${dims.height}, ` : ''}${(editedBuffer.length / 1024).toFixed(1)} KB, ${outMime})`
              );
              return {
                buffer: editedBuffer,
                mimeType: outMime,
                modelUsed: model,
                requestedImageSize: requestedSize,
                aiNote: aiNote || undefined,
              };
            }

            console.warn(`[PhotoEditor] Gemini ${model} returned no image data; trying fallback...`);
            modelUnavailable = true;
            break;
          } catch (err: any) {
            clearTimeout(timer);
            console.warn(`[PhotoEditor] Gemini ${model} (key #${keyIdx + 1}) request error: ${err?.message || err}`);
          }
        }

        // Only advance from 4K to 2K tier when 4K specifically returned HTTP 400
        if (!shouldDowngrade4kTo2k) {
          break;
        }
      }
    }

    return null;
  }

  /**
   * Builds a crisp, fast-loading high-res preview JPEG (long edge capped at 2048px, quality q:v 1)
   * for instant WhatsApp chat preview & lightweight iterative Round #2/#3 editing cache.
   */
  public static async buildCrispPreviewJpeg(
    imageBuffer: Buffer,
    mimeType: string = 'image/jpeg',
    maxLongEdge: number = 2048
  ): Promise<Buffer> {
    if (!isValidImageBuffer(imageBuffer)) return imageBuffer;
    const dims = this.readImageDimensions(imageBuffer);
    const isJpeg = imageBuffer[0] === 0xff && imageBuffer[1] === 0xd8;
    if (isJpeg && dims && Math.max(dims.width, dims.height) <= maxLongEdge && imageBuffer.length <= 1_800_000) {
      return imageBuffer;
    }

    const ffmpegPath = ffmpegInstaller?.path || 'ffmpeg';
    const uid = crypto.randomBytes(6).toString('hex');
    const inPath = path.join(os.tmpdir(), `cardoso-prev-in-${uid}${extensionForMime(mimeType)}`);
    const outPath = path.join(os.tmpdir(), `cardoso-prev-out-${uid}.jpg`);

    const target = this.computeScaledDimensions(dims, maxLongEdge, true);
    const vf = `scale=${target.width}:${target.height}:flags=lanczos+accurate_rnd+full_chroma_int`;

    try {
      await fs.promises.writeFile(inPath, imageBuffer);
      await execFileAsync(
        ffmpegPath,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          inPath,
          '-vf',
          vf,
          '-frames:v',
          '1',
          '-pix_fmt',
          'yuv420p',
          '-q:v',
          '1',
          '-qmin',
          '1',
          '-qmax',
          '2',
          outPath,
        ],
        { timeout: 15_000, windowsHide: true }
      );
      const outBuf = await fs.promises.readFile(outPath);
      return isValidImageBuffer(outBuf) ? outBuf : imageBuffer;
    } catch {
      return imageBuffer;
    } finally {
      await fs.promises.unlink(inPath).catch(() => { });
      await fs.promises.unlink(outPath).catch(() => { });
    }
  }

  /**
   * Hybrid Photoshop 4K Super-Mastering Pass for Gemini AI outputs:
   * - If Gemini already returned native 4K (>=3000px) as clean JPEG <= 8 MB, preserves it directly!
   * - If Gemini returned 1K/2K (e.g. gemini-2.5-flash-image at 1024px) or huge raw PNG,
   *   gently elevates it to true 4K UHD (3840px long edge) with Lanczos+full_chroma_int super-scaling,
   *   subtle Camera Raw local clarity, and micro-edge sharpening WITHOUT distorting Gemini's AI colors!
   */
  public static async masterAiPhotoTo4KWithFfmpeg(
    aiBuffer: Buffer,
    mimeType: string = 'image/png',
    targetLongEdge: number = 3840
  ): Promise<{ buffer: Buffer; mimeType: string; width?: number; height?: number; is4k: boolean }> {
    const dims = this.readImageDimensions(aiBuffer);
    const currentLongEdge = dims ? Math.max(dims.width, dims.height) : 0;
    const isJpeg = aiBuffer[0] === 0xff && aiBuffer[1] === 0xd8;

    // Already native 4K JPEG and WhatsApp-friendly size -> keep exact pristine Gemini 4K pixels!
    if (currentLongEdge >= 3000 && isJpeg && aiBuffer.length <= 8_500_000) {
      return {
        buffer: aiBuffer,
        mimeType: 'image/jpeg',
        width: dims?.width,
        height: dims?.height,
        is4k: true,
      };
    }

    const ffmpegPath = ffmpegInstaller?.path || 'ffmpeg';
    const uid = crypto.randomBytes(6).toString('hex');
    const inPath = path.join(os.tmpdir(), `cardoso-4k-ai-in-${uid}${extensionForMime(mimeType)}`);
    const outPath = path.join(os.tmpdir(), `cardoso-4k-ai-out-${uid}.jpg`);

    const target = this.computeScaledDimensions(dims, targetLongEdge, false);
    const needsUpscale = currentLongEdge === 0 || currentLongEdge < targetLongEdge - 64;

    // Preserve Gemini's exact color grade; apply clean 4K Lanczos upscale + subtle Photoshop micro-clarity
    const vf = needsUpscale
      ? [
        'deblock=filter=weak:block=4',
        `scale=${target.width}:${target.height}:flags=lanczos+accurate_rnd+full_chroma_int`,
        'unsharp=lx=11:ly=11:la=0.18:cx=5:cy=5:ca=0.0',
        'unsharp=lx=5:ly=5:la=0.45:cx=3:cy=3:ca=0.10',
      ].join(',')
      : 'unsharp=lx=5:ly=5:la=0.20:cx=3:cy=3:ca=0.0';

    try {
      await fs.promises.writeFile(inPath, aiBuffer);
      await execFileAsync(
        ffmpegPath,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          inPath,
          '-vf',
          vf,
          '-frames:v',
          '1',
          '-pix_fmt',
          'yuv420p',
          '-q:v',
          '1',
          '-qmin',
          '1',
          '-qmax',
          '2',
          outPath,
        ],
        { timeout: 22_000, windowsHide: true }
      );
      const outBuf = await fs.promises.readFile(outPath);
      if (isValidImageBuffer(outBuf)) {
        const outDims = this.readImageDimensions(outBuf) || target;
        console.log(
          `✨ [PhotoEditor] 4K AI Master pass complete (${outDims.width}x${outDims.height}, ${(outBuf.length / 1024).toFixed(1)} KB)`
        );
        return {
          buffer: outBuf,
          mimeType: 'image/jpeg',
          width: outDims.width,
          height: outDims.height,
          is4k: Math.max(outDims.width, outDims.height) >= 3000,
        };
      }
    } catch (err: any) {
      console.warn(`[PhotoEditor] 4K AI Master pass notice: ${err?.message || err}`);
    } finally {
      await fs.promises.unlink(inPath).catch(() => { });
      await fs.promises.unlink(outPath).catch(() => { });
    }

    return {
      buffer: aiBuffer,
      mimeType,
      width: dims?.width,
      height: dims?.height,
      is4k: currentLongEdge >= 3000,
    };
  }

  /**
   * Guaranteed Zero-Fail Photoshop 4K Local Mastering Engine (FFmpeg Camera Raw + Lightroom Pipeline):
   * Stage 1: Deblock & hqdn3d noise removal at source resolution (wipes out WhatsApp JPEG artifacts).
   * Stage 2: Orientation-aware True 4K UHD Super-Upscale (3840px long edge, Lanczos + full chroma).
   * Stage 3: Photoshop S-Curve tone mapping (curves), skin-safe Vibrance, 3-Way Studio ColorBalance,
   *          and Dual-Pass Camera Raw Clarity + 4K Smart Sharpen (unsharp).
   */
  public static async enhancePhotoLocallyWithFfmpeg(
    imageBuffer: Buffer,
    mimeType: string = 'image/jpeg',
    instruction: string = '',
    targetLongEdge: number = 3840
  ): Promise<LocalFfmpegEditOutput | null> {
    if (!imageBuffer || imageBuffer.length < 128) {
      return null;
    }

    const ffmpegPath = ffmpegInstaller?.path || 'ffmpeg';
    const preset = this.selectStudioPreset(instruction);
    const uid = crypto.randomBytes(6).toString('hex');
    const inPath = path.join(os.tmpdir(), `cardoso-edit-in-${uid}${extensionForMime(mimeType)}`);
    const outPath = path.join(os.tmpdir(), `cardoso-edit-out-${uid}.jpg`);

    const srcDims = this.readImageDimensions(imageBuffer);
    const target = this.computeScaledDimensions(srcDims, targetLongEdge, false);
    const preClean = 'deblock=filter=weak:block=4,hqdn3d=1.2:1.2:3:3';
    const uhd4kScale = `scale=${target.width}:${target.height}:flags=lanczos+accurate_rnd+full_chroma_int`;

    const filterByPreset: Record<Exclude<LocalStudioPreset, 'portrait_blur'>, string> = {
      // Adobe Photoshop Studio Pro: S-curve, skin-safe vibrance, warm luminous midtones, dual-pass clarity & 4K sharpen
      studio_beautify: [
        preClean,
        uhd4kScale,
        "curves=master='0/0 0.14/0.11 0.50/0.54 0.85/0.89 1/1'",
        'vibrance=intensity=0.22',
        'colorbalance=rs=0.025:gs=0.01:bs=-0.02:rm=0.02:bm=-0.015',
        'unsharp=lx=13:ly=13:la=0.24:cx=5:cy=5:ca=0.0',
        'unsharp=lx=5:ly=5:la=0.58:cx=3:cy=3:ca=0.12',
        'vignette=angle=PI/7.5',
      ].join(','),

      // 4K Ultra-HD Commercial Vivid HDR Clarity
      vivid_hdr: [
        preClean,
        uhd4kScale,
        "curves=master='0/0 0.12/0.09 0.50/0.55 0.86/0.91 1/1'",
        'vibrance=intensity=0.34',
        'eq=contrast=1.06:brightness=0.015:gamma=1.03',
        'colorbalance=rs=0.02:gs=0.01:bs=-0.015:rm=0.02:bm=-0.01',
        'unsharp=lx=13:ly=13:la=0.32:cx=5:cy=5:ca=0.0',
        'unsharp=lx=5:ly=5:la=0.72:cx=3:cy=3:ca=0.14',
      ].join(','),

      // Old / Blurry Photo 4K Restoration & Clarity Rescue
      restore_clarity: [
        'deblock=filter=strong:block=4,hqdn3d=2.2:2.2:5:5',
        uhd4kScale,
        "curves=master='0/0 0.12/0.10 0.50/0.55 0.88/0.92 1/1'",
        'vibrance=intensity=0.24',
        'eq=contrast=1.08:gamma=1.05',
        'unsharp=lx=13:ly=13:la=0.38:cx=5:cy=5:ca=0.0',
        'unsharp=lx=5:ly=5:la=0.85:cx=3:cy=3:ca=0.15',
      ].join(','),

      // Leica Monochrom 4K Fine-Art Black & White Portrait
      bw_portrait: [
        preClean,
        uhd4kScale,
        'hue=s=0',
        "curves=master='0/0 0.16/0.10 0.50/0.53 0.84/0.91 1/1'",
        'eq=contrast=1.12:brightness=0.02',
        'unsharp=lx=13:ly=13:la=0.28:cx=5:cy=5:ca=0.0',
        'unsharp=lx=5:ly=5:la=0.72:cx=3:cy=3:ca=0.0',
        'vignette=angle=PI/5',
      ].join(','),

      // Hollywood / Vogue Golden Cinematic Teal-Gold LUT
      cinematic_warm: [
        preClean,
        uhd4kScale,
        "curves=master='0/0 0.15/0.11 0.50/0.53 0.85/0.89 1/1'",
        'vibrance=intensity=0.26',
        'colorbalance=rs=-0.03:gs=0.01:bs=0.04:rm=0.05:gm=0.02:bm=-0.04:rh=0.06:gh=0.03:bh=-0.05',
        'unsharp=lx=13:ly=13:la=0.26:cx=5:cy=5:ca=0.0',
        'unsharp=lx=5:ly=5:la=0.58:cx=3:cy=3:ca=0.12',
        'vignette=angle=PI/5.5',
      ].join(','),

      // Editorial Cool Modern Studio
      cool_studio: [
        preClean,
        uhd4kScale,
        "curves=master='0/0 0.14/0.11 0.50/0.53 0.86/0.90 1/1'",
        'vibrance=intensity=0.22',
        'colorbalance=rs=-0.04:gs=0.01:bs=0.07:rm=0.01:bm=0.04:rh=-0.02:bh=0.03',
        'unsharp=lx=13:ly=13:la=0.24:cx=5:cy=5:ca=0.0',
        'unsharp=lx=5:ly=5:la=0.58:cx=3:cy=3:ca=0.12',
        'vignette=angle=PI/6',
      ].join(','),

      // HDR Night / Low-Light Shadow Rescue (lifts dark shadows cleanly without washing out blacks!)
      brighten: [
        'deblock=filter=weak:block=4,hqdn3d=1.8:1.8:4:4',
        uhd4kScale,
        "curves=master='0/0 0.18/0.26 0.50/0.60 0.84/0.90 1/1'",
        'vibrance=intensity=0.20',
        'eq=gamma=1.10:contrast=1.05',
        'unsharp=lx=11:ly=11:la=0.22:cx=5:cy=5:ca=0.0',
        'unsharp=lx=5:ly=5:la=0.55:cx=3:cy=3:ca=0.10',
      ].join(','),
    };

    // Fast 4K Feathered DSLR Portrait Bokeh:
    // Applies smooth optical bokeh on a 1920px-capped working canvas if geq runs, then masters crisp 4K output
    // so geq never stalls CPU while still delivering genuine 4K UHD output!
    const blurWork = this.computeScaledDimensions(srcDims, 1600, true);
    const portraitBlurFilterComplex = [
      `[0:v]${preClean},scale=${blurWork.width}:${blurWork.height}:flags=lanczos+accurate_rnd+full_chroma_int,curves=master='0/0 0.14/0.11 0.50/0.54 0.85/0.89 1/1',vibrance=intensity=0.22,colorbalance=rs=0.02:gs=0.01:bs=-0.015,unsharp=lx=5:ly=5:la=0.55:cx=3:cy=3:ca=0.10,split=2[sharp][bgraw]`,
      `[bgraw]gblur=sigma=18[blurred]`,
      `[sharp]format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='255*clip(1.48-1.38*hypot((X-W/2)/(W*0.38),(Y-H*0.46)/(H*0.44)),0,1)'[fg]`,
      `[blurred][fg]overlay=0:0:format=auto,${uhd4kScale},unsharp=lx=5:ly=5:la=0.35:cx=3:cy=3:ca=0.08,format=yuv420p[out]`,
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
            '-pix_fmt',
            'yuv420p',
            '-q:v',
            '1',
            '-qmin',
            '1',
            '-qmax',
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
            '-pix_fmt',
            'yuv420p',
            '-q:v',
            '1',
            '-qmin',
            '1',
            '-qmax',
            '2',
            outPath,
          ];

      await execFileAsync(ffmpegPath, ffmpegArgs, { timeout: 25_000, windowsHide: true });

      const enhancedBuffer = await fs.promises.readFile(outPath);
      if (isValidImageBuffer(enhancedBuffer)) {
        const outDims = this.readImageDimensions(enhancedBuffer) || target;
        const is4k = Math.max(outDims.width, outDims.height) >= 3000;
        console.log(
          `✅ [PhotoEditor] Local FFmpeg 4K Photoshop mastering succeeded (preset=${preset}, ${outDims.width}x${outDims.height}, ${(enhancedBuffer.length / 1024).toFixed(1)} KB)`
        );
        return {
          buffer: enhancedBuffer,
          mimeType: 'image/jpeg',
          preset,
          width: outDims.width,
          height: outDims.height,
          is4k,
        };
      }
      return null;
    } catch (err: any) {
      console.error(`[PhotoEditor] Local FFmpeg 4K studio enhancement failed: ${err?.message || err}`);
      return null;
    } finally {
      await fs.promises.unlink(inPath).catch(() => { });
      await fs.promises.unlink(outPath).catch(() => { });
    }
  }

  /**
   * Builds a natural, human, gender-safe WhatsApp caption for the 4K Photoshop edited photo.
   * Respects stealth human group mode (never mentions CARDOSO AI or bot terminology!).
   */
  public static buildResultCaption(params: {
    engine: PhotoEditEngine;
    instruction: string;
    language?: string;
    isStealthGroup?: boolean;
    studioPreset?: LocalStudioPreset;
    width?: number;
    height?: number;
    is4kMastered?: boolean;
    deliverAs4kDocument?: boolean;
  }): string {
    const lang = params.language || 'so';
    const isStealth = Boolean(params.isStealthGroup);
    const wantedSceneEdit = this.requiresGenerativeSceneEdit(params.instruction);
    const resBadge =
      params.width && params.height
        ? params.is4kMastered
          ? `4K Ultra-HD (${params.width}×${params.height})`
          : `HD (${params.width}×${params.height})`
        : params.is4kMastered
          ? '4K Ultra-HD'
          : 'HD';

    const docHintSo = params.deliverAs4kDocument
      ? '\n📎 Faylka 4K ee aan la yarayn (Zero-Compression) hoos ayaan kuugu soo diray!'
      : '\n💡 Qor *"4k file"* haddii aad rabto faylka 4K ee aan la yarayn, ama sawirkan reply ku qabo si aan wax kale uga saxo.';
    const docHintEn = params.deliverAs4kDocument
      ? '\n📎 Uncompressed 4K Master File attached right below!'
      : '\n💡 Reply *"4k file"* for the uncompressed 4K file, or reply with any extra tweaks.';
    const docHintAr = params.deliverAs4kDocument
      ? '\n📎 تم إرسال ملف 4K الأصلي بدون ضغط أسفل هذه الرسالة!'
      : '\n💡 ردّ بـ *"4k file"* للحصول على الملف الأصلي 4K بدون ضغط، أو اطلب أي تعديل إضافي.';

    if (params.engine === 'gemini_ai') {
      if (isStealth) {
        if (lang === 'en') return 'Here is your 4K edited photo ✨';
        if (lang === 'ar') return 'تفضل صورتك بعد التعديل 4K ✨';
        return 'Waa kan sawirkii oo 4K kuu qurxiyay walaal ✨';
      }
      if (lang === 'en') {
        return `Here is your Photoshop ${resBadge} edited photo! ✨📸${docHintEn}`;
      }
      if (lang === 'ar') {
        return `تفضل صورتك بعد التعديل الاحترافي Photoshop ${resBadge}! ✨📸${docHintAr}`;
      }
      return `Waa kan sawirkaagii oo *Photoshop ${resBadge}* loo qurxiyay walaal! ✨📸${docHintSo}`;
    }

    // Honest caption when local FFmpeg 4K Studio Enhancer ran as fallback
    if (wantedSceneEdit) {
      if (lang === 'en') {
        return isStealth
          ? 'Enhanced the lighting and 4K clarity for now ✨ (full background/outfit AI edit is busy right now — try again in a minute).'
          : `I mastered the photo to ${resBadge} with Photoshop lighting, color & sharpness for now ✨📸 (full AI background/outfit editing is temporarily busy — send it again in a moment for the full swap!).`;
      }
      if (lang === 'ar') {
        return `تم تحسين الإضاءة والألوان والوضوح بجودة ${resBadge} الآن ✨📸 (خدمة تعديل الخلفية/الملابس بالذكاء الاصطناعي مشغولة مؤقتاً، أعد المحاولة بعد دقيقة).`;
      }
      return isStealth
        ? 'Iftiinka iyo tayada 4K ayaan kuu hagaajiyay hadda walaal ✨ (qaybta beddelka background/dharka ayaa hadda yara mashquul ah, daqiiqad kadib mar kale soo dir).'
        : `Waa kan sawirkaagii oo aan iftiinka, midabka iyo tayada *${resBadge}* kaaga qurxiyay walaal ✨📸 (qaybta AI ee beddelka background/dharka ayaa hadda yara mashquul ah, daqiiqad kadib mar kale iiga soo dir si aan beddelkaas buuxa kuugu sameeyo).`;
    }

    if (params.studioPreset === 'portrait_blur') {
      if (lang === 'en') {
        return isStealth
          ? 'Added 4K portrait background blur to your photo ✨'
          : `Here is your ${resBadge} edited photo with DSLR portrait background blur! ✨📸${docHintEn}`;
      }
      if (lang === 'ar') {
        return `تفضل صورتك بجودة ${resBadge} بعد عزل وضبابية الخلفية! ✨📸${docHintAr}`;
      }
      return isStealth
        ? 'Waa kan sawirkii oo background-ka blur kuugu galiyay walaal ✨'
        : `Waa kan sawirkaagii oo aan dhabarka dambe (background-ka) blur iyo *${resBadge}* kaaga dhigay walaal! ✨📸${docHintSo}`;
    }

    if (lang === 'en') {
      return isStealth
        ? 'Enhanced your photo to 4K ✨'
        : `Here is your Photoshop ${resBadge} enhanced photo with studio lighting, color grading & crisp clarity! ✨📸${docHintEn}`;
    }
    if (lang === 'ar') {
      return `تفضل صورتك بعد تحسين الإضاءة والألوان والوضوح بجودة Photoshop ${resBadge}! ✨📸${docHintAr}`;
    }
    return isStealth
      ? 'Waa kan sawirkii oo iftiinka iyo tayada 4K kuu qurxiyay walaal ✨'
      : `Waa kan sawirkaagii oo aan *Photoshop ${resBadge}* (iftiin studio, midab qani ah & tayo fiiqan) kuugu qurxiyay walaal! ✨📸${docHintSo}`;
  }

  /**
   * Builds the caption for the uncompressed 4K Master Document file.
   */
  public static build4kDocumentCaption(
    width?: number,
    height?: number,
    language: string = 'so',
    isStealthGroup: boolean = false
  ): string {
    const dimLabel = width && height ? `${width}×${height}` : '4K UHD';
    if (isStealthGroup) {
      if (language === 'en') return `4K full-resolution file (${dimLabel}) ✨`;
      if (language === 'ar') return `ملف 4K بالدقة الكاملة (${dimLabel}) ✨`;
      return `Waa kan faylka 4K ee tayada buuxda (${dimLabel}) walaal ✨`;
    }
    if (language === 'en') {
      return `📸 *4K Ultra-HD Master File (${dimLabel})* — Uncompressed Photoshop quality (0% WhatsApp compression).`;
    }
    if (language === 'ar') {
      return `📸 *ملف 4K Ultra-HD الأصلي (${dimLabel})* — جودة فوتوشوب كاملة بدون ضغط واتساب.`;
    }
    return `📸 *Faylka 4K Ultra-HD (${dimLabel})* — Tayo Photoshop ah oo aan WhatsApp yarayn (Zero-Compression).`;
  }

  /**
   * Builds a warm prompt when a user asks to edit a photo without attaching/replying to one yet.
   */
  public static buildMissingPhotoPrompt(language: string = 'so', isStealthGroup: boolean = false): string {
    if (language === 'en') {
      return isStealthGroup
        ? 'Send the photo (or reply to it) and tell me how you want it edited 📸'
        : 'Send me the photo (or reply to the photo) and tell me how you want me to retouch or upgrade it to 4K Photoshop quality! 📸✨\n\n*Try:* `!4k`, `!photoshop`, `!blur`, `!passport`, `!restore`, or describe any background/outfit change.';
    }
    if (language === 'ar') {
      return 'أرسل لي الصورة (أو ردّ على الصورة) وأخبرني كيف تريد تعديلها أو تحويلها إلى جودة 4K فوتوشوب! 📸✨';
    }
    return isStealthGroup
      ? 'Sawirka ii soo dir (ama reply ku qabo) oo ii sheeg sidaad rabto inaan kuugu qurxiyo walaal 📸'
      : 'Walaal sawirka ii soo dir (ama reply ku qabo sawirka) oo ii sheeg sidaad rabto inaan **4K Photoshop** kuugu qurxiyo! 📸✨\n\n*Tusaale:* `4k ka dhig`, `background blur gali`, `suit madow ii gali`, `passport ka dhig`, ama `!photoshop`.';
  }

  /**
   * High-level 4K Photoshop Photo Editing Pipeline:
   * 1. Parses original pixel dimensions to lock exact aspect ratio (no awkward cropping!).
   * 2. Attempts full generative multimodal 4K editing via Gemini Nano Banana 2 / Pro / Flash.
   * 3. Elevates AI output via Hybrid 4K Mastering pass if below 4K (3840px long edge).
   * 4. Seamlessly falls back to Local FFmpeg Photoshop 4K Camera Raw Studio if Gemini is unavailable/busy.
   * 5. Returns crisp inline WhatsApp preview + true uncompressed 4K UHD Master buffer + lightweight cache buffer.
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
    const photoshopStyle = this.detectPhotoshopStyle(cleanInstruction);
    const target4kLongEdge = input.target4kLongEdge || 3840;
    const inputDims = this.readImageDimensions(rawBuffer);
    const aspectRatio = this.resolveClosestAspectRatio(inputDims);
    const deliverAs4kDocument = this.wantsUncompressed4KFile(input.instruction, Boolean(input.isStealthGroup));

    // If user sent a huge >4.5 MB uncompressed photo as a Document, send a crisp <=2048px copy to Gemini
    // so Gemini API never rejects oversized base64 payloads!
    let geminiInputBase64 = input.imageBase64;
    let geminiInputMime = mimeType;
    if (rawBuffer.length > 4_500_000) {
      const compactInput = await this.buildCrispPreviewJpeg(rawBuffer, mimeType, 2048);
      if (isValidImageBuffer(compactInput)) {
        geminiInputBase64 = compactInput.toString('base64');
        geminiInputMime = 'image/jpeg';
      }
    }

    // 1. Primary: Gemini Native 4K AI Photo Editing (Nano Banana 2 / Pro / Flash)
    const geminiResult = await this.editPhotoWithGemini({
      imageBase64: geminiInputBase64,
      mimeType: geminiInputMime,
      instruction: cleanInstruction,
      apiKeys: input.apiKeys || [],
      fetcher: input.fetcher,
      geminiModels: input.geminiModels,
      aspectRatio,
      prefer4K: true,
    });

    if (geminiResult) {
      const mastered = await this.masterAiPhotoTo4KWithFfmpeg(
        geminiResult.buffer,
        geminiResult.mimeType,
        target4kLongEdge
      );
      const previewBuffer = await this.buildCrispPreviewJpeg(mastered.buffer, mastered.mimeType, 2048);
      const dimTag = mastered.width && mastered.height ? `${mastered.width}x${mastered.height}` : '4K';
      const shouldSendDoc = deliverAs4kDocument && mastered.is4k;

      const caption = this.buildResultCaption({
        engine: 'gemini_ai',
        instruction: cleanInstruction,
        language: input.language,
        isStealthGroup: input.isStealthGroup,
        width: mastered.width,
        height: mastered.height,
        is4kMastered: mastered.is4k,
        deliverAs4kDocument: shouldSendDoc,
      });

      return {
        buffer: previewBuffer,
        mimeType: 'image/jpeg',
        master4kBuffer: mastered.buffer,
        master4kFileName: input.isStealthGroup ? `Photo_4K_${dimTag}.jpg` : `CARDOSO_4K_Photoshop_${dimTag}.jpg`,
        master4kCaption: this.build4kDocumentCaption(
          mastered.width,
          mastered.height,
          input.language,
          input.isStealthGroup
        ),
        deliverAs4kDocument: shouldSendDoc,
        cacheBuffer: previewBuffer,
        width: mastered.width,
        height: mastered.height,
        is4kMastered: mastered.is4k,
        engine: 'gemini_ai',
        photoshopStyle,
        modelUsed: geminiResult.modelUsed,
        aiNote: geminiResult.aiNote,
        caption,
      };
    }

    // 2. Guaranteed Local Fallback: FFmpeg Photoshop 4K Camera Raw Studio
    const localResult = await this.enhancePhotoLocallyWithFfmpeg(
      rawBuffer,
      mimeType,
      cleanInstruction,
      target4kLongEdge
    );
    if (localResult) {
      const previewBuffer = await this.buildCrispPreviewJpeg(localResult.buffer, localResult.mimeType, 2048);
      const dimTag = localResult.width && localResult.height ? `${localResult.width}x${localResult.height}` : '4K';
      const shouldSendDoc = deliverAs4kDocument && Boolean(localResult.is4k);

      const caption = this.buildResultCaption({
        engine: 'ffmpeg_studio',
        instruction: cleanInstruction,
        language: input.language,
        isStealthGroup: input.isStealthGroup,
        studioPreset: localResult.preset,
        width: localResult.width,
        height: localResult.height,
        is4kMastered: localResult.is4k,
        deliverAs4kDocument: shouldSendDoc,
      });

      return {
        buffer: previewBuffer,
        mimeType: 'image/jpeg',
        master4kBuffer: localResult.buffer,
        master4kFileName: input.isStealthGroup ? `Photo_4K_${dimTag}.jpg` : `CARDOSO_4K_Photoshop_${dimTag}.jpg`,
        master4kCaption: this.build4kDocumentCaption(
          localResult.width,
          localResult.height,
          input.language,
          input.isStealthGroup
        ),
        deliverAs4kDocument: shouldSendDoc,
        cacheBuffer: previewBuffer,
        width: localResult.width,
        height: localResult.height,
        is4kMastered: localResult.is4k,
        engine: 'ffmpeg_studio',
        photoshopStyle,
        studioPreset: localResult.preset,
        caption,
      };
    }

    return null;
  }
}
