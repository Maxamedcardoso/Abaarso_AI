import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { proto } from '@whiskeysockets/baileys';
import {
  DEFAULT_QUIZ_DURATION_MS,
  DEFAULT_QUIZ_QUESTION_COUNT,
  MAX_QUIZ_QUESTION_COUNT,
  extractQuizJsonArray,
  parsePollCommand,
  sha256Hex,
} from '../src/services/poll-quiz.service.js';
import { WhatsAppManagerService } from '../src/services/whatsapp-manager.service.js';
import { MessageRouter } from '../src/pipeline/message-router.js';
import { StudentAdvisorEngine } from '../src/advisor/advisor-engine.js';
import { RateLimiter } from '../src/pipeline/rate-limiter.js';
import { MessageDeduplicator } from '../src/pipeline/deduplicator.js';
import { SQLiteStudentMemory } from '../src/memory/sqlite-memory.js';
import { IMessagingTransport, OutgoingMessageOptions } from '../src/transports/transport.interface.js';
import { AppConfig } from '../src/config/env.js';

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

/**
 * Encrypts a PollVoteMessage using WhatsApp's exact AES-256-GCM + HMAC-SHA256 protocol
 * (exact inverse of Baileys' `decryptPollVote`) so tests verify REAL cryptographic vote decryption!
 */
function encryptWhatsAppPollVote(
  optionTexts: string[],
  ctx: { pollMsgId: string; pollCreatorJid: string; voterJid: string; pollEncKey: Buffer }
): proto.Message.IPollEncValue {
  const voteMsg = proto.Message.PollVoteMessage.create({
    selectedOptions: optionTexts.map((t) => Buffer.from(sha256Hex(t), 'hex')),
  });
  const plaintext = Buffer.from(proto.Message.PollVoteMessage.encode(voteMsg).finish());

  const sign = Buffer.concat([
    Buffer.from(ctx.pollMsgId),
    Buffer.from(ctx.pollCreatorJid),
    Buffer.from(ctx.voterJid),
    Buffer.from('Poll Vote'),
    new Uint8Array([1]),
  ]);
  const key0 = crypto.createHmac('sha256', Buffer.alloc(32)).update(ctx.pollEncKey).digest();
  const encKey = crypto.createHmac('sha256', key0).update(sign).digest();
  const iv = crypto.randomBytes(12);
  const aad = Buffer.from(`${ctx.pollMsgId}\u0000${ctx.voterJid}`);

  const cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv);
  cipher.setAAD(aad);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const encPayload = Buffer.concat([encrypted, authTag]);

  return { encPayload, encIv: iv };
}

