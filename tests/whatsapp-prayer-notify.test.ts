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
import { IMessagingTransport, OutgoingMessageOptions, OutgoingMediaPayload } from '../src/transports/transport.interface.js';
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
  console.log('RUNNING TEST SUITE: WhatsApp !eedan on/off & 3-Min Drift-Safe Athan Dispatch');
  console.log('========================================');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardoso-wa-prayer-'));
  const authDir = path.join(tmpDir, 'auth');
  const dbPath = path.join(tmpDir, 'test.db');
  fs.mkdirSync(authDir, { recursive: true });

  const OWNER_PHONE = '252634949642';
  const OWNER_JID = `${OWNER_PHONE}@s.whatsapp.net`;

  const memory = new SQLiteStudentMemory(dbPath);
  await memory.initialize();
  const broadcast = new BroadcastService(memory, { minDelayMs: 0, maxDelayMs: 0 }, { disableAutoFileImport: true });
  const waManager = new WhatsAppManagerService({
    authDir,
    statusStoragePath: path.join(tmpDir, 'statuses.json'),
    broadcast,
    adminPhones: [OWNER_PHONE],
  });
  waManager.setBotJid(OWNER_JID);

  const sentTexts: Array<{ chatId: string; text: string }> = [];
  const sentMedia: Array<{ chatId: string; media: OutgoingMediaPayload }> = [];

  const mockTransport: IMessagingTransport = {
    name: 'mock_console',
    isConnected: true,
    start: async () => {},
    stop: async () => {},
    onMessage: () => {},
    getStatus: () => ({ name: 'mock_console', connected: true, activeChats: 1, lastActivity: null }),
    getBotNumber: () => OWNER_PHONE,
    sendMessage: async (chatId: string, text: string, _opts?: OutgoingMessageOptions) => {
      sentTexts.push({ chatId, text });
      return true;
    },
    sendMedia: async (chatId: string, media: OutgoingMediaPayload) => {
      sentMedia.push({ chatId, media });
      return true;
    },
  };

  const fakeAI: any = {
    generateResponse: async () => ({ text: 'ok', provider: 'mock' }),
    getQuotaStatus: () => ({ dailyUsed: 0, dailyLimit: 1000 }),
  };
  const testConfig: AppConfig = {
    nodeEnv: 'test',
    gemini: { apiKey: 'test', apiKeys: ['test'], model: 'mock', dailyLimit: 1000, rpmLimit: 60 },
    llamaFallback: { enabled: false, url: '', model: '' },
    messaging: { mode: 'console', groupResponseMode: 'mention_only', prefix: '!cardoso' },
    security: { adminPhoneNumbers: [OWNER_PHONE], allowedGroups: [], webhookVerifyToken: 'tok' },
    database: { path: dbPath, retentionDays: 30, maxContextMessages: 14 },
    server: { port: 3000 },
  };
  const router = new MessageRouter(
    new StudentAdvisorEngine(memory, fakeAI, { ownerDisplayName: 'Owner' }),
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

  // 1. `!salaad` shows schedule + auto-notification status
  await router.handleIncomingMessage(
    {
      id: 'wa_pr_1',
      chatId: OWNER_JID,
      senderId: OWNER_JID,
      senderPhone: OWNER_PHONE,
      senderName: 'Owner',
      content: '!salaad',
      isGroup: false,
      isFromMe: true,
      timestamp: new Date(),
    },
    mockTransport
  );
  assert(
    sentTexts.length === 1 && sentTexts[0].text.includes('!eedan on'),
    '!salaad displays schedule and explains !eedan on auto-notification toggle'
  );

  // 2. `!eedan on` enables automatic prayer notifications for this chat and persists to disk
  sentTexts.length = 0;
  await router.handleIncomingMessage(
    {
      id: 'wa_pr_2',
      chatId: OWNER_JID,
      senderId: OWNER_JID,
      senderPhone: OWNER_PHONE,
      senderName: 'Owner',
      content: '!eedan on',
      isGroup: false,
      isFromMe: true,
      timestamp: new Date(),
    },
    mockTransport
  );
  assert(
    sentTexts.length === 1 &&
      waManager.isPrayerNotificationsEnabled(OWNER_JID) &&
      sentTexts[0].text.includes('SHIDAN'),
    '!eedan on enables automatic 5-daily prayer notifications for owner chat'
  );

  // Reload from disk in new instance to verify persistence
  const waManager2 = new WhatsAppManagerService({
    authDir,
    statusStoragePath: path.join(tmpDir, 'statuses.json'),
    broadcast,
    adminPhones: [OWNER_PHONE],
  });
  waManager2.setBotJid(OWNER_JID);
  assert(
    waManager2.isPrayerNotificationsEnabled(OWNER_JID),
    '!eedan on preference persists across restarts in prayer-notify-config.json'
  );

  // 3. Sweep at 11:58 EAT (1 min late due to timer jitter for Dec 11:57 Duhur) still sends once!
  sentTexts.length = 0;
  sentMedia.length = 0;
  const decDhuhrLateTick = new Date('2026-12-04T08:58:00.000Z'); // 11:58 EAT (Duhur is 11:57)
  const sent1 = await waManager2.runPrayerNotificationSweep(mockTransport, decDhuhrLateTick);
  assert(
    sent1 === 1 && sentTexts.length === 1 && sentMedia.length >= 1,
    `Drift-safe sweep dispatches prayer reminder + voice Athan inside 3-min grace window (sent=${sent1}, media=${sentMedia.length})`
  );

  // Second sweep in same minute stays deduplicated
  const sent2 = await waManager2.runPrayerNotificationSweep(mockTransport, decDhuhrLateTick);
  assert(sent2 === 0, 'Duplicate sweep in same prayer window sends 0 duplicates');

  // 4. Non-admin cannot toggle `!eedan off` in a group
  const GRP = '120363999111@g.us';
  waManager.enablePrayerNotifications(GRP);
  await router.handleIncomingMessage(
    {
      id: 'wa_pr_3',
      chatId: GRP,
      senderId: '252634888999@s.whatsapp.net',
      senderPhone: '252634888999',
      senderName: 'Member',
      content: '!eedan off',
      isGroup: true,
      isFromMe: false,
      timestamp: new Date(),
    },
    mockTransport
  );
  assert(waManager.isPrayerNotificationsEnabled(GRP), 'Non-admin cannot disable group auto-Athan via !eedan off');

  // 5. `!eedan off` by owner disables cleanly
  sentTexts.length = 0;
  await router.handleIncomingMessage(
    {
      id: 'wa_pr_4',
      chatId: OWNER_JID,
      senderId: OWNER_JID,
      senderPhone: OWNER_PHONE,
      senderName: 'Owner',
      content: '!eedan off',
      isGroup: false,
      isFromMe: true,
      timestamp: new Date(),
    },
    mockTransport
  );
  assert(!waManager.isPrayerNotificationsEnabled(OWNER_JID), '!eedan off disables automatic prayer notifications');

  waManager.setSocket(null);
  waManager2.setSocket(null);
  memory.close();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {}

  console.log(`\nWhatsApp Prayer Notify Test Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
  process.exit(0);
}

runTests().catch((err) => {
  console.error('Unhandled error in whatsapp-prayer-notify.test.ts:', err);
  process.exit(1);
});
