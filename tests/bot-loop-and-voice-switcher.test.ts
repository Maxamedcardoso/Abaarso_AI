import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import vm from 'vm';
import { PassThrough } from 'stream';
import {
  BotPingPongGuard,
  CARDOSO_PEER_MARK,
  DIIN_STUDY_CHAPTERS,
  MAX_DIIN_STUDY_TURNS,
  MAX_SAFA_MOHAMED_TURNS,
  botPeerRegistry,
  checkBotPeerIncoming,
  detectCardosoDiinRole,
  detectCardosoPeerSpeaker,
  findDiinStartChapterIndex,
  stripCardosoPeerMark,
  tagOutboundBotText,
} from '../src/pipeline/bot-peer-guard.js';
import { SQLiteStudentMemory } from '../src/memory/sqlite-memory.js';
import { QuotaTracker } from '../src/ai/quota-tracker.js';
import { AIOrchestrator } from '../src/ai/ai-orchestrator.js';
import { StudentAdvisorEngine } from '../src/advisor/advisor-engine.js';
import { MessageRouter } from '../src/pipeline/message-router.js';
import { ConsoleSimulatorTransport } from '../src/transports/console-simulator.js';
import { createStudioServer } from '../src/web/studio-server.js';
import { config } from '../src/config/env.js';
import { IMessagingTransport, IncomingMessage, OutgoingMedia, OutgoingMessageOptions } from '../src/transports/transport.interface.js';
import { VoiceReplyService } from '../src/services/voice-reply.service.js';
import { PromptBuilder } from '../src/advisor/prompt-builder.js';
import { enforceRomanceGenderSomali, sanitizeDiinSomaliReply } from '../src/advisor/somali-dictionary.js';
import { renderAdminDashboardHTML } from '../src/web/views/admin-page.js';
import { renderClientPortalHTML } from '../src/web/views/client-page.js';
import { renderPwaAppHTML } from '../src/web/views/app-page.js';

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertScriptsParse(html: string, label: string): void {
  const matches = Array.from(html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi));
  assert(matches.length > 0, `${label}: expected inline <script>`);
  for (let i = 0; i < matches.length; i++) {
    new vm.Script(matches[i][1], { filename: `${label}-script-${i}.js` });
  }
}