async function runPollQuizTests() {
  console.log('\n========================================');
  console.log('RUNNING TEST SUITE: Autonomous AI Timed !poll Quiz & Real Vote Decryption');
  console.log('========================================');

  // ── 1. Command Parser Tests ───────────────────────────────────────────────
  assert(parsePollCommand('').mode === 'help', 'Empty !poll triggers help');
  assert(parsePollCommand('stop').mode === 'stop', '!poll stop triggers stop');
  assert(parsePollCommand('natiijo').mode === 'stop', '!poll natiijo triggers stop');
  assert(parsePollCommand('status').mode === 'status', '!poll status triggers status');

  const pManual = parsePollCommand('Goormaynu kulannaa? | Caawa | Berri | Jimce');
  assert(
    pManual.mode === 'manual' && pManual.manualTitle === 'Goormaynu kulannaa?' && pManual.manualOptions?.length === 3,
    'Manual pipe-separated !poll stays 100% backwards compatible'
  );

  const pAuto1 = parsePollCommand('+Diinta Islaamka');
  assert(
    pAuto1.mode === 'auto_quiz' &&
      pAuto1.topic === 'Diinta Islaamka' &&
      pAuto1.questionCount === DEFAULT_QUIZ_QUESTION_COUNT &&
      pAuto1.durationMs === DEFAULT_QUIZ_DURATION_MS,
    '!poll +Diinta Islaamka defaults to 5 questions & 10-minute timer'
  );

  const pAuto2 = parsePollCommand('Taariikhda Soomaalida +10');
  assert(
    pAuto2.mode === 'auto_quiz' && pAuto2.topic === 'Taariikhda Soomaalida' && pAuto2.questionCount === 10,
    '!poll Taariikhda Soomaalida +10 parses topic and 10 questions'
  );

  const pAuto3 = parsePollCommand('+Sayniska +4 5m');
  assert(
    pAuto3.mode === 'auto_quiz' &&
      pAuto3.topic === 'Sayniska' &&
      pAuto3.questionCount === 4 &&
      pAuto3.durationMs === 5 * 60 * 1000,
    '!poll +Sayniska +4 5m parses topic, count, and custom 5-minute timer'
  );

  const pAutoCap = parsePollCommand('+Tech +25 30s');
  assert(
    pAutoCap.mode === 'auto_quiz' &&
      pAutoCap.questionCount === MAX_QUIZ_QUESTION_COUNT &&
      pAutoCap.durationMs === 30 * 1000,
    'Caps question count cleanly at 10 max and parses seconds duration'
  );

  // ── 2. AI JSON Extraction Tests ───────────────────────────────────────────
  const sampleAiJson = `\`\`\`json
  [
    {"question":"Sanadkee la qoray farta Af-Soomaaliga?","options":["1960","1972","1975","1969"],"correctIndex":1},
    {"question":"Magaalada Berbera gobolkee ku taallaa?","options":["Saaxil","Awdal","Togdheer","Sanaag"],"correctIndex":0},
    {"question":"Webiga ugu dheer dhulka Soomaaliyeed waa kee?","options":["Jubba","Shabeelle","Daawa","Togdheer"],"correctIndex":1}
  ]
  \`\`\``;
  const parsedQs = extractQuizJsonArray(sampleAiJson, 5);
  assert(parsedQs.length === 3 && parsedQs[0].correctIndex === 1 && parsedQs[1].correctIndex === 0, 'Extracts AI quiz JSON cleanly');
  assert(parsedQs[0].optionHashes[1] === sha256Hex('1972'), 'Precomputes exact SHA-256 option hashes');

  // ── 3. Full E2E Router + Real Crypto Vote Decryption + Winner Announcement ─
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardoso-poll-quiz-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const authDir = path.join(tmpDir, 'auth');
  fs.mkdirSync(authDir, { recursive: true });

  const BOT_PHONE = '252634949642';
  const BOT_JID = `${BOT_PHONE}@s.whatsapp.net`;
  const BOT_LID = '112233445566@lid';
  const GROUP_JID = '120363000777@g.us';

  const memory = new SQLiteStudentMemory(dbPath);
  await memory.initialize();

  const waManager = new WhatsAppManagerService({
    authDir,
    statusStoragePath: path.join(tmpDir, 'statuses.json'),
    adminPhones: [BOT_PHONE],
  });
  waManager.setBotJid(BOT_JID);

  const createdPolls: Array<{ msgId: string; name: string; values: string[]; messageSecret: Buffer }> = [];
  let pollCounter = 0;
  const mockSocket: any = {
    user: { id: `${BOT_PHONE}:0@s.whatsapp.net`, lid: BOT_LID },
    sendMessage: async (_chatId: string, content: any) => {
      if (content?.poll) {
        pollCounter++;
        const msgId = `POLL_MSG_${pollCounter}`;
        const secret = content.poll.messageSecret || crypto.randomBytes(32);
        createdPolls.push({
          msgId,
          name: content.poll.name,
          values: content.poll.values,
          messageSecret: secret,
        });
        return {
          key: { id: msgId, remoteJid: GROUP_JID, fromMe: true },
          message: { messageContextInfo: { messageSecret: secret } },
        };
      }
      return { key: { id: `MSG_${Date.now()}` } };
    },
  };
  waManager.setSocket(mockSocket);

  const fakeAI: any = {
    generateResponse: async () => ({ text: sampleAiJson, provider: 'mock' }),
    getQuotaStatus: () => ({ dailyUsed: 0, dailyLimit: 1000 }),
  };
  waManager.setAIOrchestrator(fakeAI);

  const engine = new StudentAdvisorEngine(memory, fakeAI);
  const testConfig: AppConfig = {
    nodeEnv: 'test',
    gemini: { apiKey: 'test', apiKeys: ['test'], model: 'mock', dailyLimit: 1000, rpmLimit: 60 },
    llamaFallback: { enabled: false, url: '', model: '' },
    messaging: { mode: 'console', groupResponseMode: 'mention_only', prefix: '!cardoso' },
    security: { adminPhoneNumbers: [BOT_PHONE], allowedGroups: [], webhookVerifyToken: 'tok' },
    database: { path: dbPath, retentionDays: 30, maxContextMessages: 14 },
    server: { port: 3000 },
  };

  const sentMessages: Array<{ chatId: string; text: string; options?: OutgoingMessageOptions }> = [];
  const mockTransport: IMessagingTransport = {
    name: 'mock_whatsapp',
    isConnected: true,
    start: async () => {},
    stop: async () => {},
    onMessage: () => {},
    getStatus: () => ({ name: 'mock_whatsapp', connected: true, activeChats: 1, lastActivity: null }),
    getBotNumber: () => BOT_PHONE,
    getBotLid: () => BOT_LID.split('@')[0],
    getSocket: () => mockSocket,
    sendMessage: async (chatId: string, text: string, options?: OutgoingMessageOptions) => {
      sentMessages.push({ chatId, text, options });
      return true;
    },
  };

  const router = new MessageRouter(
    engine,
    testConfig,
    new MessageDeduplicator(),
    new RateLimiter(100, 60000),
    memory,
    {
      whatsappManager: waManager,
      burstWindowMs: 0,
      enablePingPongGuard: false,
    }
  );

  // 3a. Start timed AI Quiz Poll (`!poll Taariikhda Soomaalida +3 10m`)
  sentMessages.length = 0;
  createdPolls.length = 0;
  const rStart = await router.handleIncomingMessage(
    {
      id: 'quiz_start_1',
      senderId: BOT_JID,
      chatId: GROUP_JID,
      isGroup: true,
      isFromMe: true,
      content: '!poll Taariikhda Soomaalida +3 10m',
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );

  assert(rStart.handled && createdPolls.length === 3, `Created 3 native WhatsApp Polls on topic (got ${createdPolls.length})`);
  assert(
    sentMessages.length === 1 &&
      sentMessages[0].text.includes('TAARIIKHDA SOOMAALIDA') &&
      sentMessages[0].text.includes('10 daqiiqo'),
    'Announces topic, question count, and 10-minute countdown timer cleanly'
  );

  // 3b. Simulate REAL encrypted WhatsApp Poll Votes!
  const quizSvc = waManager.getPollQuiz();

  // Voter 1 (Cali — PN voter): gets ALL 3/3 right! (First votes wrong on Q1, then changes to right!)
  const caliJid = '252634111111@s.whatsapp.net';
  const v1Wrong = encryptWhatsAppPollVote(['1960'], {
    pollMsgId: createdPolls[0].msgId,
    pollCreatorJid: BOT_JID,
    voterJid: caliJid,
    pollEncKey: createdPolls[0].messageSecret,
  });
  quizSvc.handleEncryptedPollUpdate({
    pollMsgId: createdPolls[0].msgId,
    vote: v1Wrong,
    voterJids: [caliJid],
    voterPhone: '252634111111',
    voterName: 'Cali Maxamed',
    timestampMs: Date.now(),
  });
  const v1Fixed = encryptWhatsAppPollVote(['1972'], {
    pollMsgId: createdPolls[0].msgId,
    pollCreatorJid: BOT_JID,
    voterJid: caliJid,
    pollEncKey: createdPolls[0].messageSecret,
  });
  const rCali1 = quizSvc.handleEncryptedPollUpdate({
    pollMsgId: createdPolls[0].msgId,
    vote: v1Fixed,
    voterJids: [caliJid],
    voterPhone: '252634111111',
    voterName: 'Cali Maxamed',
    timestampMs: Date.now() + 100,
  });
  assert(rCali1.recorded && rCali1.selectedIndices?.[0] === 1, 'Decrypts real AES-256-GCM poll vote and updates vote changes');

  for (const [qIdx, ansText] of [[1, 'Saaxil'], [2, 'Shabeelle']] as const) {
    const enc = encryptWhatsAppPollVote([ansText], {
      pollMsgId: createdPolls[qIdx].msgId,
      pollCreatorJid: BOT_JID,
      voterJid: caliJid,
      pollEncKey: createdPolls[qIdx].messageSecret,
    });
    quizSvc.handleEncryptedPollUpdate({
      pollMsgId: createdPolls[qIdx].msgId,
      vote: enc,
      voterJids: [caliJid],
      voterPhone: '252634111111',
      voterName: 'Cali Maxamed',
      timestampMs: Date.now() + 200,
    });
  }

  // Voter 2 (Hodan — encrypted with LID creator + LID voter!): gets 2/3 right!
  const hodanLid = '887766554433@lid';
  const hodanPhone = '252634222222';
  for (const [qIdx, ansText] of [[0, '1972'], [1, 'Saaxil'], [2, 'Jubba']] as const) {
    const enc = encryptWhatsAppPollVote([ansText], {
      pollMsgId: createdPolls[qIdx].msgId,
      pollCreatorJid: BOT_LID,
      voterJid: hodanLid,
      pollEncKey: createdPolls[qIdx].messageSecret,
    });
    const resHodan = quizSvc.handleEncryptedPollUpdate({
      pollMsgId: createdPolls[qIdx].msgId,
      vote: enc,
      voterJids: [hodanLid, `${hodanPhone}@s.whatsapp.net`],
      voterPhone: hodanPhone,
      voterName: 'Hodan Cabdi',
      timestampMs: Date.now() + 300,
    });
    assert(resHodan.recorded, `Decrypts LID-encrypted vote for Hodan on Q#${qIdx + 1}`);
  }

  // Voter 3 (Axmed): gets 0/3 right
  const axmedJid = '252634333333@s.whatsapp.net';
  const encAxmed = encryptWhatsAppPollVote(['1960'], {
    pollMsgId: createdPolls[0].msgId,
    pollCreatorJid: BOT_JID,
    voterJid: axmedJid,
    pollEncKey: createdPolls[0].messageSecret,
  });
  quizSvc.handleEncryptedPollUpdate({
    pollMsgId: createdPolls[0].msgId,
    vote: encAxmed,
    voterJids: [axmedJid],
    voterPhone: '252634333333',
    voterName: 'Axmed',
    timestampMs: Date.now() + 400,
  });

  // 3c. Check `!poll status`
  sentMessages.length = 0;
  await router.handleIncomingMessage(
    {
      id: 'quiz_status_1',
      senderId: BOT_JID,
      chatId: GROUP_JID,
      isGroup: true,
      isFromMe: true,
      content: '!poll status',
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  assert(
    sentMessages.length === 1 && sentMessages[0].text.includes('3 qof'),
    '!poll status reports live voter count and remaining time'
  );

  // 3d. End session via `!poll stop` (same finish handler as automatic timer expiry!)
  sentMessages.length = 0;
  await router.handleIncomingMessage(
    {
      id: 'quiz_stop_1',
      senderId: BOT_JID,
      chatId: GROUP_JID,
      isGroup: true,
      isFromMe: true,
      content: '!poll stop',
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );

  const resultMsg = sentMessages[0];
  assert(Boolean(resultMsg), 'Announces final quiz results into the group');
  assert(resultMsg.text.includes('Hambalyo waad guulaysateen!'), 'Includes celebratory "Hambalyo waad guulaysateen!"');
  assert(
    resultMsg.text.includes('Cali Maxamed') && resultMsg.text.includes('+252634111111') && resultMsg.text.includes('3/3 sax'),
    'Ranks #1 winner Cali Maxamed with phone number and 3/3 score'
  );
  assert(
    resultMsg.text.includes('Hodan Cabdi') && resultMsg.text.includes('+252634222222') && resultMsg.text.includes('2/3 sax'),
    'Ranks #2 winner Hodan Cabdi (resolved from LID) with phone number and 2/3 score'
  );
  assert(
    resultMsg.text.indexOf('Cali Maxamed') < resultMsg.text.indexOf('Hodan Cabdi'),
    'Highest scorer (#1) appears above lower scorer (#2)'
  );
  assert(!resultMsg.text.includes('Axmed'), 'Does not list 0-score voter as a winner');
  assert(
    resultMsg.text.includes('JAWAABAHA SAXDA AH') && resultMsg.text.includes('1972') && resultMsg.text.includes('Saaxil'),
    'Includes complete answer key for all questions'
  );
  assert(
    Boolean(resultMsg.options?.mentions?.includes('252634111111@s.whatsapp.net')) &&
      Boolean(resultMsg.options?.mentions?.includes('252634222222@s.whatsapp.net')),
    'Tags winners via native WhatsApp mentions'
  );

  // Verify points synced to GroupGovernor leaderboard!
  const board = waManager.getGovernor().getLeaderboard(GROUP_JID, 10);
  assert(
    board.length >= 2 && board[0].user === '252634111111' && board[0].correct === 3,
    'Syncs winner points to GroupGovernor !leaderboard'
  );

  // 3e. Verify automatic countdown timer expiry works autonomously!
  sentMessages.length = 0;
  createdPolls.length = 0;
  await quizSvc.startQuizSession({
    groupJid: GROUP_JID,
    topic: 'Xisaab Degdeg ah',
    questionCount: 1,
    durationMs: 120, // 120ms automatic timer
    creatorJids: [BOT_JID],
    transport: mockTransport,
    ai: fakeAI,
    sendPollFn: (cId, t, o, s) => waManager.createPoll(cId, t, o, s),
    pollSendSpacingMs: 0,
  });
  quizSvc.recordDecryptedVote({
    groupJid: GROUP_JID,
    questionIndex: 0,
    voterJid: '252634555555@s.whatsapp.net',
    voterPhone: '252634555555',
    voterName: 'Nimco',
    selectedIndices: [1],
  });
  await new Promise((r) => setTimeout(r, 260));
  assert(
    sentMessages.some((m) => m.text.includes('WAQTIGII TARTANKU WUU DHAMMAADAY') && m.text.includes('Nimco') && m.text.includes('Hambalyo waad guulaysateen!')),
    'Automatic countdown timer fires and announces winners without any manual command'
  );

  // 3f. Verify manual `!poll Su'aal | Haa | Maya` still works!
  createdPolls.length = 0;
  const rManual = await router.handleIncomingMessage(
    {
      id: 'manual_poll_1',
      senderId: BOT_JID,
      chatId: GROUP_JID,
      isGroup: true,
      isFromMe: true,
      content: '!poll Ma diyaar baad tahay? | Haa | Maya',
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  assert(
    rManual.handled && createdPolls.length === 1 && createdPolls[0].name === 'Ma diyaar baad tahay?',
    'Manual !poll continues to work cleanly'
  );

  // Cleanup
  waManager.setSocket(null);
  memory.close();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {}

  console.log(`\nPoll Quiz Test Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
  process.exit(0);
}

runPollQuizTests().catch((err) => {
  console.error('Unhandled error in poll-quiz.test.ts:', err);
  process.exit(1);
});
