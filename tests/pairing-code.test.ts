import fs from 'fs';
import os from 'os';
import path from 'path';
import { normalizePairingPhone, normalizePhoneNumber } from '../src/services/broadcast.service.js';
import { WhatsAppBaileysTransport } from '../src/transports/whatsapp-baileys.js';
import { WhatsAppManagerService } from '../src/services/whatsapp-manager.service.js';
import { renderClientPortalHTML } from '../src/web/views/client-page.js';
import { renderAdminDashboardHTML } from '../src/web/views/admin-page.js';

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

async function runPairingCodeTests() {
  console.log('\n========================================');
  console.log('RUNNING TEST SUITE: Web Pairing Code Reliability & Recovery');
  console.log('========================================');

  // ── 1. Pairing Phone Number Normalization (fixes stray trunk 0, 077, 00252) ─
  assert(normalizePairingPhone('+252 063 494 9642') === '252634949642', 'Strips accidental trunk 0 after +252 (+252 063...)');
  assert(normalizePairingPhone('00252634949642') === '252634949642', 'Strips 00 international prefix (00252...)');
  assert(normalizePairingPhone('0770123456') === '252770123456', 'Normalizes Somali Somtel/Hormuud 077 local number');
  assert(normalizePairingPhone('0634949642') === '252634949642', 'Normalizes Somali 063 local number');
  assert(normalizePairingPhone('634949642') === '252634949642', 'Normalizes bare 9-digit Somali 63... number');
  assert(normalizePairingPhone('+254 0712 345 678') === '254712345678', 'Strips accidental trunk 0 after +254 (Kenya)');
  assert(normalizePairingPhone('+251 0911 223 344') === '251911223344', 'Strips accidental trunk 0 after +251 (Ethiopia)');
  assert(normalizePhoneNumber('2520634949642') === '252634949642', 'normalizePhoneNumber cleans stray trunk 0 cleanly');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardoso-pair-test-'));

  try {
    // ── 2. Stale Disconnected Creds Auto-Recovery (no dead-end lockout!) ────
    const authDir1 = path.join(tmpDir, 'auth-stale');
    fs.mkdirSync(authDir1, { recursive: true });
    // Simulate a broken prior registered session on disk while disconnected!
    fs.writeFileSync(
      path.join(authDir1, 'creds.json'),
      JSON.stringify({ registered: true, account: { details: 'stale-old-session' } }),
      'utf8'
    );
    fs.writeFileSync(path.join(authDir1, 'session-12345.json'), '{}', 'utf8');
    // Config & active poll files that MUST be preserved!
    fs.writeFileSync(path.join(authDir1, 'bot-control-config.json'), '{"aiEnabled":true}', 'utf8');
    fs.writeFileSync(path.join(authDir1, 'poll-quiz-sessions.json'), '{"version":1}', 'utf8');

    const waMgr1 = new WhatsAppManagerService({
      authDir: authDir1,
      statusStoragePath: path.join(tmpDir, 's1.json'),
    });
    const transport1 = new WhatsAppBaileysTransport({
      authDir: authDir1,
      tenantId: 'sub_stale_test',
      allowedPhone: '252634949642',
      whatsappManager: waMgr1,
      autoSyncContactsOnEmpty: false,
      allowEnvSessionRestore: false,
    });

    let startCount1 = 0;
    let skipEnvRestoreSeen = false;
    (transport1 as any).start = async (opts?: any) => {
      startCount1++;
      skipEnvRestoreSeen = Boolean(opts?.skipEnvRestore);
      (transport1 as any).socket = {
        ev: { removeAllListeners: () => {} },
        end: () => {},
        requestPairingCode: async (digits: string) => {
          assert(digits === '252634949642', `Passes clean E.164 digits to Baileys (got "${digits}")`);
          return 'ABCD1234';
        },
      };
      transport1.currentQR = 'mock-qr-ref-ready';
    };

    const staleRes = await transport1.requestPairingCodeForTenant('+252 063 494 9642');
    assert(
      staleRes.success && staleRes.formattedCode === 'ABCD-1234' && staleRes.code === 'ABCD1234',
      `Recovers from stale disconnected creds automatically instead of locking user out (got ${JSON.stringify(staleRes)})`
    );
    assert(skipEnvRestoreSeen, 'Passes skipEnvRestore=true so old env session cannot overwrite fresh pairing');
    assert(!fs.existsSync(path.join(authDir1, 'session-12345.json')), 'Purges stale Signal session files before fresh pairing');
    assert(
      fs.existsSync(path.join(authDir1, 'bot-control-config.json')) &&
        fs.existsSync(path.join(authDir1, 'poll-quiz-sessions.json')),
      'Preserves bot-control-config.json and poll-quiz-sessions.json when resetting auth'
    );

    // ── 3. Immediate Live-Code Reuse (prevents double-click from killing valid code!) ─
    const reuseRes = await transport1.requestPairingCodeForTenant('252634949642');
    assert(
      reuseRes.success && reuseRes.formattedCode === 'ABCD-1234' && startCount1 === 1,
      `Reuses brand-new live pairing code within 15s without destroying socket (starts=${startCount1})`
    );

    // ── 4. TTL Expiry Guard (`getActivePairingInfo`) ────────────────────────
    const liveInfo = transport1.getActivePairingInfo();
    assert(liveInfo.code === 'ABCD-1234' && liveInfo.secondsLeft > 90, `Reports live pairing code & countdown (${liveInfo.secondsLeft}s)`);
    transport1.pairingCodeExpiresAt = Date.now() - 1000;
    const expiredInfo = transport1.getActivePairingInfo();
    assert(
      expiredInfo.code === null && expiredInfo.secondsLeft === 0 && Boolean(expiredInfo.error),
      'Automatically clears expired pairing code so users never type a dead code'
    );

    // ── 5. Concurrent Double-Click Mutex (in-flight lock) ───────────────────
    const authDir2 = path.join(tmpDir, 'auth-mutex');
    fs.mkdirSync(authDir2, { recursive: true });
    const transport2 = new WhatsAppBaileysTransport({
      authDir: authDir2,
      tenantId: 'sub_mutex_test',
      allowedPhone: '252634111222',
      whatsappManager: new WhatsAppManagerService({ authDir: authDir2, statusStoragePath: path.join(tmpDir, 's2.json') }),
      autoSyncContactsOnEmpty: false,
      allowEnvSessionRestore: false,
    });
    let startCount2 = 0;
    (transport2 as any).start = async () => {
      startCount2++;
      await new Promise((r) => setTimeout(r, 80));
      (transport2 as any).socket = {
        ev: { removeAllListeners: () => {} },
        end: () => {},
        requestPairingCode: async () => {
          await new Promise((r) => setTimeout(r, 60));
          return 'EFGH5678';
        },
      };
      transport2.currentQR = 'mock-qr-2';
    };
    const [m1, m2] = await Promise.all([
      transport2.requestPairingCodeForTenant('252634111222'),
      transport2.requestPairingCodeForTenant('252634111222'),
    ]);
    assert(
      m1.success && m2.success && m1.formattedCode === 'EFGH-5678' && m2.formattedCode === 'EFGH-5678' && startCount2 === 1,
      `Concurrent double-click shares ONE in-flight pairing job without racing (starts=${startCount2})`
    );

    // ── 6. Automatic Retry on Transient Connection Closed Error ─────────────
    const authDir3 = path.join(tmpDir, 'auth-retry');
    fs.mkdirSync(authDir3, { recursive: true });
    const transport3 = new WhatsAppBaileysTransport({
      authDir: authDir3,
      tenantId: 'sub_retry_test',
      allowedPhone: '252634333444',
      whatsappManager: new WhatsAppManagerService({ authDir: authDir3, statusStoragePath: path.join(tmpDir, 's3.json') }),
      autoSyncContactsOnEmpty: false,
      allowEnvSessionRestore: false,
    });
    let pairAttempt = 0;
    (transport3 as any).start = async () => {
      (transport3 as any).socket = {
        ev: { removeAllListeners: () => {} },
        end: () => {},
        requestPairingCode: async () => {
          pairAttempt++;
          if (pairAttempt === 1) throw new Error('Connection Closed');
          return 'WXYZ9012';
        },
      };
      transport3.currentQR = 'mock-qr-3';
    };
    const retryRes = await transport3.requestPairingCodeForTenant('252634333444');
    assert(
      retryRes.success && retryRes.formattedCode === 'WXYZ-9012' && pairAttempt === 2,
      `Automatically retries once on transient Connection Closed and succeeds (attempts=${pairAttempt})`
    );

    // ── 7. Rate Limit 429 Does NOT Blindly Retry & Gives Somali Guidance ────
    const authDir4 = path.join(tmpDir, 'auth-429');
    fs.mkdirSync(authDir4, { recursive: true });
    const transport4 = new WhatsAppBaileysTransport({
      authDir: authDir4,
      tenantId: 'sub_429_test',
      allowedPhone: '252634555666',
      whatsappManager: new WhatsAppManagerService({ authDir: authDir4, statusStoragePath: path.join(tmpDir, 's4.json') }),
      autoSyncContactsOnEmpty: false,
      allowEnvSessionRestore: false,
    });
    let attempts429 = 0;
    (transport4 as any).start = async () => {
      (transport4 as any).socket = {
        ev: { removeAllListeners: () => {} },
        end: () => {},
        requestPairingCode: async () => {
          attempts429++;
          throw new Error('429 Too Many Requests');
        },
      };
      transport4.currentQR = 'mock-qr-4';
    };
    const rlRes = await transport4.requestPairingCodeForTenant('252634555666');
    assert(
      !rlRes.success && attempts429 === 1 && Boolean(rlRes.error?.includes('2 daqiiqo')),
      `429 rate-limit stops immediately (1 attempt) with clear Somali cooldown message (got "${rlRes.error}")`
    );

    // ── 8. Web Studio Client & Admin HTML include countdown, error box & Reset button ─
    const clientHtml = renderClientPortalHTML('sub_test', 'tok_123', 'personal');
    assert(
      clientHtml.includes('pairingErrorBox') &&
        clientHtml.includes('pairingCountdownNote') &&
        clientHtml.includes('Reset Session'),
      'Client Web Studio includes pairing countdown, visible error box, and Reset Session recovery button'
    );
    const adminHtml = renderAdminDashboardHTML();
    assert(
      adminHtml.includes('ownerPairErrorBox') && adminHtml.includes('ownerPairCountdown'),
      'Admin Web Studio includes Owner pairing countdown and visible error box'
    );
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }

  console.log(`\nPairing Code Test Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
  process.exit(0);
}

runPairingCodeTests().catch((err) => {
  console.error('Unhandled error in pairing-code.test.ts:', err);
  process.exit(1);
});