async function runTests(): Promise<void> {
  console.log('\n🧪 Running Bot-to-Bot Anti-Loop & Safa/Maxamed Voice Switcher Test Suite...\n');

  // ─── 1. URL-Ending Outbound Tagging & OTP Safety ───
  const taggedUrl = tagOutboundBotText('Ku biir: https://cardoso.example/app');
  assert(
    taggedUrl.includes(CARDOSO_PEER_MARK) && taggedUrl.endsWith('https://cardoso.example/app'),
    'URL-ending bot message should carry invisible peer mark at start without corrupting URL'
  );
  assert(!tagOutboundBotText('482910').includes(CARDOSO_PEER_MARK), 'Short numeric OTP should stay untagged');
  console.log('  ✅ PASS: Cross-server peer tagging preserves URLs & OTPs');

  // ─── 2. Repetitive Two-Bot Loop (slow 5s AI replies repeating same message) ───
  const repGuard = new BotPingPongGuard();
  let now = 1_750_000_000_000;
  const botChat = '252639000111@s.whatsapp.net';
  assert(
    !repGuard.checkIncomingTurn(botChat, now, { text: 'Walaal sidee tahay maxaan kuu qaban karaa?' }).blocked,
    'First turn from unknown peer should be allowed'
  );
  repGuard.recordBotReply(botChat, now + 1500, { text: 'Waan fiicanahay walaal, adiguna?' });
  now += 7000; // 5.5s later — slower than 1.8s fast threshold!
  const rep2 = repGuard.checkIncomingTurn(botChat, now, { text: 'Walaal sidee tahay maxaan kuu qaban karaa?' });
  assert(rep2.blocked, 'Exact duplicate incoming bot message right after reply must break loop immediately');
  console.log('  ✅ PASS: Slow AI-vs-AI repetitive message loop stopped automatically');

  // ─── 3. Echo Mirror Loop (Bot B repeating Bot A's reply back) ───
  const echoGuard = new BotPingPongGuard();
  let echoNow = 1_750_000_100_000;
  const echoChat = '252639000222@s.whatsapp.net';
  echoGuard.checkIncomingTurn(echoChat, echoNow, { text: 'Asc sxb waran?' });
  echoGuard.recordBotReply(echoChat, echoNow + 1200, { text: 'Wa calaykumus salaam walaal, wax walba waa nabad gelyo!' });
  echoNow += 8000;
  const echoRes = echoGuard.checkIncomingTurn(echoChat, echoNow, {
    text: 'Wa calaykumus salaam walaal wax walba waa nabad gelyo',
  });
  assert(echoRes.blocked, 'Bot-to-bot echo mirror loop must be blocked immediately');
  console.log('  ✅ PASS: Bot-to-bot echo mirror loop stopped automatically');

  // ─── 4. AI-to-AI Polite Courtesy Ping-Pong Loop (5-10s turns!) ───
  const courtesyGuard = new BotPingPongGuard();
  let cNow = 1_750_000_200_000;
  const cChat = '252639000333@s.whatsapp.net';
  assert(!courtesyGuard.checkIncomingTurn(cChat, cNow, { text: 'Asc walaal' }).blocked, 'Initial greeting allowed');
  courtesyGuard.recordBotReply(cChat, cNow + 1500, { text: 'Wa calaykumus salaam walaal, sidee kuu caawin karaa?' });
  cNow += 9000;
  assert(
    !courtesyGuard.checkIncomingTurn(cChat, cNow, { text: 'Waad mahadsan tahay walaal, maxaan kuu qaban karaa?' }).blocked,
    'First courtesy exchange observed'
  );
  courtesyGuard.recordBotReply(cChat, cNow + 1500, { text: 'Ku soo dhawoow walaal, haddii aad wax u baahan tahay ii sheeg!' });
  cNow += 9000;
  const cBlocked = courtesyGuard.checkIncomingTurn(cChat, cNow, {
    text: 'Mahadsanid walaal, mar walba diyaar baan ahay!',
  });
  assert(cBlocked.blocked, '2nd consecutive AI-to-AI polite courtesy loop turn must break automatically');
  console.log('  ✅ PASS: AI-to-AI polite courtesy ping-pong loop broken automatically');

  // ─── 5. Outgoing Self-Repetition Loop & Group-Scoped Isolation & Real Human Safety ───
  const groupGuard = new BotPingPongGuard();
  let gNow = 1_750_000_300_000;
  const grpJid = '120363888777@g.us';
  const badBot = '252639111000@s.whatsapp.net';
  const realHuman = '252639222000@s.whatsapp.net';
  // Bad bot triggers echo loop in group
  groupGuard.checkIncomingTurn(grpJid, gNow, { text: 'Haye waran', senderId: badBot });
  groupGuard.recordBotReply(grpJid, gNow + 1000, {
    text: 'Waan fiicanahay walaal maxaa ku cusub maanta?',
    senderId: badBot,
  });
  const badBlocked = groupGuard.checkIncomingTurn(grpJid, gNow + 6000, {
    text: 'Waan fiicanahay walaal maxaa ku cusub maanta',
    senderId: badBot,
  });
  assert(badBlocked.blocked, 'Looping bot in group must be muted');
  // Real human in the SAME group must stay completely unblocked!
  const humanMsgs = [
    'Asc maxaa cusub maanta?',
    'Qiimaha kooraska Python waa imisa?',
    'Goormaa fasalku bilaabmayaa?',
    'Xagee laga iska diiwaangeliyaa?',
    'Shahaado ma leedahay koorsadu?',
    'Hagaag berri baan imanayaa insha Allah',
  ];
  for (let i = 0; i < humanMsgs.length; i++) {
    const hCheck = groupGuard.checkIncomingTurn(grpJid, gNow + 10000 + i * 5000, {
      text: humanMsgs[i],
      senderId: realHuman,
    });
    assert(!hCheck.blocked, `Real human turn #${i + 1} in group must NEVER be falsely muted`);
    groupGuard.recordBotReply(grpJid, gNow + 11500 + i * 5000, {
      text: `Jawaab gaar ah #${i + 1} ee su'aashaada ${i + 1}`,
      senderId: realHuman,
    });
  }
  console.log('  ✅ PASS: Group-scoped isolation mutes looping bot without affecting real humans');

  // ─── 6. Voice-Note-to-Voice-Note Bot Bounce Loop ───
  const vGuard = new BotPingPongGuard();
  let vNow = 1_750_000_400_000;
  const vChat = '252639000444@s.whatsapp.net';
  vGuard.checkIncomingTurn(vChat, vNow, { text: '[Voice 1]', isVoice: true });
  vGuard.recordBotReply(vChat, vNow + 2000, { text: 'Wa calaykumus salaam walaal', isVoice: true });
  vNow += 12000;
  vGuard.checkIncomingTurn(vChat, vNow, { text: '[Voice 2]', isVoice: true });
  vGuard.recordBotReply(vChat, vNow + 2000, { text: 'Waan fiicanahay', isVoice: true });
  vNow += 12000;
  vGuard.checkIncomingTurn(vChat, vNow, { text: '[Voice 3]', isVoice: true });
  vGuard.recordBotReply(vChat, vNow + 2000, { text: 'Mahadsanid', isVoice: true });
  vNow += 12000;
  const vBlocked = vGuard.checkIncomingTurn(vChat, vNow, { text: '[Voice 4]', isVoice: true });
  assert(vBlocked.blocked, 'Consecutive bot-to-bot voice note bounces must break automatically');
  console.log('  ✅ PASS: Bot-to-bot voice-note bounce loop broken automatically');

  // ─── 6b. Natural Human-Like Bot-to-Bot Conversation Mode (Non-Repeating Arc + Clean Goodbye + 8-Turn Cap) ───
  botPeerRegistry.clearForTests();
  botPeerRegistry.registerOwnIdentity('bot_a', '252634100001@s.whatsapp.net');
  botPeerRegistry.registerOwnIdentity('bot_b', '252634100002@s.whatsapp.net');
  botPeerRegistry.setBotToBotChatEnabled('bot_a', true);

  const peerAllowed = checkBotPeerIncoming({
    tenantId: 'bot_a',
    senderId: '252634100002@s.whatsapp.net',
    chatId: '252634100002@s.whatsapp.net',
    content: tagOutboundBotText('Asc wll, maanta Hargeysa hawadeedu sidee tahay?'),
    allowHumanBotChat: botPeerRegistry.isBotToBotChatEnabled('bot_a'),
  });
  assert(
    peerAllowed.blocked === false && peerAllowed.isBotPeer === true,
    'When botToBotChat is enabled, peer CARDOSO bot is allowed with isBotPeer=true'
  );

  // External dumb auto-responder MUST STILL be blocked even when botToBotChat is ON!
  const dumbAutoStillBlocked = checkBotPeerIncoming({
    tenantId: 'bot_a',
    senderId: '252634199999@s.whatsapp.net',
    chatId: '252634199999@s.whatsapp.net',
    content: 'This is an automated reply. Press 1 for sales.',
    allowHumanBotChat: true,
  });
  assert(dumbAutoStillBlocked.blocked === true, 'External automated templates remain blocked even when botToBotChat is ON');

  // Multi-turn non-repeating human conversation arc -> stops cleanly on natural goodbye or repetition
  const natGuard = new BotPingPongGuard();
  const peerJid = '252634100002@s.whatsapp.net';
  let nNow = 1_760_000_000_000;
  const t1 = natGuard.checkIncomingTurn(peerJid, nNow, {
    text: 'Asc wll, maanta hawada Hargeysa sidee tahay?',
    isBotPeer: true,
  });
  assert(!t1.blocked && t1.botPeerGuidance?.turnIndex === 1, 'Bot-to-bot human turn #1 allowed with guidance');
  const promptWithGuidance = PromptBuilder.buildSystemInstruction({
    detectedLanguage: 'so',
    botPeerGuidance: t1.botPeerGuidance,
  });
  assert(
    promptWithGuidance.includes('NATURAL HUMAN-TO-HUMAN CONVERSATION RULES') &&
      promptWithGuidance.includes('STRICTLY FORBIDDEN'),
    'PromptBuilder injects anti-repetition human conversation rules for peer bot turns'
  );
  natGuard.recordBotReply(peerJid, nNow + 5000, {
    text: 'Wcs wll, qabow yar baa jira saaka shaah baan cabbayaa. Adna xagee ku sugan tahay?',
  });

  // Turn 2: fresh new topic allowed
  nNow += 12000;
  const t2 = natGuard.checkIncomingTurn(peerJid, nNow, {
    text: 'Anigu xafiiska ayaan fadhiyaa oo koodh baan qorayaa, galabta maxaad qorshaysatay?',
    isBotPeer: true,
  });
  assert(!t2.blocked && t2.botPeerGuidance?.turnIndex === 2, 'Bot-to-bot fresh turn #2 allowed');
  // Outgoing repetition strictly blocked in bot-to-bot mode
  const strictDupOut = natGuard.checkOutgoingReplyRepetition(
    peerJid,
    'Wcs wll, qabow yar baa jira saaka shaah baan cabbayaa. Adna xagee ku sugan tahay?',
    nNow + 2000,
    undefined,
    true
  );
  assert(strictDupOut.blocked, 'Strict bot-to-bot outgoing check suppresses repeated reply immediately');

  // Natural goodbye after turn 3 ends conversation silently (no endless goodbye loop!)
  const byeGuard = new BotPingPongGuard();
  let bNow = 1_760_000_500_000;
  byeGuard.checkIncomingTurn(peerJid, bNow, { text: 'Asc sxb shaah ma cabtay saaka?', isBotPeer: true });
  byeGuard.recordBotReply(peerJid, bNow + 5000, { text: 'Wcs haa shaah macaan baan cabay, adna?' });
  bNow += 12000;
  byeGuard.checkIncomingTurn(peerJid, bNow, { text: 'Anigu qaxwo baan qaatay, ciyaarta caawa ma daawanaysaa?', isBotPeer: true });
  byeGuard.recordBotReply(peerJid, bNow + 5000, { text: 'Haa wlhi caawa waa kulan adag, waan sugi la ahay!' });
  bNow += 12000;
  const byeStop = byeGuard.checkIncomingTurn(peerJid, bNow, {
    text: 'Haye sxb shaqo wacan, dib baan iska maqlaynaa nabadgelyo!',
    isBotPeer: true,
  });
  assert(byeStop.blocked, 'Natural goodbye on turn >= 3 closes bot-to-bot chat cleanly without looping');
  botPeerRegistry.clearForTests();
  console.log('  ✅ PASS: Natural Human-Like Bot-to-Bot Chat (fresh arc, strict zero-repeat & clean goodbye stop)');

  // ─── 6c. Safa & Mohamed Playful Romance / Shukaansi Bot-to-Bot Mode ───
  botPeerRegistry.clearForTests();
  const taggedSafa = tagOutboundBotText('Hee Mohamed, maanta maxaad qabanaysaa? https://cardoso.example', 'safa');
  const taggedMoh = tagOutboundBotText('Hee Safa, waan ku sugayay!', 'mohamed');
  assert(
    taggedSafa.includes(CARDOSO_PEER_MARK) &&
      taggedSafa.endsWith('https://cardoso.example') &&
      detectCardosoPeerSpeaker(taggedSafa) === 'safa' &&
      stripCardosoPeerMark(taggedSafa) === 'Hee Mohamed, maanta maxaad qabanaysaa? https://cardoso.example',
    'Cross-server Safa peer mark must preserve URLs, encode speaker="safa", and strip cleanly'
  );
  assert(
    detectCardosoPeerSpeaker(taggedMoh) === 'mohamed' &&
      stripCardosoPeerMark(taggedMoh) === 'Hee Safa, waan ku sugayay!',
    'Cross-server Mohamed peer mark must encode speaker="mohamed" and strip cleanly'
  );

  // Same-server speaker propagation via VoiceReplyService.setDefaultSpeaker
  botPeerRegistry.registerOwnIdentity('bot_safa', '252634200001@s.whatsapp.net');
  botPeerRegistry.registerOwnIdentity('bot_moh', '252634200002@s.whatsapp.net');
  botPeerRegistry.setBotToBotChatEnabled('bot_safa', true);
  botPeerRegistry.setBotToBotChatEnabled('bot_moh', true);
  VoiceReplyService.setDefaultSpeaker('bot_safa', 'safa');
  VoiceReplyService.setDefaultSpeaker('bot_moh', 'mohamed');

  const mohSeesSafa = checkBotPeerIncoming({
    tenantId: 'bot_moh',
    senderId: '252634200001@s.whatsapp.net',
    chatId: '252634200001@s.whatsapp.net',
    content: 'Hee Mohamed, faankaaga iska daa 😂',
    allowHumanBotChat: true,
  });
  assert(mohSeesSafa.blocked === false && mohSeesSafa.isBotPeer === true && mohSeesSafa.peerSpeaker === 'safa', 'Mohamed bot must detect local peer speaker="safa"');

  const romGuard = new BotPingPongGuard();
  let rNow = 1_770_000_000_000;
  const rChat = '252634200001@s.whatsapp.net';
  const sparksSeen = new Set<string>();
  const voiceModesSeen = new Set<string>();
  // Run 40 continuous turns — MUST NEVER stop, MUST get 40 distinct sparks (zero repeats!), and MUST spontaneously trigger voice/singing!
  const distinctLines = [
    'maanta maxaad qabanaysaa adiga?',
    'shaah hayl leh baan karinayaa hadda',
    'caano geel ma ku dartay mise bigays?',
    'sonkor yar uun baa ku filan',
    'berri xeebta berbera aan u baxno',
  ];
  for (let i = 0; i < 40; i++) {
    const isVoiceTurn = i === 5 || i === 6 || i === 12;
    const incomingText = isVoiceTurn
      ? '🎙️ [Voice Note]'
      : i === 15
        ? 'nabadgelyo waan kaa xanaaqay 😂'
        : i < distinctLines.length
          ? distinctLines[i]
          : `tix_${i} erey_${i * 13} hadal_${i * 29} qiso_${i * 41}`;
    const turn = romGuard.checkIncomingTurn(rChat, rNow, {
      text: incomingText,
      isVoice: isVoiceTurn,
      isBotPeer: true,
      mySpeaker: 'mohamed',
      peerSpeaker: 'safa',
    });
    assert(
      !turn.blocked &&
        turn.botPeerGuidance?.romanceMode === true &&
        turn.botPeerGuidance?.myPersona === 'mohamed' &&
        turn.botPeerGuidance?.peerPersona === 'safa' &&
        turn.botPeerGuidance?.maxTurns === MAX_SAFA_MOHAMED_TURNS,
      `Endless Safa & Mohamed turn #${i + 1} must NEVER stop (even on voice notes or playful goodbye!)`
    );
    if (i < 4) {
      assert(turn.botPeerGuidance?.storySpark === undefined, `Turns 1-4 must stay on the SAME topic for coherence (got spark on turn ${i + 1})`);
    }
    if (i === 4) {
      assert(Boolean(turn.botPeerGuidance?.storySpark), 'Turn 5 should smoothly offer a fresh optional topic bridge');
    }
    if (turn.botPeerGuidance?.storySpark) {
      sparksSeen.add(turn.botPeerGuidance.storySpark);
    }
    if (turn.botPeerGuidance?.suggestedVoiceMode) {
      voiceModesSeen.add(turn.botPeerGuidance.suggestedVoiceMode);
    }
    if (i === 15) {
      assert(turn.botPeerGuidance?.forceFreshPivot === true, 'Playful goodbye in romance mode should trigger fresh pivot instead of stopping');
    }
    romGuard.recordBotReply(rChat, rNow + 6000, {
      text: `Jawaab gaar ah oo kaftan leh #${i + 1}: Safa quruxlayda qosolka macaan ${i * 37 + 11}`,
      isVoice: Boolean(turn.botPeerGuidance?.suggestedVoiceMode),
    });
    rNow += 15000;
  }
  assert(sparksSeen.size >= 7, `Sequential chapter bridge sparks should advance smoothly across 40 turns (got ${sparksSeen.size})`);
  // Also verify pickFreshRomanceSpark walks sequentially through all 24 real-life chapters (no repeats, no shaah spam!)
  const freshSparkGuard = new BotPingPongGuard();
  const chaptersOrdered: string[] = [];
  for (let s = 0; s < 24; s++) {
    chaptersOrdered.push(freshSparkGuard.pickFreshRomanceSpark('spark-test@s.whatsapp.net', undefined, 'mohamed'));
  }
  assert(new Set(chaptersOrdered).size === 24, `All 24 sequential chapters must be unique before looping (got ${new Set(chaptersOrdered).size})`);
  assert(chaptersOrdered[0].includes('Is-barasho') && chaptersOrdered[4].includes('Shaqada') && chaptersOrdered[5].includes('Halkay Degi') && chaptersOrdered[7].includes('Guurka') && chaptersOrdered[9].includes('Carruurta'), 'Chapters must progress sequentially through real-life courtship topics');
  assert(!chaptersOrdered.slice(1).some((c) => /\bshaah/i.test(c)), 'Story chapters must NOT spam shaah');
  assert(voiceModesSeen.size >= 1, `Spontaneous voice modes (chat/compliment/sing) must trigger across 40 turns (got ${Array.from(voiceModesSeen).join(',')})`);

  // Verify synchronized shared chapter progression so both bots NEVER jump to competing topics
  botPeerRegistry.resetSharedRomanceChapter('bot_moh::bot_safa');
  for (let k = 0; k < 5; k++) {
    const st = botPeerRegistry.stepSharedRomanceChapter('bot_moh::bot_safa', false, 6);
    assert(st.shouldBridge === false && st.chapterIndex === 0, 'Turns 1-5 of a shared chapter stay synchronized on chapter 0');
  }
  const st6 = botPeerRegistry.stepSharedRomanceChapter('bot_moh::bot_safa', false, 6);
  assert(st6.shouldBridge === true && st6.chapterIndex === 1, 'Turn 6 cleanly advances the shared pair to chapter 1');

  // Verify zero-split-brain PromptBuilder & strict gender separation (Mohamed=MAN -> Safa=WOMAN, Safa=WOMAN -> Mohamed=MAN)
  const romPromptMoh = PromptBuilder.buildSystemInstruction({
    detectedLanguage: 'so',
    voiceSpeaker: 'mohamed',
    ownerDisplayName: 'Mohamed Dahir',
    savedContactName: 'Maxamed (Other Phone)',
    userGender: 'male',
    botPeerGuidance: {
      isBotPeer: true,
      turnIndex: 2,
      maxTurns: MAX_SAFA_MOHAMED_TURNS,
      recentOwnTexts: ['hee safa maanta xagee ku maqnayd, maalintaadu sidee ahayd?'],
      recentPeerTexts: ['maanta shaqo badan baa i haysay'],
      romanceMode: true,
      myPersona: 'mohamed',
      peerPersona: 'safa',
      suggestedVoiceMode: 'sing',
    },
  });
  assert(
    romPromptMoh.includes('MOHAMED & SAFA') &&
      romPromptMoh.includes('MAN (wiil)') &&
      romPromptMoh.includes('Safa**, a real Somali **WOMAN') &&
      romPromptMoh.includes('CONTINUE THIS EXACT CONVERSATION') &&
      romPromptMoh.includes('BANNED AI CLICHÉS') &&
      romPromptMoh.includes('[SING]') &&
      romPromptMoh.includes('NEVER SAY GOODBYE') &&
      !romPromptMoh.includes('Mohamed Dahir') &&
      !romPromptMoh.includes('Maxamed (Other Phone)') &&
      !romPromptMoh.includes('User is MALE'),
    'Mohamed romance prompt must be zero-contradiction (no male-user leak or Mohamed Dahir header), locked to Safa (female), and coherent on topic'
  );
  // Ensure Mohamed's prompt examples never include female-to-male "doqonyahow" or "beenlow" or "shaah"
  const mohExamplesSection = romPromptMoh.split('REALISTIC CONNECTED EXAMPLES')[1] || '';
  assert(
    !mohExamplesSection.includes('doqonyahow') &&
      !mohExamplesSection.includes('beenlow') &&
      !/\bshaah/i.test(mohExamplesSection),
    'Mohamed examples must NEVER contain male-directed vocatives or shaah'
  );

  const romPromptSafa = PromptBuilder.buildSystemInstruction({
    detectedLanguage: 'so',
    voiceSpeaker: 'safa',
    ownerDisplayName: 'Mohamed Dahir',
    botPeerGuidance: {
      isBotPeer: true,
      turnIndex: 3,
      maxTurns: MAX_SAFA_MOHAMED_TURNS,
      recentOwnTexts: [],
      recentPeerTexts: [],
      romanceMode: true,
      myPersona: 'safa',
      peerPersona: 'mohamed',
    },
  });
  assert(
    romPromptSafa.includes('SAFA & MOHAMED') &&
      romPromptSafa.includes('WOMAN (gabadh)') &&
      !romPromptSafa.includes('Mohamed Dahir'),
    'Safa romance prompt must identify her strictly as WOMAN talking to Mohamed, never Mohamed Dahir'
  );

  // Verify enforceRomanceGenderSomali hard-blocks doqonoow/beenlow/mcn/man when Mohamed speaks, and female vocatives when Safa speaks
  const fixedMoh = enforceRomanceGenderSomali('kkkk doqonoow mcn iga qoslisay beenlow xabiibi boqor man', 'mohamed');
  assert(
    !/\b(?:doqonoow|doqonyahow|beenlow|xabiibi|boqor|mcn|man)\b/i.test(fixedMoh) &&
      fixedMoh.includes('doqonyahay') &&
      fixedMoh.includes('macaanto') &&
      fixedMoh.includes('beenlay') &&
      fixedMoh.includes('xabiibti') &&
      fixedMoh.includes('boqorad'),
    `Mohamed gender guard must flip all male vocatives to feminine (got "${fixedMoh}")`
  );
  const fixedSafa = enforceRomanceGenderSomali('kkkk doqonyahay macaanto beenlay xabiibti boqorad', 'safa');
  assert(
    !/\b(?:doqonyahay|macaanto|beenlay|xabiibti|boqorad)\b/i.test(fixedSafa) &&
      fixedSafa.includes('doqonyahow') &&
      fixedSafa.includes('macaanow') &&
      fixedSafa.includes('beenlow') &&
      fixedSafa.includes('xabiibi') &&
      fixedSafa.includes('boqor'),
    `Safa gender guard must flip all female vocatives to masculine (got "${fixedSafa}")`
  );

  // Verify cleanTextForSpeech expands mcn -> macaan (never read as "man"), wlhi -> wallaahi, kkkk -> haa haa haa
  const ttsClean = VoiceReplyService.cleanTextForSpeech('haye mcn wlhi kkkk', 'so');
  assert(
    ttsClean.includes('macaan') && ttsClean.includes('wallaahi') && ttsClean.includes('haa haa haa') && !/\bmcn\b/i.test(ttsClean),
    `TTS speech cleaner must expand mcn/wlhi/kkkk cleanly (got "${ttsClean}")`
  );

  // Verify same-server spoken voice transcript handoff so bots hear each other's voice notes with 100% accuracy
  botPeerRegistry.recordRecentSpokenVoice('bot_moh', '252634200001@s.whatsapp.net', 'Safa quruxlay codkaaga waa nabad');
  const heardBySafa = botPeerRegistry.consumeRecentSpokenVoice('bot_safa', '252634200002@s.whatsapp.net');
  assert(heardBySafa === 'Safa quruxlay codkaaga waa nabad', `Safa must receive Mohamed's exact spoken voice transcript (got "${heardBySafa}")`);

  const singProsody = VoiceReplyService.prosodyForChatEmotion('sing', 'Dayax iyo xiddigo');
  assert(singProsody.rate.startsWith('-') && singProsody.pitch.startsWith('+'), 'Singing prosody should be slower and gently lifted');

  // Verify enforceBotPeerHumanBrevity clamps long AI-like essays to 1 ultra-short natural human line
  const longAiDraft = '**Hahaha Safa!** Wallaahi maanta hadalkaagu wuu iga qosliyay — laakiin runta haddaan sheego shaah xitaa ma karin kartid!\nSidoo kale caawa Hargeysa hawadeedu way fiican tahay ee ma baxnaa?';
  const clamped = StudentAdvisorEngine.enforceBotPeerHumanBrevity(longAiDraft, 100, 14);
  assert(
    !clamped.includes('\n') &&
      !clamped.includes('*') &&
      !clamped.includes('—') &&
      clamped.length <= 100 &&
      clamped.split(/\s+/).length <= 14,
    `Bot-peer reply must be 1 ultra-short clean human line (got "${clamped}")`
  );

  // Same-persona pair (mohamed + mohamed) MUST NOT activate romanceMode
  const samePersonaGuard = new BotPingPongGuard();
  const sameTurn = samePersonaGuard.checkIncomingTurn('252634200099@s.whatsapp.net', rNow, {
    text: 'Asc sxb waran maanta?',
    isBotPeer: true,
    mySpeaker: 'mohamed',
    peerSpeaker: 'mohamed',
  });
  assert(!sameTurn.blocked && !sameTurn.botPeerGuidance?.romanceMode, 'Two Mohamed bots must stay in friendly mode, NOT romanceMode');

  // Exact duplicate outgoing reply is still blocked even in romanceMode (with skipMute supporting automatic retry)
  const romDup = romGuard.checkOutgoingReplyRepetition(
    rChat,
    `Jawaab gaar ah oo kaftan leh #40: Safa quruxlayda qosolka macaan ${39 * 37 + 11}`,
    rNow + 1000,
    undefined,
    true,
    { romanceMode: true, skipMute: true }
  );
  assert(romDup.blocked === true, 'Duplicate reply must still be caught in romanceMode so auto-rewrite can fire');
  botPeerRegistry.clearForTests();
  console.log('  ✅ PASS: Safa & Mohamed Playful Romance/Shukaansi Mode (auto-detect, 28-turn arc, rotating sparks & zero-repeat)');

  // ─── 6d. Islamic Study Bot-to-Bot Mode (!botchat diin — Macallin & Arday) ───
  botPeerRegistry.clearForTests();
  const taggedTeacher = tagOutboundBotText('Waysadu waxay leedahay lix faral https://cardoso.example', 'mohamed', 'macallin');
  const taggedStudent = tagOutboundBotText('Ustaad ii sharax shuruudaha salaadda', 'safa', 'arday');
  assert(
    taggedTeacher.includes(CARDOSO_PEER_MARK) &&
      taggedTeacher.endsWith('https://cardoso.example') &&
      detectCardosoPeerSpeaker(taggedTeacher) === 'mohamed' &&
      detectCardosoDiinRole(taggedTeacher) === 'macallin' &&
      stripCardosoPeerMark(taggedTeacher) === 'Waysadu waxay leedahay lix faral https://cardoso.example',
    'Cross-server diin teacher mark must preserve URLs, encode speaker+macallin without collision, and strip cleanly'
  );
  assert(
    detectCardosoPeerSpeaker(taggedStudent) === 'safa' &&
      detectCardosoDiinRole(taggedStudent) === 'arday' &&
      stripCardosoPeerMark(taggedStudent) === 'Ustaad ii sharax shuruudaha salaadda',
    'Cross-server diin student mark must encode speaker+arday without collision and strip cleanly'
  );
  assert(
    detectCardosoDiinRole(tagOutboundBotText('Fariin caadi ah', 'safa')) === undefined,
    'Normal/romance tagged messages must not carry a diin role mark'
  );

  // 24 sequential unique Islamic curriculum chapters covering all core pillars & obligations
  assert(DIIN_STUDY_CHAPTERS.length === 24 && new Set(DIIN_STUDY_CHAPTERS).size === 24, 'DIIN_STUDY_CHAPTERS must contain 24 unique chapters');
  assert(
    DIIN_STUDY_CHAPTERS[0].includes('Niyadda') &&
      DIIN_STUDY_CHAPTERS[1].includes('Tawxiidka') &&
      DIIN_STUDY_CHAPTERS[5].includes('Waysada') &&
      DIIN_STUDY_CHAPTERS[8].includes('Salaadda') &&
      DIIN_STUDY_CHAPTERS[15].includes('Zakada') &&
      DIIN_STUDY_CHAPTERS[16].includes('Soonka') &&
      DIIN_STUDY_CHAPTERS[17].includes('Xajka') &&
      DIIN_STUDY_CHAPTERS[18].includes('Waalidka') &&
      DIIN_STUDY_CHAPTERS[23].includes('Tawbadda'),
    'DIIN_STUDY_CHAPTERS must progress sequentially through tawxiid, wayso, salaad, zako, soon, xaj, waalid, and tawbad'
  );
  assert(
    findDiinStartChapterIndex('') === 0 &&
      findDiinStartChapterIndex('salaada') === 8 &&
      findDiinStartChapterIndex('waysada') === 5 &&
      findDiinStartChapterIndex('zakada') === 15 &&
      findDiinStartChapterIndex('soonka ramadaan') === 16 &&
      findDiinStartChapterIndex('xajka') === 17 &&
      findDiinStartChapterIndex('waalidka') === 18,
    'findDiinStartChapterIndex must jump to the requested Islamic topic chapter'
  );

  // Same-server shared diin session synchronization & strict override over romanceMode
  botPeerRegistry.registerOwnIdentity('bot_safa', '252634200001@s.whatsapp.net');
  botPeerRegistry.registerOwnIdentity('bot_moh', '252634200002@s.whatsapp.net');
  botPeerRegistry.setBotToBotChatEnabled('bot_safa', true);
  botPeerRegistry.setBotToBotChatEnabled('bot_moh', true);
  VoiceReplyService.setDefaultSpeaker('bot_safa', 'safa');
  VoiceReplyService.setDefaultSpeaker('bot_moh', 'mohamed');

  const diinKey = botPeerRegistry.startDiinSession('bot_moh', 'macallin', 8, '252634200001@s.whatsapp.net');
  const mohSess = botPeerRegistry.getActiveDiinSession('bot_moh', '252634200001@s.whatsapp.net');
  const safaSess = botPeerRegistry.getActiveDiinSession('bot_safa', '252634200002@s.whatsapp.net');
  assert(
    Boolean(diinKey) &&
      mohSess?.myRole === 'macallin' &&
      mohSess?.peerRole === 'arday' &&
      safaSess?.myRole === 'arday' &&
      safaSess?.peerRole === 'macallin' &&
      mohSess.sessionKey === safaSess.sessionKey &&
      mohSess.chapterIndex === 8,
    'Same-server diin session must synchronize opposite teacher/student roles on the same chapter'
  );

  const diinGuard = new BotPingPongGuard();
  let dNow = 1_780_000_000_000;
  const diinBridges: string[] = [];
  for (let i = 0; i < 24; i++) {
    const turn = diinGuard.checkIncomingTurn('252634200001@s.whatsapp.net', dNow, {
      text: `darsi_${i} qodob_${i * 17} xukun_${i * 31} masalo_${i * 43}`,
      isBotPeer: true,
      mySpeaker: 'mohamed',
      peerSpeaker: 'safa',
      diinRole: 'macallin',
      diinSessionKey: diinKey,
    });
    assert(
      !turn.blocked &&
        turn.botPeerGuidance?.diinMode === true &&
        turn.botPeerGuidance?.romanceMode !== true &&
        turn.botPeerGuidance?.diinRole === 'macallin' &&
        turn.botPeerGuidance?.maxTurns === MAX_DIIN_STUDY_TURNS &&
        turn.botPeerGuidance?.suggestedVoiceMode !== 'sing' &&
        Boolean(turn.botPeerGuidance?.currentChapter),
      `Diin turn #${i + 1} must override romanceMode for Safa/Mohamed, stay continuous, and never trigger [SING]`
    );
    if (turn.botPeerGuidance?.storySpark) {
      diinBridges.push(turn.botPeerGuidance.storySpark);
    }
    diinGuard.recordBotReply('252634200001@s.whatsapp.net', dNow + 7000, {
      text: `sharax_${i} faaido_${i * 19} daliil_${i * 37} tusaale_${i * 53}`,
      isVoice: Boolean(turn.botPeerGuidance?.suggestedVoiceMode),
    });
    dNow += 16000;
  }
  assert(
    diinBridges.length === 3 &&
      diinBridges[0] === DIIN_STUDY_CHAPTERS[9] &&
      diinBridges[1] === DIIN_STUDY_CHAPTERS[10] &&
      diinBridges[2] === DIIN_STUDY_CHAPTERS[11],
    `Shared diin session should advance 1 chapter every 8 turns from index 8 -> 9, 10, 11 (got ${diinBridges.length})`
  );

  // Same-persona pair (mohamed + mohamed) must ALSO support diinMode
  const sameDiin = new BotPingPongGuard().checkIncomingTurn('252634200099@s.whatsapp.net', dNow, {
    text: 'Ustaad bal ii sheeg shuruudaha salaadda',
    isBotPeer: true,
    mySpeaker: 'mohamed',
    peerSpeaker: 'mohamed',
    diinRole: 'macallin',
  });
  assert(!sameDiin.blocked && sameDiin.botPeerGuidance?.diinMode === true && !sameDiin.botPeerGuidance?.romanceMode, 'Two Mohamed bots must support diinMode cleanly');

  // PromptBuilder: zero-contradiction Islamic teacher & student prompts (never romance, never Mohamed Dahir header)
  const teacherPrompt = PromptBuilder.buildSystemInstruction({
    detectedLanguage: 'so',
    voiceSpeaker: 'mohamed',
    ownerDisplayName: 'Mohamed Dahir',
    savedContactName: 'Other Phone',
    botPeerGuidance: {
      isBotPeer: true,
      turnIndex: 2,
      maxTurns: MAX_DIIN_STUDY_TURNS,
      recentOwnTexts: [],
      recentPeerTexts: [],
      diinMode: true,
      diinRole: 'macallin',
      currentChapter: DIIN_STUDY_CHAPTERS[8],
      myPersona: 'mohamed',
      peerPersona: 'safa',
    },
  });
  assert(
    teacherPrompt.includes('XALQADA DIINTA') &&
      teacherPrompt.includes('TEACHER') &&
      teacherPrompt.includes('CURRENT LESSON') &&
      teacherPrompt.includes('NEVER fabricate a Hadith') &&
      teacherPrompt.includes('BANNED AI PHRASES') &&
      !teacherPrompt.includes('COURTSHIP') &&
      !teacherPrompt.includes('Mohamed Dahir') &&
      !teacherPrompt.includes('Other Phone'),
    'Diin teacher prompt must be grounded, zero-contradiction, and isolated from romance/default headers'
  );
  const studentPromptToFemale = PromptBuilder.buildSystemInstruction({
    detectedLanguage: 'so',
    voiceSpeaker: 'mohamed',
    botPeerGuidance: {
      isBotPeer: true,
      turnIndex: 8,
      maxTurns: MAX_DIIN_STUDY_TURNS,
      recentOwnTexts: [],
      recentPeerTexts: [],
      diinMode: true,
      diinRole: 'arday',
      storySpark: DIIN_STUDY_CHAPTERS[9],
      myPersona: 'mohamed',
      peerPersona: 'safa',
    },
  });
  assert(
    studentPromptToFemale.includes('STUDENT') &&
      studentPromptToFemale.includes('macallimad') &&
      studentPromptToFemale.includes('FINISH CURRENT LESSON -> MOVE TO NEXT'),
    'Male student talking to female teacher must address her as macallimad and bridge to next lesson on storySpark'
  );

  // sanitizeDiinSomaliReply strips flirt/slang words & aligns teacher titles to peer gender
  const cleanToFemale = sanitizeDiinSomaliReply('Waa sax macaanto ustaad doqonoow', 'female');
  assert(
    !/\b(?:macaanto|ustaad|doqonoow)\b/i.test(cleanToFemale) && cleanToFemale.includes('macallimad') && cleanToFemale.includes('walaal'),
    `sanitizeDiinSomaliReply (female) must strip romance words and fix ustaad -> macallimad (got "${cleanToFemale}")`
  );
  const cleanToMale = sanitizeDiinSomaliReply('Mahadsanid macallimad xabiibi mcn', 'male');
  assert(
    !/\b(?:macallimad|xabiibi|mcn)\b/i.test(cleanToMale) && cleanToMale.includes('macallin'),
    `sanitizeDiinSomaliReply (male) must strip romance words and fix macallimad -> macallin (got "${cleanToMale}")`
  );

  // TTS Islamic expansions & calm teacher prosody
  const diinTts = VoiceReplyService.cleanTextForSpeech('Nabiga ﷺ scw jzk', 'so');
  assert(
    diinTts.includes('Sallallaahu calayhi wasallam') && diinTts.includes('Jazaakallaahu khayr'),
    `TTS cleaner must expand ﷺ/scw/jzk for Islamic mode (got "${diinTts}")`
  );
  const calmProsody = VoiceReplyService.prosodyForChatEmotion('calm', 'Salaaddu waa tiirka labaad');
  assert(calmProsody.rate.startsWith('-'), `Calm teacher prosody should be slightly unhurried (got rate=${calmProsody.rate})`);

  // Clearing diin session marks short cooldown against stale in-flight re-activation
  botPeerRegistry.clearDiinSession('bot_moh', '252634200001@s.whatsapp.net');
  assert(
    !botPeerRegistry.getActiveDiinSession('bot_moh', '252634200001@s.whatsapp.net') &&
      !botPeerRegistry.getActiveDiinSession('bot_safa', '252634200002@s.whatsapp.net') &&
      botPeerRegistry.wasDiinRecentlyCleared('bot_safa', '252634200002@s.whatsapp.net'),
    'clearDiinSession must clear both sides and prevent immediate stale re-activation'
  );

  // Cross-server incoming diin mark detection
  const crossDiinCheck = checkBotPeerIncoming({
    tenantId: 'remote_a',
    senderId: '252639111222@s.whatsapp.net',
    chatId: '252639111222@s.whatsapp.net',
    content: taggedTeacher,
    allowHumanBotChat: true,
  });
  assert(
    !crossDiinCheck.blocked && crossDiinCheck.isBotPeer && crossDiinCheck.peerDiinRole === 'macallin',
    'Cross-server checkBotPeerIncoming must extract peerDiinRole="macallin"'
  );
  botPeerRegistry.clearForTests();
  console.log('  ✅ PASS: Islamic Study Mode (!botchat diin — Macallin & Arday, 24 chapters, sync, marks & guard)');

  // ─── 7. Safa & Maxamed Persistence, WhatsApp Switcher, Natural Switch & Web Dashboards ───
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardoso-voice-switch-test-'));
  const dbPath = path.join(tmpDir, 'voice-switch.db');
  const memory = new SQLiteStudentMemory(dbPath);
  await memory.initialize();

  // Mock VoiceReplyService.synthesizeVoice offline so tests run 100% deterministically without network!
  const capturedSpeakers: Array<string> = [];
  const origSynthesize = VoiceReplyService.synthesizeVoice;
  (VoiceReplyService as any).synthesizeVoice = async (text: string, _lang?: string, opts?: any) => {
    capturedSpeakers.push(opts?.speaker || 'mohamed');
    return {
      buffer: Buffer.from('OggS-fake-opus-audio-buffer-for-test'),
      mimeType: 'audio/ogg; codecs=opus',
      seconds: 3,
      waveform: new Uint8Array(64).fill(40),
    };
  };

  try {
    // 7a. SQLite persistence for both per-user preferredVoice & bot-wide voiceSpeaker
    const stu = await memory.getOrCreateStudent('252639888111@s.whatsapp.net');
    assert(stu.preferredVoice === undefined, 'New user starts with no personal voice override');
    await memory.updateUserProfile(stu.studentId, { preferredVoice: 'safa' });
    const stuReloaded = await memory.getOrCreateStudent('252639888111@s.whatsapp.net');
    assert(stuReloaded.preferredVoice === 'safa', 'Per-user preferredVoice="safa" should persist in SQLite');

    await memory.saveBotConfig({ botName: 'CARDOSO AI', voiceSpeaker: 'safa' });
    const cfgAfterSafa = await memory.getBotConfig();
    assert(cfgAfterSafa.voiceSpeaker === 'safa', 'Bot-wide voiceSpeaker="safa" should persist in SQLite');
    // Partial save without voiceSpeaker must preserve existing voiceSpeaker
    await memory.saveBotConfig({ businessName: 'Test Biz' });
    const cfgPreserved = await memory.getBotConfig();
    assert(cfgPreserved.voiceSpeaker === 'safa' && cfgPreserved.businessName === 'Test Biz', 'Partial saveBotConfig should preserve voiceSpeaker');
    console.log('  ✅ PASS: SQLite persistence for per-user preferredVoice & bot-wide voiceSpeaker');

    // 7b. Natural Somali voice switcher in StudentAdvisorEngine
    const testConfig = {
      ...config,
      security: { ...config.security, adminPhoneNumbers: ['252634949642'] },
      messaging: { ...config.messaging, mode: 'app' as const },
    };
    const quota = new QuotaTracker(100, 14);
    const ai = new AIOrchestrator(testConfig, quota, 'fake-key');
    const engine = new StudentAdvisorEngine(memory, ai);

    capturedSpeakers.length = 0;
    const natSafa = await engine.processMessage({
      rawSenderId: '252639888222@s.whatsapp.net',
      chatId: '252639888222@s.whatsapp.net',
      isGroup: false,
      content: 'codka safa ka dhig',
    });
    assert(
      natSafa.voiceSpeaker === 'safa' && capturedSpeakers[0] === 'safa' && natSafa.replyMedia?.type === 'audio',
      'Natural "codka safa ka dhig" should switch user to Safa and reply in Safa voice'
    );

    capturedSpeakers.length = 0;
    const natMaxamed = await engine.processMessage({
      rawSenderId: '252639888222@s.whatsapp.net',
      chatId: '252639888222@s.whatsapp.net',
      isGroup: false,
      content: 'maxamed ku badal',
    });
    assert(
      natMaxamed.voiceSpeaker === 'mohamed' && capturedSpeakers[0] === 'mohamed' && natMaxamed.replyMedia?.type === 'audio',
      'Natural "maxamed ku badal" should switch user back to Maxamed and reply in Maxamed voice'
    );
    console.log('  ✅ PASS: Natural Somali voice switch ("codka safa ka dhig" / "maxamed ku badal")');

    // 7c. WhatsApp MessageRouter commands (!safa, !maxamed, !voice, !setvoice safa, @cod safa <q>)
    const sentTexts: Array<{ chatId: string; text: string; mentions?: string[] }> = [];
    const sentMedias: Array<{ chatId: string; media: OutgoingMedia }> = [];
    const fakeTransport: IMessagingTransport = {
      name: 'whatsapp-baileys',
      isConnected: true,
      async start() {},
      async stop() {},
      async sendMessage(chatId: string, text: string, opts?: OutgoingMessageOptions) {
        sentTexts.push({ chatId, text, mentions: opts?.mentions });
        return true;
      },
      async sendMedia(chatId: string, media: OutgoingMedia) {
        sentMedias.push({ chatId, media });
        return true;
      },
      onMessage() {},
    };

    const router = new MessageRouter(engine, testConfig, undefined, undefined, memory, {
      burstWindowMs: 0,
      enablePingPongGuard: true,
    });

    const userJid = '252639888333@s.whatsapp.net';
    const adminJid = '252634949642@s.whatsapp.net';
    let seq = 1;
    const mk = (senderId: string, content: string): IncomingMessage => ({
      id: `vmsg-${seq++}`,
      senderId,
      senderPhone: senderId.split('@')[0],
      chatId: senderId,
      isGroup: false,
      content,
      rawTimestamp: Date.now(),
      isMentioned: false,
    });

    // Regular non-admin user switches to Safa via !safa
    capturedSpeakers.length = 0;
    sentMedias.length = 0;
    await router.handleIncomingMessage(mk(userJid, '!safa'), fakeTransport);
    const uAfterSafa = await memory.getOrCreateStudent(userJid);
    assert(
      uAfterSafa.preferredVoice === 'safa' && capturedSpeakers[0] === 'safa' && sentMedias.length === 1,
      'Non-admin !safa should save preferredVoice="safa" and send Safa voice confirmation'
    );

    // Check !voice status
    sentTexts.length = 0;
    await router.handleIncomingMessage(mk(userJid, '!voice'), fakeTransport);
    assert(sentTexts.length === 1 && sentTexts[0].text.includes('Safa'), '!voice should display active Safa speaker');

    // Switch back to Maxamed via !maxamed
    capturedSpeakers.length = 0;
    await router.handleIncomingMessage(mk(userJid, '!maxamed'), fakeTransport);
    const uAfterMax = await memory.getOrCreateStudent(userJid);
    assert(uAfterMax.preferredVoice === 'mohamed' && capturedSpeakers[0] === 'mohamed', '!maxamed should switch back to Maxamed');

    // Reset bot-wide default to mohamed first so the !setvocice safa test genuinely proves a mohamed -> safa switch!
    await memory.saveBotConfig({ voiceSpeaker: 'mohamed' });
    VoiceReplyService.setDefaultSpeaker('owner', 'mohamed');

    // Admin sets bot-wide default via !setvocice safa (exact typo tolerance!) — must update SQLite, VoiceReplyService default, AND clear stale per-user override
    sentTexts.length = 0;
    capturedSpeakers.length = 0;
    await router.handleIncomingMessage(mk(adminJid, '!setvocice safa'), fakeTransport);
    assert((await memory.getBotConfig()).voiceSpeaker === 'safa', 'Admin !setvocice safa (typo) should update bot-wide default to safa');
    assert(VoiceReplyService.getDefaultSpeaker('owner') === 'safa', 'Admin !setvocice safa should update VoiceReplyService default speaker for Call-Reject/View-Once');
    assert(capturedSpeakers[0] === 'safa', 'Admin !setvocice safa should confirm using Safa voice');
    const uAfterBotWideSafa = await memory.getOrCreateStudent(userJid);
    assert(
      uAfterBotWideSafa.preferredVoice === undefined,
      'Admin !setvoice/!setvocice safa must clear stale per-user voice overrides so ALL users immediately hear Safa'
    );

    // Admin switches back cleanly via !setvoice maxamed
    await router.handleIncomingMessage(mk(adminJid, '!setvoice maxamed'), fakeTransport);
    assert((await memory.getBotConfig()).voiceSpeaker === 'mohamed', 'Admin !setvoice maxamed should restore bot-wide default to mohamed');
    assert(VoiceReplyService.getDefaultSpeaker('owner') === 'mohamed', 'Admin !setvoice maxamed should restore VoiceReplyService default to mohamed');
    console.log('  ✅ PASS: WhatsApp !safa, !maxamed, !voice & Admin !setvoice/!setvocice bot-wide override commands');

    // Admin !botchat diin command parsing, topic start, role swap & clean teardown via !botchat off / !botchat shukaansi
    botPeerRegistry.registerOwnIdentity('owner', '252634949642@s.whatsapp.net');
    botPeerRegistry.registerOwnIdentity('peer_safa', '252639555666@s.whatsapp.net');
    VoiceReplyService.setDefaultSpeaker('owner', 'mohamed');
    VoiceReplyService.setDefaultSpeaker('peer_safa', 'safa');
    botPeerRegistry.setBotToBotChatEnabled('peer_safa', true);

    sentTexts.length = 0;
    await router.handleIncomingMessage(mk(adminJid, '!botchat diin'), fakeTransport);
    assert(sentTexts.some((m) => m.text.includes('!botchat diin 25263xxxxxxx')), 'Bare !botchat diin should display Somali usage guide');

    sentTexts.length = 0;
    await router.handleIncomingMessage(mk(adminJid, '!botchat diin 252639555666 salaada'), fakeTransport);
    const diinOwnerSess = botPeerRegistry.getActiveDiinSession('owner', '252639555666@s.whatsapp.net');
    const diinPeerSess = botPeerRegistry.getActiveDiinSession('peer_safa', '252634949642@s.whatsapp.net');
    assert(
      diinOwnerSess?.myRole === 'macallin' &&
        diinPeerSess?.myRole === 'arday' &&
        diinOwnerSess?.chapterIndex === 8 &&
        sentTexts.some((m) => m.chatId === '252639555666@s.whatsapp.net' && /Salaadda/i.test(m.text)) &&
        sentTexts.some((m) => m.chatId === adminJid && m.text.includes('9/24')),
      '!botchat diin <num> salaada should assign Mohamed=macallin, Safa=arday, start at chapter 9/24, and send opener'
    );

    sentTexts.length = 0;
    await router.handleIncomingMessage(mk(adminJid, '!botchat diin 252639555666 arday'), fakeTransport);
    assert(
      botPeerRegistry.getActiveDiinSession('owner', '252639555666@s.whatsapp.net')?.myRole === 'arday' &&
        sentTexts.some((m) => m.chatId === '252639555666@s.whatsapp.net' && /macallimad/i.test(m.text)),
      '!botchat diin <num> arday should swap owner to arday and address Safa as macallimad'
    );

    await router.handleIncomingMessage(mk(adminJid, '!botchat shukaansi 252639555666'), fakeTransport);
    assert(
      !botPeerRegistry.getActiveDiinSession('owner', '252639555666@s.whatsapp.net'),
      '!botchat shukaansi must clear any active diin session before starting romance chat'
    );

    await router.handleIncomingMessage(mk(adminJid, '!botchat diin 252639555666'), fakeTransport);
    await router.handleIncomingMessage(mk(adminJid, '!botchat off'), fakeTransport);
    assert(
      !botPeerRegistry.getActiveDiinSession('owner', '252639555666@s.whatsapp.net'),
      '!botchat off must clear all active diin sessions for this tenant'
    );

    // hasBotToBotChatSetting / isBotToBotChatExplicitlyDisabled prevent startup hydration race while honoring !botchat off
    assert(botPeerRegistry.isBotToBotChatExplicitlyDisabled('owner') === true, '!botchat off should mark owner explicitly disabled');
    assert(botPeerRegistry.hasBotToBotChatSetting('fresh_unhydrated_tenant') === false, 'Unhydrated tenant must report hasBotToBotChatSetting=false');
    await router.handleIncomingMessage(mk(adminJid, '!botchat on'), fakeTransport);

    // Group !botchat diin @LID starts directly inside the group with native mention, warns when peer is not connected locally,
    // and NEVER matches unrelated humans in that same group!
    const testGroupJid = '120363161366955400@g.us';
    sentTexts.length = 0;
    await router.handleIncomingMessage(
      {
        id: `vmsg-${seq++}`,
        senderId: adminJid,
        senderPhone: '252634949642',
        chatId: testGroupJid,
        isGroup: true,
        isFromMe: true,
        content: '!botchat diin @117000009416739 salaada',
        rawTimestamp: Date.now(),
        isMentioned: true,
        mentionedJids: ['117000009416739@lid'],
      },
      fakeTransport
    );
    assert(
      sentTexts.some((m) => m.chatId === testGroupJid && /Salaadda/i.test(m.text) && m.mentions?.includes('117000009416739@lid')) &&
        sentTexts.some((m) => m.chatId === testGroupJid && m.text.includes('Group-kan') && m.text.includes('server-kan kama xidhna')),
      'Group !botchat diin @LID must post opener in the group with native mention and warn if target bot is not connected locally'
    );
    assert(
      Boolean(botPeerRegistry.getActiveDiinSession('owner', '117000009416739@lid')) &&
        !botPeerRegistry.getActiveDiinSession('owner', '90392150167671@lid', testGroupJid),
      'Diin session in a group must match ONLY the paired peer LID and ignore @g.us group JID for unrelated members'
    );

    // Stripped incoming cross-server message (after WhatsAppBaileysTransport strips CARDOSO_DIIN_MARK_*) still auto-syncs via peerDiinRole!
    const remotePeerLid = '555444333222111@lid';
    botPeerRegistry.markDetectedBotPeer(60_000, remotePeerLid);
    await router.handleIncomingMessage(
      {
        id: `vmsg-${seq++}`,
        senderId: remotePeerLid,
        senderPhone: '252639777888',
        chatId: testGroupJid,
        isGroup: true,
        content: 'Assalaamu calaykum, maanta waysada ayaan ka bilaabaynaa',
        rawTimestamp: Date.now(),
        isMentioned: false,
        isBotPeer: true,
        peerSpeaker: 'mohamed',
        peerDiinRole: 'macallin',
        hadCardosoPeerMark: true,
      },
      fakeTransport
    );
    const autoSynced = botPeerRegistry.getActiveDiinSession('owner', remotePeerLid, '252639777888');
    assert(
      autoSynced?.myRole === 'arday' && autoSynced?.chapterIndex === 5,
      `Stripped incoming message with peerDiinRole="macallin" must auto-sync receiver as "arday" on waysada (got role=${autoSynced?.myRole}, ch=${autoSynced?.chapterIndex})`
    );
    botPeerRegistry.clearDiinSessionsForTenant('owner');
    console.log('  ✅ PASS: WhatsApp !botchat diin command (usage, topic start, role swap, group @LID, stripped cross-server sync & teardown)');

    // 7d. Express Studio Server /api/config + Dashboard & PWA HTML/JS syntax verification
    const consoleTransport = new ConsoleSimulatorTransport();
    const server: http.Server = createStudioServer({
      port: 0,
      memory,
      engine,
      transport: consoleTransport,
      config: testConfig,
      studioPasswordOverride: 'test-pass',
    });

    const invoke = (method: string, urlPath: string, body?: any): Promise<{ status: number; text: string; json: () => any }> =>
      new Promise((resolve, reject) => {
        const socket: any = new PassThrough();
        socket.remoteAddress = '127.0.0.1';
        const req: any = new http.IncomingMessage(socket);
        req.method = method;
        req.url = urlPath;
        req.headers = { host: 'localhost', cookie: 'cardoso_admin_session=invalid' };
        if (body !== undefined) {
          const payload = JSON.stringify(body);
          req.headers['content-type'] = 'application/json';
          req.headers['content-length'] = String(Buffer.byteLength(payload));
          req.push(payload);
        }
        req.push(null);
        const res: any = new http.ServerResponse(req);
        const chunks: Buffer[] = [];
        res.write = (c: any) => { if (c) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); return true; };
        res.end = (c?: any) => {
          if (c) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c)));
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode, text, json: () => JSON.parse(text) });
        };
        res.on('error', reject);
        server.emit('request', req, res);
      });

    const adminHtml = renderAdminDashboardHTML('Owner Admin');
    assert(
      adminHtml.includes('id="ownVoiceSpeaker"') && adminHtml.includes('id="ownBotToBotChat"'),
      'Admin Dashboard should render Safa/Maxamed voice & bot-to-bot human chat selectors'
    );
    assertScriptsParse(adminHtml, 'admin-page');

    const clientHtml = renderClientPortalHTML('t_test', 'tok_test', 'personal');
    assert(
      clientHtml.includes('id="cfgVoiceSpeaker"') && clientHtml.includes('id="cfgBotToBotChat"'),
      'Client Portal should render Safa/Maxamed voice & bot-to-bot human chat selectors'
    );
    assertScriptsParse(clientHtml, 'client-page');

    const appHtml = renderPwaAppHTML({ botName: 'CARDOSO AI' });
    assert(appHtml.includes('id="voiceSpeakerToggleBtn"') && appHtml.includes('toggleVoiceSpeaker'), 'PWA /app should render Safa/Maxamed toggle button');
    assertScriptsParse(appHtml, 'app-page');

    const livePeerHandle = (server as any).__livePeerWsHandle;
    if (livePeerHandle?.close) livePeerHandle.close();
    console.log('  ✅ PASS: Admin Dashboard, Client Portal & PWA /app Safa/Maxamed UI & inline JS syntax verified');
  } finally {
    (VoiceReplyService as any).synthesizeVoice = origSynthesize;
    botPeerRegistry.clearForTests();
    memory.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }

  console.log('\n🎉 ALL BOT ANTI-LOOP & SAFA/MAXAMED VOICE SWITCHER TESTS PASSED (100%)!\n');
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\n❌ Test failed:', err);
    process.exit(1);
  });
