import fs from 'fs';
import os from 'os';
import path from 'path';
import { UserProfiler } from '../src/services/user-profiler.service.js';
import { sanitizeGenderedSomaliReply } from '../src/advisor/somali-dictionary.js';
import { PromptBuilder } from '../src/advisor/prompt-builder.js';
import { detectMoneyRequestReply } from '../src/advisor/conversation-filter.js';
import { StudentAdvisorEngine } from '../src/advisor/advisor-engine.js';
import { SQLiteStudentMemory } from '../src/memory/sqlite-memory.js';
import { MessageRouter } from '../src/pipeline/message-router.js';
import { WhatsAppManagerService } from '../src/services/whatsapp-manager.service.js';
import { StatusReactorService } from '../src/services/status-reactor.service.js';
import { config } from '../src/config/env.js';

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

async function runTests(): Promise<void> {
  console.log('\n========================================');
  console.log('RUNNING TEST SUITE: Somali Gender Safety, Human Multi-Message Bursts & Live WhatsApp Group Context');
  console.log('========================================');

  // ─── 1. Somali Patronymic Gender Detection (Women with Father's Male Surname) ───
  assert(UserProfiler.detectGender('Safa Mohamed') === 'female', 'Safa Mohamed detected as female (not father Mohamed)');
  assert(UserProfiler.detectGender('Umalkhayr Ahmed Ali') === 'female', 'Umalkhayr Ahmed Ali detected as female');
  assert(UserProfiler.detectGender('Dr. Filsan Abdi') === 'female', 'Dr. Filsan Abdi detected as female (Dr is unisex)');
  assert(UserProfiler.detectGender('Eng. Qamar Hassan') === 'female', 'Eng. Qamar Hassan detected as female (Eng is unisex)');
  assert(UserProfiler.detectGender('Ummu Mohamed') === 'female', 'Ummu Mohamed detected as female');
  assert(UserProfiler.detectGender('Bintu Ali') === 'female', 'Bintu Ali detected as female');
  assert(UserProfiler.detectGender('فاطمة محمد') === 'female', 'Arabic script فاطمة محمد detected as female');
  assert(
    UserProfiler.detectGender('Starlight Mohamed') === 'unknown',
    'Unlisted first name + male patronymic surname ("Starlight Mohamed") stays unknown instead of false-male'
  );
  assert(
    UserProfiler.detectGender('Dr. UnknownName') === 'unknown',
    'Dr. + unknown name stays unknown instead of assuming male'
  );
  assert(
    UserProfiler.detectGender(undefined, 'Nin ma ihi walaal, gabadh baan ahay') === 'female',
    'Explicit Somali female self-identification detected cleanly'
  );
  assert(UserProfiler.detectGender('Maxamed Daahir') === 'male', 'Confirmed Somali male first name detected as male');

  // ─── 2. Universal Ban on "ninyahow" / "niyow" & Gender-Safe Sanitizer ───
  const fClean = sanitizeGenderedSomaliReply('War ninyahow maxaa jira sxb?', 'female');
  assert(
    !/niyow|ninyahow|ninyow|\bsxb\b|\bbro\b/i.test(fClean),
    `Female reply sanitizer strips ninyahow/niyow/sxb cleanly (got "${fClean}")`
  );
  const uClean = sanitizeGenderedSomaliReply('Haye niyow waa sidee bro?', 'unknown');
  assert(
    !/niyow|ninyahow|ninyow|\bsxb\b|\bbro\b/i.test(uClean) && uClean.toLowerCase().includes('walaal'),
    `Unknown-gender reply sanitizer neutralizes niyow/bro to walaal (got "${uClean}")`
  );
  const mClean = sanitizeGenderedSomaliReply('Haye ninyahow sxb, waa caadi!', 'male');
  assert(
    !/niyow|ninyahow|ninyow/i.test(mClean) && mClean.includes('sxb'),
    `Male reply sanitizer strips ninyahow while keeping natural sxb (got "${mClean}")`
  );

  // Unknown-gender money refusal must use neutral "wll", NEVER "sxb"
  assert(
    detectMoneyRequestReply({ text: 'wll 5 dollar ii soo tuur', userGender: 'unknown', roleCategory: 'personal' }) ===
      'Ma hayo wll, hadda ma heli karo',
    'Unknown-gender money refusal uses neutral "wll" instead of male "sxb"'
  );

  // PromptBuilder always includes Gender Respect even with no name/unknown gender and never encourages ninyahow
  const unknownPrompt = PromptBuilder.buildSystemInstruction({
    detectedLanguage: 'so',
    roleCategory: 'personal',
    userGender: 'unknown',
  });
  assert(
    unknownPrompt.includes('PEOPLE CONTEXT & GENDER RESPECT') &&
      unknownPrompt.includes('Gender is UNKNOWN'.replace('Gender', "User's gender")) &&
      !unknownPrompt.includes("use natural male address ('sxb', 'wll', 'bro', 'ninyahow')"),
    'PromptBuilder always emits strict Gender Respect rules for unknown gender and never encourages ninyahow'
  );

  // StatusReactor templates must NEVER contain "ninyahow"
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cardoso-gender-burst-'));
  try {
    const statusReactor = new StatusReactorService({
      storagePath: path.join(tmpRoot, 'status-reactor.json'),
    });
    for (const sampleText of [
      'Alxamdulilah waan qalinjabiyay maanta graduation!',
      'Hambalyo meherka iyo arooska!',
      'Jimco barakaysan dhammaan!',
      'Hahaha qosol badanaa kkkk 😂',
      'Safar nabad qab leh Dubai airport!',
      'Style shidan selfie maanta!',
    ]) {
      for (const g of ['male', 'female', 'unknown'] as const) {
        const analysis = statusReactor.analyzeStatus(sampleText, false, null, g);
        assert(
          !analysis.suggestedComments.some((c) => /niyow|ninyahow|ninyow/i.test(c)),
          `StatusReactor (${analysis.category}, ${g}) has ZERO ninyahow/niyow`
        );
      }
    }

    // ─── 3. AdvisorEngine end-to-end: blocks LLM "ninyahow" slip on a Somali woman + remembers history gender ───
    const mem = new SQLiteStudentMemory(path.join(tmpRoot, 'advisor.db'));
    await mem.initialize();
    let capturedSystemPrompt = '';
    const mockAI: any = {
      generateResponse: async (_prompt: string, _history: any[], opts: any) => {
        capturedSystemPrompt = opts?.systemInstruction || '';
        // Deliberately simulate an LLM slipping and outputting "ninyahow" & "sxb"!
        return { text: 'Haye ninyahow sxb, group-kan waxaa hadda ku jira 142 qof.', provider: 'mock' };
      },
      getQuotaStatus: () => ({ dailyUsed: 0, dailyLimit: 1000 }),
    };

    const advisor = new StudentAdvisorEngine(mem, mockAI, {
      tenantCategory: 'personal',
      ownerDisplayName: 'Maxamed Daahir',
    });

    const femaleOut = await advisor.processMessage({
      rawSenderId: '252634770011@s.whatsapp.net',
      chatId: '252634770011@s.whatsapp.net',
      isGroup: false,
      content: 'Walaal Python sidee loo bartaa?',
      senderName: 'Safa Mohamed',
    });
    assert(
      !/niyow|ninyahow|ninyow|\bsxb\b/i.test(femaleOut.replyText),
      `AdvisorEngine strips LLM ninyahow/sxb slip for Safa Mohamed (got "${femaleOut.replyText}")`
    );
    assert(
      capturedSystemPrompt.includes('User is FEMALE'),
      'AdvisorEngine passes FEMALE gender directive to PromptBuilder for Safa Mohamed'
    );

    // ─── 4. Human Multi-Message Burst Combining (DM + Group Follow-up without re-tag + Typing Extension) ───
    const receivedEngineCalls: any[] = [];
    const burstCaptureEngine: any = {
      processMessage: async (input: any) => {
        receivedEngineCalls.push(input);
        return { replyText: 'Wcs walaal, group-kan waxaa ku jira 142 qof.', studentId: 's1', intent: 'general', language: 'so', latencyMs: 5 };
      },
    };
    const waManager = new WhatsAppManagerService({
      authDir: path.join(tmpRoot, 'auth_router'),
      statusStoragePath: path.join(tmpRoot, 'statuses.json'),
    });
    waManager.setBotJid('252634000001@s.whatsapp.net');

    const sentReplies: Array<{ chatId: string; text: string }> = [];
    const mockParticipants = Array.from({ length: 142 }, (_, idx) => ({
      id: `25263410${String(idx).padStart(4, '0')}@s.whatsapp.net`,
      notify: idx === 0 ? 'Maxamed Daahir' : idx === 1 ? 'Safa Mohamed' : `Member ${idx}`,
      admin: idx === 0 ? 'superadmin' : idx === 1 ? 'admin' : null,
    }));
    mockParticipants[0].id = '252634000001@s.whatsapp.net';

    const mockTransport: any = {
      name: 'whatsapp_baileys',
      isConnected: true,
      getBotNumber: () => '252634000001',
      getBotLid: () => null,
      getSocket: () => ({
        user: { id: '252634000001:1@s.whatsapp.net' },
        groupMetadata: async () => ({
          id: '120363000999888@g.us',
          subject: 'Ardayda Somaliland Tech',
          desc: 'Kooxda barashada barnaamijyada iyo AI.',
          creation: 1700000000,
          announce: false,
          participants: mockParticipants,
        }),
      }),
      getCachedGroupMetadata: async () => ({
        id: '120363000999888@g.us',
        subject: 'Ardayda Somaliland Tech',
        desc: 'Kooxda barashada barnaamijyada iyo AI.',
        creation: 1700000000,
        announce: false,
        participants: mockParticipants,
      }),
      sendMessage: async (chatId: string, text: string) => {
        sentReplies.push({ chatId, text });
        return true;
      },
      onMessage: () => {},
      getStatus: () => ({ name: 'whatsapp_baileys', connected: true, activeChats: 1, lastActivity: Date.now() }),
    };

    const router = new MessageRouter(burstCaptureEngine, config, undefined, undefined, undefined, {
      whatsappManager: waManager,
      burstWindowMs: 120,
      enablePingPongGuard: false,
    });

    // 4a. DM rapid 2 messages merged into 1 reply
    const dmP1 = router.handleIncomingMessage(
      {
        id: 'dm_b_1',
        senderId: '252634555000@s.whatsapp.net',
        chatId: '252634555000@s.whatsapp.net',
        isGroup: false,
        isMentioned: false,
        content: 'Asc',
        rawTimestamp: Date.now(),
        senderName: 'Safa Mohamed',
      },
      mockTransport
    );
    // Simulate user typing message #2 -> extends burst cleanly!
    setTimeout(() => {
      router.notifyUserTyping('252634555000@s.whatsapp.net', '252634555000@s.whatsapp.net');
    }, 50);
    await new Promise((r) => setTimeout(r, 90));
    const dmP2 = router.handleIncomingMessage(
      {
        id: 'dm_b_2',
        senderId: '252634555000@s.whatsapp.net',
        chatId: '252634555000@s.whatsapp.net',
        isGroup: false,
        isMentioned: false,
        content: 'Qiimaha koorsadu waa imisa?',
        rawTimestamp: Date.now(),
        senderName: 'Safa Mohamed',
      },
      mockTransport
    );
    await Promise.all([dmP1, dmP2]);

    assert(
      receivedEngineCalls.length === 1 &&
        receivedEngineCalls[0].content.includes('Asc') &&
        receivedEngineCalls[0].content.includes('Qiimaha koorsadu waa imisa?'),
      `DM rapid 2 messages + typing extension merged into 1 unified engine call (calls=${receivedEngineCalls.length}, content=${JSON.stringify(receivedEngineCalls[0]?.content)})`
    );

    // 4b. Group tag Msg #1 + immediate untagged follow-up Msg #2 + LIVE Group Member Count Context!
    receivedEngineCalls.length = 0;
    const grpP1 = router.handleIncomingMessage(
      {
        id: 'grp_b_1',
        senderId: '252634100001@s.whatsapp.net',
        senderPhone: '252634100001',
        chatId: '120363000999888@g.us',
        isGroup: true,
        isMentioned: true,
        isDirectPersonalTag: true,
        mentionedJids: ['252634000001@s.whatsapp.net'],
        content: '@252634000001 asc wll',
        rawTimestamp: Date.now(),
        senderName: 'Safa Mohamed',
      },
      mockTransport
    );
    await new Promise((r) => setTimeout(r, 40));
    const grpP2 = router.handleIncomingMessage(
      {
        id: 'grp_b_2',
        senderId: '252634100001@s.whatsapp.net',
        senderPhone: '252634100001',
        chatId: '120363000999888@g.us',
        isGroup: true,
        isMentioned: false, // Second message did NOT re-tag the bot!
        content: 'imisa qof baa group-kan ku jirta?',
        rawTimestamp: Date.now(),
        senderName: 'Safa Mohamed',
      },
      mockTransport
    );
    await Promise.all([grpP1, grpP2]);

    assert(
      receivedEngineCalls.length === 1 &&
        receivedEngineCalls[0].content.includes('imisa qof baa group-kan ku jirta?'),
      `Group tagged Msg #1 + untagged follow-up Msg #2 merged cleanly into 1 understanding (calls=${receivedEngineCalls.length}, content=${JSON.stringify(receivedEngineCalls[0]?.content)})`
    );

    const waCtx = receivedEngineCalls[0]?.whatsappContext;
    assert(
      waCtx?.chatType === 'group' &&
        waCtx?.groupInfo?.name === 'Ardayda Somaliland Tech' &&
        waCtx?.groupInfo?.memberCount === 142 &&
        waCtx?.groupInfo?.adminCount === 2 &&
        waCtx?.groupInfo?.botIsAdmin === true &&
        waCtx?.groupInfo?.senderIsAdmin === true,
      `Live WhatsApp Group Context injected accurately (members=${waCtx?.groupInfo?.memberCount}, admins=${waCtx?.groupInfo?.adminCount}, name=${waCtx?.groupInfo?.name})`
    );

    // Verify PromptBuilder renders the live group member count clearly into the AI system instruction
    const liveGroupSystemPrompt = PromptBuilder.buildSystemInstruction({
      detectedLanguage: 'so',
      roleCategory: 'personal',
      isGroupChat: true,
      userName: 'Safa Mohamed',
      userGender: 'female',
      whatsappContext: waCtx,
    });
    assert(
      liveGroupSystemPrompt.includes('LIVE WHATSAPP CONTEXT') &&
        liveGroupSystemPrompt.includes('Exact Group Members Count: 142 qof') &&
        liveGroupSystemPrompt.includes('Ardayda Somaliland Tech') &&
        liveGroupSystemPrompt.includes('Group Admins Count: 2 admin(s)'),
      'PromptBuilder injects exact live group member count, admins & name into LIVE WHATSAPP CONTEXT'
    );

    await mem.close?.();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('❌ Test Suite Failed:', err);
  process.exit(1);
});
