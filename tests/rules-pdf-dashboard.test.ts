import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { PassThrough } from 'stream';
import {
  COMMAND_CATEGORIES,
  PLATFORM_RULES,
  getAllCommandsFlat,
  getCommandsCatalogSummary,
} from '../src/services/commands-catalog.js';
import { generateMasterRulesAndCommandsPdfBuffer } from '../src/services/user-guide-pdf.service.js';
import { renderAdminDashboardHTML } from '../src/web/views/admin-page.js';
import { renderClientPortalHTML } from '../src/web/views/client-page.js';
import { renderRulesStandalonePageHTML } from '../src/web/views/rules-section.js';
import { WhatsAppManagerService } from '../src/services/whatsapp-manager.service.js';
import { MessageRouter } from '../src/pipeline/message-router.js';
import { StudentAdvisorEngine } from '../src/advisor/advisor-engine.js';
import { RateLimiter } from '../src/pipeline/rate-limiter.js';
import { MessageDeduplicator } from '../src/pipeline/deduplicator.js';
import { SQLiteStudentMemory } from '../src/memory/sqlite-memory.js';
import { IMessagingTransport, OutgoingMedia, OutgoingMessageOptions } from '../src/transports/transport.interface.js';
import { AppConfig } from '../src/config/env.js';
import { createStudioServer } from '../src/web/studio-server.js';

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

function invokeServer(
  server: http.Server,
  urlPath: string
): Promise<{ status: number; headers: Record<string, any>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const socket: any = new PassThrough();
    socket.remoteAddress = '127.0.0.1';
    const req: any = new http.IncomingMessage(socket);
    req.method = 'GET';
    req.url = urlPath;
    req.headers = { host: 'localhost' };
    req.push(null);

    const res: any = new http.ServerResponse(req);
    const chunks: Buffer[] = [];
    res.write = (chunk: any) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      return true;
    };
    res.end = (chunk?: any) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      resolve({ status: res.statusCode, headers: res.getHeaders(), body: Buffer.concat(chunks) });
      return res;
    };
    try {
      server.emit('request', req, res);
    } catch (err) {
      reject(err);
    }
  });
}

