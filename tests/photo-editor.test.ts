import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg';
import { PhotoEditorService } from '../src/services/photo-editor.service.js';
import { StudentAdvisorEngine } from '../src/advisor/advisor-engine.js';
import { MessageRouter } from '../src/pipeline/message-router.js';
import { WhatsAppManagerService } from '../src/services/whatsapp-manager.service.js';
import { config } from '../src/config/env.js';

const execFileAsync = promisify(execFile);

let passed = 0;
let failed = 0;

function assert(condition: unknown, message: string): void {
  if (condition) {
    console.log(`  [PASS] ${message}`);
    passed++;
  } else {
    console.error(`  [FAIL] ${message}`);
    failed++;
  }
}

async function createSampleTestJpeg(): Promise<Buffer> {
  const ffmpegPath = ffmpegInstaller?.path || 'ffmpeg';
  const outPath = path.join(os.tmpdir(), `cardoso-sample-src-${Date.now()}.jpg`);
  try {
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=320x240:rate=1',
        '-frames:v',
        '1',
        '-q:v',
        '3',
        outPath,
      ],
      { timeout: 15_000, windowsHide: true }
    );
    return await fs.promises.readFile(outPath);
  } finally {
    await fs.promises.unlink(outPath).catch(() => {});
  }
}

function createInMemoryStudentMemory(): any {
  const history: Array<{ role: 'user' | 'model'; content: string }> = [];
  return {
    getOrCreateStudent: async (rawId: string) => ({
      studentId: `stu_${rawId.replace(/\D/g, '') || '1'}`,
      firstName: undefined,
      interests: '',
      occupation: '',
      createdAt: Date.now(),
    }),
    getConversationHistory: async () => history.slice(-14),
    saveMessage: async (msg: any) => {
      history.push({ role: msg.role, content: msg.content });
    },
    updateUserProfile: async () => {},
    getCustomConfig: async () => null,
    getRecentModelMessages: async () => [],
  };
}

