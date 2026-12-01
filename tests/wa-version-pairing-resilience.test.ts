import fs from 'fs';
import os from 'os';
import path from 'path';
import { WhatsAppBaileysTransport } from '../src/transports/whatsapp-baileys.js';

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
  console.log('RUNNING TEST SUITE: WhatsApp Web Version Resolver, 405 Recovery & Pairing Code Resilience');
  console.log('========================================');

  // ─── 1. Reject stale isLatest:false [2, 3000, 1043857760] and fall through to live check-update JSON ───
  WhatsAppBaileysTransport.invalidateCachedWaVersion();
  const verFromCheckUpdate = await WhatsAppBaileysTransport.resolveLatestWaVersion({
    forceRefresh: true,
    fetchWaWeb: (async () => ({ version: [2, 3000, 1043857760], isLatest: false, error: new Error('timeout') })) as any,
    fetchBaileys: (async () => ({ version: [2, 3000, 1043857760], isLatest: true })) as any,
    fetcher: (async (url: any) => {
      if (String(url).includes('check-update')) {
        return { ok: true, json: async () => ({ currentVersion: '2.3000.1059999999' }) };
      }
      return { ok: false, status: 500 };
    }) as any,
  });
  assert(
    verFromCheckUpdate.join('.') === '2.3000.1059999999',
    `Rejected stale isLatest:false [2.3000.1043857760] and resolved live check-update version (got ${verFromCheckUpdate.join('.')})`
  );

  // ─── 2. Direct sw.js scrape fallback when both fetchLatestWaWebVersion & check-update fail ───
  WhatsAppBaileysTransport.invalidateCachedWaVersion();
  const verFromDirectSw = await WhatsAppBaileysTransport.resolveLatestWaVersion({
    forceRefresh: true,
    fetchWaWeb: (async () => ({ version: [2, 3000, 1043857760], isLatest: false })) as any,
    fetchBaileys: (async () => ({ version: [2, 3000, 1043857760], isLatest: true })) as any,
    fetcher: (async (url: any) => {
      if (String(url).includes('check-update')) return { ok: false, status: 503 };
      if (String(url).includes('sw.js')) {
        return { ok: true, text: async () => 'self.__SW__={"client_revision":1058888888};' };
      }
      return { ok: false, status: 404 };
    }) as any,
  });
  assert(
    verFromDirectSw.join('.') === '2.3000.1058888888',
    `Resolved live version via direct sw.js scrape fallback (got ${verFromDirectSw.join('.')})`
  );

  // ─── 3. When ALL external version endpoints fail, NEVER returns dead 1043857760 — uses verified live floor! ───
  WhatsAppBaileysTransport.invalidateCachedWaVersion();
  const floorFallback = await WhatsAppBaileysTransport.resolveLatestWaVersion({
    forceRefresh: true,
    fetchWaWeb: (async () => ({ version: [2, 3000, 1043857760], isLatest: false })) as any,
    fetchBaileys: (async () => ({ version: [2, 3000, 1043857760], isLatest: true })) as any,
    fetcher: (async () => {
      throw new Error('network down');
    }) as any,
  });
  assert(
    floorFallback.join('.') === WhatsAppBaileysTransport.VERIFIED_WA_VERSION_FLOOR.join('.'),
    `Falls back safely to live-verified floor ${WhatsAppBaileysTransport.VERIFIED_WA_VERSION_FLOOR.join('.')} instead of dead 405 version (got ${floorFallback.join('.')})`
  );
  assert(
    !WhatsAppBaileysTransport.isVersionAtLeastFloor([2, 3000, 1043857760]),
    'isVersionAtLeastFloor strictly rejects dead [2, 3000, 1043857760]'
  );

  // ─── 4. In-flight deduplication: 8 concurrent tenant startups share ONE single network fetch! ───
  WhatsAppBaileysTransport.invalidateCachedWaVersion();
  let waWebCallCount = 0;
  const concurrentCalls = Array.from({ length: 8 }, () =>
    WhatsAppBaileysTransport.resolveLatestWaVersion({
      fetchWaWeb: (async () => {
        waWebCallCount++;
        await new Promise((r) => setTimeout(r, 40));
        return { version: [2, 3000, 1057777777], isLatest: true };
      }) as any,
    })
  );
  const allResolved = await Promise.all(concurrentCalls);
  assert(waWebCallCount === 1, `8 concurrent startups triggered exactly 1 live fetch (got ${waWebCallCount})`);
  assert(
    allResolved.every((v) => v.join('.') === '2.3000.1057777777'),
    'All 8 concurrent callers received the identical live version'
  );

  // ─── 5. Invalidate cache works cleanly ───
  WhatsAppBaileysTransport.invalidateCachedWaVersion();
  assert(WhatsAppBaileysTransport.getCachedWaVersion() === null, 'invalidateCachedWaVersion clears cache immediately');

  // ─── 6. Pairing Code fails fast on 405 (NOT 20s blind freeze!), invalidates version cache & succeeds on attempt #2 ───
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cardoso-wa-resilience-'));
  try {
    const authDir = path.join(tmpRoot, 'auth');
    const transport = new WhatsAppBaileysTransport({ authDir, tenantId: 'sub_405_test' });

    // Seed cache so we can verify attempt #1's 405 invalidates it!
    await WhatsAppBaileysTransport.resolveLatestWaVersion({
      forceRefresh: true,
      fetchWaWeb: (async () => ({ version: [2, 3000, 1056665813], isLatest: true })) as any,
    });
    assert(WhatsAppBaileysTransport.getCachedWaVersion() !== null, 'Pre-populated WA version cache');

    let startCount = 0;
    let cacheWasInvalidatedBeforeRetry2 = false;
    (transport as any).start = async (opts?: any) => {
      startCount++;
      if (startCount === 1) {
        // Simulate WhatsApp rejecting attempt #1 with 405 after 80ms!
        setTimeout(() => {
          (transport as any).pairingAttemptDisconnect = { statusCode: 405, reason: 'Connection Failure' };
        }, 80);
      } else {
        // Attempt #2 must have invalidated the version cache & passed forceRefreshVersion: true!
        cacheWasInvalidatedBeforeRetry2 =
          WhatsAppBaileysTransport.getCachedWaVersion() === null && Boolean(opts?.forceRefreshVersion);
        (transport as any).socket = {
          ev: { removeAllListeners: () => {} },
          end: () => {},
          requestPairingCode: async () => 'ABCD1234',
        };
        setTimeout(() => {
          transport.currentQR = 'mock-qr-ref-ready';
        }, 60);
      }
    };

    const t0 = Date.now();
    const pairResult = await transport.requestPairingCodeForTenant('252634700001');
    const elapsedMs = Date.now() - t0;

    assert(pairResult.success === true && pairResult.formattedCode === 'ABCD-1234', `Pairing succeeded on automatic attempt #2 after 405 (code=${pairResult.formattedCode})`);
    assert(startCount === 2, `Ran exactly 2 pairing attempts (got ${startCount})`);
    assert(cacheWasInvalidatedBeforeRetry2, 'Cleared poisoned WA version cache & requested forceRefreshVersion before attempt #2');
    assert(elapsedMs < 5000, `Failed fast on 405 instead of 20s blind freeze (elapsed=${elapsedMs}ms)`);

    // ─── 7. Pairing Code stops immediately on 429 rate-limit (does NOT spam retry #2!) with real Somali (429) message ───
    const transport429 = new WhatsAppBaileysTransport({ authDir: path.join(tmpRoot, 'auth429'), tenantId: 'sub_429_test' });
    let start429Count = 0;
    (transport429 as any).start = async () => {
      start429Count++;
      setTimeout(() => {
        (transport429 as any).pairingAttemptDisconnect = { statusCode: 429, reason: 'rate-overlimit' };
      }, 60);
    };
    const res429 = await transport429.requestPairingCodeForTenant('252634700002');
    assert(res429.success === false, 'Pairing returns error cleanly on 429');
    assert(start429Count === 1, `Did NOT spam retry #2 on 429 rate-limit (attempts=${start429Count})`);
    assert(
      Boolean(res429.error && res429.error.includes('429') && !res429.error.includes('wuu daahay')),
      `Displays truthful (429) rate-limit message instead of fake timeout: "${res429.error}"`
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log('\n========================================');
  console.log(`WA RESILIENCE TEST SUMMARY: ${passed} passed, ${failed} failed`);
  console.log('========================================\n');
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
