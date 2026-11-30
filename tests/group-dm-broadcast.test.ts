import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  GROUP_DM_BATCH_SIZE,
  GROUP_DM_CLOSERS,
  GROUP_DM_OPENERS,
  composeVariedGroupDmMessage,
  normalizeGroupMemberKey,
} from '../src/services/group-dm-broadcast.service.js';
import { BroadcastService } from '../src/services/broadcast.service.js';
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

async function runGroupDmBroadcastTests() {
  console.log('\n========================================');
  console.log('RUNNING TEST SUITE: !dir-group (20-Batch Anti-Ban Private Group DM) & !jooji-group');
  console.log('========================================');

  // ── 1. Pool size & composition checks ─────────────────────────────────────
  assert(GROUP_DM_BATCH_SIZE === 20, 'Default batch size is strictly 20 members');
  assert(new Set(GROUP_DM_OPENERS).size >= 20, `Has at least 20 unique Somali openers (got ${new Set(GROUP_DM_OPENERS).size})`);
  assert(new Set(GROUP_DM_CLOSERS).size >= 20, `Has at least 20 unique Somali closers (got ${new Set(GROUP_DM_CLOSERS).size})`);

  const sampleComposed = composeVariedGroupDmMessage('Berri 8:00 kulan baa jira.', GROUP_DM_OPENERS[0], GROUP_DM_CLOSERS[0], 'Axmed Cali');
  assert(
    sampleComposed.includes('Axmed') && sampleComposed.includes('Berri 8:00 kulan baa jira.'),
    'Composes message with recipient first name, exact official body, and varied closing'
  );
  assert(normalizeGroupMemberKey('252634111222:12@s.whatsapp.net') === '252634111222', 'Normalizes PN JID cleanly');
  assert(normalizeGroupMemberKey('184930294829@lid') === 'lid:184930294829', 'Normalizes LID JID with lid: prefix');

  // ── 2. Full Router + WhatsAppManager + GroupDmBroadcastService Integration ─
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardoso-dir-group-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const authDir = path.join(tmpDir, 'auth');
  fs.mkdirSync(authDir, { recursive: true });

  const BOT_PHONE = '252634949642';
  const OWNER_DM = `${BOT_PHONE}@s.whatsapp.net`;
  const GROUP_JID = '120363000999@g.us';
  const GROUP_NAME = 'Ardayda Tech';

  const memory = new SQLiteStudentMemory(dbPath);
  await memory.initialize();

  const broadcast = new BroadcastService(memory, { minDelayMs: 0, maxDelayMs: 0 }, { disableAutoFileImport: true });
  broadcast.setBotJid(`${BOT_PHONE}@s.whatsapp.net`);

  // Record a few contact names + 1 opted-out user
  broadcast.recordContact('252634000001@s.whatsapp.net', 'Cali Nuur', false, true);
  broadcast.recordContact('252634000002@s.whatsapp.net', 'Hodan Axmed', false, true);
  broadcast.optOut('252634000046@s.whatsapp.net', 'jooji');

  const waManager = new WhatsAppManagerService({
    authDir,
    statusStoragePath: path.join(tmpDir, 'statuses.json'),
    broadcast,
    adminPhones: [BOT_PHONE],
  });
  waManager.setBotJid(`${BOT_PHONE}@s.whatsapp.net`);

  // Zero delays for deterministic fast testing (real defaults are 12-22s + 30-45s mid-batch pause!)
  waManager.getGroupDmBroadcast().setSafetyConfig({
    minDelayMs: 0,
    maxDelayMs: 0,
    midBatchPauseMinMs: 0,
    midBatchPauseMaxMs: 0,
    typingMinMs: 0,
    typingMaxMs: 0,
  });

  // Build 45 eligible members (44 PN + 1 LID resolved via lidMapping) + 1 self + 1 opted-out = 47 participants
  const participants: any[] = [
    { id: `${BOT_PHONE}@s.whatsapp.net`, admin: 'superadmin' }, // Self (MUST exclude!)
    { id: '252634000046@s.whatsapp.net' }, // Opted out (MUST exclude!)
  ];
  for (let i = 1; i <= 44; i++) {
    const phone = `252634${String(i).padStart(6, '0')}`;
    participants.push({ id: `${phone}@s.whatsapp.net` });
  }
  // 45th eligible member is a @lid whose PN is mapped via signalRepository.lidMapping
  participants.push({ id: '998877665544@lid' });

  const mockSocket: any = {
    user: { id: `${BOT_PHONE}:0@s.whatsapp.net`, lid: '112233445566@lid' },
    signalRepository: {
      lidMapping: {
        getPNForLID: async (lid: string) => (lid === '998877665544@lid' ? '252634000045@s.whatsapp.net' : null),
      },
    },
    sendPresenceUpdate: async () => {},
    groupFetchAllParticipating: async () => ({
      [GROUP_JID]: {
        id: GROUP_JID,
        subject: GROUP_NAME,
        participants,
      },
    }),
    groupMetadata: async (jid: string) => {
      if (jid === GROUP_JID) {
        return { id: GROUP_JID, subject: GROUP_NAME, participants };
      }
      throw new Error('Group not found');
    },
  };
  waManager.setSocket(mockSocket);

  const fakeAI: any = {
    generateResponse: async () => ({ text: 'ok', provider: 'mock' }),
    getQuotaStatus: () => ({ dailyUsed: 0, dailyLimit: 1000 }),
  };
  const engine = new StudentAdvisorEngine(memory, fakeAI, { ownerDisplayName: 'Maxamed' });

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
  let failAllMemberSends = false;
  const mockTransport: IMessagingTransport = {
    name: 'mock_console',
    isConnected: true,
    start: async () => {},
    stop: async () => {},
    onMessage: () => {},
    getStatus: () => ({ name: 'mock_console', connected: true, activeChats: 1, lastActivity: null }),
    getBotNumber: () => BOT_PHONE,
    getSocket: () => mockSocket,
    sendMessage: async (chatId: string, text: string, options?: OutgoingMessageOptions) => {
      if (failAllMemberSends && chatId !== OWNER_DM && chatId !== GROUP_JID) {
        return false;
      }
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
      broadcast,
      whatsappManager: waManager,
      burstWindowMs: 0,
      enablePingPongGuard: false,
    }
  );

  // 2a. Non-admin cannot execute !dir-group or 1jooji-group
  sentMessages.length = 0;
  await router.handleIncomingMessage(
    {
      id: 'dg_stranger',
      senderId: '252634999999@s.whatsapp.net',
      chatId: GROUP_JID,
      isGroup: true,
      content: '!dir-group Hack message',
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  assert(sentMessages.length === 0 && !waManager.getGroupDmBroadcast().isRunning(), 'Stranger cannot trigger !dir-group and gets silent block in group');

  // 2b. `!dir-group list` in Self-Chat lists groups & caches index #1
  sentMessages.length = 0;
  const rList = await router.handleIncomingMessage(
    {
      id: 'dg_list',
      senderId: OWNER_DM,
      chatId: OWNER_DM,
      isGroup: false,
      isFromMe: true,
      content: '!dir-group list',
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  assert(rList.handled && sentMessages.length === 1 && sentMessages[0].text.includes(GROUP_NAME), '!dir-group list displays participating group name');

  // 2c. RUN 1 from Self-Chat using group name + pipe `|` -> strictly 20 unique DMs!
  sentMessages.length = 0;
  const officialMsg = 'Berri 8:00 subaxnimo kulan muhiim ah ayaa jira.';
  const rBatch1 = await router.handleIncomingMessage(
    {
      id: 'dg_run_1',
      senderId: OWNER_DM,
      chatId: OWNER_DM,
      isGroup: false,
      isFromMe: true,
      content: `!dir-group ${GROUP_NAME} | ${officialMsg}`,
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  await waManager.getGroupDmBroadcast().waitForActiveRun();

  const batch1Dms = sentMessages.filter((m) => m.chatId !== OWNER_DM && m.chatId !== GROUP_JID);
  const batch1Recipients = new Set(batch1Dms.map((m) => m.chatId));
  const batch1Openers = new Set(batch1Dms.map((m) => m.text.split('\n\n')[0]));
  const batch1Closers = new Set(batch1Dms.map((m) => m.text.split('\n\n')[2]));
  const batch1Bodies = new Set(batch1Dms.map((m) => m.text));

  assert(rBatch1.handled && batch1Dms.length === 20, `Batch 1 sends strictly 20 private DMs (got ${batch1Dms.length})`);
  assert(batch1Recipients.size === 20, 'Batch 1 reaches 20 distinct recipients');
  assert(!batch1Recipients.has(OWNER_DM), 'Never sends DM to host/owner own number');
  assert(!batch1Recipients.has('252634000046@s.whatsapp.net'), 'Never sends DM to opted-out recipient');
  assert(batch1Openers.size === 20, `All 20 messages have UNIQUE opening lines / xaga hore (got ${batch1Openers.size})`);
  assert(batch1Closers.size === 20, `All 20 messages have UNIQUE closing lines / xaga dambe (got ${batch1Closers.size})`);
  assert(batch1Bodies.size === 20, 'All 20 complete messages are 100% unique');
  assert(batch1Dms.every((m) => m.text.includes(officialMsg)), 'Every single DM preserves the exact official message');
  assert(
    batch1Dms.find((m) => m.chatId === '252634000001@s.whatsapp.net')?.text.includes('Cali') === true,
    'Includes saved contact first name when known'
  );
  assert(sentMessages.filter((m) => m.chatId === GROUP_JID).length === 0, 'Zero messages leaked into the public group');

  // 2d. RUN 2 from Self-Chat using `+` separator -> next 20, ZERO overlap with Batch 1!
  sentMessages.length = 0;
  const rBatch2 = await router.handleIncomingMessage(
    {
      id: 'dg_run_2',
      senderId: OWNER_DM,
      chatId: OWNER_DM,
      isGroup: false,
      isFromMe: true,
      content: `!dir-group ${GROUP_NAME} + ${officialMsg}`,
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  await waManager.getGroupDmBroadcast().waitForActiveRun();

  const batch2Dms = sentMessages.filter((m) => m.chatId !== OWNER_DM && m.chatId !== GROUP_JID);
  const batch2Recipients = new Set(batch2Dms.map((m) => m.chatId));
  const overlap12 = Array.from(batch2Recipients).filter((r) => batch1Recipients.has(r));
  assert(rBatch2.handled && batch2Dms.length === 20, `Batch 2 sends next 20 DMs using "+" separator (got ${batch2Dms.length})`);
  assert(overlap12.length === 0, 'Batch 2 has ZERO overlap with Batch 1 (nobody messaged twice!)');

  // 2e. RUN 3 from Self-Chat using numbered shortcut `!dir-group 1 | ...` -> remaining 5 (including LID-resolved #45!)
  sentMessages.length = 0;
  const rBatch3 = await router.handleIncomingMessage(
    {
      id: 'dg_run_3',
      senderId: OWNER_DM,
      chatId: OWNER_DM,
      isGroup: false,
      isFromMe: true,
      content: `!dir-group 1 | ${officialMsg}`,
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  await waManager.getGroupDmBroadcast().waitForActiveRun();

  const batch3Dms = sentMessages.filter((m) => m.chatId !== OWNER_DM && m.chatId !== GROUP_JID);
  const batch3Recipients = new Set(batch3Dms.map((m) => m.chatId));
  const overlap3 = Array.from(batch3Recipients).filter((r) => batch1Recipients.has(r) || batch2Recipients.has(r));
  assert(rBatch3.handled && batch3Dms.length === 5, `Batch 3 sends final 5 remaining members (got ${batch3Dms.length})`);
  assert(overlap3.length === 0, 'Batch 3 has ZERO overlap with Batch 1 & 2');
  assert(batch3Recipients.has('252634000045@s.whatsapp.net'), 'Resolves @lid participant via lidMapping to PN JID cleanly');

  // 2f. RUN 4 -> all 45 already sent, sends 0 DMs!
  sentMessages.length = 0;
  await router.handleIncomingMessage(
    {
      id: 'dg_run_4',
      senderId: OWNER_DM,
      chatId: OWNER_DM,
      isGroup: false,
      isFromMe: true,
      content: `!dir-group ${GROUP_NAME} | ${officialMsg}`,
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  const batch4Dms = sentMessages.filter((m) => m.chatId !== OWNER_DM);
  assert(batch4Dms.length === 0, 'Run 4 sends ZERO DMs once all group members received the message');
  assert(
    sentMessages.some((m) => m.chatId === OWNER_DM && m.text.includes('DHAMMAAN WAA LOO DIRAY')),
    'Informs owner cleanly that all members were already messaged'
  );

  // 2g. Persistence across restart (reloading authDir preserves all 45 sent members!)
  const reloadedMgr = new WhatsAppManagerService({ authDir, statusStoragePath: path.join(tmpDir, 'statuses.json') });
  assert(
    reloadedMgr.getGroupDmBroadcast().getSentCountForGroup(GROUP_JID) === 45,
    `Sent history persists across restarts (got ${reloadedMgr.getGroupDmBroadcast().getSentCountForGroup(GROUP_JID)}/45)`
  );
  assert(
    reloadedMgr.getGroupDmBroadcast().hasAlreadyBeenSent(GROUP_JID, '252634000045', 'lid:998877665544'),
    'Persists both PN key and LID alias key so LID/PN flips never duplicate'
  );

  // 2h. `!dir-group reset <Group>` clears history, then test instant abort with `1jooji-group`!
  sentMessages.length = 0;
  await router.handleIncomingMessage(
    {
      id: 'dg_reset',
      senderId: OWNER_DM,
      chatId: OWNER_DM,
      isGroup: false,
      isFromMe: true,
      content: `!dir-group reset ${GROUP_NAME}`,
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  assert(waManager.getGroupDmBroadcast().getSentCountForGroup(GROUP_JID) === 0, '!dir-group reset clears group sent history');

  // Enable small delay so we can cleanly abort mid-batch using `1jooji-group`!
  waManager.getGroupDmBroadcast().setSafetyConfig({ minDelayMs: 120, maxDelayMs: 150 });
  sentMessages.length = 0;
  await router.handleIncomingMessage(
    {
      id: 'dg_abort_start',
      senderId: OWNER_DM,
      chatId: OWNER_DM,
      isGroup: false,
      isFromMe: true,
      content: `!dir-group ${GROUP_NAME} | Fariin tijaabo joojin ah`,
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  await new Promise((r) => setTimeout(r, 200));
  const rStop = await router.handleIncomingMessage(
    {
      id: 'dg_stop_1jooji',
      senderId: OWNER_DM,
      chatId: OWNER_DM,
      isGroup: false,
      isFromMe: true,
      content: '1jooji-group',
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  await waManager.getGroupDmBroadcast().waitForActiveRun();

  const abortedDms = sentMessages.filter((m) => m.chatId !== OWNER_DM && m.chatId !== GROUP_JID);
  assert(
    rStop.handled && !waManager.getGroupDmBroadcast().isRunning() && abortedDms.length > 0 && abortedDms.length < 20,
    `1jooji-group stops active batch immediately mid-run (sent ${abortedDms.length}/20 before abort)`
  );
  assert(
    sentMessages.some((m) => m.chatId === OWNER_DM && m.text.includes('WAA LA JOOJIYAY')),
    '1jooji-group confirms stop to Owner DM'
  );
  assert(
    waManager.getGroupDmBroadcast().getSentCountForGroup(GROUP_JID) === abortedDms.length,
    'Only the actually delivered members before abort are marked as sent'
  );

  // 2i. Anti-Ban Emergency Auto-Stop after 3 consecutive send failures
  waManager.getGroupDmBroadcast().setSafetyConfig({ minDelayMs: 0, maxDelayMs: 0 });
  failAllMemberSends = true;
  sentMessages.length = 0;
  await router.handleIncomingMessage(
    {
      id: 'dg_emerg_start',
      senderId: OWNER_DM,
      chatId: OWNER_DM,
      isGroup: false,
      isFromMe: true,
      content: `!dir-group ${GROUP_NAME} | Tijaabo emergency stop`,
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  await waManager.getGroupDmBroadcast().waitForActiveRun();
  assert(
    sentMessages.some((m) => m.chatId === OWNER_DM && m.text.includes('ANTI-BAN EMERGENCY STOP')),
    'Triggers Anti-Ban Emergency Auto-Stop after 3 consecutive failures'
  );
  failAllMemberSends = false;

  // 2j. Typing `!dir-group +Fariin` inside a group sends reports privately to Owner DM (zero public leak!)
  waManager.getGroupDmBroadcast().resetGroupHistory(GROUP_JID, GROUP_NAME);
  sentMessages.length = 0;
  await router.handleIncomingMessage(
    {
      id: 'dg_in_group',
      senderId: OWNER_DM,
      chatId: GROUP_JID,
      isGroup: true,
      isFromMe: true,
      content: '!dir-group +Fariin laga bilaabay gudaha group-ka',
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  await waManager.getGroupDmBroadcast().waitForActiveRun();
  assert(
    sentMessages.filter((m) => m.chatId === GROUP_JID).length === 0 &&
      sentMessages.filter((m) => m.chatId === OWNER_DM).length >= 2,
    '!dir-group typed inside a group sends start & finish reports privately to Owner DM (zero leak in group)'
  );

  // ── 3. Zero-Duplicate Fortress Regression Tests ───────────────────────────
  const { GroupDmBroadcastService } = await import('../src/services/group-dm-broadcast.service.js');

  // 3a. Cross-Group Deduplication: member in BOTH Group A and Group B is NEVER messaged twice!
  const dupAuthDir = path.join(tmpDir, 'auth-dup');
  fs.mkdirSync(dupAuthDir, { recursive: true });
  const dupDbPath = path.join(tmpDir, 'dup.db');
  const dupMem = new SQLiteStudentMemory(dupDbPath);
  await dupMem.initialize();

  let urgentSyncCalls = 0;
  const dupSvc = new GroupDmBroadcastService({
    authDir: dupAuthDir,
    safetyOverrides: { minDelayMs: 0, maxDelayMs: 0, midBatchPauseMinMs: 0, midBatchPauseMaxMs: 0, typingMinMs: 0, typingMaxMs: 0 },
  });
  dupSvc.attachPersistence({
    memoryMirror: dupMem,
    onStateChanged: (urgent) => {
      if (urgent) urgentSyncCalls++;
    },
  });

  const GROUP_A = '120363900001@g.us';
  const GROUP_B = '120363900002@g.us';
  const dupSentJids: string[] = [];
  const dupTransport: IMessagingTransport = {
    ...mockTransport,
    sendMessage: async (chatId: string) => {
      if (chatId !== OWNER_DM) dupSentJids.push(chatId);
      return true;
    },
  };

  await dupSvc.startGroupDmBatch({
    groupJid: GROUP_A,
    groupName: 'Group A',
    officialMessage: 'Fariin muhiim ah',
    allMembers: [
      { jid: '252634500001@s.whatsapp.net', key: '252634500001', name: 'Cali' },
      { jid: '252634500002@s.whatsapp.net', key: '252634500002', name: 'Hodan' },
    ],
    excludeKeys: new Set([BOT_PHONE]),
    reportChatId: OWNER_DM,
    transport: dupTransport,
  });
  await dupSvc.waitForActiveRun();

  dupSentJids.length = 0;
  await dupSvc.startGroupDmBatch({
    groupJid: GROUP_B,
    groupName: 'Group B',
    officialMessage: 'Fariin muhiim ah',
    allMembers: [
      { jid: '252634500001@s.whatsapp.net', key: '252634500001', name: 'Cali' }, // Already sent in Group A!
      { jid: '252634500003@s.whatsapp.net', key: '252634500003', name: 'Axmed' }, // Brand new!
    ],
    excludeKeys: new Set([BOT_PHONE]),
    reportChatId: OWNER_DM,
    transport: dupTransport,
  });
  await dupSvc.waitForActiveRun();
  assert(
    dupSentJids.length === 1 && dupSentJids[0] === '252634500003@s.whatsapp.net',
    `Cross-group dedup skips Cali (already sent in Group A) and sends ONLY to new Axmed (got ${JSON.stringify(dupSentJids)})`
  );
  assert(urgentSyncCalls >= 2, `Triggers urgent CloudStateSync callbacks on !dir-group sends (calls=${urgentSyncCalls})`);

  // 3b. Render AuthDir Wipe Recovery via SQLite Mirror: even if group-dm-broadcast-config.json is lost, SQLite restores 100%!
  const jsonCfgPath = path.join(dupAuthDir, 'group-dm-broadcast-config.json');
  if (fs.existsSync(jsonCfgPath)) fs.unlinkSync(jsonCfgPath);
  const recoveredSvc = new GroupDmBroadcastService({ authDir: dupAuthDir });
  assert(recoveredSvc.getSentCountForGroup(GROUP_A) === 0, 'Before SQLite hydration, wiped JSON starts empty');
  recoveredSvc.attachPersistence({ memoryMirror: dupMem });
  assert(
    recoveredSvc.getSentCountForGroup(GROUP_A) === 2 &&
      recoveredSvc.hasAlreadyBeenSent(GROUP_A, '252634500001') &&
      recoveredSvc.hasAlreadyBeenSent(GROUP_B, '252634500003'),
    'SQLite dual-persistence mirror restores 100% of sent members even if Render loses JSON auth file!'
  );

  // 3c. Post-send LID <-> PN flip protection (unmapped LID in Batch 1, PN-only in Batch 2 -> ZERO duplicate!)
  const flipAuthDir = path.join(tmpDir, 'auth-flip');
  fs.mkdirSync(flipAuthDir, { recursive: true });
  const flipSvc = new GroupDmBroadcastService({
    authDir: flipAuthDir,
    safetyOverrides: { minDelayMs: 0, maxDelayMs: 0, midBatchPauseMinMs: 0, midBatchPauseMaxMs: 0, typingMinMs: 0, typingMaxMs: 0 },
  });
  let lidMapReady = false;
  const flipSocket: any = {
    sendPresenceUpdate: async () => {},
    signalRepository: {
      lidMapping: {
        getPNForLID: async (lid: string) => (lidMapReady && lid === '776655443322@lid' ? '252634777888@s.whatsapp.net' : null),
        getLIDForPN: async (pn: string) => (pn === '252634777999@s.whatsapp.net' ? '665544332211@lid' : null),
      },
    },
  };
  const flipSent: string[] = [];
  const flipTransport: IMessagingTransport = {
    ...mockTransport,
    getSocket: () => flipSocket,
    sendMessage: async (chatId: string) => {
      if (chatId !== OWNER_DM) {
        flipSent.push(chatId);
        // Simulate Baileys populating LID->PN mapping during the Signal send!
        lidMapReady = true;
      }
      return true;
    },
  };
  await flipSvc.startGroupDmBatch({
    groupJid: GROUP_A,
    groupName: 'Flip Group',
    officialMessage: 'Test LID flip',
    allMembers: [
      { jid: '776655443322@lid', key: 'lid:776655443322' },
      { jid: '252634777999@s.whatsapp.net', key: '252634777999' },
    ],
    excludeKeys: new Set(),
    reportChatId: OWNER_DM,
    transport: flipTransport,
  });
  await flipSvc.waitForActiveRun();

  // Now run Batch 2 where BOTH members flipped addressing (LID->PN and PN->LID)!
  flipSent.length = 0;
  const flipBatch2 = await flipSvc.startGroupDmBatch({
    groupJid: GROUP_A,
    groupName: 'Flip Group',
    officialMessage: 'Test LID flip',
    allMembers: [
      { jid: '252634777888@s.whatsapp.net', key: '252634777888' }, // Was 776655443322@lid in Batch 1!
      { jid: '665544332211@lid', key: 'lid:665544332211' },        // Was 252634777999@s.whatsapp.net in Batch 1!
    ],
    excludeKeys: new Set(),
    reportChatId: OWNER_DM,
    transport: flipTransport,
  });
  await flipSvc.waitForActiveRun();
  assert(
    !flipBatch2.success && flipSent.length === 0,
    `Zero duplicate sends when participants flip between @lid and @s.whatsapp.net across batches (sent=${flipSent.length})`
  );

  // 3d. resetAllHistory clears both JSON and SQLite across all groups
  recoveredSvc.resetAllHistory();
  assert(
    recoveredSvc.getSentCountForGroup(GROUP_A) === 0 &&
      recoveredSvc.getSentCountForGroup(GROUP_B) === 0 &&
      dupMem.loadGroupDmSent().length === 0,
    '!dir-group reset all cleanly clears sent history across all groups in both JSON & SQLite'
  );
  dupMem.close();

  // Cleanup
  waManager.setSocket(null);
  memory.close();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {}

  console.log(`\nGroup DM Broadcast Test Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
  process.exit(0);
}

runGroupDmBroadcastTests().catch((err) => {
  console.error('Unhandled error in group-dm-broadcast.test.ts:', err);
  process.exit(1);
});
