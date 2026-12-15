import assert from 'assert';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import vm from 'vm';
import { PassThrough } from 'stream';
import { AppConfig } from '../src/config/env.js';
import { TenantRegistry } from '../src/tenants/tenant-registry.js';
import { TenantManager } from '../src/tenants/tenant-manager.js';
import { CloudSnapshotRow, CloudStateSync, ICloudSnapshotStore } from '../src/tenants/cloud-state-sync.js';
import { SQLiteStudentMemory } from '../src/memory/sqlite-memory.js';
import { ResponseCacheService } from '../src/services/response-cache.service.js';
import { detectInstantGreetingReply } from '../src/advisor/somali-dictionary.js';
import { PromptBuilder } from '../src/advisor/prompt-builder.js';
import { buildSomaliGeographyPromptHint, getSomaliGeographyOverview } from '../src/advisor/somali-geography.js';
import {
  buildStrictReceiptParserPrompt,
  extractMerchantReceivers,
  matchesAllowedReceiver,
  normalizeTix,
  parseReceiptJsonResponse,
  verifyReceiptDeterministically,
} from '../src/advisor/receipt-verifier.js';
import { StudentAdvisorEngine } from '../src/advisor/advisor-engine.js';
import { MessageRouter } from '../src/pipeline/message-router.js';
import { WhatsAppBaileysTransport } from '../src/transports/whatsapp-baileys.js';
import { createStudioServer } from '../src/web/studio-server.js';
import { IMessagingTransport, IncomingMessage, OutgoingMedia } from '../src/transports/transport.interface.js';
import { generateSubscriberGuidePdfBuffer } from '../src/services/user-guide-pdf.service.js';
import { WhatsAppOnboardingService } from '../src/tenants/whatsapp-onboarding.js';

function createTempAppConfig(tempRoot: string): AppConfig {
  return {
    nodeEnv: 'test',
    gemini: {
      apiKey: '',
      apiKeys: [],
      model: 'gemini-2.5-flash',
      dailyLimit: 250,
      rpmLimit: 15,
    },
    llamaFallback: {
      enabled: false,
      url: 'http://localhost:11434',
      model: 'llama3.2:3b',
    },
    messaging: {
      mode: 'console',
      groupResponseMode: 'mention_only',
      prefix: '!ai',
    },
    security: {
      adminPhoneNumbers: ['252634000001'],
      allowedGroups: [],
      webhookVerifyToken: 'test-token',
    },
    database: {
      path: path.join(tempRoot, 'owner.db'),
      retentionDays: 30,
      maxContextMessages: 12,
    },
    server: {
      port: 0,
    },
  };
}

class MemorySnapshotStore implements ICloudSnapshotStore {
  public readonly rows = new Map<string, CloudSnapshotRow>();
  public initialized = false;
  public async initialize(): Promise<void> {
    this.initialized = true;
  }
  public async upsertSnapshot(scopeKey: string, payloadGz: Buffer, updatedAt: number): Promise<void> {
    this.rows.set(scopeKey, { scopeKey, payloadGz: Buffer.from(payloadGz), updatedAt });
  }
  public async listSnapshots(): Promise<CloudSnapshotRow[]> {
    return Array.from(this.rows.values()).map((r) => ({
      scopeKey: r.scopeKey,
      payloadGz: Buffer.from(r.payloadGz),
      updatedAt: r.updatedAt,
    }));
  }
  public async deleteSnapshotsByPrefix(prefix: string): Promise<void> {
    for (const key of Array.from(this.rows.keys())) {
      if (key.startsWith(prefix)) this.rows.delete(key);
    }
  }
  public async close(): Promise<void> {}
}

class MockTransport implements IMessagingTransport {
  public readonly name = 'mock';
  public readonly isConnected = true;
  public sentMessages: Array<{ chatId: string; text: string }> = [];
  public sentMedia: Array<{ chatId: string; media: OutgoingMedia }> = [];
  private handler: ((message: IncomingMessage) => Promise<void>) | null = null;
  public async start(): Promise<void> {}
  public async stop(): Promise<void> {}
  public async sendMessage(chatId: string, text: string): Promise<boolean> {
    this.sentMessages.push({ chatId, text });
    return true;
  }
  public async sendMedia(chatId: string, media: OutgoingMedia): Promise<boolean> {
    this.sentMedia.push({ chatId, media });
    return true;
  }
  public onMessage(h: (message: IncomingMessage) => Promise<void>): void {
    this.handler = h;
  }
  public getStatus() {
    return { name: this.name, connected: this.isConnected, activeChats: 1, lastActivity: Date.now() };
  }
}

