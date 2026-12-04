import fs from 'fs';
import os from 'os';
import path from 'path';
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

async function runTests() {
  console.log('\n========================================');
  console.log('RUNNING TEST SUITE: !group-dir & Multi-Account Group List Isolation');
  console.log('========================================');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardoso-group-dir-scope-'));
  const authDir = path.join(tmpDir, 'auth');
  const dbPath = path.join(tmpDir, 'test.db');
  fs.mkdirSync(authDir, { recursive: true });

  const PHONE_A = '252634100001';
  const PHONE_B = '252634200002';
  const GROUP_A1 = '120363100001@g.us';
  const GROUP_A2 = '120363100002@g.us';
  const GROUP_B1 = '120363200001@g.us';

  const makeMockSocket = (phone: string, groupsMap: Record<string, any>, throwErr?: string) =>
    ({
      user: { id: `${phone}:1@s.whatsapp.net`, lid: `${phone}99@lid` },
      groupFetchAllParticipating: async () => {
        if (throwErr) throw new Error(throwErr);
        return groupsMap;
      },
      groupMetadata: async (jid: string) => groupsMap[jid] || { id: jid, subject: jid, participants: [] },
      sendMessage: async () => ({ key: { id: `sent_${Date.now()}` } }),
      sendPresenceUpdate: async () => {},
    }) as any;

  // ── 1. Account A connects, caches groups + enables auto-managed group ──────
  const memory = new SQLiteStudentMemory(dbPath);
  await memory.initialize();
  const broadcast = new BroadcastService(memory, { minDelayMs: 0, maxDelayMs: 0 }, { disableAutoFileImport: true });
  const mgr1 = new WhatsAppManagerService({
    authDir,
    statusStoragePath: path.join(tmpDir, 'statuses.json'),
    broadcast,
    adminPhones: [PHONE_A, PHONE_B],
  });

  const sockA = makeMockSocket(PHONE_A, {
    [GROUP_A1]: {
      id: GROUP_A1,
      subject: 'Kooxda Lambarka A - Ganacsiga',
      participants: [{ id: `${PHONE_A}@s.whatsapp.net`, admin: 'superadmin' }],
    },
    [GROUP_A2]: {
      id: GROUP_A2,
      subject: 'Kooxda Lambarka A - Ardayda',
      participants: [{ id: `${PHONE_A}@s.whatsapp.net`, admin: null }],
    },
  });

  mgr1.setSocket(sockA);
  const resA = await mgr1.listParticipatingGroupsDetailed({ forceRefresh: true, isTransportConnected: true });
  assert(resA.groups.length === 2, `Account A sees 2 live groups (got ${resA.groups.length})`);
  await mgr1.enableAutoGroup(GROUP_A1, 'Kooxda Lambarka A - Ganacsiga');
  mgr1.getGroupDmBroadcast().setLastGroupList([
    { jid: GROUP_A1, name: 'Kooxda Lambarka A - Ganacsiga', participantsCount: 1 },
  ]);

  const rawCacheAfterA = JSON.parse(fs.readFileSync(path.join(authDir, 'discovered-groups-cache.json'), 'utf8'));
  assert(rawCacheAfterA?.ownerPhone === PHONE_A, `Disk group cache tags ownerPhone=${PHONE_A}`);

  // ── 2. Switching socket to Account B immediately wipes Account A caches ───
  const sockB = makeMockSocket(PHONE_B, {
    [GROUP_B1]: {
      id: GROUP_B1,
      subject: 'Kooxda Cusub Ee Lambarka B',
      participants: [
        { id: `${PHONE_B}@s.whatsapp.net`, admin: 'superadmin' },
        { id: '252634888001@s.whatsapp.net', admin: null },
      ],
    },
  });

  mgr1.setSocket(sockB);
  assert(
    mgr1.getAutoManagedGroups().length === 0,
    'Switching connected phone clears previous account autoManagedGroups'
  );
  assert(
    mgr1.getGroupDmBroadcast().getGroupByListIndex(1) === null,
    'Switching connected phone clears previous account numeric list shortcut (#1)'
  );

  // Even BEFORE live fetch or if Account B rate-limits on offline cache fallback, A groups must NEVER appear
  const failingSockB = makeMockSocket(PHONE_B, {}, 'rate-overlimit');
  mgr1.setSocket(failingSockB);
  const resBFallback = await mgr1.listParticipatingGroupsDetailed({ forceRefresh: true, isTransportConnected: true });
  assert(
    resBFallback.groups.length === 0,
    `Rate-overlimit after account switch NEVER returns Account A groups (got ${resBFallback.groups.length})`
  );

  // Now live fetch on Account B succeeds: only GROUP_B1 is returned
  mgr1.setSocket(sockB);
  const resBLive = await mgr1.listParticipatingGroupsDetailed({ forceRefresh: true, isTransportConnected: true });
  assert(
    resBLive.groups.length === 1 && resBLive.groups[0].id === GROUP_B1,
    `Live fetch on Account B returns ONLY Account B groups (got ${resBLive.groups.map((g) => g.name).join(', ')})`
  );

  // ── 3. Live refresh returning 0 groups prunes all cached groups ───────────
  const sockBEmpty = makeMockSocket(PHONE_B, {});
  mgr1.setSocket(sockBEmpty);
  const resBEmpty = await mgr1.listParticipatingGroupsDetailed({ forceRefresh: true, isTransportConnected: true });
  assert(
    resBEmpty.groups.length === 0,
    `Live refresh returning 0 groups prunes cached groups cleanly (got ${resBEmpty.groups.length})`
  );

  // Restore sockB for router tests
  mgr1.setSocket(sockB);
  await mgr1.listParticipatingGroupsDetailed({ forceRefresh: true, isTransportConnected: true });

  // ── 4. Router: !group-dir, !group-dir list, !group-dir list groups ────────
  const fakeAI: any = {
    generateResponse: async () => ({ text: 'ok', provider: 'mock' }),
    getQuotaStatus: () => ({ dailyUsed: 0, dailyLimit: 1000 }),
  };
  const testConfig: AppConfig = {
    nodeEnv: 'test',
    gemini: { apiKey: 'test', apiKeys: ['test'], model: 'mock', dailyLimit: 1000, rpmLimit: 60 },
    llamaFallback: { enabled: false, url: '', model: '' },
    messaging: { mode: 'console', groupResponseMode: 'mention_only', prefix: '!cardoso' },
    security: { adminPhoneNumbers: [PHONE_B], allowedGroups: [], webhookVerifyToken: 'tok' },
    database: { path: dbPath, retentionDays: 30, maxContextMessages: 14 },
    server: { port: 3000 },
  };

  const sentMessages: Array<{ chatId: string; text: string; options?: OutgoingMessageOptions }> = [];
  let activeSock = sockB;
  let activeBotPhone = PHONE_B;
  const mockTransport: IMessagingTransport = {
    name: 'mock_console',
    isConnected: true,
    start: async () => {},
    stop: async () => {},
    onMessage: () => {},
    getStatus: () => ({ name: 'mock_console', connected: true, activeChats: 1, lastActivity: null }),
    getBotNumber: () => activeBotPhone,
    getSocket: () => activeSock,
    sendMessage: async (chatId: string, text: string, options?: OutgoingMessageOptions) => {
      sentMessages.push({ chatId, text, options });
      return true;
    },
  };

  const advisorEngine = new StudentAdvisorEngine(memory, fakeAI, { ownerDisplayName: 'Owner' });
  const router = new MessageRouter(
    advisorEngine,
    testConfig,
    new MessageDeduplicator(),
    new RateLimiter(100, 60000),
    memory,
    {
      broadcast,
      whatsappManager: mgr1,
      burstWindowMs: 0,
      enablePingPongGuard: false,
    }
  );

  // Test `!group-dir`
  sentMessages.length = 0;
  await router.handleIncomingMessage(
    {
      id: 'm_gd_1',
      chatId: `${PHONE_B}@s.whatsapp.net`,
      senderId: `${PHONE_B}@s.whatsapp.net`,
      senderPhone: PHONE_B,
      senderName: 'Owner',
      content: '!group-dir',
      isGroup: false,
      isFromMe: true,
      timestamp: new Date(),
    },
    mockTransport
  );
  assert(
    sentMessages.length === 1 &&
      sentMessages[0].text.includes(`+${PHONE_B}`) &&
      sentMessages[0].text.includes('Kooxda Cusub Ee Lambarka B') &&
      !sentMessages[0].text.includes('Kooxda Lambarka A'),
    '!group-dir shows active connected phone (+252634200002) and ONLY Account B groups'
  );

  // Test `!group-dir list groups`
  sentMessages.length = 0;
  await router.handleIncomingMessage(
    {
      id: 'm_gd_2',
      chatId: `${PHONE_B}@s.whatsapp.net`,
      senderId: `${PHONE_B}@s.whatsapp.net`,
      senderPhone: PHONE_B,
      senderName: 'Owner',
      content: '!group-dir list groups',
      isGroup: false,
      isFromMe: true,
      timestamp: new Date(),
    },
    mockTransport
  );
  assert(
    sentMessages.length === 1 && sentMessages[0].text.includes('Kooxda Cusub Ee Lambarka B'),
    '!group-dir list groups lists active groups instead of treating "list groups" as a group name'
  );

  // Non-admin stealth block on `!group-dir`
  sentMessages.length = 0;
  const nonAdminRes = await router.handleIncomingMessage(
    {
      id: 'm_gd_nonadmin',
      chatId: GROUP_B1,
      senderId: '252634999888@s.whatsapp.net',
      senderPhone: '252634999888',
      senderName: 'Stranger',
      content: '!group-dir list',
      isGroup: true,
      isFromMe: false,
      timestamp: new Date(),
    },
    mockTransport
  );
  assert(nonAdminRes.handled && sentMessages.length === 0, 'Non-admin !group-dir stays 100% silent');

  // ── 5. Router live-socket re-sync when transport switched from A -> B ─────
  const staleMgr = new WhatsAppManagerService({
    authDir: path.join(tmpDir, 'auth2'),
    statusStoragePath: path.join(tmpDir, 'statuses2.json'),
    broadcast,
    adminPhones: [PHONE_A, PHONE_B],
  });
  staleMgr.setSocket(sockA);
  await staleMgr.listParticipatingGroupsDetailed({ forceRefresh: true, isTransportConnected: true });

  const router2 = new MessageRouter(
    advisorEngine,
    testConfig,
    new MessageDeduplicator(),
    new RateLimiter(100, 60000),
    memory,
    {
      broadcast,
      whatsappManager: staleMgr,
      burstWindowMs: 0,
      enablePingPongGuard: false,
    }
  );
  activeSock = sockB; // Transport already switched to Phone B!
  activeBotPhone = PHONE_B;
  sentMessages.length = 0;
  await router2.handleIncomingMessage(
    {
      id: 'm_gd_resync',
      chatId: `${PHONE_B}@s.whatsapp.net`,
      senderId: `${PHONE_B}@s.whatsapp.net`,
      senderPhone: PHONE_B,
      senderName: 'Owner',
      content: '!group-dir list',
      isGroup: false,
      isFromMe: true,
      timestamp: new Date(),
    },
    mockTransport
  );
  assert(
    sentMessages.length === 1 &&
      sentMessages[0].text.includes(`+${PHONE_B}`) &&
      sentMessages[0].text.includes('Kooxda Cusub Ee Lambarka B') &&
      !sentMessages[0].text.includes('Kooxda Lambarka A'),
    'Router auto-syncs transport socket onto stale WhatsAppManager and purges Account A groups'
  );

  // ── 6. Pre-fix untagged legacy raw array cache + creds.json protection ────
  const legacyDir = path.join(tmpDir, 'auth-legacy');
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(
    path.join(legacyDir, 'discovered-groups-cache.json'),
    JSON.stringify([
      {
        id: GROUP_A1,
        name: 'Legacy Phone A Group',
        participantsCount: 50,
        isAdmin: true,
        role: 'admin',
        updatedAt: Date.now(),
      },
    ])
  );
  fs.writeFileSync(
    path.join(legacyDir, 'auto-managed-groups.json'),
    JSON.stringify([{ jid: GROUP_A2, name: 'Legacy Auto A2', enabledAt: Date.now() }])
  );
  fs.writeFileSync(path.join(legacyDir, 'creds.json'), JSON.stringify({ me: { id: `${PHONE_B}:1@s.whatsapp.net` } }));

  const legacyMgr = new WhatsAppManagerService({
    authDir: legacyDir,
    statusStoragePath: path.join(tmpDir, 'statuses3.json'),
    broadcast,
    adminPhones: [PHONE_B],
  });
  const legacyOffline = await legacyMgr.listParticipatingGroupsDetailed({
    forceRefresh: false,
    isTransportConnected: false,
  });
  assert(
    !legacyOffline.groups.some((g) => g.id === GROUP_A1 || g.id === GROUP_A2),
    `Untagged legacy caches NEVER leak old account groups offline (got ${legacyOffline.groups.length})`
  );

  // Once live socket connects, legacy autoManaged groups not in Phone B live groups are pruned
  legacyMgr.setSocket(sockB);
  const legacyLive = await legacyMgr.listParticipatingGroupsDetailed({ forceRefresh: true, isTransportConnected: true });
  assert(
    legacyLive.groups.length === 1 && legacyLive.groups[0].id === GROUP_B1 && legacyMgr.getAutoManagedGroups().length === 0,
    'Live fetch prunes legacy untagged auto-managed groups and shows ONLY live Phone B groups'
  );

  // ── 7. unlink resetGroupCachesForNewAccount + Baileys Self-Chat filter ────
  legacyMgr.resetGroupCachesForNewAccount({ clearAutoManaged: false });
  const afterResetOffline = await legacyMgr.listParticipatingGroupsDetailed({
    forceRefresh: false,
    isTransportConnected: false,
  });
  assert(afterResetOffline.groups.length === 0, 'resetGroupCachesForNewAccount clears group list immediately');

  const baileysSrc = fs.readFileSync(path.resolve('src/transports/whatsapp-baileys.ts'), 'utf8');
  assert(
    baileysSrc.includes("lowerText.startsWith('!group-dir')") && baileysSrc.includes('resetGroupCachesForNewAccount'),
    'WhatsAppBaileysTransport recognizes !group-dir self-chat commands and resets group caches on unlink/401'
  );

  // Cleanup
  mgr1.setSocket(null);
  staleMgr.setSocket(null);
  legacyMgr.setSocket(null);
  memory.close();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {}

  console.log(`\n!group-dir Account Scoping Test Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
  process.exit(0);
}

runTests().catch((err) => {
  console.error('Unhandled error in group-dir-account-scoping.test.ts:', err);
  process.exit(1);
});
