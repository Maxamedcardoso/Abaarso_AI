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

  // 3g. Verify `!poll result` AFTER auto-completion re-displays the last finished result!
  sentMessages.length = 0;
  await router.handleIncomingMessage(
    {
      id: 'poll_result_recall_1',
      senderId: BOT_JID,
      chatId: GROUP_JID,
      isGroup: true,
      isFromMe: true,
      content: '!poll result',
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  assert(
    sentMessages.length === 1 && sentMessages[0].text.includes('XISAAB DEGDEG AH') && sentMessages[0].text.includes('Nimco'),
    '!poll result re-displays last completed quiz result even after automatic timer finished'
  );

  // ── 4. Multi-Group Simultaneous Quizzes + Restart Recovery + Retry Delivery ─
  const { PollQuizService } = await import('../src/services/poll-quiz.service.js');
  const GROUP_1 = '120363111001@g.us';
  const GROUP_2 = '120363111002@g.us';

  // 4a. Two concurrent groups running simultaneously BOTH announce results automatically!
  const multiAuthDir = path.join(tmpDir, 'multi-group-auth');
  fs.mkdirSync(multiAuthDir, { recursive: true });
  const multiSvc = new PollQuizService({ authDir: multiAuthDir, watchdogIntervalMs: 40 });
  const multiSent: Array<{ chatId: string; text: string; options?: OutgoingMessageOptions }> = [];
  const multiTransport: IMessagingTransport = {
    ...mockTransport,
    isConnected: true,
    sendMessage: async (chatId: string, text: string, options?: OutgoingMessageOptions) => {
      multiSent.push({ chatId, text, options });
      return true;
    },
  };
  let mpCounter = 0;
  const makePollSender = () => async (_chatId: string, _title: string, _opts: string[]) => {
    mpCounter++;
    return { success: true, msgId: `MP_${mpCounter}`, messageSecret: crypto.randomBytes(32), message: 'ok' };
  };

  await multiSvc.startQuizSession({
    groupJid: GROUP_1,
    topic: 'Taariikh Group 1',
    questionCount: 2,
    durationMs: 110,
    creatorJids: [BOT_JID],
    transport: multiTransport,
    ai: fakeAI,
    sendPollFn: makePollSender(),
    pollSendSpacingMs: 0,
  });
  await multiSvc.startQuizSession({
    groupJid: GROUP_2,
    topic: 'Juqraafi Group 2',
    questionCount: 2,
    durationMs: 130,
    creatorJids: [BOT_JID],
    transport: multiTransport,
    ai: fakeAI,
    sendPollFn: makePollSender(),
    pollSendSpacingMs: 0,
  });

  multiSvc.recordDecryptedVote({
    groupJid: GROUP_1,
    questionIndex: 0,
    voterJid: '252634800001@s.whatsapp.net',
    voterPhone: '252634800001',
    voterName: 'Faarax',
    selectedIndices: [1],
  });
  multiSvc.recordDecryptedVote({
    groupJid: GROUP_2,
    questionIndex: 1,
    voterJid: '252634800002@s.whatsapp.net',
    voterPhone: '252634800002',
    voterName: 'Sahra',
    selectedIndices: [0],
  });

  await new Promise((r) => setTimeout(r, 260));
  const resG1 = multiSent.find((m) => m.chatId === GROUP_1 && m.text.includes('WAQTIGII TARTANKU WUU DHAMMAADAY'));
  const resG2 = multiSent.find((m) => m.chatId === GROUP_2 && m.text.includes('WAQTIGII TARTANKU WUU DHAMMAADAY'));
  assert(Boolean(resG1 && resG1.text.includes('Faarax') && resG1.text.includes('TAARIIKH GROUP 1')), 'Concurrent Group 1 finishes and announces Faarax automatically');
  assert(Boolean(resG2 && resG2.text.includes('Sahra') && resG2.text.includes('JUQRAAFI GROUP 2')), 'Concurrent Group 2 finishes and announces Sahra automatically');
  multiSvc.disposeTimersOnly();

  // 4b. Full Render Restart / Reboot Recovery across 2 groups (1 overdue while offline, 1 still running + decrypts new encrypted vote after reboot!)
  const restartAuthDir = path.join(tmpDir, 'restart-auth');
  fs.mkdirSync(restartAuthDir, { recursive: true });
  const beforeRestartSvc = new PollQuizService({ authDir: restartAuthDir, watchdogIntervalMs: 50 });
  const preSent: Array<{ chatId: string; text: string }> = [];
  const preTransport: IMessagingTransport = {
    ...mockTransport,
    isConnected: true,
    sendMessage: async (chatId: string, text: string) => {
      preSent.push({ chatId, text });
      return true;
    },
  };

  const g2PollSecret = crypto.randomBytes(32);
  let g2PollMsgId = '';

  await beforeRestartSvc.startQuizSession({
    groupJid: GROUP_1,
    topic: 'Reboot Overdue G1',
    questionCount: 1,
    durationMs: 60, // Will expire while server is "restarting"
    creatorJids: [BOT_JID],
    transport: preTransport,
    ai: fakeAI,
    sendPollFn: async () => ({ success: true, msgId: 'RB_G1_Q1', messageSecret: crypto.randomBytes(32), message: 'ok' }),
    pollSendSpacingMs: 0,
  });
  beforeRestartSvc.recordDecryptedVote({
    groupJid: GROUP_1,
    questionIndex: 0,
    voterJid: '252634810001@s.whatsapp.net',
    voterPhone: '252634810001',
    voterName: 'Mustafe',
    selectedIndices: [1],
  });

  await beforeRestartSvc.startQuizSession({
    groupJid: GROUP_2,
    topic: 'Reboot Active G2',
    questionCount: 1,
    durationMs: 260, // Still running after reboot!
    creatorJids: [BOT_JID],
    transport: preTransport,
    ai: fakeAI,
    sendPollFn: async () => {
      g2PollMsgId = 'RB_G2_Q1';
      return { success: true, msgId: g2PollMsgId, messageSecret: g2PollSecret, message: 'ok' };
    },
    pollSendSpacingMs: 0,
  });

  // Simulate abrupt server shutdown / Render deploy restart!
  beforeRestartSvc.disposeTimersOnly();
  await new Promise((r) => setTimeout(r, 90)); // Group 1's 60ms timer expired while server was down!

  // Boot brand-new PollQuizService instance from persisted authDir!
  const afterRestartSvc = new PollQuizService({ authDir: restartAuthDir, watchdogIntervalMs: 40 });
  assert(
    afterRestartSvc.getActiveSessionsCount() === 2,
    `Restores BOTH active group quizzes from disk after server restart (got ${afterRestartSvc.getActiveSessionsCount()})`
  );

  // Decrypt a BRAND-NEW encrypted vote for Group 2 AFTER restart using the persisted pollEncKey!
  const postRebootVoterJid = '252634820002@s.whatsapp.net';
  const postRebootEncVote = encryptWhatsAppPollVote(['1972'], {
    pollMsgId: g2PollMsgId,
    pollCreatorJid: BOT_JID,
    voterJid: postRebootVoterJid,
    pollEncKey: g2PollSecret,
  });
  const postRebootDec = afterRestartSvc.handleEncryptedPollUpdate({
    pollMsgId: g2PollMsgId,
    vote: postRebootEncVote,
    voterJids: [postRebootVoterJid],
    voterPhone: '252634820002',
    voterName: 'Xamdi',
    timestampMs: Date.now(),
  });
  assert(
    postRebootDec.recorded && postRebootDec.selectedIndices?.[0] === 1,
    'Still decrypts real AES-256-GCM poll votes after server restart using persisted pollEncKey'
  );

  const postSent: Array<{ chatId: string; text: string }> = [];
  const postTransport: IMessagingTransport = {
    ...mockTransport,
    isConnected: true,
    sendMessage: async (chatId: string, text: string) => {
      postSent.push({ chatId, text });
      return true;
    },
  };
  afterRestartSvc.attachRuntime({ transport: postTransport });

  // Wait for overdue G1 flush + G2 timer expiry
  await new Promise((r) => setTimeout(r, 280));
  assert(
    postSent.some((m) => m.chatId === GROUP_1 && m.text.includes('REBOOT OVERDUE G1') && m.text.includes('Mustafe')),
    'Overdue Group 1 quiz that expired during Render restart delivers its results immediately on boot!'
  );
  assert(
    postSent.some((m) => m.chatId === GROUP_2 && m.text.includes('REBOOT ACTIVE G2') && m.text.includes('Xamdi')),
    'Restored Group 2 quiz finishes on schedule after restart and announces post-reboot voter Xamdi!'
  );
  afterRestartSvc.disposeTimersOnly();

  // 4c. Silent sendMessage() === false / Disconnect Retry Guarantee!
  const retryAuthDir = path.join(tmpDir, 'retry-auth');
  fs.mkdirSync(retryAuthDir, { recursive: true });
  const retrySvc = new PollQuizService({ authDir: retryAuthDir, watchdogIntervalMs: 40 });
  let allowSend = false;
  const retrySent: Array<{ chatId: string; text: string }> = [];
  const flakyTransport: IMessagingTransport = {
    ...mockTransport,
    get isConnected() {
      return allowSend;
    },
    sendMessage: async (chatId: string, text: string) => {
      if (!allowSend) return false; // Simulates Baileys silent false on reconnect blink!
      retrySent.push({ chatId, text });
      return true;
    },
  };

  // Announcement during start: temporarily connected
  allowSend = true;
  await retrySvc.startQuizSession({
    groupJid: GROUP_1,
    topic: 'Reconnect Retry Test',
    questionCount: 1,
    durationMs: 70,
    creatorJids: [BOT_JID],
    transport: flakyTransport,
    ai: fakeAI,
    sendPollFn: async () => ({ success: true, msgId: 'RETRY_Q1', messageSecret: crypto.randomBytes(32), message: 'ok' }),
    pollSendSpacingMs: 0,
  });
  retrySvc.recordDecryptedVote({
    groupJid: GROUP_1,
    questionIndex: 0,
    voterJid: '252634830001@s.whatsapp.net',
    voterPhone: '252634830001',
    voterName: 'Cabdi',
    selectedIndices: [1],
  });

  // Drop WhatsApp connection right before timer expires!
  allowSend = false;
  await new Promise((r) => setTimeout(r, 140));
  assert(
    retrySvc.getPendingResultsCount() === 1 &&
      !retrySent.some((m) => m.text.includes('WAQTIGII TARTANKU WUU DHAMMAADAY')),
    'When WhatsApp is offline at expiry, result is queued on disk instead of silently dropped'
  );

  // Now WhatsApp reconnects!
  allowSend = true;
  retrySvc.onTransportConnected(flakyTransport);
  await new Promise((r) => setTimeout(r, 80));
  assert(
    retrySvc.getPendingResultsCount() === 0 &&
      retrySent.some((m) => m.chatId === GROUP_1 && m.text.includes('RECONNECT RETRY TEST') && m.text.includes('Cabdi')),
    'Queued quiz result is automatically delivered the instant WhatsApp reconnects!'
  );
  retrySvc.disposeTimersOnly();

  // 4d. Mentions rejection fallback: retries cleanly without mentions when sendMessage returns false with mentions
  const fallbackSvc = new PollQuizService();
  let mentionAttempts = 0;
  let plainDelivered = false;
  const mentionRejectTransport: IMessagingTransport = {
    ...mockTransport,
    isConnected: true,
    sendMessage: async (_chatId: string, text: string, options?: OutgoingMessageOptions) => {
      if (text.includes('WAQTIGII TARTANKU WUU DHAMMAADAY') && options?.mentions && options.mentions.length > 0) {
        mentionAttempts++;
        return false;
      }
      if (text.includes('WAQTIGII TARTANKU WUU DHAMMAADAY')) {
        plainDelivered = true;
      }
      return true;
    },
  };
  await fallbackSvc.startQuizSession({
    groupJid: GROUP_2,
    topic: 'Mentions Fallback',
    questionCount: 1,
    durationMs: 60_000,
    creatorJids: [BOT_JID],
    transport: mentionRejectTransport,
    ai: fakeAI,
    sendPollFn: async () => ({ success: true, msgId: 'MF_Q1', messageSecret: crypto.randomBytes(32), message: 'ok' }),
    pollSendSpacingMs: 0,
  });
  fallbackSvc.recordDecryptedVote({
    groupJid: GROUP_2,
    questionIndex: 0,
    voterJid: '252634840001@s.whatsapp.net',
    voterPhone: '252634840001',
    voterName: 'Nasteexo',
    selectedIndices: [1],
  });
  const fbRes = await fallbackSvc.finishSession(GROUP_2);
  assert(
    fbRes.finished && fbRes.delivered && mentionAttempts === 1 && plainDelivered,
    'Falls back cleanly to plain send without mentions when WhatsApp rejects mentions payload'
  );
  fallbackSvc.disposeTimersOnly();

  // 4e. Early vote cast on Q#1 while Q#2 is still posting is NOT lost!
  const earlySvc = new PollQuizService();
  let earlyVoteRecorded = false;
  let earlyPollCount = 0;
  await earlySvc.startQuizSession({
    groupJid: GROUP_1,
    topic: 'Early Vote Capture',
    questionCount: 2,
    durationMs: 60_000,
    creatorJids: [BOT_JID],
    transport: mockTransport,
    ai: fakeAI,
    sendPollFn: async () => {
      earlyPollCount++;
      const msgId = `EARLY_Q${earlyPollCount}`;
      const sec = crypto.randomBytes(32);
      if (earlyPollCount === 2) {
        // Voter clicks Q#1 while Q#2 is still being sent!
        const rec = earlySvc.recordDecryptedVote({
          groupJid: GROUP_1,
          questionIndex: 0,
          voterJid: '252634850001@s.whatsapp.net',
          voterPhone: '252634850001',
          voterName: 'Dahir',
          selectedIndices: [1],
        });
        earlyVoteRecorded = rec.recorded;
      }
      return { success: true, msgId, messageSecret: sec, message: 'ok' };
    },
    pollSendSpacingMs: 0,
  });
  assert(earlyVoteRecorded, 'Early vote cast on Q#1 while Q#2 is still posting is captured instead of dropped');
  earlySvc.disposeTimersOnly();

  // ── 5. Kaftan Mode, Group-Member Spotlight Poll, !poll liiska & 1-Min Warning ─
  const {
    isKaftanTopic,
    isMemberSpotlightTopic,
    generateTopicQuizQuestions,
  } = await import('../src/services/poll-quiz.service.js');

  assert(isKaftanTopic('Kaftan Soomaaliyeed') && isKaftanTopic('xujooyin qosol leh'), 'Detects Kaftan & Xujo topics accurately');
  assert(!isKaftanTopic('Diinta Islaamka'), 'Does NOT flag normal religious/science topics as Kaftan');
  assert(isMemberSpotlightTopic('xubnaha') && isMemberSpotlightTopic('dadka group'), 'Detects group-member spotlight topics');
  assert(parsePollCommand('liiska').mode === 'members' && parsePollCommand('members').mode === 'members', 'Parses !poll liiska & !poll members cleanly');

  // 5a. Dedicated Kaftan fallback bank works cleanly even when AI is offline!
  const kaftanFallbackQs = await generateTopicQuizQuestions('Kaftan Soomaaliyeed', 5, undefined);
  assert(
    kaftanFallbackQs.length === 5 && kaftanFallbackQs.every((q) => q.question.includes('Xujo:')),
    `Dedicated Kaftan & Xujooyin fallback bank generates 5 Somali riddles offline (got ${kaftanFallbackQs.length})`
  );

  // 5b. Dedicated Kaftan quiz includes witty Somali kaftan celebration on finish!
  const kaftanSent: Array<{ chatId: string; text: string }> = [];
  const kaftanTransport: IMessagingTransport = {
    ...mockTransport,
    isConnected: true,
    sendMessage: async (chatId: string, text: string) => {
      kaftanSent.push({ chatId, text });
      return true;
    },
  };
  const kaftanSvc = new PollQuizService();
  await kaftanSvc.startQuizSession({
    groupJid: GROUP_1,
    topic: 'Kaftan iyo Xujooyin',
    questionCount: 2,
    durationMs: 60_000,
    creatorJids: [BOT_JID],
    transport: kaftanTransport,
    ai: undefined, // Exercises curated Somali Kaftan fallback bank!
    sendPollFn: async () => ({ success: true, msgId: `KAF_${Math.random()}`, messageSecret: crypto.randomBytes(32), message: 'ok' }),
    pollSendSpacingMs: 0,
  });
  const kSession = kaftanSvc.getActiveSession(GROUP_1)!;
  assert(
    kSession.quizStyle === 'kaftan' && kaftanSent[0].text.includes('TARTANKA KAFTANKA & XUJOOYINKA'),
    'Kaftan topic launches Dedicated Kaftan & Xujooyin intro and style'
  );
  kaftanSvc.recordDecryptedVote({
    groupJid: GROUP_1,
    questionIndex: 0,
    voterJid: '252634900001@s.whatsapp.net',
    voterPhone: '252634900001',
    voterName: 'Guuleed',
    selectedIndices: [kSession.questions[0].correctIndex],
  });
  const kFinish = await kaftanSvc.finishSession(GROUP_1);
  assert(
    kFinish.finished &&
      kFinish.reportText.includes('Faallada Kaftanka') &&
      kFinish.reportText.includes('Hambalyo waad guulaysateen!') &&
      kFinish.reportText.includes('Guuleed'),
    'Kaftan finish report celebrates winners with witty Somali kaftan commentary'
  );
  kaftanSvc.disposeTimersOnly();

  // 5c. Group-Member Spotlight Poll (`!poll +xubnaha +2 5m`) + `!poll liiska` DM export!
  mockSocket.groupMetadata = async () => ({
    id: GROUP_JID,
    subject: 'Asxaabta Hargeysa',
    participants: [
      { id: BOT_JID, admin: 'admin' },
      { id: '252634700001@s.whatsapp.net', notify: 'Cali Yare' },
      { id: '252634700002@s.whatsapp.net', notify: 'Hodan Nuur' },
      { id: '252634700003@s.whatsapp.net', notify: 'Axmed Deere' },
      { id: '252634700004@s.whatsapp.net', notify: 'Fadumo Xasan' },
    ],
  });

  // Test `!poll liiska` -> sends member names + numbers privately to Admin DM!
  sentMessages.length = 0;
  const rLiiska = await router.handleIncomingMessage(
    {
      id: 'poll_liiska_1',
      senderId: BOT_JID,
      chatId: GROUP_JID,
      isGroup: true,
      isFromMe: true,
      content: '!poll liiska',
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  const dmListMsg = sentMessages.find((m) => m.chatId === BOT_JID && m.text.includes('LIISKA XUBNAHA GROUP-KA'));
  const grpConfirmMsg = sentMessages.find((m) => m.chatId === GROUP_JID && m.text.includes('DM'));
  assert(
    rLiiska.handled &&
      Boolean(dmListMsg) &&
      dmListMsg!.text.includes('Cali Yare') &&
      dmListMsg!.text.includes('+252634700002') &&
      Boolean(grpConfirmMsg),
    '!poll liiska collects all group member names & phone numbers and sends privately to Admin DM'
  );

  // Test `!poll +xubnaha +2 5m` -> uses real group members as poll options & announces most-voted member!
  sentMessages.length = 0;
  createdPolls.length = 0;
  await router.handleIncomingMessage(
    {
      id: 'poll_members_spot_1',
      senderId: BOT_JID,
      chatId: GROUP_JID,
      isGroup: true,
      isFromMe: true,
      content: '!poll +xubnaha +2 5m',
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  assert(
    createdPolls.length === 2 &&
      createdPolls[0].values.some((v) => v.includes('Cali Yare') || v.includes('Hodan Nuur')),
    '!poll +xubnaha creates member-spotlight polls populated with real group members'
  );
  const spotSession = quizSvc.getActiveSession(GROUP_JID)!;
  assert(spotSession.quizStyle === 'member_spotlight', 'Session automatically enters member_spotlight style');
  const targetIdx = spotSession.questions[0].options.findIndex((o) => o.includes('Cali Yare'));
  const votedOptIdx = targetIdx >= 0 ? targetIdx : 0;
  const expectedWinnerLabel = spotSession.questions[0].options[votedOptIdx];

  quizSvc.recordDecryptedVote({
    groupJid: GROUP_JID,
    questionIndex: 0,
    voterJid: '252634700002@s.whatsapp.net',
    voterPhone: '252634700002',
    voterName: 'Hodan Nuur',
    selectedIndices: [votedOptIdx],
  });
  quizSvc.recordDecryptedVote({
    groupJid: GROUP_JID,
    questionIndex: 0,
    voterJid: '252634700003@s.whatsapp.net',
    voterPhone: '252634700003',
    voterName: 'Axmed Deere',
    selectedIndices: [votedOptIdx],
  });

  sentMessages.length = 0;
  const spotFin = await quizSvc.finishSession(GROUP_JID);
  assert(
    spotFin.finished &&
      spotFin.reportText.includes('XIDDIGA KAFTANKA GROUP-KA') &&
      spotFin.reportText.includes(expectedWinnerLabel) &&
      spotFin.reportText.includes('2 cod (100%)'),
    'Member-spotlight finish announces most-voted group member, percentage, and Xiddiga Kaftanka'
  );

  // 5d. 1-Minute Warning (`⏰ ... AYAA HADHAY`) fires ONCE before expiry, then final results fire!
  const warnSent: Array<{ chatId: string; text: string; at: number }> = [];
  const warnTransport: IMessagingTransport = {
    ...mockTransport,
    isConnected: true,
    sendMessage: async (chatId: string, text: string) => {
      warnSent.push({ chatId, text, at: Date.now() });
      return true;
    },
  };
  const warnSvc = new PollQuizService({ warningLeadMs: 120, watchdogIntervalMs: 30 });
  await warnSvc.startQuizSession({
    groupJid: GROUP_2,
    topic: 'Waqti Digniin',
    questionCount: 1,
    durationMs: 260, // > warningLeadMs (120ms), so warning fires around ~140ms and results around ~260ms!
    creatorJids: [BOT_JID],
    transport: warnTransport,
    ai: fakeAI,
    sendPollFn: async () => ({ success: true, msgId: 'WARN_Q1', messageSecret: crypto.randomBytes(32), message: 'ok' }),
    pollSendSpacingMs: 0,
  });

  await new Promise((r) => setTimeout(r, 380));
  const warningMsgs = warnSent.filter((m) => m.text.includes('AYAA HADHAY'));
  const finalMsgs = warnSent.filter((m) => m.text.includes('WAQTIGII TARTANKU WUU DHAMMAADAY'));
  assert(
    warningMsgs.length === 1 && finalMsgs.length === 1 && warningMsgs[0].at < finalMsgs[0].at,
    `1-minute countdown warning fires ONCE before final results (warnings=${warningMsgs.length}, finals=${finalMsgs.length})`
  );
  warnSvc.disposeTimersOnly();

  // Cleanup
  waManager.getPollQuiz().disposeTimersOnly();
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