async function runTests() {
  console.log('\n🧪 Running Multi-Tenant Commercial SaaS Integration Tests...\n');
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cardoso-mt-test-'));

  let registry: TenantRegistry | null = null;
  let manager: TenantManager | null = null;

  try {
    const config = createTempAppConfig(tempRoot);
    const registryPath = path.join(tempRoot, 'tenants_registry.db');
    registry = new TenantRegistry(registryPath);
    registry.initialize();

    manager = new TenantManager(registry, config, {
      startSockets: false,
      maxActiveTenants: 20,
      expiryCheckIntervalMs: 600_000,
    });
    await manager.initialize();

    // ─── TEST 1: Dual Registration, Promo Codes & Trial Anti-Abuse ──────────
    const signupRes = await manager.registerPublicSignup({
      name: 'Hargeysa Electronics',
      phone: '0634112233',
      category: 'business',
      notes: 'Iibka moobilada iyo laptops',
    });
    assert.strictEqual(signupRes.autoApproved, false, 'Public /join without promo must start pending');
    assert.strictEqual(signupRes.tenant.status, 'pending');
    assert.strictEqual(signupRes.tenant.allowedPhone, '252634112233', 'Phone must normalize 063 -> 25263');
    assert.strictEqual(registry.isTenantActive(signupRes.tenant), false);

    // Approve & start subscriber
    const approved = await manager.approveAndStartTenant(signupRes.tenant.id, {
      planTier: 'trial_free',
      months: 1,
    });
    assert(approved && approved.status === 'active', 'Approved tenant should become active');
    assert.strictEqual(approved!.trialUsed, true);
    assert(approved!.expiresAt && approved!.expiresAt > Date.now());

    // Simulate expiry then block second free trial via promo on same phone
    await manager.runExpirySweep((approved!.expiresAt || Date.now()) + 1000);
    registry.createPromoCode({ code: 'FREE30', planTier: 'trial_free', durationDays: 30, maxUses: 1 });
    await assert.rejects(
      async () => {
        await manager!.registerPublicSignup({
          name: 'Retry Same Number',
          phone: '252634112233',
          category: 'personal',
          promoCode: 'FREE30',
        });
      },
      /horay ayuu u qaatay/i,
      'Same phone must not get a second free trial via promo code'
    );

    // Promo auto-approval for brand new user, then exhaustion on 2nd use
    const promoSignup = await manager.registerPublicSignup({
      name: 'Fardowsa Personal',
      phone: '0634556677',
      category: 'personal',
      promoCode: 'FREE30',
    });
    assert.strictEqual(promoSignup.autoApproved, true);
    assert.strictEqual(promoSignup.tenant.status, 'active');

    await assert.rejects(
      async () => {
        await manager!.registerPublicSignup({
          name: 'Third User',
          phone: '0634998877',
          category: 'education',
          promoCode: 'FREE30',
        });
      },
      /kuraastiisii way dhammaadeen/i
    );

    // Direct Admin Creation starts active immediately
    const directEduCtx = await manager.createAndStartSubscriber({
      name: 'Hargeysa Tech Academy',
      phone: '0634223344',
      category: 'education',
      planTier: 'education',
      months: 1,
    });
    assert.strictEqual(directEduCtx.tenant.status, 'active');
    assert.strictEqual(directEduCtx.tenant.category, 'education');
    console.log('✅ Test 1 passed: Dual registration, trial anti-abuse, promo seats & direct creation.');

    // ─── TEST 2: Strict Multi-Tenant Data, Contact & Cache Isolation ────────
    // Renew Tenant 1 (business) back to active so we have 3 distinct active categories concurrently
    await manager.renewAndRestartTenant(signupRes.tenant.id, 1, 'business');
    const bizCtx = manager.getContext(signupRes.tenant.id)!;
    const persCtx = manager.getContext(promoSignup.tenant.id)!;
    const eduCtx = directEduCtx;

    assert.notStrictEqual(bizCtx.dataDir, persCtx.dataDir);
    assert.notStrictEqual(bizCtx.authDir, persCtx.authDir);

    const bizBotCfg = await bizCtx.memory.getBotConfig();
    const eduBotCfg = await eduCtx.memory.getBotConfig();
    assert(bizBotCfg.knowledgeBase !== eduBotCfg.knowledgeBase, 'Starter templates must differ per category');

    // Add contact only in Business tenant -> must NOT leak into Personal or Education tenants
    bizCtx.broadcast.recordContact('252634888111@s.whatsapp.net', 'Cali Macmiil', false, true);
    assert(bizCtx.broadcast.getStats().total >= 1);
    assert.strictEqual(persCtx.broadcast.getStats().total, 0, 'Personal tenant must have 0 leaked contacts');
    assert.strictEqual(eduCtx.broadcast.getStats().total, 0, 'Education tenant must have 0 leaked contacts');

    // Scoped response cache isolation
    ResponseCacheService.set('qiimaha waa imisa', 'so', 'Business Reply $25', 60_000, bizCtx.tenantId);
    assert.strictEqual(ResponseCacheService.get('qiimaha waa imisa', 'so', bizCtx.tenantId), 'Business Reply $25');
    assert.strictEqual(ResponseCacheService.get('qiimaha waa imisa', 'so', persCtx.tenantId), null);
    console.log('✅ Test 2 passed: Complete multi-tenant DB, template, contact & cache isolation.');

    // ─── TEST 3: Role-Adaptive Persona, People Recognition & Lead Capture ───
    const bizGreeting = detectInstantGreetingReply('asc', {
      userName: 'Axmed Jaamac',
      userGender: 'male',
      roleCategory: 'business',
      businessName: 'Hargeysa Electronics',
    });
    assert(bizGreeting && bizGreeting.includes('Axmed') && bizGreeting.includes('Hargeysa Electronics'));

    const returningPersonalGreeting = detectInstantGreetingReply('asc', {
      userName: 'Hodan',
      userGender: 'female',
      roleCategory: 'personal',
      isReturning: true,
    });
    assert(returningPersonalGreeting === 'Wcs', 'Personal greeting to "asc" must be ultra-short "Wcs"');

    const sysPromptBiz = PromptBuilder.buildSystemInstruction({
      detectedLanguage: 'so',
      roleCategory: 'business',
      savedContactName: 'Maryan Cali',
      isReturningUser: true,
      totalMessagesCount: 7,
      ownerDisplayName: 'Hargeysa Electronics',
    });
    assert(sysPromptBiz.includes('BUSINESS SALES') && sysPromptBiz.includes('Maryan Cali') && sysPromptBiz.includes('<!-- lead:'));

    const sysPromptAway = PromptBuilder.buildSystemInstruction({
      detectedLanguage: 'so',
      roleCategory: 'personal',
      awayMode: true,
      ownerDisplayName: 'Fardowsa',
    });
    assert(sysPromptAway.includes('AWAY MODE ACTIVE'));

    // Lead capture through StudentAdvisorEngine with mocked AI
    const fakeAi: any = {
      generateResponse: async () => ({
        text: 'Mahadsanid walaal Axmed! Dalabkaagii waan diiwaangeliyay.\n<!-- lead: {"category":"order","summary":"2x Saacadood ($30)"} -->',
        provider: 'mock',
        modelUsed: 'mock-flash',
        latencyMs: 5,
      }),
    };
    const leadMem = new SQLiteStudentMemory(path.join(tempRoot, 'lead_capture.db'));
    await leadMem.initialize();
    const leadEngine = new StudentAdvisorEngine(leadMem, fakeAi, {
      cacheScope: 'lead_test',
      tenantCategory: 'business',
      ownerDisplayName: 'Hargeysa Electronics',
    });
    const leadReply = await leadEngine.processMessage({
      rawSenderId: '252634777000@s.whatsapp.net',
      chatId: '252634777000@s.whatsapp.net',
      isGroup: false,
      content: 'Waxaan rabaa inaan dalbado laba saacadood oo madow ah fadlan',
      senderName: 'Axmed',
    });
    assert(!leadReply.replyText.includes('<!-- lead:'), 'Hidden lead tag must be stripped from WhatsApp reply');
    const capturedLeads = await leadMem.getLeads(10);
    assert.strictEqual(capturedLeads.length, 1);
    assert.strictEqual(capturedLeads[0].summary, '2x Saacadood ($30)');
    await leadMem.close();
    console.log('✅ Test 3 passed: People recognition, role behavior, Away Mode & Lead capture verified.');

    // ─── TEST 4: PlanGuard Feature Gating & BYOK Limit Lift ──────────────────
    const gatedCtx = await manager.createAndStartSubscriber({
      name: 'Gated Starter Shop',
      phone: '0634667788',
      category: 'business',
      planTier: 'starter',
      months: 1,
    });
    manager.updateTenantAndRefresh(gatedCtx.tenantId, {
      features: { maxDailyAiCalls: 2, allowStatusPosting: false },
    });
    assert.strictEqual(gatedCtx.planGuard.checkFeature('status_post').allowed, false);
    assert.strictEqual(gatedCtx.planGuard.checkFeature('ai').allowed, true);
    gatedCtx.planGuard.recordUsage('ai');
    gatedCtx.planGuard.recordUsage('ai');
    assert.strictEqual(gatedCtx.planGuard.checkFeature('ai').allowed, false, '3rd AI call must hit daily cap of 2');

    // Bring Own Free Key (BYOK) lifts cap to >= 1400/day
    const afterByok = manager.updateTenantAndRefresh(gatedCtx.tenantId, {
      customGeminiKey: 'AIzaSyTestCustomFreeKey12345',
    });
    assert(afterByok && afterByok.effectiveFeatures.maxDailyAiCalls >= 1400);
    assert.strictEqual(gatedCtx.planGuard.checkFeature('ai').allowed, true);
    console.log('✅ Test 4 passed: PlanGuard feature caps and BYOK free-key upgrade verified.');

    // ─── TEST 5: Expiry Sweep & Renewal Preservation ────────────────────────
    const expSubCtx = await manager.createAndStartSubscriber({
      name: 'Expiry Test Client',
      phone: '0634334455',
      category: 'business',
      planTier: 'business',
      durationDays: 1,
    });
    expSubCtx.broadcast.recordContact('252634123999@s.whatsapp.net', 'Sacdiya', false, true);
    await expSubCtx.memory.recordLead({
      chatId: '252634123999@s.whatsapp.net',
      senderName: 'Sacdiya',
      senderPhone: '252634123999',
      category: 'order',
      summary: '1x Hijab Set',
    });

    const futureMs = Date.now() + 3 * 24 * 60 * 60 * 1000;
    const expiredBatch = await manager.runExpirySweep(futureMs);
    assert(expiredBatch.some((t) => t.id === expSubCtx.tenantId));
    assert.strictEqual(registry.getTenant(expSubCtx.tenantId)?.status, 'expired');

    const mockTr = new MockTransport();
    const dropRes = await expSubCtx.router.handleIncomingMessage(
      {
        id: 'msg_exp_1',
        senderId: '252634123999@s.whatsapp.net',
        chatId: '252634123999@s.whatsapp.net',
        senderName: 'Sacdiya',
        content: 'Asc',
        isGroup: false,
        isMentioned: false,
        isFromMe: false,
        rawTimestamp: Date.now(),
      },
      mockTr
    );
    assert.strictEqual(dropRes.handled, false, 'Expired tenant router must drop incoming messages');

    // Data preserved & restored upon renewal
    await manager.renewAndRestartTenant(expSubCtx.tenantId, 1, 'business');
    assert.strictEqual(registry.getTenant(expSubCtx.tenantId)?.status, 'active');
    assert.strictEqual(expSubCtx.broadcast.getStats().total, 1, 'Contacts preserved across expiry & renewal');
    assert.strictEqual((await expSubCtx.memory.getLeads(10)).length, 1, 'Leads preserved across expiry & renewal');
    console.log('✅ Test 5 passed: Monthly expiry sweep & renewal data preservation verified.');

    // ─── TEST 6: Phone-Number Lock & Pairing Validation ─────────────────────
    assert.strictEqual(WhatsAppBaileysTransport.phonesMatch('252634949642', '0634949642'), true);
    assert.strictEqual(WhatsAppBaileysTransport.phonesMatch('252634949642', '252634111222'), false);
    const lockedTransport = new WhatsAppBaileysTransport({
      authDir: path.join(tempRoot, 'locked_auth'),
      tenantId: 'locked_test',
      allowedPhone: '252634112233',
      allowEnvSessionRestore: false,
    });
    const badPair = await lockedTransport.requestPairingCodeForTenant('252634999999');
    assert.strictEqual(badPair.success, false, 'Pairing request with mismatched phone must be blocked');

    // Verify stale unregistered creds.json (incomplete link attempt) is purged, while paired creds stay intact
    const staleAuthDir = path.join(tempRoot, 'stale_unreg_auth');
    fs.mkdirSync(staleAuthDir, { recursive: true });
    fs.writeFileSync(path.join(staleAuthDir, 'creds.json'), JSON.stringify({ registered: false, me: { id: '252634112233@s.whatsapp.net' } }));
    const staleTr = new WhatsAppBaileysTransport({ authDir: staleAuthDir, tenantId: 'stale_t', allowEnvSessionRestore: false });
    (staleTr as any).purgeUnregisteredAuthDir();
    assert.strictEqual(fs.existsSync(staleAuthDir), false, 'Incomplete unregistered creds.json must be wiped before new pairing');

    const pairedAuthDir = path.join(tempRoot, 'paired_515_auth');
    fs.mkdirSync(pairedAuthDir, { recursive: true });
    fs.writeFileSync(path.join(pairedAuthDir, 'creds.json'), JSON.stringify({ registered: false, account: { details: 'valid' }, me: { id: '252634112233:1@s.whatsapp.net' } }));
    const pairedTr = new WhatsAppBaileysTransport({ authDir: pairedAuthDir, tenantId: 'paired_t', allowEnvSessionRestore: false });
    (pairedTr as any).purgeUnregisteredAuthDir();
    assert.strictEqual(fs.existsSync(path.join(pairedAuthDir, 'creds.json')), true, 'Valid paired session during 515 transition must NOT be wiped');

    // Atomic creds backup & corrupt recovery across restarts
    (pairedTr as any).writeAtomicCredsBackup();
    assert.strictEqual(fs.existsSync(path.join(pairedAuthDir, 'creds.backup.json')), true);
    fs.writeFileSync(path.join(pairedAuthDir, 'creds.json'), '{corrupted_mid_write');
    const recoveredState = (pairedTr as any).readDiskCredsState();
    assert.strictEqual(recoveredState.registered, true, 'Corrupt creds.json must recover cleanly from atomic backup');
    console.log('✅ Test 6 passed: Phone-number lock, creds hygiene & atomic backup recovery verified.');

    // ─── TEST 7: Multi-Admin & Express Studio HTTP API Flow ─────────────────
    const staffAdmin = registry.createAdminUser({
      username: 'sub_admin1',
      password: 'secret_password_99',
      displayName: 'Cabdi Staff',
      phoneNumber: '252634777888',
      role: 'staff_admin',
    });
    assert.strictEqual(staffAdmin.username, 'sub_admin1');
    assert(registry.verifyAdminUser('sub_admin1', 'secret_password_99'));
    assert.strictEqual(registry.verifyAdminUser('sub_admin1', 'wrong'), null);
    assert(registry.getAllActiveAdminPhones(['252634000001']).includes('252634777888'));

    // Per-tenant extra WhatsApp admin check on MessageRouter
    manager.updateTenantAndRefresh(bizCtx.tenantId, { extraAdmins: ['0634555000'] });
    assert.strictEqual(bizCtx.router.isAdmin('252634555000@s.whatsapp.net'), true);

    const ownerCtx = manager.getOwnerContext()!;
    const httpServer = createStudioServer({
      port: 0,
      memory: ownerCtx.memory,
      engine: ownerCtx.engine,
      transport: mockTr,
      config,
      tenantManager: manager,
      studioPasswordOverride: 'owner_master_pass',
    });

    const invokeServer = (
      method: string,
      urlPath: string,
      opts?: { headers?: Record<string, string>; body?: any }
    ): Promise<{ status: number; headers: Record<string, any>; text: string; json: () => any }> => {
      return new Promise((resolve, reject) => {
        const socket: any = new PassThrough();
        socket.remoteAddress = '127.0.0.1';
        const req: any = new http.IncomingMessage(socket);
        req.method = method;
        req.url = urlPath;
        req.headers = {
          host: 'localhost',
          ...Object.fromEntries(Object.entries(opts?.headers || {}).map(([k, v]) => [k.toLowerCase(), v])),
        };

        if (opts?.body !== undefined) {
          const payload = JSON.stringify(opts.body);
          req.headers['content-type'] = 'application/json';
          req.headers['content-length'] = String(Buffer.byteLength(payload));
          req.push(payload);
        }
        req.push(null);

        const res: any = new http.ServerResponse(req);
        const chunks: Buffer[] = [];
        res.write = (chunk: any) => {
          if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
          return true;
        };
        res.end = (chunk?: any) => {
          if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode,
            headers: res.getHeaders(),
            text,
            json: () => JSON.parse(text),
          });
          return res;
        };

        try {
          httpServer.emit('request', req, res);
        } catch (err) {
          reject(err);
        }
      });
    };

    const assertValidHtmlScripts = (html: string, label: string) => {
      const matches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
      assert(matches.length > 0, `${label} must include script block`);
      for (const m of matches) {
        new vm.Script(m[1], { filename: `${label}.js` });
      }
    };

    // Public /join page
    const joinHtml = await invokeServer('GET', '/join');
    assert.strictEqual(joinHtml.status, 200);
    assert(joinHtml.text.includes('CARDOSO') && joinHtml.text.includes('/api/public/join'));
    assert(
      joinHtml.text.includes('id="fields-personal"') &&
      joinHtml.text.includes('id="fields-business"') &&
      joinHtml.text.includes('id="fields-education"') &&
      joinHtml.text.includes('id="bizDeliveryScope"') &&
      joinHtml.text.includes('Labadaba: Magaalada gudaheeda') &&
      joinHtml.text.includes('id="bizCatalogFile"') &&
      joinHtml.text.includes('id="eduCoursesFile"') &&
      joinHtml.text.includes('parseImportedCatalogText') &&
      joinHtml.text.includes('ROLE_UI_META') &&
      joinHtml.text.includes('buildRoleNotes'),
      '/join must render distinct dynamic form blocks, Dual Delivery select & Catalog File Import'
    );
    assert(!joinHtml.text.includes('fonts.googleapis.com'), 'Must not require external fonts');
    assertValidHtmlScripts(joinHtml.text, '/join');

    // Super Admin / page
    const staffAuthHeader = 'Basic ' + Buffer.from('sub_admin1:secret_password_99').toString('base64');
    const adminHtml = await invokeServer('GET', '/', { headers: { Authorization: staffAuthHeader } });
    assert.strictEqual(adminHtml.status, 200);
    assertValidHtmlScripts(adminHtml.text, '/');

    // Public /portal page
    const portalHtml = await invokeServer('GET', '/portal');
    assert.strictEqual(portalHtml.status, 200);
    assertValidHtmlScripts(portalHtml.text, '/portal');

    // Public /api/public/join submission with PIN
    const pubJoinRes = await invokeServer('POST', '/api/public/join', {
      body: {
        name: 'HTTP Web Client',
        phone: '0634121212',
        category: 'personal',
        notes: 'Away responder',
        pin: '4321',
      },
    });
    assert.strictEqual(pubJoinRes.status, 201);
    const pubData: any = pubJoinRes.json();
    assert.strictEqual(pubData.tenant.status, 'pending');
    const webTenantId = pubData.tenant.id;
    const webPortalUrl = pubData.portalUrl;
    const webToken = new URLSearchParams(webPortalUrl.split('?')[1]).get('token')!;

    // Unauthenticated admin access rejected
    const noAuthAdmin = await invokeServer('GET', '/api/admin/tenants');
    assert.strictEqual(noAuthAdmin.status, 401);

    // Staff Admin Basic Auth succeeds
    const authAdminRes = await invokeServer('GET', '/api/admin/tenants', {
      headers: { Authorization: staffAuthHeader },
    });
    assert.strictEqual(authAdminRes.status, 200);

    // Admin approves client via HTTP
    const approveHttpRes = await invokeServer('POST', `/api/admin/tenants/${webTenantId}/approve`, {
      headers: { Authorization: staffAuthHeader },
      body: { planTier: 'trial_free', months: 1 },
    });
    assert.strictEqual(approveHttpRes.status, 200);

    // Client portal rejects wrong token
    const badTokenRes = await invokeServer('GET', `/client/${webTenantId}?token=invalidtoken`);
    assert.strictEqual(badTokenRes.status, 401);

    // Personal client portal omits Business/Pro Leads & API Key/Usage tabs
    const clientPageRes = await invokeServer('GET', `/client/${webTenantId}?token=${encodeURIComponent(webToken)}`);
    assert.strictEqual(clientPageRes.status, 200);
    assert(
      !clientPageRes.text.includes('id="tabBtnLeads"') &&
      !clientPageRes.text.includes('id="tabBtnPlan"') &&
      !clientPageRes.text.includes('Fariimaha &amp; Dalabaadka') &&
      !clientPageRes.text.includes('Free API Key, Admins &amp; Usage'),
      'Personal client portal must hide Leads and Plan tabs'
    );
    assertValidHtmlScripts(clientPageRes.text, '/client/:id');

    // Business client portal includes Leads, Plan tabs, and KB Import button
    const bizPortalRes = await invokeServer('GET', `/client/${bizCtx.tenant.id}?token=${encodeURIComponent(bizCtx.tenant.accessToken)}`);
    assert.strictEqual(bizPortalRes.status, 200);
    assert(
      bizPortalRes.text.includes('id="tabBtnLeads"') &&
      bizPortalRes.text.includes('id="tabBtnPlan"') &&
      bizPortalRes.text.includes('id="clientKbFile"'),
      'Business client portal must display Leads, Plan tabs and Import Xog button'
    );
    assertValidHtmlScripts(bizPortalRes.text, '/client/:id(business)');

    const clientStatusRes = await invokeServer('GET', `/api/client/${webTenantId}/status?token=${encodeURIComponent(webToken)}`);
    const clientStatus: any = clientStatusRes.json();
    assert.strictEqual(clientStatus.isActive, true);

    const saveConfigRes = await invokeServer('POST', `/api/client/${webTenantId}/config?token=${encodeURIComponent(webToken)}`, {
      body: {
        category: 'personal',
        botName: 'Kaaliye Web',
        businessName: 'Axmed HTTP',
        systemRole: 'Personal assistant',
        knowledgeBase: 'Waxaan joogaa Hargeysa.',
      },
    });
    assert.strictEqual(saveConfigRes.status, 200);

    // Returning client /portal login via PIN (wrong fails, right returns portalUrl)
    const badPinRes = await invokeServer('POST', '/api/public/portal-login', {
      body: { phone: '0634121212', pin: '0000' },
    });
    assert.strictEqual(badPinRes.status, 401);

    const okPinRes = await invokeServer('POST', '/api/public/portal-login', {
      body: { phone: '252634121212', pin: '4321' },
    });
    assert.strictEqual(okPinRes.status, 200);
    assert.strictEqual(okPinRes.json().portalUrl, webPortalUrl);

    // Update PIN via Client settings and log in via WhatsApp OTP
    await invokeServer('PUT', `/api/client/${webTenantId}/settings?token=${encodeURIComponent(webToken)}`, {
      body: { pin: '9876' },
    });
    const okNewPin = await invokeServer('POST', '/api/public/portal-login', {
      body: { phone: '0634121212', pin: '9876' },
    });
    assert.strictEqual(okNewPin.status, 200);

    // WhatsApp 6-digit OTP verification flow
    const prevOwnerTransport = ownerCtx.transport;
    (ownerCtx as any).transport = mockTr;
    try {
      mockTr.sentMessages = [];
      const otpReq = await invokeServer('POST', '/api/public/portal-otp/request', {
        body: { phone: '0634121212' },
      });
      assert.strictEqual(otpReq.status, 200);
      assert(mockTr.sentMessages.length === 1);
      const otpCodeMatch = mockTr.sentMessages[0].text.match(/\*(\d{6})\*/);
      assert(otpCodeMatch, 'WhatsApp OTP message must contain 6-digit code');

      const badOtp = await invokeServer('POST', '/api/public/portal-otp/verify', {
        body: { phone: '0634121212', code: '111111' },
      });
      assert.strictEqual(badOtp.status, 401);

      const okOtp = await invokeServer('POST', '/api/public/portal-otp/verify', {
        body: { phone: '0634121212', code: otpCodeMatch![1] },
      });
      assert.strictEqual(okOtp.status, 200);
      assert.strictEqual(okOtp.json().portalUrl, webPortalUrl);
    } finally {
      (ownerCtx as any).transport = prevOwnerTransport;
    }

    // ─── Verification of New Requirements: Admin /portal Login, Privacy, Owner !join, and Notifications ───
    // 1. Admin login via /portal with Phone + PIN
    const adminLoginRes = await invokeServer('POST', '/api/public/portal-login', {
      body: { phone: '0634777888', pin: 'secret_password_99' },
    });
    assert.strictEqual(adminLoginRes.status, 200);
    const adminLoginData = adminLoginRes.json();
    assert.strictEqual(adminLoginData.isAdmin, true);
    assert(adminLoginData.portalUrl.startsWith('/?admin_token=adm_'), 'Admin portalUrl must route to admin dashboard with admin_token');
    const adminToken = adminLoginData.portalUrl.split('admin_token=')[1];

    // 2. Admin dashboard access via admin_token
    const adminDashRes = await invokeServer('GET', adminLoginData.portalUrl);
    assert.strictEqual(adminDashRes.status, 200);
    assert(adminDashRes.text.includes('Cabdi Staff'), 'Admin dashboard HTML must render display name');

    // 3. Subscriber Privacy: verify /api/admin/tenants does NOT leak accessToken for subscribers
    const tenantsApiRes = await invokeServer('GET', '/api/admin/tenants', {
      headers: { 'x-admin-token': adminToken },
    });
    assert.strictEqual(tenantsApiRes.status, 200);
    const tenantsList = tenantsApiRes.json().tenants;
    for (const t of tenantsList) {
      if (t.id !== 'owner') {
        assert.strictEqual(t.accessToken, undefined, `Subscriber ${t.id} accessToken must NEVER be exposed to admin`);
      }
    }

    // 4. Owner !join suppression (AI must not respond when owner types !join)
    const onbService = new WhatsAppOnboardingService(manager);
    const ownerJoinRes = await onbService.handleMessage(
      {
        id: 'msg_owner_join',
        senderId: '252634000001@s.whatsapp.net',
        chatId: '252634000001@s.whatsapp.net',
        content: '!join',
        senderPhone: '252634000001',
        rawTimestamp: Date.now(),
        isGroup: false,
        isMentioned: false,
        isFromMe: false,
      },
      mockTr as any,
      true
    );
    assert.strictEqual(ownerJoinRes.handled, true, '!join must be handled silently for owner');
    assert.strictEqual(ownerJoinRes.reason, '!join ignored for owner/admin');

    // 5. Dashboard / Web Signup notifications sent to BOTH Owner AND Super Admin
    const superAdmin = registry.createAdminUser({
      username: 'super_lead',
      password: 'super_password_123',
      displayName: 'Super Admin Lead',
      phoneNumber: '252634999111',
      role: 'super_admin',
    });
    assert(superAdmin);

    const prevOwnerTrTest = ownerCtx.transport;
    (ownerCtx as any).transport = mockTr;
    try {
      mockTr.sentMessages = [];
      const signupRes = await manager.registerPublicSignup({
        name: 'Garaad Business',
        phone: '0634998877',
        category: 'business',
        notes: 'Testing dashboard signup notifications',
      });
      assert(signupRes.tenant);
      // Verify WhatsApp message sent to Owner
      const notifiedOwner = mockTr.sentMessages.some((m) => m.chatId.includes('252634000001'));
      // Verify WhatsApp message sent to Super Admin
      const notifiedSuperAdmin = mockTr.sentMessages.some((m) => m.chatId.includes('252634999111'));
      assert(notifiedOwner, 'Owner must receive WhatsApp notification of dashboard signup');
      assert(notifiedSuperAdmin, 'Super Admin must receive WhatsApp notification of dashboard signup');
    } finally {
      (ownerCtx as any).transport = prevOwnerTrTest;
    }

    // 6. Strict Per-Admin WhatsApp & Session Isolation (Admin B must NEVER see Owner's or Admin A's connected phone!)
    const ownerLoginRes = await invokeServer('POST', '/api/public/portal-login', {
      body: { phone: 'admin', pin: 'owner_master_pass' },
    });
    assert.strictEqual(ownerLoginRes.status, 200);
    const ownerLoginData = ownerLoginRes.json();
    assert.strictEqual(ownerLoginData.isPrimaryOwner, true);
    assert.strictEqual(ownerLoginData.workspaceTenantId, 'owner');
    const ownerToken = ownerLoginData.portalUrl.split('admin_token=')[1];

    // Wrong password / STUDIO_PASSWORD paired with a sub-admin phone or unknown phone MUST NOT log in as Owner
    const subWithOwnerPass = await invokeServer('POST', '/api/public/portal-login', {
      body: { phone: '0634777888', pin: 'owner_master_pass' },
    });
    assert.strictEqual(subWithOwnerPass.status, 401, 'Sub-admin phone + Owner STUDIO_PASSWORD must be rejected');
    const randomWithOwnerPass = await invokeServer('POST', '/api/public/portal-login', {
      body: { phone: '0634666777', pin: 'owner_master_pass' },
    });
    assert.strictEqual(randomWithOwnerPass.status, 401, 'Unknown phone + Owner STUDIO_PASSWORD must be rejected');

    // Duplicate admin phone number must be rejected
    assert.throws(
      () => registry.createAdminUser({ username: 'dup_phone_adm', password: 'pw1234', displayName: 'Dup', phoneNumber: '0634777888' }),
      /horay ayaa Admin kale/i,
      'Duplicate normalized admin phone number must be rejected'
    );

    // Simulate Owner WhatsApp connected as +252634000001
    const ownerRealTr = ownerCtx.transport as any;
    const origConnected = ownerRealTr?.connected;
    const origGetBotNum = ownerRealTr?.getBotNumber;
    if (ownerRealTr) {
      ownerRealTr.connected = true;
      ownerRealTr.getBotNumber = () => '252634000001';
    }
    try {
      await ownerCtx.memory.saveBotConfig({ botName: 'OWNER BOT ONLY' });

      // Owner sees their own connected number
      const ownerStatus = (await invokeServer('GET', '/api/status', { headers: { 'x-admin-token': ownerToken } })).json();
      assert.strictEqual(ownerStatus.isPrimaryOwner, true);
      assert.strictEqual(ownerStatus.botNumber, '252634000001');
      assert.strictEqual(ownerStatus.isConnected, true);

      // Staff Admin (0634777888) MUST NOT see Owner's connected number or contacts
      assert.strictEqual(adminLoginData.isPrimaryOwner, false);
      assert.strictEqual(adminLoginData.workspaceTenantId, `admin_${staffAdmin.id}`);
      const staffStatus = (await invokeServer('GET', '/api/status', { headers: { 'x-admin-token': adminToken } })).json();
      assert.strictEqual(staffStatus.isPrimaryOwner, false);
      assert.strictEqual(staffStatus.isConnected, false, 'Unpaired secondary admin must see disconnected, not Owner');
      assert.strictEqual(staffStatus.botNumber, null, 'Secondary admin must NEVER see Owner connected phone number');
      assert.strictEqual(staffStatus.adminPhone, '252634777888');
      assert.strictEqual(staffStatus.contacts.total, 0);

      // Stale Owner cookie MUST be overwritten when opening /?admin_token=<staffToken>
      const staleCookieSwap = await invokeServer('GET', adminLoginData.portalUrl, {
        headers: { cookie: `cardoso_admin_session=${ownerToken}` },
      });
      assert.strictEqual(staleCookieSwap.status, 200);
      const setCookieHeader = String(staleCookieSwap.headers['set-cookie'] || '');
      assert(setCookieHeader.includes(adminToken), 'Opening /?admin_token= must overwrite stale previous admin cookie');
      assert(staleCookieSwap.text.includes('My WA') && !staleCookieSwap.text.includes('Owner WA:'), 'Secondary admin UI must use My WA label');
      assert(staleCookieSwap.text.includes('252634777888'), 'Secondary admin pairing input must pre-fill their own phone');
      assertValidHtmlScripts(staleCookieSwap.text, '/(staff_admin)');

      // Staff Admin config is 100% isolated from Owner & Super Admin
      const saveStaffCfg = await invokeServer('POST', '/api/config', {
        headers: { 'x-admin-token': adminToken },
        body: { botName: 'CABDI PRIVATE BOT', voiceSpeaker: 'safa' },
      });
      assert.strictEqual(saveStaffCfg.status, 200);
      const ownerCfgCheck = (await invokeServer('GET', '/api/config', { headers: { 'x-admin-token': ownerToken } })).json();
      assert.strictEqual(ownerCfgCheck.config.botName, 'OWNER BOT ONLY', 'Secondary admin config must NOT overwrite Owner config');

      // Staff Admin cannot pair Owner's phone number
      const crossPairRes = await invokeServer('POST', '/api/owner/pair', {
        headers: { 'x-admin-token': adminToken },
        body: { phone: '252634000001' },
      });
      assert.strictEqual(crossPairRes.status, 400, 'Secondary admin must be blocked from pairing another admin/owner phone');

      // Internal admin workspace must NEVER leak into subscriber directory
      const afterTenants = (await invokeServer('GET', '/api/admin/tenants', { headers: { 'x-admin-token': ownerToken } })).json().tenants;
      assert(!afterTenants.some((t: any) => String(t.id).startsWith('admin_')), 'Admin workspaces must not appear in subscribers list');

      // Staff Admin cannot create admins (403)
      const staffCreateAdm = await invokeServer('POST', '/api/admin/admins', {
        headers: { 'x-admin-token': adminToken },
        body: { username: 'rogue_adm', password: 'pw1234', displayName: 'Rogue' },
      });
      assert.strictEqual(staffCreateAdm.status, 403, 'Staff admin must not be allowed to create admins');

      // Second DB admin (Super Admin) gets their own isolated workspace distinct from Owner and Staff Admin
      const superLoginRes = await invokeServer('POST', '/api/public/portal-login', {
        body: { phone: '252634999111', pin: 'super_password_123' },
      });
      assert.strictEqual(superLoginRes.status, 200);
      const superToken = superLoginRes.json().portalUrl.split('admin_token=')[1];
      const superStatus = (await invokeServer('GET', '/api/status', { headers: { 'x-admin-token': superToken } })).json();
      assert.strictEqual(superStatus.workspaceTenantId, `admin_${superAdmin.id}`);
      assert.strictEqual(superStatus.botNumber, null);
      const superCfg = (await invokeServer('GET', '/api/config', { headers: { 'x-admin-token': superToken } })).json();
      assert.notStrictEqual(superCfg.config.botName, 'CABDI PRIVATE BOT');
      assert.notStrictEqual(superCfg.config.botName, 'OWNER BOT ONLY');

      // Disabling Staff Admin immediately invalidates their active session token
      const disableRes = await invokeServer('PATCH', `/api/admin/admins/${staffAdmin.id}`, {
        headers: { 'x-admin-token': superToken },
        body: { active: false },
      });
      assert.strictEqual(disableRes.status, 200);
      const revokedRes = await invokeServer('GET', '/api/status', { headers: { 'x-admin-token': adminToken } });
      assert.strictEqual(revokedRes.status, 401, 'Disabled admin session token must be revoked immediately');
      // Re-enable for cleanliness
      await invokeServer('PATCH', `/api/admin/admins/${staffAdmin.id}`, {
        headers: { 'x-admin-token': superToken },
        body: { active: true },
      });
    } finally {
      if (ownerRealTr) {
        ownerRealTr.connected = origConnected;
        ownerRealTr.getBotNumber = origGetBotNum;
      }
    }

    console.log('✅ Test 7 passed: Multi-admin Basic Auth, /portal PIN & OTP login, per-admin WhatsApp isolation, and SaaS HTTP endpoints verified.');

    // ─── TEST 8: CloudStateSync ($0 Forever Render Wipe & Restart Recovery) ─────────
    const cloudTempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cardoso-cloud-sync-'));
    const memStore = new MemorySnapshotStore();
    const prevBaileysAuth = process.env.BAILEYS_AUTH_DIR;
    const ownerAuthDir = path.join(cloudTempRoot, 'owner_auth');
    process.env.BAILEYS_AUTH_DIR = ownerAuthDir;

    let cloudRegistryA: TenantRegistry | null = null;
    let cloudManagerA: TenantManager | null = null;
    let cloudRegistryB: TenantRegistry | null = null;
    let cloudManagerB: TenantManager | null = null;
    try {
      const cfg = createTempAppConfig(cloudTempRoot);
      const regPath = path.join(cloudTempRoot, 'tenants_registry.db');

      const syncA = new CloudStateSync({
        store: memStore,
        baseDataDir: cloudTempRoot,
        registryDbPath: regPath,
        ownerDbPath: cfg.database.path,
        ownerAuthDir,
        debounceMs: 30,
      });
      await syncA.initialize();

      cloudRegistryA = new TenantRegistry(regPath);
      cloudRegistryA.initialize();
      cloudManagerA = new TenantManager(cloudRegistryA, cfg, {
        startSockets: false,
        maxActiveTenants: 10,
        expiryCheckIntervalMs: 600_000,
        cloudSync: syncA,
      });
      await cloudManagerA.initialize();

      const khadraCtx = await cloudManagerA.createAndStartSubscriber({
        name: 'Khadra Boutique',
        phone: '252634887766',
        category: 'business',
        planTier: 'starter',
        months: 1,
        pin: '2468',
      });
      await khadraCtx.memory.saveBotConfig({
        botName: 'Khadra Assistant',
        businessName: 'Khadra Boutique',
        systemRole: 'Sales bot',
        knowledgeBase: 'Qiimaha shaadhka waa $15 via Zaad.',
      });
      await khadraCtx.memory.recordLead({
        chatId: '252634998877@s.whatsapp.net',
        senderPhone: '252634998877',
        senderName: 'Farxaan',
        category: 'order',
        summary: '1x Shaadh Madow ($15)',
      });

      // Seed valid registered Baileys auth files for both Owner & Khadra
      fs.mkdirSync(ownerAuthDir, { recursive: true });
      fs.writeFileSync(
        path.join(ownerAuthDir, 'creds.json'),
        JSON.stringify({ registered: true, me: { id: '252634000001:1@s.whatsapp.net' } })
      );
      fs.mkdirSync(khadraCtx.authDir, { recursive: true });
      fs.writeFileSync(
        path.join(khadraCtx.authDir, 'creds.json'),
        JSON.stringify({ registered: true, me: { id: '252634887766:2@s.whatsapp.net' } })
      );
      fs.writeFileSync(
        path.join(khadraCtx.authDir, 'app-state-sync-key-1.json'),
        JSON.stringify({ keyData: 'mock-signal-key' })
      );

      // Flush cleanly via shutdown (simulates Render container stopping before redeploy)
      await cloudManagerA.shutdown();
      cloudManagerA = null;
      cloudRegistryA.close();
      cloudRegistryA = null;

      assert(memStore.rows.has('registry'), 'Cloud DB must store registry snapshot');
      assert(memStore.rows.has(`tenant:${khadraCtx.tenantId}:db`), 'Cloud DB must store subscriber SQLite DB');
      assert(memStore.rows.has(`tenant:${khadraCtx.tenantId}:auth`), 'Cloud DB must store subscriber registered auth bundle');
      assert(memStore.rows.has('tenant:owner:auth'), 'Cloud DB must store owner registered auth bundle');

      // Simulate complete Render container filesystem wipe!
      fs.rmSync(cloudTempRoot, { recursive: true, force: true });
      fs.mkdirSync(cloudTempRoot, { recursive: true });
      assert(!fs.existsSync(regPath), 'Local registry.db must be wiped before restore test');

      // New container boot restores state BEFORE opening SQLite / Baileys
      const syncB = new CloudStateSync({
        store: memStore,
        baseDataDir: cloudTempRoot,
        registryDbPath: regPath,
        ownerDbPath: cfg.database.path,
        ownerAuthDir,
        debounceMs: 30,
      });
      await syncB.initialize();
      const restored = await syncB.restoreAllIfMissing();
      assert(restored.restoredCount >= 4, `Expected >=4 restored snapshots, got ${restored.restoredCount}`);

      cloudRegistryB = new TenantRegistry(regPath);
      cloudRegistryB.initialize();
      cloudManagerB = new TenantManager(cloudRegistryB, cfg, {
        startSockets: false,
        maxActiveTenants: 10,
        expiryCheckIntervalMs: 600_000,
        cloudSync: syncB,
      });
      await cloudManagerB.initialize();

      // Verify subscriber record + PIN + SQLite knowledge + Leads + WhatsApp auth files all survived!
      const pinCheck = cloudRegistryB.verifyTenantPin('252634887766', '2468');
      assert(pinCheck && pinCheck.id === khadraCtx.tenantId, 'Restored subscriber must keep exact ID and PIN');

      const restoredCtx = cloudManagerB.getContext(khadraCtx.tenantId);
      assert(restoredCtx, 'Restored active subscriber must mount automatically');
      const restoredCfg = await restoredCtx!.memory.getBotConfig();
      assert(restoredCfg.knowledgeBase.includes('$15 via Zaad'), 'Restored subscriber knowledge base must survive wipe');
      const restoredLeads = await restoredCtx!.memory.getLeads(10);
      assert.strictEqual(restoredLeads.length, 1, 'Restored subscriber leads must survive wipe');
      assert.strictEqual(restoredLeads[0].senderName, 'Farxaan');

      assert(fs.existsSync(path.join(ownerAuthDir, 'creds.json')), 'Owner WhatsApp creds.json must be restored');
      const khadraCredsRaw = fs.readFileSync(path.join(restoredCtx!.authDir, 'creds.json'), 'utf8');
      assert.strictEqual(JSON.parse(khadraCredsRaw).registered, true, 'Subscriber registered WhatsApp creds.json must be restored');
      assert(
        fs.existsSync(path.join(restoredCtx!.authDir, 'app-state-sync-key-1.json')),
        'Subscriber Signal key bundle files must be restored'
      );

      // Verify explicit unlink deletes cloud auth snapshot so unlinked WhatsApp does not ghost-restore
      await cloudManagerB.unlinkTenantSession(khadraCtx.tenantId);
      assert(!memStore.rows.has(`tenant:${khadraCtx.tenantId}:auth`), 'Explicit unlink must remove cloud auth snapshot');

      console.log('✅ Test 8 passed: CloudStateSync full container wipe recovery (registry, PINs, leads, KB & WhatsApp auth) verified!');
    } finally {
      if (cloudManagerA) await cloudManagerA.shutdown().catch(() => {});
      if (cloudRegistryA) cloudRegistryA.close();
      if (cloudManagerB) await cloudManagerB.shutdown().catch(() => {});
      if (cloudRegistryB) cloudRegistryB.close();
      if (prevBaileysAuth === undefined) delete process.env.BAILEYS_AUTH_DIR;
      else process.env.BAILEYS_AUTH_DIR = prevBaileysAuth;
      try {
        fs.rmSync(cloudTempRoot, { recursive: true, force: true });
      } catch {}
    }

    // ─── TEST 9: Somali Cities & Districts Knowledge + Catalog Importer ──────
    const overview = getSomaliGeographyOverview();
    assert(
      overview.includes('Hargeysa') &&
      overview.includes('Burco') &&
      overview.includes('Muqdisho') &&
      overview.includes('Boosaaso') &&
      overview.includes('Garoowe') &&
      overview.includes('Baydhabo') &&
      overview.includes('Kismaayo') &&
      overview.includes('Jabuuti') &&
      overview.includes('Jigjiga'),
      'Geography overview must cover all major Somali cities across regions'
    );

    const hargHint = buildSomaliGeographyPromptHint('Asc xaafadda 26 June ma keentaan?', 'Goobta: Hargeysa');
    assert(
      hargHint && hargHint.includes('Hargeysa') && hargHint.includes('26 June') && hargHint.includes('Jigjiga Yar'),
      'Must map 26 June neighborhood cleanly to Hargeysa and list sibling districts'
    );

    const burcoHint = buildSomaliGeographyPromptHint('Dalab waxaan u rabaa Lixle iyo Faarax Oomaar');
    assert(burcoHint && burcoHint.includes('Burco') && burcoHint.includes('Lixle'), 'Must map Lixle cleanly to Burco');

    const mogHint = buildSomaliGeographyPromptHint('Waxaan joogaa KM4 iyo Suuq Bacaad');
    assert(
      mogHint && mogHint.includes('Muqdisho') && mogHint.includes('Hodan') && mogHint.includes('Yaqshiid'),
      'Must map KM4 and Suuq Bacaad to Muqdisho districts'
    );

    const sharedDistrictHint = buildSomaliGeographyPromptHint('Waxaan joogaa Hodan');
    assert(
      sharedDistrictHint && sharedDistrictHint.includes('multiple cities') && sharedDistrictHint.includes('Muqdisho') && sharedDistrictHint.includes('Burco'),
      'Must disambiguate shared district names like Hodan across Somali cities'
    );

    const enrichedLocPrompt = PromptBuilder.enrichUserPrompt('Asc New Bosaso delivery ma jirtaa?', 'so', 'Boosaaso');
    assert(enrichedLocPrompt.includes('Boosaaso') && enrichedLocPrompt.includes('New Bosaso'), 'enrichUserPrompt must inject Somali geography reference');

    // Execute rendered COMMON_CLIENT_JS parseImportedCatalogText via vm
    const joinScriptMatch = joinHtml.text.match(/<script>([\s\S]*?)<\/script>/i);
    assert(joinScriptMatch, 'join script needed for importer runtime check');
    const vmCtx: any = {
      window: {},
      addEventListener: () => {},
      document: {
        getElementById: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {},
      },
      fetch: async () => ({ ok: true, json: async () => ({}) }),
      navigator: { clipboard: { writeText: async () => {} } },
      setTimeout,
      clearTimeout,
    };
    vmCtx.window = vmCtx;
    vm.runInNewContext(joinScriptMatch![1], vmCtx);

    const csvParsed = vmCtx.parseImportedCatalogText('Alaabta,Qiimaha,Faahfaahin\nShaadh Casri ah,$15,Midab Madow\nKabo Sport,$28,Size 42', 'alaab.csv');
    assert.strictEqual(csvParsed.count, 2);
    assert(csvParsed.formatted.includes('Shaadh Casri ah — $15 (Midab Madow)'));

    const jsonParsed = vmCtx.parseImportedCatalogText('[{"name":"Baati","price":"$12","description":"Bombaay"},{"name":"Hijab","price":"$8"}]', 'catalog.json');
    assert.strictEqual(jsonParsed.count, 2);
    assert(jsonParsed.formatted.includes('- Baati — $12 (Bombaay)') && jsonParsed.formatted.includes('- Hijab — $8'));

    console.log('✅ Test 9 passed: Somali cities/districts knowledge, disambiguation & CSV/JSON catalog importer verified!');

    // ─── TEST 10: Anti-Fraud ZAAD/eDahab Payment Receipt Verification ───────
    const askarReceivers = extractMerchantReceivers(
      'ASKAR STORE',
      'Goobta: Berbera\nZaad: 0634123456 (ASKAR STORE BERBERA)\neDahab Merchant: 69497',
      'Sales Bot'
    );
    assert(askarReceivers.accounts.includes('69497'), 'Must extract merchant short code 69497');
    assert(askarReceivers.accounts.includes('0634123456'), 'Must extract merchant ZAAD number');
    assert(matchesAllowedReceiver('ASKAR STORE BERBERA', null, askarReceivers), 'Exact store branch name must match');
    assert(matchesAllowedReceiver('Somali Customer', '69497', askarReceivers), 'Merchant code 69497 must match');
    assert(!matchesAllowedReceiver('ALI STORE BERBERA', '0634999999', askarReceivers), 'Must NOT spoof ASKAR STORE with generic word STORE or BERBERA');

    const parserPrompt = buildStrictReceiptParserPrompt(
      'ASKAR STORE',
      'Zaad: 0634123456 (ASKAR STORE BERBERA) | eDahab: 69497'
    );
    assert(parserPrompt.includes('SLSH') && parserPrompt.includes('69497') && parserPrompt.includes('ASKAR STORE'));

    // Fraud 1: SLSH 1,000 parsed accurately (never confused as $1,000 USD)
    const slshParsed = parseReceiptJsonResponse(JSON.stringify({
      image_kind: 'PAYMENT_RECEIPT',
      is_valid_receipt: true,
      transaction_type: 'SENT_PAYMENT',
      provider: 'ZAAD',
      tix: 'Tix: 88221144',
      amount: 1000,
      currency: 'SLSH',
      receiver_name: 'ASKAR STORE BERBERA',
      receiver_account: '0634123456',
      sender_name: 'Axmed',
      sender_phone: '0634000111',
      transaction_date_text: '17/11/2026 11:30',
      fraud_flags: ['CURRENCY_SLSH_SHILLING'],
      rejection_reason: null,
    }));
    assert(slshParsed, 'Valid SLSH JSON must parse');
    const slshOutcome = verifyReceiptDeterministically(slshParsed!, askarReceivers, null, null, 'hash_slsh_1');
    assert.strictEqual(slshOutcome.classification, 'verified');
    assert(slshOutcome.advisorGuidanceBlock!.includes('1000 SLSH') && slshOutcome.advisorGuidanceBlock!.includes('NOT US Dollars'));

    // Fraud 2: Wrong Receiver
    const wrongRxParsed = parseReceiptJsonResponse(JSON.stringify({
      image_kind: 'PAYMENT_RECEIPT',
      is_valid_receipt: true,
      transaction_type: 'SENT_PAYMENT',
      provider: 'eDahab',
      tix: 'ED990011',
      amount: 25,
      currency: 'USD',
      receiver_name: 'XASAN MUUSE',
      receiver_account: '0654888777',
      fraud_flags: [],
      rejection_reason: null,
    }))!;
    const wrongRxOutcome = verifyReceiptDeterministically(wrongRxParsed, askarReceivers, null, null, 'hash_wrong_rx');
    assert.strictEqual(wrongRxOutcome.classification, 'rejected');
    assert.strictEqual(wrongRxOutcome.fraudCode, 'WRONG_RECEIVER');

    // Fraud 3: Tampered / Photoshop flag overrides even if AI accidentally sent is_valid_receipt: true
    const editedParsed = parseReceiptJsonResponse(JSON.stringify({
      image_kind: 'PAYMENT_RECEIPT',
      is_valid_receipt: true,
      transaction_type: 'SENT_PAYMENT',
      provider: 'ZAAD',
      tix: '77665544',
      amount: 50,
      currency: 'USD',
      receiver_name: 'ASKAR STORE',
      fraud_flags: ['EDITED_OR_PATCHED'],
      rejection_reason: 'Font mismatch on amount',
    }))!;
    const editedOutcome = verifyReceiptDeterministically(editedParsed, askarReceivers, null, null, 'hash_edit');
    assert.strictEqual(editedOutcome.classification, 'rejected');

    // Fraud 4 & 5: End-to-End AdvisorEngine isolated zero-history inspection + SQLite Replay Fraud Blocker!
    const receiptMem = new SQLiteStudentMemory(path.join(tempRoot, 'receipt_fraud.db'));
    await receiptMem.initialize();
    await receiptMem.saveBotConfig({
      botName: 'ASKAR Bot',
      businessName: 'ASKAR STORE',
      systemRole: 'Sales',
      knowledgeBase: 'Zaad: 0634123456 (ASKAR STORE BERBERA)\neDahab Merchant: 69497\n- Shaadh Casri ah: $15 USD',
    });

    // Seed previous order conversation claiming "$50" to prove Stage-2 receipt check passes history=[]
    const scammerProfile = await receiptMem.getOrCreateStudent('252634555999@s.whatsapp.net');
    await receiptMem.saveMessage({
      studentId: scammerProfile.studentId,
      chatId: '252634555999@s.whatsapp.net',
      role: 'user',
      content: 'Waxaan rabaa alaab $50 ah inaan iibsado',
      languageDetected: 'so',
      timestamp: Date.now() - 10000,
    });

    const seenHistories: number[] = [];
    const mockVisionAi: any = {
      generateResponse: async (_prompt: string, history: any[], opts: any) => {
        if (opts?.responseMimeType === 'application/json') {
          seenHistories.push(history.length);
          return {
            text: JSON.stringify({
              image_kind: 'PAYMENT_RECEIPT',
              is_valid_receipt: true,
              transaction_type: 'SENT_PAYMENT',
              provider: 'ZAAD',
              tix: 'Tix: ASKAR778899',
              amount: 1000,
              currency: 'SLSH',
              receiver_name: 'ASKAR STORE BERBERA',
              receiver_account: '0634123456',
              transaction_date_text: '17/11/2026 12:00',
              fraud_flags: ['CURRENCY_SLSH_SHILLING'],
              rejection_reason: null,
            }),
            provider: 'mock',
            modelUsed: 'mock-vision',
            latencyMs: 5,
          };
        }
        return {
          text: _prompt.includes('REJECTED')
            ? 'Rasiidkan lama aqbalin: horey ayaa loo isticmaalay!'
            : 'Waxaa la helay 1000 SLSH (Tix: ASKAR778899), maaha $15 USD — fadlan dhameystir lacagta.',
          provider: 'mock',
          modelUsed: 'mock-chat',
          latencyMs: 5,
        };
      },
    };

    const fraudEngine = new StudentAdvisorEngine(receiptMem, mockVisionAi, {
      cacheScope: 'receipt_test',
      tenantCategory: 'business',
      ownerDisplayName: 'ASKAR STORE',
    });

    const imgBytes = Buffer.from('fake-zaad-slsh-1000-screenshot-bytes').toString('base64');
    const firstSubmit = await fraudEngine.processMessage({
      rawSenderId: '252634555999@s.whatsapp.net',
      chatId: '252634555999@s.whatsapp.net',
      isGroup: false,
      content: 'Waan soo diray lacagtii',
      media: { type: 'image', mimeType: 'image/jpeg', dataBase64: imgBytes },
    });
    assert.strictEqual(seenHistories[0], 0, 'Stage-2 receipt inspector MUST run with ZERO chat history to prevent order-amount contamination');
    assert(firstSubmit.replyText.includes('1000 SLSH'), 'Reply must reflect exact SLSH amount');

    // Replay attack 1: Exact same screenshot bytes resubmitted by another phone/chat!
    const replaySameImage = await fraudEngine.processMessage({
      rawSenderId: '252634666888@s.whatsapp.net',
      chatId: '252634666888@s.whatsapp.net',
      isGroup: false,
      content: 'Waa kan rasiidkii',
      media: { type: 'image', mimeType: 'image/jpeg', dataBase64: imgBytes },
    });
    assert.strictEqual(seenHistories.length, 1, 'Duplicate screenshot hash must be blocked BEFORE calling Vision AI!');
    assert(replaySameImage.replyText.includes('lama aqbalin'), 'Reused screenshot must be rejected');

    // Replay attack 2: Different screenshot bytes (cropped/re-saved) containing the EXACT same Tix!
    const imgBytesRecropped = Buffer.from('re-cropped-same-tix-askar778899').toString('base64');
    const replaySameTix = await fraudEngine.processMessage({
      rawSenderId: '252634666888@s.whatsapp.net',
      chatId: '252634666888@s.whatsapp.net',
      isGroup: false,
      content: 'Tix cusub waaye kan',
      media: { type: 'image', mimeType: 'image/jpeg', dataBase64: imgBytesRecropped },
    });
    assert(replaySameTix.replyText.includes('lama aqbalin'), 'Same Tix on re-saved screenshot must be blocked by SQLite Tix lock');

    const storedTix = await receiptMem.findReceiptByTix(normalizeTix('Tix: ASKAR778899'));
    assert(storedTix && storedTix.amount === 1000 && storedTix.currency === 'SLSH');

    const auditLeads = await receiptMem.getLeads(10);
    assert(
      auditLeads.some((l) => l.category === 'payment_verified' && l.summary.includes('1000 SLSH')) &&
      auditLeads.some((l) => l.category === 'payment_rejected_fraud' && l.summary.includes('DUPLICATE')),
      'Orders Inbox must record both verified payments and rejected fraud replay attempts'
    );
    await receiptMem.close();
    console.log('✅ Test 10 passed: Anti-fraud ZAAD/eDahab receipt parser (SLSH vs USD, Wrong Receiver, Replay Tix/Hash & Zero-History Isolation) verified!');

    // ─── TEST 11: WhatsApp !join Interactive Form -> !approve -> 8-Char Pairing Code & PDF Guide ───
    const onbTransport = new MockTransport();
    const prevOwnerTr2 = ownerCtx.transport;
    const prevStartSockets = (manager as any).startSockets;
    const prevReqPair = manager.requestPairingCode.bind(manager);
    (ownerCtx as any).transport = onbTransport;

    try {
      let msgSeq = 1;
      const sendWa = async (
        chatId: string,
        senderId: string,
        content: string,
        opts?: { isGroup?: boolean; isFromMe?: boolean; senderPhone?: string }
      ) => {
        return ownerCtx.router.handleIncomingMessage(
          {
            id: `onb-msg-${msgSeq++}-${Date.now()}`,
            chatId,
            senderId,
            senderPhone: opts?.senderPhone,
            senderName: 'Cabdi Cali',
            isGroup: Boolean(opts?.isGroup),
            isFromMe: Boolean(opts?.isFromMe),
            content,
            rawTimestamp: Date.now(),
            isMentioned: false,
          },
          onbTransport
        );
      };

      // Group !join redirects cleanly to DM
      const grpRes = await sendWa('123456@g.us', '252634778899@s.whatsapp.net', '!join', { isGroup: true });
      assert.strictEqual(grpRes.handled, true);
      assert(onbTransport.sentMessages.some((m) => m.chatId === '123456@g.us' && m.text.includes('DM')));

      // Streamlined WhatsApp !join: Personal ONLY, auto-captures sender's WhatsApp phone (via senderPhone / JID),
      // asks ONLY Name + 4-digit PIN, forwards form ONLY to Owner, and tells applicant to wait!
      const applicantLid = '991122334455@lid';
      await sendWa(applicantLid, applicantLid, '!join', { senderPhone: '252634778899' });
      const welcomeStep = onbTransport.sentMessages[onbTransport.sentMessages.length - 1].text;
      assert(
        welcomeStep.includes('Personal') &&
        welcomeStep.includes('+252634778899') &&
        welcomeStep.includes('Magacaaga') &&
        !welcomeStep.includes('Ganacsi') &&
        !welcomeStep.includes('Education'),
        '!join must display Personal ONLY, auto-show sender phone, and ask Name right away'
      );

      // Step 1: User enters Name -> immediately asks ONLY 4-digit numeric PIN (never asks phone/other info!)
      await sendWa(applicantLid, applicantLid, 'Cabdi Cali', { senderPhone: '252634778899' });
      const pinStep = onbTransport.sentMessages[onbTransport.sentMessages.length - 1].text;
      assert(pinStep.includes('4 lambar') && !pinStep.includes('Lambarkaaga'), 'After Name, must ask ONLY 4-digit PIN');

      // Invalid PINs (letters or != 4 digits) are rejected cleanly
      await sendWa(applicantLid, applicantLid, 'abcd', { senderPhone: '252634778899' });
      assert(onbTransport.sentMessages[onbTransport.sentMessages.length - 1].text.includes('4 lambar oo keliya'));

      // Step 2: Valid 4-digit PIN -> submits immediately!
      onbTransport.sentMessages = [];
      await sendWa(applicantLid, applicantLid, '2026', { senderPhone: '252634778899' });
      await new Promise((r) => setTimeout(r, 40)); // allow async notifyAdminsOfPendingSignup

      const personalApplicant = registry.getTenantByPhone('0634778899');
      assert(personalApplicant && personalApplicant.status === 'pending', 'Submitted !join must create pending Personal tenant');
      assert.strictEqual(personalApplicant!.category, 'personal', 'WhatsApp !join must enroll strictly as Personal');
      assert.strictEqual(personalApplicant!.name, 'Cabdi Cali');
      assert.strictEqual(personalApplicant!.applicantChatId, applicantLid);
      assert(registry.verifyTenantPin('0634778899', '2026'), '4-digit PIN must verify cleanly');

      // Applicant is told politely to WAIT for approval
      assert(
        onbTransport.sentMessages.some((m) => m.chatId === applicantLid && m.text.includes('FADLAN SUG') && m.text.includes('sug inta')),
        'Applicant must be told clearly to wait until request is approved'
      );
      // Request form is sent ONLY to primary Owner (252634000001), NOT to staff admin sub_admin1 (252634889900)!
      assert(
        onbTransport.sentMessages.some((m) => m.chatId === '252634000001@s.whatsapp.net' && m.text.includes(`!approve ${personalApplicant!.id}`)),
        'Owner must receive WhatsApp notification with !approve command'
      );
      assert(
        !onbTransport.sentMessages.some((m) => m.chatId === '252634889900@s.whatsapp.net'),
        'WhatsApp !join request form must go ONLY to Owner, NOT staff admins'
      );

      // Admin lists pending requests via !pending
      onbTransport.sentMessages = [];
      await sendWa('252634000001@s.whatsapp.net', '252634000001@s.whatsapp.net', '!pending');
      assert(onbTransport.sentMessages[0].text.includes(personalApplicant!.id));

      // Mock live 8-char pairing code generator for approval verification
      (manager as any).startSockets = true;
      (manager as any).requestPairingCode = async (_id: string, phone?: string) => ({
        success: true,
        code: 'WXYZ1234',
        formattedCode: 'WXYZ-1234',
        phone: phone || '252634778899',
      });

      onbTransport.sentMessages = [];
      onbTransport.sentMedia = [];
      await sendWa('252634000001@s.whatsapp.net', '252634000001@s.whatsapp.net', `!approve ${personalApplicant!.id}`);

      const approvedTenant = registry.getTenant(personalApplicant!.id)!;
      assert.strictEqual(approvedTenant.status, 'active');

      // Verify applicant received 8-character pairing code AND clickable Dashboard link + /portal link
      const approvalMsg = onbTransport.sentMessages.find(
        (m) => m.chatId === applicantLid && m.text.includes('WXYZ-1234')
      );
      assert(
        approvalMsg && approvalMsg.text.includes(`/client/${personalApplicant!.id}`) && approvalMsg.text.includes('/portal'),
        'Approved user must receive 8-char pairing code, Dashboard URL & /portal link'
      );

      // Verify Owner received confirmation including Pairing Code AND subscriber Dashboard URL
      assert(
        onbTransport.sentMessages.some(
          (m) =>
            m.chatId === '252634000001@s.whatsapp.net' &&
            m.text.includes('WXYZ-1234') &&
            m.text.includes(`/client/${personalApplicant!.id}`)
        ),
        'Owner must receive approval confirmation with generated pairing code and Dashboard link'
      );

      // Verify valid %PDF-1.4 document with commands & instructions was sent on WhatsApp!
      const pdfDoc = onbTransport.sentMedia.find(
        (d) => d.chatId === applicantLid && d.media.type === 'document' && d.media.mimeType === 'application/pdf'
      );
      assert(pdfDoc, 'Approved subscriber MUST receive a PDF guide document on WhatsApp');
      const pdfAscii = pdfDoc!.media.dataBuffer.toString('latin1');
      assert(pdfAscii.startsWith('%PDF-1.4') && pdfAscii.includes('%%EOF'), 'Document buffer must be valid PDF-1.4');
      assert(pdfAscii.includes('WXYZ-1234') && pdfAscii.includes('!view on') && pdfAscii.includes('Cabdi Cali'), 'PDF must include pairing code, commands & subscriber name');

      // Verify applicant can re-request fresh 8-char code (!pair) & guide (!pdf) on demand
      onbTransport.sentMessages = [];
      onbTransport.sentMedia = [];
      await sendWa(applicantLid, applicantLid, '!pair', { senderPhone: '252634778899' });
      assert(onbTransport.sentMessages.some((m) => m.chatId === applicantLid && m.text.includes('WXYZ-1234')));

      await sendWa(applicantLid, applicantLid, '!pdf', { senderPhone: '252634778899' });
      assert(onbTransport.sentMedia.some((d) => d.chatId === applicantLid && d.media.type === 'document'));

      // Standalone PDF helper sanity check
      const customPdf = generateSubscriberGuidePdfBuffer({
        subscriberName: 'Test Academy',
        phone: '252634111222',
        category: 'education',
        portalUrl: 'https://example.com/client/1',
        pairingCode: '1234-5678',
      });
      assert(customPdf.length > 1500 && customPdf.toString('latin1').startsWith('%PDF-1.4'));

      console.log('✅ Test 11 passed: WhatsApp !join form, Admin !approve, automatic 8-char Pairing Code & PDF Commands Guide delivery verified!');
    } finally {
      (manager as any).requestPairingCode = prevReqPair;
      (manager as any).startSockets = prevStartSockets;
      (ownerCtx as any).transport = prevOwnerTr2;
    }

    console.log('\n🎉 ALL MULTI-TENANT SAAS TESTS PASSED CLEANLY!\n');
  } finally {
    if (manager) await manager.shutdown().catch(() => {});
    if (registry) registry.close();
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {}
  }
}

runTests().catch((err) => {
  console.error('❌ Multi-tenant test failed:', err);
  process.exit(1);
});