async function runTests(): Promise<void> {
  console.log('\n========================================');
  console.log('RUNNING TEST SUITE: Photo Editing & Enhancement (Sawir Hagaajinta / Sawir Qurxinta)');
  console.log('========================================');

  // ─── 1. Intent Detection: Somali, English, Arabic positives & strict negatives ───
  assert(PhotoEditorService.isPhotoEditRequest('sawir i quruxi', false), 'Matches "sawir i quruxi" even without photo yet');
  assert(PhotoEditorService.isPhotoEditRequest('sawir i qurux', false), 'Matches user exact phrase "sawir i qurux"');
  assert(PhotoEditorService.isPhotoEditRequest('sawirkan ii hagaaji', false), 'Matches "sawirkan ii hagaaji"');
  assert(PhotoEditorService.isPhotoEditRequest('sawirka ii edit garee oo background-ka xeeb ka dhig', true), 'Matches Somali background edit request');
  assert(PhotoEditorService.isPhotoEditRequest('quruxi', { hasDirectImage: true }), 'Matches short caption "quruxi" on attached photo');
  assert(PhotoEditorService.isPhotoEditRequest('suit madow ii gali', { hasDirectImage: true }), 'Matches Somali outfit edit "suit madow ii gali" on photo');
  assert(PhotoEditorService.isPhotoEditRequest('madow iyo caddaan ka dhig', { hasDirectImage: true }), 'Matches Somali B&W edit on photo');
  assert(PhotoEditorService.isPhotoEditRequest('iftiin gali wuu madow yahay', { hasDirectImage: true }), 'Matches Somali lighting fix on photo');
  assert(PhotoEditorService.isPhotoEditRequest('!edit background-ka studio ka dhig', true), 'Matches explicit !edit command');
  assert(PhotoEditorService.isPhotoEditRequest('@quruxi', true), 'Matches explicit @quruxi command');
  assert(PhotoEditorService.isPhotoEditRequest('!4k', true), 'Matches explicit !4k command');
  assert(PhotoEditorService.isPhotoEditRequest('!photoshop', true), 'Matches explicit !photoshop command');
  assert(PhotoEditorService.isPhotoEditRequest('!passport', true), 'Matches explicit !passport command');
  assert(PhotoEditorService.isPhotoEditRequest('!restore', true), 'Matches explicit !restore command');
  assert(PhotoEditorService.isPhotoEditRequest('sawir 4k ka dhig oo sida photoshop oo kale u quruxi', false), 'Matches user exact 4K Photoshop request even without photo yet');
  assert(PhotoEditorService.isPhotoEditRequest('4k file', { hasRecentImage: true }), 'Matches "4k file" follow-up on recent edited photo');
  assert(PhotoEditorService.supportsNative4KImageConfig('gemini-3.1-flash-image-preview'), 'Recognizes gemini-3.1-flash-image-preview native 4K support');
  assert(PhotoEditorService.supportsNative4KImageConfig('gemini-3-pro-image-preview'), 'Recognizes gemini-3-pro-image-preview native 4K support');
  assert(!PhotoEditorService.supportsNative4KImageConfig('gemini-2.5-flash-image'), 'Correctly excludes gemini-2.5-flash-image from imageSize:4K');
  assert(PhotoEditorService.detectPhotoshopStyle('passport photo background cad ka dhig') === 'passport_id', 'Detects passport_id Photoshop mode');
  assert(PhotoEditorService.detectPhotoshopStyle('sawir duug ah oo shiiqsan dib u soo noolee') === 'restore_old', 'Detects restore_old Photoshop mode');
  assert(PhotoEditorService.detectPhotoshopStyle('sawir 4k ka dhig sida photoshop') === 'photoshop_4k_pro', 'Detects photoshop_4k_pro master mode');
  assert(PhotoEditorService.resolveClosestAspectRatio({ width: 720, height: 1280 }) === '9:16', 'Locks portrait 720x1280 photo to 9:16 aspect ratio');
  assert(PhotoEditorService.resolveClosestAspectRatio({ width: 320, height: 240 }) === '4:3', 'Locks landscape 320x240 photo to 4:3 aspect ratio');
  const scaledPortrait = PhotoEditorService.computeScaledDimensions({ width: 720, height: 1280 }, 3840);
  assert(scaledPortrait.width === 2160 && scaledPortrait.height === 3840, `Computes exact 4K portrait dimensions (${scaledPortrait.width}x${scaledPortrait.height})`);
  assert(PhotoEditorService.isPhotoEditRequest('edit this photo and make it studio portrait', true), 'Matches English edit request');
  assert(PhotoEditorService.isPhotoEditRequest('عدل الصورة وجمّل الإضاءة', true), 'Matches Arabic edit request');
  assert(PhotoEditorService.isPhotoEditRequest('hadda madow iyo caddaan ka dhig', { hasRecentImage: true }), 'Matches iterative follow-up on recent chat photo');
  assert(PhotoEditorService.isPhotoEditRequest('sawirk background bluer gali', { hasDirectImage: true }), 'Matches user exact typo "sawirk background bluer gali"');
  assert(PhotoEditorService.isPhotoEditRequest('inta kale ka sax', { hasDirectImage: true, isReplyingToEditedPhoto: true }), 'Matches iterative reply "inta kale ka sax" on edited photo');
  assert(PhotoEditorService.isPhotoEditRequest('dhabarka dambe blur gali', { hasRecentImage: true }), 'Matches "dhabarka dambe blur gali" on recent photo');
  assert(
    !PhotoEditorService.isPhotoEditRequest('mahadsanid walaal waa qurux badan', {
      hasDirectImage: true,
      isReplyingToEditedPhoto: true,
    }),
    'Pure praise reply "mahadsanid walaal waa qurux badan" on edited photo does NOT falsely re-edit'
  );
  assert(
    PhotoEditorService.isEditedPhotoCaption('Waa kan sawirkaagii oo la qurxiyay walaal! ✨📸\nHaddii aad rabto wax kale oo laga beddelo, sawirkan reply ku qabo oo ii sheeg.'),
    'Recognizes bot edited-photo caption across restarts'
  );

  // Strict negatives: MUST NOT hijack vision Q&A, receipts, or text-to-image!
  assert(!PhotoEditorService.isPhotoEditRequest('waa maxay sawirkan?', { hasDirectImage: true }), 'Does NOT hijack ordinary Somali vision question "waa maxay sawirkan?"');
  assert(!PhotoEditorService.isPhotoEditRequest('ii akhri sawirkan', { hasDirectImage: true }), 'Does NOT hijack "ii akhri sawirkan"');
  assert(!PhotoEditorService.isPhotoEditRequest('🖼️ [Sawir – Fadlan sawirkan eeg oo ka hadal waxa ku jira]', { hasDirectImage: true }), 'Does NOT hijack default captionless-photo vision placeholder');
  assert(!PhotoEditorService.isPhotoEditRequest('waa kan rasiidka zaad lacagtaan diray', { hasDirectImage: true }), 'Does NOT hijack Zaad payment receipt screenshot');
  assert(!PhotoEditorService.isPhotoEditRequest('paid via edahab receipt', { hasDirectImage: true }), 'Does NOT hijack eDahab payment receipt screenshot');
  assert(!PhotoEditorService.isPhotoEditRequest('@sawir libaax duurka jooga', false), 'Does NOT hijack text-to-image "@sawir libaax duurka jooga"');
  assert(!PhotoEditorService.isPhotoEditRequest('ii samee sawir baabuur cas', false), 'Does NOT hijack text-to-image "ii samee sawir baabuur cas"');
  assert(!PhotoEditorService.isPhotoEditRequest('asc walaal sidee tahay', { hasRecentImage: true }), 'Does NOT hijack normal greeting when a recent photo is cached');

  // ─── 2. Real Local FFmpeg Studio Enhancement (runs actual bundled ffmpeg binary!) ───
  const sampleJpeg = await createSampleTestJpeg();
  assert(sampleJpeg.length > 500 && sampleJpeg[0] === 0xff && sampleJpeg[1] === 0xd8, `Created real sample JPEG (${sampleJpeg.length} bytes)`);

  const beautified = await PhotoEditorService.enhancePhotoLocallyWithFfmpeg(sampleJpeg, 'image/jpeg', 'sawir i quruxi');
  assert(Boolean(beautified), 'Real FFmpeg local studio beautify succeeded');
  assert(Boolean(beautified && beautified.buffer.length > 1000), `FFmpeg beautified output is non-empty (${beautified?.buffer.length} bytes)`);
  assert(Boolean(beautified && beautified.buffer[0] === 0xff && beautified.buffer[1] === 0xd8), 'FFmpeg beautified output is valid JPEG');
  assert(beautified?.preset === 'studio_beautify', 'Selected studio_beautify preset for "sawir i quruxi"');
  const beautifiedDims = PhotoEditorService.readImageDimensions(beautified?.buffer);
  assert(
    Boolean(beautifiedDims && beautifiedDims.width === 3840 && beautifiedDims.height === 2880 && beautified?.is4k),
    `Real FFmpeg 4K Photoshop mastering produced true 4K UHD JPEG (${beautifiedDims?.width}x${beautifiedDims?.height})`
  );

  const restoreEnhanced = await PhotoEditorService.enhancePhotoLocallyWithFfmpeg(sampleJpeg, 'image/jpeg', 'sawir duug ah oo shiiqsan restore garee');
  assert(
    Boolean(restoreEnhanced && restoreEnhanced.preset === 'restore_clarity' && restoreEnhanced.is4k && restoreEnhanced.buffer.length > 1000),
    `Real FFmpeg restore_clarity 4K preset succeeded (${restoreEnhanced?.width}x${restoreEnhanced?.height})`
  );

  const bwEnhanced = await PhotoEditorService.enhancePhotoLocallyWithFfmpeg(sampleJpeg, 'image/jpeg', 'madow iyo caddaan ka dhig');
  assert(Boolean(bwEnhanced && bwEnhanced.preset === 'bw_portrait' && bwEnhanced.buffer.length > 1000), 'Real FFmpeg bw_portrait preset succeeded');

  const brightEnhanced = await PhotoEditorService.enhancePhotoLocallyWithFfmpeg(sampleJpeg, 'image/jpeg', 'iftiin gali wuu madow yahay');
  assert(Boolean(brightEnhanced && brightEnhanced.preset === 'brighten' && brightEnhanced.buffer.length > 1000), 'Real FFmpeg brighten preset succeeded');

  const blurEnhanced = await PhotoEditorService.enhancePhotoLocallyWithFfmpeg(sampleJpeg, 'image/jpeg', 'sawirk background bluer gali');
  assert(
    Boolean(blurEnhanced && blurEnhanced.preset === 'portrait_blur' && blurEnhanced.buffer.length > 1000 && blurEnhanced.buffer[0] === 0xff && blurEnhanced.buffer[1] === 0xd8),
    `Real FFmpeg portrait_blur background bokeh succeeded (${blurEnhanced?.buffer.length} bytes)`
  );

  // ─── 3. Gemini Native Image Editing REST API: payload, 429 key rotation, 404 model failover ───
  const fetchedCalls: Array<{ url: string; body: any }> = [];
  const mockEditedBase64 = beautified!.buffer.toString('base64');

  const mockFetcher: any = async (url: string, init: any) => {
    const parsedBody = JSON.parse(init.body);
    fetchedCalls.push({ url, body: parsedBody });

    // 1st call: model1 + key1 -> 429 quota exceeded -> must rotate to key2 on same model!
    if (fetchedCalls.length === 1) {
      return { ok: false, status: 429, text: async () => 'RESOURCE_EXHAUSTED' };
    }
    // 2nd call: model1 + key2 -> 404 model not found -> must skip straight to model2!
    if (fetchedCalls.length === 2) {
      return { ok: false, status: 404, text: async () => 'NOT_FOUND' };
    }
    // 3rd call: model2 + key1 -> 200 OK with edited image bytes!
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                { text: 'Edited photo ready' },
                { inlineData: { mimeType: 'image/jpeg', data: mockEditedBase64 } },
              ],
            },
          },
        ],
      }),
    };
  };

  const geminiResult = await PhotoEditorService.editPhoto({
    imageBase64: sampleJpeg.toString('base64'),
    mimeType: 'image/jpeg',
    instruction: 'background-ka xeebta Berbera ka dhig oo suit madow ii gali',
    language: 'so',
    apiKeys: ['fake-key-1', 'fake-key-2'],
    geminiModels: ['gemini-model-a', 'gemini-model-b'],
    fetcher: mockFetcher,
    isStealthGroup: true,
  });

  assert(Boolean(geminiResult && geminiResult.engine === 'gemini_ai'), 'Gemini AI edit succeeded after 429 key rotation + 404 model failover');
  assert(geminiResult?.modelUsed === 'gemini-model-b', 'Correctly failed over to gemini-model-b');
  assert(fetchedCalls.length === 3, `Made exact 3 REST attempts (got ${fetchedCalls.length})`);
  assert(fetchedCalls[0].url.includes('gemini-model-a') && fetchedCalls[0].url.includes('key=fake-key-1'), 'Attempt 1 used model-a + key-1');
  assert(fetchedCalls[1].url.includes('gemini-model-a') && fetchedCalls[1].url.includes('key=fake-key-2'), 'Attempt 2 rotated to key-2 on 429');
  assert(fetchedCalls[2].url.includes('gemini-model-b') && fetchedCalls[2].url.includes('key=fake-key-1'), 'Attempt 3 failed over to model-b on 404');
  assert(
    Array.isArray(fetchedCalls[2].body?.generationConfig?.responseModalities) &&
      fetchedCalls[2].body.generationConfig.responseModalities.includes('IMAGE'),
    'Request specifies responseModalities: ["TEXT", "IMAGE"]'
  );
  assert(
    Boolean(fetchedCalls[2].body?.contents?.[0]?.parts?.[0]?.inlineData?.data),
    'Request attaches original photo as inlineData base64'
  );
  assert(
    Boolean(geminiResult && !/cardoso|bot|ninyow|ninyahow/i.test(geminiResult.caption)),
    `Stealth group caption hides bot identity & respects gender safety: "${geminiResult?.caption}"`
  );

  // ─── 3b. Native 4K Gemini 3 imageConfig + aspectRatio + 400->2K graceful retry + Hybrid 4K Mastering ───
  const native4kCalls: Array<{ url: string; body: any }> = [];
  const native4kFetcher: any = async (url: string, init: any) => {
    const parsedBody = JSON.parse(init.body);
    native4kCalls.push({ url, body: parsedBody });
    // First call: gemini-3.1-flash-image-preview with imageSize:"4K" -> simulate 400 tier limit -> must retry SAME model with "2K"!
    if (native4kCalls.length === 1) {
      return { ok: false, status: 400, text: async () => '4K_NOT_ENABLED_ON_FREE_TIER' };
    }
    // Second call: gemini-3.1-flash-image-preview with imageSize:"2K" -> returns sample JPEG, then Hybrid 4K Master elevates to 3840px!
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                { inlineData: { mimeType: 'image/jpeg', data: sampleJpeg.toString('base64') } },
              ],
            },
          },
        ],
      }),
    };
  };

  const native4kResult = await PhotoEditorService.editPhoto({
    imageBase64: sampleJpeg.toString('base64'),
    mimeType: 'image/jpeg',
    instruction: 'sawir 4k ka dhig oo sida photoshop u quruxi',
    language: 'so',
    apiKeys: ['fake-4k-key'],
    geminiModels: ['gemini-3.1-flash-image-preview'],
    fetcher: native4kFetcher,
    isStealthGroup: false,
  });

  assert(native4kCalls.length === 2, `Native 4K model made 2 attempts (4K -> 2K retry, got ${native4kCalls.length})`);
  assert(
    native4kCalls[0]?.body?.generationConfig?.imageConfig?.imageSize === '4K' &&
      native4kCalls[0]?.body?.generationConfig?.imageConfig?.aspectRatio === '4:3',
    'Attempt 1 requested native imageConfig { imageSize: "4K", aspectRatio: "4:3" }'
  );
  assert(
    native4kCalls[1]?.body?.generationConfig?.imageConfig?.imageSize === '2K',
    'Attempt 2 automatically downgraded imageSize from 4K to 2K on HTTP 400'
  );
  assert(
    Boolean(
      native4kResult &&
        native4kResult.engine === 'gemini_ai' &&
        native4kResult.is4kMastered &&
        native4kResult.deliverAs4kDocument &&
        native4kResult.master4kBuffer &&
        native4kResult.width === 3840 &&
        native4kResult.height === 2880
    ),
    `Hybrid AI + 4K Mastering produced true 3840x2880 Master Buffer + deliverAs4kDocument=true (${native4kResult?.width}x${native4kResult?.height})`
  );

  // ─── 4. Fallback seamlessly drops to FFmpeg studio enhancer if Gemini fails completely ───
  const failingFetcher: any = async () => ({ ok: false, status: 503, text: async () => 'UNAVAILABLE' });
  const fallbackResult = await PhotoEditorService.editPhoto({
    imageBase64: sampleJpeg.toString('base64'),
    mimeType: 'image/jpeg',
    instruction: 'background-ka xeeb ka dhig',
    language: 'so',
    apiKeys: ['fake-key-1'],
    geminiModels: ['gemini-model-a'],
    fetcher: failingFetcher,
    isStealthGroup: false,
  });

  assert(Boolean(fallbackResult && fallbackResult.engine === 'ffmpeg_studio'), 'Gracefully fell back to local FFmpeg studio enhancer when Gemini returned 503');
  assert(Boolean(fallbackResult && fallbackResult.buffer.length > 1000), 'Fallback returned a genuine enhanced JPEG image');
  assert(
    Boolean(fallbackResult && /background\/dharka/i.test(fallbackResult.caption)),
    'Fallback caption is honest when a generative background change was requested'
  );

  // ─── 5. End-to-End Integration: StudentAdvisorEngine + MessageRouter (DM + Tagged Group + Burst + Recent Photo) ───
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cardoso-photo-edit-'));
  try {
    const authDir = path.join(tmpRoot, 'auth');
    fs.mkdirSync(authDir, { recursive: true });
    const waManager = new WhatsAppManagerService({
      authDir,
      statusStoragePath: path.join(tmpRoot, 'statuses.json'),
    });
    const BOT_JID = '252634000001@s.whatsapp.net';
    const GROUP_JID = '120363000888111@g.us';
    const DM_JID = '252634700055@s.whatsapp.net';
    waManager.setBotJid(BOT_JID);

    const mockAiOrchestrator: any = {
      getGeminiApiKeys: () => [], // Force deterministic local FFmpeg path in offline test!
      generateResponse: async () => ({
        text: 'Sawir qurux badan weeye walaal!',
        provider: 'gemini',
        modelUsed: 'mock',
        latencyMs: 5,
      }),
    };

    const memory = createInMemoryStudentMemory();
    const engine = new StudentAdvisorEngine(memory, mockAiOrchestrator);

    const sentTextReplies: Array<{ chatId: string; text: string }> = [];
    const sentMediaReplies: Array<{ chatId: string; media: any; replyToMessageId?: string }> = [];

    const mockTransport: any = {
      name: 'whatsapp_baileys',
      isConnected: true,
      getBotNumber: () => '252634000001',
      getBotLid: () => null,
      getSocket: () => ({ user: { id: '252634000001:1@s.whatsapp.net' } }),
      sendMessage: async (chatId: string, text: string) => {
        sentTextReplies.push({ chatId, text });
        return true;
      },
      sendMedia: async (chatId: string, media: any, options?: any) => {
        sentMediaReplies.push({ chatId, media, replyToMessageId: options?.replyToMessageId });
        return true;
      },
      onMessage: () => {},
      getStatus: () => ({ name: 'whatsapp_baileys', connected: true, activeChats: 1, lastActivity: Date.now() }),
    };

    const router = new MessageRouter(engine, config, undefined, undefined, undefined, {
      whatsappManager: waManager,
      burstWindowMs: 120,
      enablePingPongGuard: false,
    });

    // 5a. DM: Ask "sawir i quruxi" with NO photo yet -> warm Somali prompt asking for the photo!
    await router.handleIncomingMessage(
      {
        id: 'dm_no_photo_1',
        senderId: DM_JID,
        chatId: DM_JID,
        isGroup: false,
        isMentioned: true,
        content: 'sawir i quruxi',
        senderName: 'Safa Mohamed',
        rawTimestamp: Date.now(),
      },
      mockTransport
    );
    assert(sentMediaReplies.length === 0, 'No fake Pollinations image generated when user asks "sawir i quruxi" without a photo');
    assert(
      sentTextReplies.length === 1 && /sawirka ii soo dir/i.test(sentTextReplies[0].text),
      `Asks warmly for the photo in Somali: "${sentTextReplies[0]?.text}"`
    );

    // 5b. DM: Photo + caption "sawir i qurux" -> edits and sends edited image back immediately!
    await router.handleIncomingMessage(
      {
        id: 'dm_photo_edit_1',
        senderId: DM_JID,
        chatId: DM_JID,
        isGroup: false,
        isMentioned: true,
        content: 'sawir i qurux',
        senderName: 'Safa Mohamed',
        rawTimestamp: Date.now(),
        media: {
          type: 'image',
          mimeType: 'image/jpeg',
          dataBase64: sampleJpeg.toString('base64'),
        },
      } as any,
      mockTransport
    );
    assert(sentMediaReplies.length === 1, 'DM photo + "sawir i qurux" sent back an edited image via sendMedia');
    assert(
      sentMediaReplies[0]?.media?.type === 'image' &&
        Buffer.isBuffer(sentMediaReplies[0]?.media?.dataBuffer) &&
        sentMediaReplies[0].media.dataBuffer.length > 1000 &&
        sentMediaReplies[0].replyToMessageId === 'dm_photo_edit_1',
      'DM edited photo reply has valid image Buffer and quotes original message'
    );

    // 5c. DM: Iterative Round #2 reply to edited photo ("sawirk background bluer gali") -> MUST send actual IMAGE, NEVER text-only!
    const textCountBeforeRound2 = sentTextReplies.length;
    await router.handleIncomingMessage(
      {
        id: 'dm_reply_blur_round2',
        senderId: DM_JID,
        chatId: DM_JID,
        isGroup: false,
        isMentioned: true,
        isReplyingToEditedPhoto: true,
        quotedText: sentMediaReplies[0]?.media?.caption,
        content: 'sawirk background bluer gali',
        senderName: 'Safa Mohamed',
        rawTimestamp: Date.now(),
      },
      mockTransport
    );
    assert(
      sentMediaReplies.length === 2 && sentTextReplies.length === textCountBeforeRound2,
      'Round #2 reply "sawirk background bluer gali" sent back a REAL edited PHOTO (zero text-only fallback!)'
    );
    assert(
      Boolean(sentMediaReplies[1]?.media?.caption && /blur/i.test(sentMediaReplies[1].media.caption)),
      `Round #2 blur photo caption accurately confirms background blur: "${sentMediaReplies[1]?.media?.caption}"`
    );

    // 5c2. DM: Iterative Round #3 reply ("inta kale ka sax") -> MUST ALSO send actual IMAGE!
    await router.handleIncomingMessage(
      {
        id: 'dm_reply_fix_round3',
        senderId: DM_JID,
        chatId: DM_JID,
        isGroup: false,
        isMentioned: true,
        quotedText: sentMediaReplies[1]?.media?.caption,
        content: 'inta kale ka sax oo timaha yara hagaaji',
        senderName: 'Safa Mohamed',
        rawTimestamp: Date.now(),
      },
      mockTransport
    );
    assert(
      sentMediaReplies.length === 3 && sentTextReplies.length === textCountBeforeRound2,
      'Round #3 reply "inta kale ka sax oo timaha yara hagaaji" sent back a REAL edited PHOTO!'
    );

    // 5c3. DM: Iterative follow-up WITHOUT quoting ("hadda madow iyo caddaan ka dhig")!
    await router.handleIncomingMessage(
      {
        id: 'dm_followup_bw_1',
        senderId: DM_JID,
        chatId: DM_JID,
        isGroup: false,
        isMentioned: true,
        content: 'hadda madow iyo caddaan ka dhig',
        senderName: 'Safa Mohamed',
        rawTimestamp: Date.now(),
      },
      mockTransport
    );
    assert(sentMediaReplies.length === 4, 'Iterative follow-up without re-attaching edited the cached recent photo!');

    // 5d. DM Burst: Captionless photo followed 30ms later by "sawirkan ii quruxi" -> merges into ONE single edited photo!
    const mediaCountBeforeBurst = sentMediaReplies.length;
    const textCountBeforeBurst = sentTextReplies.length;
    const DM_BURST_JID = '252634700077@s.whatsapp.net';
    const p1 = router.handleIncomingMessage(
      {
        id: 'dm_burst_photo_1',
        senderId: DM_BURST_JID,
        chatId: DM_BURST_JID,
        isGroup: false,
        isMentioned: true,
        content: '',
        senderName: 'Hodan',
        rawTimestamp: Date.now(),
        media: {
          type: 'image',
          mimeType: 'image/jpeg',
          dataBase64: sampleJpeg.toString('base64'),
        },
      } as any,
      mockTransport
    );
    await new Promise((r) => setTimeout(r, 30));
    const p2 = router.handleIncomingMessage(
      {
        id: 'dm_burst_text_2',
        senderId: DM_BURST_JID,
        chatId: DM_BURST_JID,
        isGroup: false,
        isMentioned: true,
        content: 'sawirkan ii quruxi',
        senderName: 'Hodan',
        rawTimestamp: Date.now(),
      },
      mockTransport
    );
    await Promise.all([p1, p2]);
    assert(
      sentMediaReplies.length === mediaCountBeforeBurst + 1 && sentTextReplies.length === textCountBeforeBurst,
      'Captionless photo + rapid "sawirkan ii quruxi" burst combined into 1 single edited photo reply (zero double-reply!)'
    );

    // 5e. Group Chat: Personal @tag on a photo ("@252634000001 sawir i quruxi") -> stealth human edited photo reply!
    await router.handleIncomingMessage(
      {
        id: 'grp_tag_photo_1',
        senderId: '252634700088@s.whatsapp.net',
        chatId: GROUP_JID,
        isGroup: true,
        isMentioned: true,
        isDirectPersonalTag: true,
        mentionedJids: [BOT_JID],
        content: '@252634000001 sawir i quruxi',
        senderName: 'Cali Yare',
        rawTimestamp: Date.now(),
        media: {
          type: 'image',
          mimeType: 'image/jpeg',
          dataBase64: sampleJpeg.toString('base64'),
        },
      } as any,
      mockTransport
    );
    const groupReply = sentMediaReplies[sentMediaReplies.length - 1];
    assert(groupReply?.chatId === GROUP_JID && groupReply?.replyToMessageId === 'grp_tag_photo_1', 'Tagged group photo edit delivered back to the group replying to sender');
    assert(
      Boolean(groupReply?.media?.caption && !/cardoso|bot|ai\b|ninyow|ninyahow/i.test(groupReply.media.caption)),
      `Group stealth tag photo caption stays 100% human: "${groupReply?.media?.caption}"`
    );

    // 5f. Group Chat: Non-admin user invokes "!edit" on a photo -> allowed publicly (NOT blocked by stealth admin guard!)
    const mediaBeforeCmd = sentMediaReplies.length;
    await router.handleIncomingMessage(
      {
        id: 'grp_nonadmin_edit_1',
        senderId: '252634700099@s.whatsapp.net',
        chatId: GROUP_JID,
        isGroup: true,
        isMentioned: true,
        content: '!edit',
        senderName: 'Layla',
        rawTimestamp: Date.now(),
        media: {
          type: 'image',
          mimeType: 'image/jpeg',
          dataBase64: sampleJpeg.toString('base64'),
        },
      } as any,
      mockTransport
    );
    assert(sentMediaReplies.length === mediaBeforeCmd + 1, 'Non-admin "!edit" photo command works publicly in group');

    // 5g. DM: "sawir 4k ka dhig oo sida photoshop oo kale u quruxi" -> delivers crisp inline Preview + Uncompressed 4K Master Document!
    const mediaBefore4kDoc = sentMediaReplies.length;
    await router.handleIncomingMessage(
      {
        id: 'dm_4k_photoshop_doc_1',
        senderId: DM_JID,
        chatId: DM_JID,
        isGroup: false,
        isMentioned: true,
        content: 'sawir 4k ka dhig oo sida photoshop oo kale u quruxi',
        senderName: 'Safa Mohamed',
        rawTimestamp: Date.now(),
        media: {
          type: 'image',
          mimeType: 'image/jpeg',
          dataBase64: sampleJpeg.toString('base64'),
        },
      } as any,
      mockTransport
    );
    const preview4k = sentMediaReplies[mediaBefore4kDoc];
    const doc4k = sentMediaReplies[mediaBefore4kDoc + 1];
    const doc4kDims = PhotoEditorService.readImageDimensions(doc4k?.media?.dataBuffer);
    assert(
      sentMediaReplies.length === mediaBefore4kDoc + 2 &&
        preview4k?.media?.type === 'image' &&
        doc4k?.media?.type === 'document' &&
        doc4k?.media?.fileName === 'CARDOSO_4K_Photoshop_3840x2880.jpg' &&
        doc4kDims?.width === 3840 &&
        doc4kDims?.height === 2880,
      `4K Photoshop request delivered BOTH inline Preview + Uncompressed 4K Master Document (${doc4k?.media?.fileName}, ${doc4kDims?.width}x${doc4kDims?.height})`
    );

    // 5h. DM: Raw photo sent as WhatsApp Document (image/jpeg) + "!photoshop" -> edits cleanly to 4K!
    const mediaBeforeRawDoc = sentMediaReplies.length;
    await router.handleIncomingMessage(
      {
        id: 'dm_raw_doc_photo_1',
        senderId: DM_JID,
        chatId: DM_JID,
        isGroup: false,
        isMentioned: true,
        content: '!photoshop',
        senderName: 'Safa Mohamed',
        rawTimestamp: Date.now(),
        media: {
          type: 'document',
          mimeType: 'image/jpeg',
          fileName: 'RAW_CAMERA_PHOTO.jpg',
          dataBase64: sampleJpeg.toString('base64'),
        },
      } as any,
      mockTransport
    );
    assert(
      sentMediaReplies.length === mediaBeforeRawDoc + 2 &&
        sentMediaReplies[mediaBeforeRawDoc]?.media?.type === 'image' &&
        sentMediaReplies[mediaBeforeRawDoc + 1]?.media?.type === 'document',
      'Raw WhatsApp Document image + "!photoshop" edited cleanly into 4K preview + 4K uncompressed document'
    );

    // 5i. Group Chat: Non-admin user invokes "!4k" on a photo -> allowed publicly and delivers 4K preview + file!
    const mediaBeforeGroup4k = sentMediaReplies.length;
    await router.handleIncomingMessage(
      {
        id: 'grp_nonadmin_4k_1',
        senderId: '252634700099@s.whatsapp.net',
        chatId: GROUP_JID,
        isGroup: true,
        isMentioned: true,
        content: '!4k',
        senderName: 'Layla',
        rawTimestamp: Date.now(),
        media: {
          type: 'image',
          mimeType: 'image/jpeg',
          dataBase64: sampleJpeg.toString('base64'),
        },
      } as any,
      mockTransport
    );
    assert(
      sentMediaReplies.length === mediaBeforeGroup4k + 2 &&
        sentMediaReplies[mediaBeforeGroup4k]?.media?.type === 'image' &&
        sentMediaReplies[mediaBeforeGroup4k + 1]?.media?.type === 'document',
      'Non-admin "!4k" command works publicly in group and delivers 4K preview + uncompressed 4K file'
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log('\n========================================');
  console.log(`PHOTO EDITOR TEST SUMMARY: ${passed} passed, ${failed} failed`);
  console.log('========================================\n');
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