async function runRulesPdfDashboardTests() {
  console.log('\n========================================');
  console.log('RUNNING TEST SUITE: All Commands Catalog, Complete PDF, !rules & Responsive Dashboard');
  console.log('========================================');

  // ── 1. Master Commands & Rules Catalog Completeness ───────────────────────
  const summary = getCommandsCatalogSummary();
  const flat = getAllCommandsFlat();
  const allCmdBlob = flat.map((c) => `${c.cmd} ${c.desc} ${c.example}`).join('\n').toLowerCase();

  assert(PLATFORM_RULES.length >= 6, `Has comprehensive platform rules (${PLATFORM_RULES.length} rules)`);
  assert(COMMAND_CATEGORIES.length >= 8, `Has organized command categories (${COMMAND_CATEGORIES.length} categories)`);
  assert(summary.totalCommands >= 55, `Includes complete command inventory (${summary.totalCommands} commands)`);

  const mustHaveCommands = [
    '!rules',
    '!dir-group',
    '!jooji-group',
    '1jooji-group',
    '!off group',
    '!on group',
    '!podcast',
    '!info',
    '!view on',
    '!status',
    '!status-ai',
    '!statusviews',
    '!deletestatus',
    '!link on',
    '!fariin',
    '!barasho',
    '!contacts',
    '!bclist',
    '!maamul on',
    '!tagall',
    '!kick',
    '!add',
    '!promote',
    '!demote',
    '!mute',
    '!unmute',
    '!poll',
    '!curfew',
    '!ghost',
    '!autoadd',
    '!schedule',
    '!leaderboard',
    '!inactive',
    '!cod',
    '@cod',
    '@sawir',
    '!transcribe',
    '!code js',
    '!reply',
    '!autoreply add',
    '!reject all',
    '!setname',
    '!save',
    '!block',
    '!delete',
    '!salaad',
    '!views',
    '!join',
    '!pair',
    '!approve',
    '@cardoso',
    '!tirtir',
  ];
  for (const key of mustHaveCommands) {
    assert(allCmdBlob.includes(key), `Catalog includes command: ${key}`);
  }

  // ── 2. PDF Buffer Generation & Content Verification ───────────────────────
  const pdfBuf = generateMasterRulesAndCommandsPdfBuffer({
    subscriberName: 'Maxamed Daahir',
    phone: '252634949642',
    category: 'business',
    portalUrl: 'https://example.com/rules',
  });
  const pdfLatin = pdfBuf.toString('latin1');
  assert(pdfLatin.startsWith('%PDF-1.4'), 'PDF starts with valid %PDF-1.4 header');
  assert(pdfLatin.trim().endsWith('%%EOF'), 'PDF ends with valid %%EOF marker');
  assert(pdfBuf.length > 15000, `PDF contains rich multi-page rules & commands content (${pdfBuf.length} bytes)`);
  for (const token of ['!dir-group', '!jooji-group', '!off group', '!rules', '!podcast', '!maamul', '!salaad', '!fariin', 'ANTI-BAN', 'HUMAN STEALTH']) {
    assert(pdfLatin.includes(token), `Generated PDF embeds "${token}"`);
  }

  // ── 3. WhatsApp `!rules` Command Delivers PDF via MessageRouter ───────────
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardoso-rules-pdf-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const authDir = path.join(tmpDir, 'auth');
  fs.mkdirSync(authDir, { recursive: true });

  const memory = new SQLiteStudentMemory(dbPath);
  await memory.initialize();

  const BOT_PHONE = '252634949642';
  const OWNER_DM = `${BOT_PHONE}@s.whatsapp.net`;
  const waManager = new WhatsAppManagerService({
    authDir,
    statusStoragePath: path.join(tmpDir, 'statuses.json'),
    adminPhones: [BOT_PHONE],
  });
  waManager.setBotJid(`${BOT_PHONE}@s.whatsapp.net`);

  const fakeAI: any = {
    generateResponse: async () => ({ text: 'ok', provider: 'mock' }),
    getQuotaStatus: () => ({ dailyUsed: 0, dailyLimit: 1000 }),
  };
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

  const sentMedia: Array<{ chatId: string; media: OutgoingMedia }> = [];
  const sentTexts: Array<{ chatId: string; text: string }> = [];
  const mockTransport: IMessagingTransport = {
    name: 'mock_whatsapp',
    isConnected: true,
    start: async () => {},
    stop: async () => {},
    onMessage: () => {},
    getStatus: () => ({ name: 'mock_whatsapp', connected: true, activeChats: 1, lastActivity: null }),
    getBotNumber: () => BOT_PHONE,
    sendMessage: async (chatId: string, text: string, _opts?: OutgoingMessageOptions) => {
      sentTexts.push({ chatId, text });
      return true;
    },
    sendMedia: async (chatId: string, media: OutgoingMedia) => {
      sentMedia.push({ chatId, media });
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
      publicBaseUrl: 'https://cardoso.example.com',
    }
  );

  // 3a. `!rules` in Private DM -> sends PDF document!
  sentMedia.length = 0;
  const rRulesDm = await router.handleIncomingMessage(
    {
      id: 'rules_dm_1',
      senderId: '252634111222@s.whatsapp.net',
      senderName: 'Cali',
      chatId: '252634111222@s.whatsapp.net',
      isGroup: false,
      content: '!rules',
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  assert(
    rRulesDm.handled &&
      sentMedia.length === 1 &&
      sentMedia[0].media.type === 'document' &&
      sentMedia[0].media.mimeType === 'application/pdf' &&
      sentMedia[0].media.dataBuffer.toString('latin1').startsWith('%PDF-1.4'),
    '!rules in Private DM sends complete Rules & Commands PDF attachment'
  );

  // 3b. `!rules` from Owner Self-Chat -> sends PDF document!
  sentMedia.length = 0;
  const rRulesSelf = await router.handleIncomingMessage(
    {
      id: 'rules_self_1',
      senderId: OWNER_DM,
      chatId: OWNER_DM,
      isGroup: false,
      isFromMe: true,
      content: '!rules',
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  assert(rRulesSelf.handled && sentMedia.length === 1 && sentMedia[0].media.mimeType === 'application/pdf', '!rules in Owner Self-Chat sends PDF');

  // 3c. `!rules` in a NON-auto-managed group -> sends PDF document!
  sentMedia.length = 0;
  const rRulesGrp = await router.handleIncomingMessage(
    {
      id: 'rules_grp_1',
      senderId: OWNER_DM,
      chatId: '120363000555@g.us',
      isGroup: true,
      isFromMe: true,
      content: '!rules',
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  assert(rRulesGrp.handled && sentMedia.length === 1 && sentMedia[0].media.mimeType === 'application/pdf', '!rules in non-governed group sends PDF');

  // ── 4. Web Dashboards Responsive Rules & Commands UI ──────────────────────
  const adminHtml = renderAdminDashboardHTML('Maxamed Admin');
  assert(adminHtml.includes("switchAdminTab('rules', this)"), 'Admin Dashboard has Rules & Amarrada tab button');
  assert(adminHtml.includes('id="admin-tab-rules"'), 'Admin Dashboard renders Rules & Amarrada tab pane');
  assert(adminHtml.includes('/api/rules/pdf'), 'Admin Dashboard has direct PDF download button');
  assert(adminHtml.includes('!dir-group') && adminHtml.includes('!off group') && adminHtml.includes('!rules'), 'Admin Dashboard displays all new & old commands');
  assert(adminHtml.includes('@media (max-width: 768px)') && adminHtml.includes('.rules-grid') && adminHtml.includes('.cmd-grid'), 'Admin Dashboard includes responsive modern CSS');

  const clientPersonalHtml = renderClientPortalHTML('tenant_1', 'tok_abc', 'personal');
  assert(clientPersonalHtml.includes("switchTab('rules', this)") && clientPersonalHtml.includes('id="tab-rules"'), 'Personal Client Dashboard includes Rules & Amarrada tab');
  assert(clientPersonalHtml.includes('/api/rules/pdf?tenant=tenant_1&amp;token=tok_abc'), 'Client Dashboard PDF link is personalized with tenant & token');

  const clientBizHtml = renderClientPortalHTML('tenant_2', 'tok_xyz', 'business');
  assert(clientBizHtml.includes("switchTab('rules', this)") && clientBizHtml.includes('!dir-group'), 'Business Client Dashboard includes Rules & Amarrada tab');

  const standaloneHtml = renderRulesStandalonePageHTML();
  assert(standaloneHtml.includes('Xeerarka Rasmiga ah') && standaloneHtml.includes('__rulesFilter'), 'Standalone /rules page renders interactive search & filter UI');

  // ── 5. Live HTTP Endpoints (/rules, /api/rules/catalog, /api/rules/pdf) ───
  const server = createStudioServer({
    port: 0,
    memory,
    engine,
    transport: mockTransport,
    config: testConfig,
  });

  try {
    const resPage = await invokeServer(server, '/rules');
    assert(resPage.status === 200 && resPage.body.toString('utf8').includes('!dir-group'), 'GET /rules returns 200 responsive HTML page');

    const resCatalog = await invokeServer(server, '/api/rules/catalog');
    const catalogJson = JSON.parse(resCatalog.body.toString('utf8'));
    assert(
      resCatalog.status === 200 && catalogJson.status === 'ok' && catalogJson.summary.totalCommands >= 55,
      `GET /api/rules/catalog returns 200 JSON (${catalogJson.summary?.totalCommands} commands)`
    );

    const resPdf = await invokeServer(server, '/api/rules/pdf');
    assert(
      resPdf.status === 200 &&
        String(resPdf.headers['content-type'] || '').includes('application/pdf') &&
        resPdf.body.toString('latin1').startsWith('%PDF-1.4'),
      `GET /api/rules/pdf streams valid application/pdf (${resPdf.body.length} bytes)`
    );
  } finally {
    server.close();
  }

  // Cleanup
  waManager.setSocket(null);
  memory.close();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {}

  console.log(`\nRules, PDF & Responsive Dashboard Test Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
  process.exit(0);
}

runRulesPdfDashboardTests().catch((err) => {
  console.error('Unhandled error in rules-pdf-dashboard.test.ts:', err);
  process.exit(1);
});
