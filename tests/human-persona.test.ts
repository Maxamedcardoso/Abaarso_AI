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
  assert(pp4.handled === false && sentReplies.length === beforePpCount + 3, 'Layer 4: Rapid sub-7s bot ping-pong circuit breaker auto-mutes on 3rd consecutive instant bounce');

  botPeerRegistry.clearForTests();

  console.log('----------------------------------------');
  console.log(`Suite Summary: ${passed} Passed, ${failed} Failed`);
  console.log('----------------------------------------\n');

  return { passed: failed === 0, message: `${passed} passed, ${failed} failed` };
}

// Auto-run if executed directly
if (process.argv[1]?.endsWith('human-persona.test.ts')) {
  runHumanPersonaTests().then(res => {
    if (!res.passed) process.exit(1);
  });
}

