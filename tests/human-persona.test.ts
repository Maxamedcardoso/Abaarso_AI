import { EmotionDetector } from '../src/advisor/emotion-detector.js';
import { UserProfiler } from '../src/services/user-profiler.service.js';
import { PromptBuilder } from '../src/advisor/prompt-builder.js';

export async function runHumanPersonaTests(): Promise<{ passed: boolean; message: string }> {
  console.log('\n========================================');
  console.log('RUNNING TEST SUITE: Human-Like WhatsApp Persona & Empathy Tests');
  console.log('========================================');

  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, name: string) {
    if (condition) {
      console.log(`  [PASS] ${name}`);
      passed++;
    } else {
      console.error(`  [FAIL] ${name}`);
      failed++;
    }
  }

  // 1. Emoji & Sickness detection
  const sickResult1 = EmotionDetector.detect('Waan xanuunsanahay madaxaa i xanuunaya');
  assert(sickResult1.tone === 'sick', 'Detects Somali sickness words as "sick" emotion');

  const sickResult2 = EmotionDetector.detect('Xaaladaydu ma fiicna 🤒🤕');
  assert(sickResult2.tone === 'sick', 'Detects sick emojis (🤒🤕) as "sick" emotion');

  // 2. Somali insults & rude words detection
  const angryResult1 = EmotionDetector.detect('Nacas baad tahay doqon yahow');
  assert(angryResult1.tone === 'angry', 'Detects Somali insults (nacas, doqon) as "angry" tone');

  const angryResult2 = EmotionDetector.detect('Adigaa waalan naga aamus 😡');
  assert(angryResult2.tone === 'angry', 'Detects rude banter and angry emoji as "angry" tone');

  // 3. Gender detection
  const genderMale1 = UserProfiler.detectGender('Mohamed Dahir');
  assert(genderMale1 === 'male', 'Detects male gender from name "Mohamed"');

  const genderFemale1 = UserProfiler.detectGender('Fadumo Ahmed');
  assert(genderFemale1 === 'female', 'Detects female gender from name "Fadumo"');

  const genderFemaleCue = UserProfiler.detectGender(undefined, 'Gabadh baan ahay, sidee wax yihiin?');
  assert(genderFemaleCue === 'female', 'Detects female gender from self-identification "gabadh baan ahay"');

  const genderAbaayoAddress = UserProfiler.detectGender(undefined, 'Abaayo sidee wax yihiin?');
  assert(genderAbaayoAddress === 'unknown', 'Addressing bot as "abaayo" does NOT mark the user as female');

  const genderMaleCue = UserProfiler.detectGender(undefined, 'Nin baan ahay, ii waran saaka');
  assert(genderMaleCue === 'male', 'Detects male gender from self-identification "nin baan ahay"');

  // 3.5. Instant Islamic/Somali greeting & Saliga Nabiga (SCW vs WCS)
  const { detectInstantGreetingReply } = await import('../src/advisor/somali-dictionary.js');
  const scwReply = detectInstantGreetingReply('scw');
  assert(scwReply !== null && (scwReply.toLowerCase().includes('sallallaahu calayhi wasallam') || scwReply.includes('SCW')), 'Replies with Saliga Nabiga to "scw" (NOT wcs)');

  const scwPunctuation = detectInstantGreetingReply('S.C.W.');
  assert(scwPunctuation !== null && (scwPunctuation.toLowerCase().includes('sallallaahu calayhi wasallam') || scwPunctuation.includes('SCW')), 'Handles "S.C.W." with punctuation');

  const ascReply = detectInstantGreetingReply('asc');
  assert(ascReply === 'Wcs', `Replies with ultra-short "Wcs" to "asc" (got "${ascReply}")`);

  const iwaranReply = detectInstantGreetingReply('iwaran');
  assert(iwaranReply !== null && /alx|nabad/i.test(iwaranReply) && iwaranReply.includes('adna'), `Replies with ultra-short "Alx adna?" to "iwaran" (got "${iwaranReply}")`);

  // 4. PromptBuilder Verification
  const systemInstruction = PromptBuilder.buildSystemInstruction({
    detectedLanguage: 'so',
    userName: 'Khadra Cali',
    userGender: 'female',
    ownerDisplayName: 'Maxamed Daahir',
    emotionResult: sickResult1,
  });

  assert(systemInstruction.includes('Khadra Cali'), 'System instruction includes WhatsApp contact name');
  assert(systemInstruction.includes('FEMALE (Naag / Gabadh)'), 'System instruction sets female address rules');
  assert(systemInstruction.includes('kiniin laq ama dawo cun haku dhihin'), 'System instruction strictly forbids prescribing pills');
  assert(systemInstruction.includes('SOMALI BANTER & WITTY COMEBACKS'), 'System instruction includes Somali banter/comebacks rule');
  assert(systemInstruction.includes('PERSONAL PHONE OWNER (Maxamed Daahir'), 'System instruction uses 100% real phone owner identity');
  assert(systemInstruction.includes('SALIGA NABIGA (SCW)'), 'System instruction includes SCW vs WCS rule');
  assert(systemInstruction.includes('Qof nin ah marnaba \'abaayo\' ha ku dhihin'), 'System instruction strictly forbids calling men abaayo');
  assert(systemInstruction.includes('REAL HUMAN IDENTITY (STRICT)') && systemInstruction.includes('Maya sxb waa Maxamed Daahir'), 'When asked if AI, says NO and identifies as phone owner');
  assert(systemInstruction.includes('STOP ENDLESS CHAT LOOPS') && systemInstruction.includes('[SILENCE]'), 'System instruction includes [SILENCE] anti-loop closure rule');

  // 5. Somali "qiime ku hadal" directive
  const somaliInstruction = PromptBuilder.buildSystemInstruction({
    detectedLanguage: 'so',
  });
  assert(somaliInstruction.includes('QIIME KU HADAL'), 'Somali directive requires value-first (qiime ku hadal) speech');
  assert(somaliInstruction.includes('MA TURJUMAAN'), 'Somali directive forbids awkward English-translated Somali');
  assert(somaliInstruction.includes('Ha ku jawaabin Ingiriis'), 'Somali mode must reply in Somali, not English');
  assert(somaliInstruction.includes('FEW-SHOT TUSAALOOYIN'), 'Somali directive includes few-shot natural examples');

  // 6. Spelling normalize + polish filter
  const { normalizeSomaliSpelling, polishSomaliReply } = await import('../src/advisor/somali-dictionary.js');
  assert(normalizeSomaliSpelling('waxan raba inaan barto').includes('waxaan'), 'Normalizes waxan → waxaan');
  assert(normalizeSomaliSpelling('see tahy').toLowerCase().includes('tahay'), 'Normalizes tahy → tahay');
  assert(polishSomaliReply('Adigichi sidee tahay?').includes('Adiguna'), 'Polish fixes Adigichi → Adiguna');
  assert(!polishSomaliReply('Maxaan kugu caawin karaa maanta? Haye walaal.').startsWith('Maxaan kugu'), 'Polish strips robotic opener');

  // 7. Casual Somali texting slang & emoji-only messages vs true keyboard smash
  const { IntentClassifier } = await import('../src/advisor/intent-classifier.js');
  for (const casual of ['kk', 'kkkk', 'wll', 'wlhi', 'sxp', 'hye', 'hmm', 'mcn', '😂', '❤️', '🔥👍']) {
    assert(!IntentClassifier.isGibberish(casual), `Casual WhatsApp message "${casual}" is NOT flagged as gibberish`);
  }
  assert(IntentClassifier.isGibberish('asdfgh'), 'True keyboard smash "asdfgh" is still caught as gibberish');
  assert(IntentClassifier.isGibberish('????'), 'Punctuation-only "????" is still caught as gibberish');

  // 8. All 3 Roles (Personal, Business/Ganacsi, Education/Waxbarasho) are 100% real human & lean
  const pPers = PromptBuilder.buildSystemInstruction({ detectedLanguage: 'so', roleCategory: 'personal', ownerDisplayName: 'Maxamed' });
  const pBiz = PromptBuilder.buildSystemInstruction({ detectedLanguage: 'so', roleCategory: 'business', ownerDisplayName: 'Hargeysa Shop' });
  const pEdu = PromptBuilder.buildSystemInstruction({ detectedLanguage: 'so', roleCategory: 'education', ownerDisplayName: 'Abaarso Academy' });
  assert(pPers.length < 16000, `Lean personal prompt avoids 54KB token bloat (actual=${pPers.length} chars)`);
  assert(pPers.includes('REAL HUMAN IDENTITY') && pPers.includes('MULTI-MESSAGE BURSTS'), 'Personal prompt enforces human owner identity & multi-message batching');
  assert(pBiz.includes('BUSINESS SALES') && pBiz.includes('100% REAL HUMAN') && pBiz.includes('<!-- lead: order'), 'Business role uses human WhatsApp shopkeeper tone + lead capture');
  assert(pEdu.includes('TEACHER / ACADEMIC COORDINATOR') && pEdu.includes('100% REAL HUMAN') && pEdu.includes('<!-- lead: student_inquiry'), 'Education role uses human WhatsApp mentor tone + lead capture');

  // 8.5. Natural Conversation Closure, Non-Essential Noise & Sticker Silence Filter
  const { evaluateNaturalSilence } = await import('../src/advisor/conversation-filter.js');
  for (const wellbeing of ['waan fiicanahay', 'waan fiicanahay alx', 'alx', 'alxamdulillah', 'waan ladnahay sxb', 'fiican', 'nabad', 'im good', 'fine thanks']) {
    const dec = evaluateNaturalSilence({ text: wellbeing, lastBotMessage: 'Alx adna?' });
    assert(dec.silent === true, `Stays SILENT on wellbeing closure "${wellbeing}" (reason=${dec.reason})`);
  }
  assert(
    evaluateNaturalSilence({ text: 'waan fiicanahay alx, adna see tahay?', lastBotMessage: 'Alx adna?' }).silent === false,
    'Does NOT silence wellbeing reply when user asks back ("adna see tahay?")'
  );
  assert(
    evaluateNaturalSilence({ text: 'waan fiicanahay sxb, su\'aal baan kuu qabaa', lastBotMessage: 'Alx adna?' }).silent === false,
    'Does NOT silence wellbeing reply when user asks a new topic'
  );
  for (const noise of ['w', 'w,', 'w,w,ri', 'ri', '...', 'kk', 'ok', 'haye', 'mahadsanid', 'haha', '👍', '😂', '❤️']) {
    const dec = evaluateNaturalSilence({ text: noise });
    assert(dec.silent === true, `Stays SILENT on non-essential noise/ack "${noise}" (reason=${dec.reason})`);
  }
  assert(
    evaluateNaturalSilence({ text: 'haa', lastBotMessage: 'Qiimuhu waa $15. Ma kuu soo dirnaa?' }).silent === false,
    'Does NOT silence "haa" when answering an active business/real question'
  );
  assert(
    evaluateNaturalSilence({ text: '', isSticker: true }).silent === true,
    'Stays 100% SILENT on WhatsApp stickers (never sends text reply)'
  );
  assert(
    evaluateNaturalSilence({ text: '🤒' }).silent === false,
    'Still cares and replies to sickness emoji 🤒'
  );
  assert(
    evaluateNaturalSilence({ text: 'nabad gelyo', lastBotMessage: 'Nabad gelyo 👋' }).silent === true,
    'Stops goodbye ping-pong when bot already said goodbye'
  );

  // 9. Multi-Message Burst Combiner + Sticker Silence + Multi-Layer Bot-to-Bot Loop Shield!
  const { MessageRouter } = await import('../src/pipeline/message-router.js');
  const {
    botPeerRegistry,
    tagOutboundBotText,
    checkBotPeerIncoming,
    CARDOSO_PEER_MARK,
  } = await import('../src/pipeline/bot-peer-guard.js');
  const { config } = await import('../src/config/env.js');
  botPeerRegistry.clearForTests();

  const seenInputs: string[] = [];
  const sentReplies: string[] = [];
  const mockEngine: any = {
    processMessage: async (inp: any) => {
      seenInputs.push(inp.content);
      return { replyText: 'Haye wll qiimuhu waa $15, xaafaddee joogtaa?', studentId: 's1', intent: 'general', language: 'so', latencyMs: 5 };
    },
  };
  const mockTransport: any = {
    name: 'whatsapp-baileys',
    isConnected: true,
    sendMessage: async (_chatId: string, text: string) => {
      sentReplies.push(text);
      return true;
    },
  };
  const burstRouter = new MessageRouter(mockEngine, config, undefined, undefined, undefined, {
    tenantId: 'tenant_a',
    burstWindowMs: 90,
    enablePingPongGuard: true,
  });

  // 9a. Multi-message burst combining
  const p1 = burstRouter.handleIncomingMessage(
    { id: 'burst_1', senderId: '252634111222', chatId: '252634111222@s.whatsapp.net', isGroup: false, isMentioned: false, content: 'wll', rawTimestamp: Date.now(), senderName: 'Cali' },
    mockTransport
  );
  await new Promise((r) => setTimeout(r, 30));
  const p2 = burstRouter.handleIncomingMessage(
    { id: 'burst_2', senderId: '252634111222', chatId: '252634111222@s.whatsapp.net', isGroup: false, isMentioned: false, content: 'saacaddii madowayd qiimaheedu waa imisa?', rawTimestamp: Date.now(), senderName: 'Cali' },
    mockTransport
  );
  await Promise.all([p1, p2]);
  assert(seenInputs.length === 1 && seenInputs[0].includes('wll') && seenInputs[0].includes('qiimaheedu waa imisa?'), 'Two rapid consecutive messages are combined into ONE single AI turn');
  assert(sentReplies.length === 1, `Bot sends exactly 1 unified reply instead of 2 separate replies (got ${sentReplies.length})`);

  // 9b. Sticker sent to router -> 0 replies sent!
  const stickerRes = await burstRouter.handleIncomingMessage(
    { id: 'stk_1', senderId: '252634111333', chatId: '252634111333@s.whatsapp.net', isGroup: false, isMentioned: false, isSticker: true, content: '', rawTimestamp: Date.now() },
    mockTransport
  );
  assert(stickerRes.handled === true && sentReplies.length === 1, 'Router sends ZERO text replies for incoming stickers');

  // 9c. Bot-to-Bot Layer 1: Known local peer bot number blocked!
  botPeerRegistry.registerOwnIdentity('tenant_a', '252634000001@s.whatsapp.net');
  botPeerRegistry.registerOwnIdentity('tenant_b', '252634000002@s.whatsapp.net');
  const peerBlockedRes = await burstRouter.handleIncomingMessage(
    { id: 'bot2bot_local_1', senderId: '252634000002@s.whatsapp.net', senderPhone: '252634000002', chatId: '252634000002@s.whatsapp.net', isGroup: false, isMentioned: false, content: 'Asc sxb', rawTimestamp: Date.now() },
    mockTransport
  );
  assert(peerBlockedRes.handled === false && sentReplies.length === 1, 'Layer 1: Two local CARDOSO bots on different numbers NEVER reply to each other');

  // 9d. Bot-to-Bot Layer 2: Cross-server invisible CARDOSO_PEER_MARK blocked!
  const taggedOutbound = tagOutboundBotText('Wcs');
  assert(taggedOutbound.includes(CARDOSO_PEER_MARK), 'Outbound WhatsApp bot text carries invisible cross-server peer mark');
  const crossServerRes = await burstRouter.handleIncomingMessage(
    { id: 'bot2bot_remote_1', senderId: '252634999888@s.whatsapp.net', chatId: '252634999888@s.whatsapp.net', isGroup: false, isMentioned: false, content: taggedOutbound, rawTimestamp: Date.now() },
    mockTransport
  );
  assert(crossServerRes.handled === false && sentReplies.length === 1, 'Layer 2: Cross-server CARDOSO bot message with invisible marker is dropped immediately');

  // 9e. Bot-to-Bot Layer 3: External auto-responder template blocked!
  const extAuto = checkBotPeerIncoming({
    tenantId: 'tenant_a',
    senderId: '252634777666@s.whatsapp.net',
    chatId: '252634777666@s.whatsapp.net',
    content: 'This is an automated message. Thanks for contacting us, we will get back to you shortly.',
  });
  assert(extAuto.blocked === true, 'Layer 3: External automated bot / auto-reply template is blocked');

  // 9f. Bot-to-Bot Layer 4: Rapid ping-pong circuit breaker mutes after 3 instant exchanges!
  const ppRouter = new MessageRouter(mockEngine, config, undefined, undefined, undefined, {
    tenantId: 'tenant_pp',
    burstWindowMs: 0,
    enablePingPongGuard: true,
  });
  const ppChat = '252634555444@s.whatsapp.net';
  const beforePpCount = sentReplies.length;
  const tBase = Date.now();
  await ppRouter.handleIncomingMessage({ id: 'pp_1', senderId: ppChat, chatId: ppChat, isGroup: false, isMentioned: false, content: 'suaal 1?', rawTimestamp: tBase }, mockTransport);
  await ppRouter.handleIncomingMessage({ id: 'pp_2', senderId: ppChat, chatId: ppChat, isGroup: false, isMentioned: false, content: 'suaal 2?', rawTimestamp: tBase + 1000 }, mockTransport);
  await ppRouter.handleIncomingMessage({ id: 'pp_3', senderId: ppChat, chatId: ppChat, isGroup: false, isMentioned: false, content: 'suaal 3?', rawTimestamp: tBase + 2000 }, mockTransport);
  const pp4 = await ppRouter.handleIncomingMessage({ id: 'pp_4', senderId: ppChat, chatId: ppChat, isGroup: false, isMentioned: false, content: 'suaal 4?', rawTimestamp: tBase + 3000 }, mockTransport);
  assert(pp4.handled === false && sentReplies.length === beforePpCount + 3, 'Layer 4: Rapid sub-1.8s bot ping-pong circuit breaker auto-mutes on 3rd consecutive instant bounce');

  botPeerRegistry.clearForTests();

  // 10. Money Request Refusal + Modern Somali Friend Persona + Short-Reply Token Caps
  const { detectMoneyRequestReply } = await import('../src/advisor/conversation-filter.js');

  for (const moneyAsk of [
    'sxb lacag ma haysaa?',
    'wll 5 dollar ii soo tuur zaad',
    'walaal 10$ i amaahi berri baan kuu soo celinayaa',
    'sxb edahab 20 dollar igu soo shub',
    'sxb ku shubasho 1 dollar ii soo dir',
    'lacag baan u baahanahay sxb',
    'wax yar oo kharash ah ma igu caawin kartaa?',
    'sxb deyn baan rabaa',
    'sxb lacag?',
    'wll 5 dollar',
    '@cardoso lacag ii soo dir',
    'can you lend me $10 bro?',
    'bro send me some money',
  ]) {
    const reply = detectMoneyRequestReply({ text: moneyAsk, userGender: 'male', roleCategory: 'personal' });
    assert(
      reply === 'Ma hayo sxb, hadda ma heli karo',
      `Money request "${moneyAsk}" replies "Ma hayo sxb, hadda ma heli karo" (got "${reply}")`
    );
  }

  const femaleMoneyReply = detectMoneyRequestReply({
    text: 'wll lacag ma ii haysaa?',
    userGender: 'female',
    roleCategory: 'personal',
  });
  assert(
    femaleMoneyReply === 'Ma hayo wll, hadda ma heli karo',
    `Female contact money ask uses gender-respectful "Ma hayo wll, hadda ma heli karo" (got "${femaleMoneyReply}")`
  );

  for (const nonMoneyAsk of [
    'sarifka lacagta maanta waa imisa?',
    'sidee lacag online looga sameeyaa?',
    'waa maxay lacagta adduunka ugu qaalisan?',
    'lacagtii waa kuu soo diray sxb',
    'sxb lacagtaan kuu hayaa goormaad qaadanaysaa?',
    'sxb lacag baan haystaa',
    'telefoonku ma 100 dollar baa?',
    '!balance',
  ]) {
    const reply = detectMoneyRequestReply({ text: nonMoneyAsk, userGender: 'male', roleCategory: 'personal' });
    assert(reply === null, `Does NOT false-trigger money refusal on "${nonMoneyAsk}" (got "${reply}")`);
  }

  assert(
    detectMoneyRequestReply({ text: 'sxb 5 dollar ma ii haysaa?', userGender: 'male', roleCategory: 'business' }) === null,
    'Business role NEVER triggers personal money refusal'
  );
  assert(
    detectMoneyRequestReply({ text: 'lacagta koorsadu waa imisa?', userGender: 'male', roleCategory: 'education' }) === null,
    'Education role NEVER triggers personal money refusal'
  );

  // PromptBuilder checks for upgraded Somali friend persona & group behavior
  const upgradedPersonalPrompt = PromptBuilder.buildSystemInstruction({
    detectedLanguage: 'so',
    roleCategory: 'personal',
    ownerDisplayName: 'Maxamed Daahir',
    userGender: 'male',
  });
  assert(upgradedPersonalPrompt.includes('QORAAL DHAADHEER HA QORIN MARNABA'), 'Prompt strictly forbids long texts');
  assert(upgradedPersonalPrompt.includes('1–3 short lines'), 'Prompt enforces 1-3 short lines default');
  assert(upgradedPersonalPrompt.includes('0–2 emoji'), 'Prompt enforces 0-2 emoji limit');
  assert(upgradedPersonalPrompt.includes('sarcasm fudud'), 'Prompt enables light humor/sarcasm banter');
  assert(upgradedPersonalPrompt.includes('FAHAMKA CONVERSATION-KA'), 'Prompt includes conversation understanding rules');
  assert(upgradedPersonalPrompt.includes('Ma hayo sxb, hadda ma heli karo'), 'Prompt includes exact money refusal rule');
  assert(upgradedPersonalPrompt.length < 16000, `Upgraded personal prompt stays lean (${upgradedPersonalPrompt.length} chars)`);

  const upgradedGroupPrompt = PromptBuilder.buildSystemInstruction({
    detectedLanguage: 'so',
    roleCategory: 'personal',
    isGroupChat: true,
    isDirectGroupTag: true,
    ownerDisplayName: 'Maxamed Daahir',
  });
  assert(upgradedGroupPrompt.includes('WHATSAPP GROUP CHAT MODE (100% REAL HUMAN'), 'Group prompt preserves stealth mode header');
  assert(upgradedGroupPrompt.includes('War naga daa') && upgradedGroupPrompt.includes('Haye sxb'), 'Group prompt includes ultra-short Somali friend examples');
  assert(upgradedGroupPrompt.includes('Uma baahnid inaad fariin kasta ka jawaabto'), 'Group prompt tells bot not to reply to every message');

  // AdvisorEngine integration: money refusal bypasses AI + tight maxOutputTokens for casual personal/group chats
  const fs = await import('fs');
  const os = await import('os');
  const path = await import('path');
  const { SQLiteStudentMemory } = await import('../src/memory/sqlite-memory.js');
  const { StudentAdvisorEngine } = await import('../src/advisor/advisor-engine.js');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardoso-persona-'));
  const mem = new SQLiteStudentMemory(path.join(tmpDir, 'persona.db'));
  await mem.initialize();
  const capturedTokenCaps: number[] = [];
  let aiCallCount = 0;
  const fakeAI: any = {
    generateResponse: async (_prompt: string, _history: any[], opts: any) => {
      aiCallCount++;
      capturedTokenCaps.push(opts?.maxOutputTokens ?? -1);
      return { text: 'Haye sxb, waa caadi.', provider: 'mock' };
    },
    getQuotaStatus: () => ({ dailyUsed: 0, dailyLimit: 1000 }),
  };
  const advisor = new StudentAdvisorEngine(mem, fakeAI, {
    tenantCategory: 'personal',
    ownerDisplayName: 'Maxamed Daahir',
  });

  const moneyOut = await advisor.processMessage({
    rawSenderId: '252634200001@s.whatsapp.net',
    chatId: '252634200001@s.whatsapp.net',
    isGroup: false,
    content: 'sxb 10 dollar zaad ii soo tuur',
    senderName: 'Cali',
  });
  assert(
    moneyOut.replyText === 'Ma hayo sxb, hadda ma heli karo' && aiCallCount === 0,
    `AdvisorEngine returns exact money refusal immediately with 0 AI calls (got "${moneyOut.replyText}", calls=${aiCallCount})`
  );

  await advisor.processMessage({
    rawSenderId: '252634200002@s.whatsapp.net',
    chatId: '252634200002@s.whatsapp.net',
    isGroup: false,
    content: 'caawa ciyaarta ma daawanaysaa sxb?',
    senderName: 'Axmed',
  });
  assert(
    capturedTokenCaps[0] >= 512 && capturedTokenCaps[0] <= 700,
    `Casual personal chat gives Gemini thinking models safe >=512 token headroom (got ${capturedTokenCaps[0]})`
  );

  await advisor.processMessage({
    rawSenderId: '252634200003@s.whatsapp.net',
    chatId: '120363000999@g.us',
    isGroup: true,
    isDirectGroupTag: true,
    content: 'xagee joogtaa caawa?',
    senderName: 'Axmed',
  });
  assert(
    capturedTokenCaps[1] >= 500 && capturedTokenCaps[1] <= 600,
    `Casual group chat gives Gemini thinking models safe >=500 token headroom (got ${capturedTokenCaps[1]})`
  );

  await advisor.processMessage({
    rawSenderId: '252634200004@s.whatsapp.net',
    chatId: '252634200004@s.whatsapp.net',
    isGroup: false,
    content: 'sharaxaad dheer oo code python ah iga sii sorting algorithms',
    senderName: 'Axmed',
  });
  assert(
    capturedTokenCaps[2] >= 1000,
    `Explicit coding/detailed request gets full explanation token budget (got ${capturedTokenCaps[2]})`
  );

  // Brevity clamp keeps casual personal replies to 1-3 short lines without starving Gemini thinking tokens
  const longCasual = 'Sadar 1 waa caadi sxb.\nSadar 2 waa kaftan yar.\nSadar 3 waa intaas.\nSadar 4 oo dhaadheer waa in la jaraa.\nSadar 5 waa in la jaraa.';
  const clampedCasual = StudentAdvisorEngine.enforceCasualBrevity(longCasual, 3, 340);
  assert(
    clampedCasual.split('\n').length === 3 && !clampedCasual.includes('Sadar 4'),
    'Post-generation brevity clamp strictly caps casual replies at 3 lines'
  );

  // Over-silence protection: flaky model emitting [SILENCE] on a genuine DM question NEVER leaves user ignored
  const silenceFlakyAI: any = {
    generateResponse: async () => ({ text: '[SILENCE]', provider: 'mock' }),
    getQuotaStatus: () => ({ dailyUsed: 0, dailyLimit: 1000 }),
  };
  const resilientAdvisor = new StudentAdvisorEngine(mem, silenceFlakyAI, {
    tenantCategory: 'personal',
    ownerDisplayName: 'Maxamed Daahir',
  });
  const dmRes = await resilientAdvisor.processMessage({
    rawSenderId: '252634200005@s.whatsapp.net',
    chatId: '252634200005@s.whatsapp.net',
    isGroup: false,
    content: 'sxb xagee joogtaa caawa maxaa cusub?',
    senderName: 'Cali',
  });
  assert(
    dmRes.replyText !== '[SILENCE]' && dmRes.replyText.trim().length > 3,
    `Never silently ignores a genuine DM question even if model mistakenly emits [SILENCE] (got "${dmRes.replyText}")`
  );

  // GeminiProvider empty-response retry guard: retries with doubled tokens if attempt #1 returns ""
  const { GeminiProvider } = await import('../src/ai/gemini.provider.js');
  const gp = new GeminiProvider('fake-key-for-unit-test', 'gemini-flash-lite-latest');
  let gpCalls = 0;
  const gpTokenBudgets: number[] = [];
  (gp as any).clients = [
    {
      getGenerativeModel: (cfg: any) => {
        gpTokenBudgets.push(cfg?.generationConfig?.maxOutputTokens);
        return {
          generateContent: async () => {
            gpCalls++;
            if (gpCalls === 1) {
              return { response: { text: () => '', candidates: [{ finishReason: 'MAX_TOKENS' }] } };
            }
            return { response: { text: () => 'Haye sxb, waa caadi!' } };
          },
        };
      },
    },
  ];
  const gpRes = await gp.generateResponse('sidee tahay sxb?', [], { maxOutputTokens: 200 });
  assert(
    gpCalls === 2 &&
      gpTokenBudgets[0] >= 512 &&
      gpTokenBudgets[1] >= 1024 &&
      gpRes.text === 'Haye sxb, waa caadi!',
    `GeminiProvider enforces >=512 floor and retries empty thinking exhaustion automatically (calls=${gpCalls}, budgets=${JSON.stringify(gpTokenBudgets)}, text="${gpRes.text}")`
  );

  // 11. Zero Ghost Typing Verification on WhatsAppBaileysTransport
  const { WhatsAppBaileysTransport } = await import('../src/transports/whatsapp-baileys.js');
  const { WhatsAppManagerService } = await import('../src/services/whatsapp-manager.service.js');

  const authDir = path.join(tmpDir, 'baileys-auth');
  fs.mkdirSync(authDir, { recursive: true });
  const testWaManager = new WhatsAppManagerService({
    authDir,
    statusStoragePath: path.join(tmpDir, 'statuses.json'),
  });
  testWaManager.setBotJid('252634949642@s.whatsapp.net');

  const transport = new WhatsAppBaileysTransport({
    authDir,
    tenantId: 'test_zero_ghost_typing',
    whatsappManager: testWaManager,
    autoSyncContactsOnEmpty: false,
    allowEnvSessionRestore: false,
  });

  const events: string[] = [];
  const mockSocket: any = {
    user: { id: '252634949642:0@s.whatsapp.net' },
    readMessages: async () => {},
    sendPresenceUpdate: async (presence: string, _jid?: string) => {
      events.push(`presence:${presence}`);
    },
    sendMessage: async (_jid: string, payload: any) => {
      events.push(`sendMessage:${typeof payload?.text === 'string' ? payload.text.trim().slice(0, 16) : 'media'}`);
      return { key: { id: 'sent_1' } };
    },
    end: () => {},
  };
  (transport as any).socket = mockSocket;
  (transport as any).connected = true;

  // Register a handler that intentionally sends NOTHING (simulates [SILENCE], sticker, @all, unmentioned group)
  transport.onMessage(async () => {
    // Stay 100% silent — do not call transport.sendMessage
  });

  await (transport as any).processIncomingBaileysMessage({
    key: { id: 'zg_1', remoteJid: '252634333111@s.whatsapp.net', fromMe: false },
    message: { conversation: 'waan fiicanahay alx' },
    messageTimestamp: Math.floor(Date.now() / 1000),
  });
  await (transport as any).processIncomingBaileysMessage({
    key: { id: 'zg_2', remoteJid: '252634333222@s.whatsapp.net', fromMe: false },
    message: { conversation: 'asc sxb maxaa jira?' },
    messageTimestamp: Math.floor(Date.now() / 1000),
  });
  await (transport as any).processIncomingBaileysMessage({
    key: { id: 'zg_3', remoteJid: '120363000888@g.us', participant: '252634333333@s.whatsapp.net', fromMe: false },
    message: { conversation: 'asxaabta sheeko cusub' },
    messageTimestamp: Math.floor(Date.now() / 1000),
  });
  await (transport as any).processIncomingBaileysMessage({
    key: { id: 'zg_4', remoteJid: '252634333444@s.whatsapp.net', fromMe: false },
    message: { stickerMessage: { mimetype: 'image/webp' } },
    messageTimestamp: Math.floor(Date.now() / 1000),
  });

  const composingWhenSilent = events.filter((e) => e === 'presence:composing').length;
  assert(
    composingWhenSilent === 0,
    `ZERO ghost typing when handler sends no reply (composing events=${composingWhenSilent}, events=[${events.join(', ')}])`
  );

  // Now verify that when a real non-empty text reply IS sent, composing -> paused -> sendMessage fires cleanly
  const prevPace = process.env.WHATSAPP_TYPING_PACE_MS;
  process.env.WHATSAPP_TYPING_PACE_MS = '5';
  events.length = 0;
  try {
    await transport.sendMessage('252634333111@s.whatsapp.net', 'Haye sxb');
    assert(
      events[0] === 'presence:composing' &&
        events[1] === 'presence:paused' &&
        events[2]?.startsWith('sendMessage:Haye sxb'),
      `Typing presence fires ONLY when sending actual text: composing -> paused -> sendMessage (got [${events.join(', ')}])`
    );

    events.length = 0;
    await transport.sendMessage('252634333111@s.whatsapp.net', '   ');
    assert(
      !events.includes('presence:composing'),
      `Whitespace-only send does NOT flash composing presence (events=[${events.join(', ')}])`
    );
  } finally {
    if (prevPace === undefined) delete process.env.WHATSAPP_TYPING_PACE_MS;
    else process.env.WHATSAPP_TYPING_PACE_MS = prevPace;
    await transport.stop();
    testWaManager.setSocket(null);
    mem.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }

  console.log('----------------------------------------');
  console.log(`Suite Summary: ${passed} Passed, ${failed} Failed`);
  console.log('----------------------------------------\n');

  return { passed: failed === 0, message: `${passed} passed, ${failed} failed` };
}

// Auto-run if executed directly
if (process.argv[1]?.endsWith('human-persona.test.ts')) {
  runHumanPersonaTests().then(res => {
    process.exit(res.passed ? 0 : 1);
  });
}

