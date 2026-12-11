import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import vm from 'vm';
import { PassThrough } from 'stream';
import { SQLiteStudentMemory } from '../src/memory/sqlite-memory.js';
import { QuotaTracker } from '../src/ai/quota-tracker.js';
import { AIOrchestrator } from '../src/ai/ai-orchestrator.js';
import { StudentAdvisorEngine } from '../src/advisor/advisor-engine.js';
import { ConsoleSimulatorTransport } from '../src/transports/console-simulator.js';
import { createStudioServer } from '../src/web/studio-server.js';
import { config } from '../src/config/env.js';
import { PrayerTimesService } from '../src/services/prayer-times.service.js';
import {
  base64UrlDecode,
  base64UrlEncode,
  buildVapidAuthHeader,
  encryptWebPushPayload,
  generateVapidKeyPair,
  PrayerPushService,
  vapidKeyPairFromRaw,
} from '../src/services/prayer-push.service.js';

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

/**
 * Independent RFC 8291 + RFC 8188 (`aes128gcm`) client decryptor to mathematically prove
 * that Chrome FCM / Apple APNs / Firefox Autopush / Edge WNS can decrypt our Web Push bodies.
 */
function decryptWebPushPayloadAsBrowser(
  encryptedBody: Buffer,
  uaEcdh: crypto.ECDH,
  authSecret: Buffer
): Buffer {
  const salt = encryptedBody.subarray(0, 16);
  const rs = encryptedBody.readUInt32BE(16);
  const idlen = encryptedBody.readUInt8(20);
  assert(rs >= 64, `record size should be valid, got ${rs}`);
  assert(idlen === 65, `expected 65-byte uncompressed server EC public key, got ${idlen}`);

  const asPublic = encryptedBody.subarray(21, 21 + idlen);
  const ciphertextAndTag = encryptedBody.subarray(21 + idlen);
  const ciphertext = ciphertextAndTag.subarray(0, ciphertextAndTag.length - 16);
  const authTag = ciphertextAndTag.subarray(ciphertextAndTag.length - 16);

  const uaPublic = uaEcdh.getPublicKey();
  const ecdhSecret = uaEcdh.computeSecret(asPublic);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'ascii'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'ascii'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'ascii'), 12));

  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(authTag);
  const decryptedRecord = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  assert(decryptedRecord[decryptedRecord.length - 1] === 0x02, 'Final RFC 8188 record delimiter must be 0x02');
  return decryptedRecord.subarray(0, decryptedRecord.length - 1);
}

async function runPrayerPushTests(): Promise<void> {
  console.log('\n🕌 Running Prayer Times Web Push, Adhan Audio & SSE Test Suite...\n');

  // 1. Verify RFC 8292 VAPID ES256 JWT signing & cryptographic verification
  const vapid = generateVapidKeyPair('mailto:test@cardoso.so');
  const pubRaw = base64UrlDecode(vapid.publicKey);
  assert(pubRaw.length === 65 && pubRaw[0] === 0x04, 'VAPID public key must be 65-byte uncompressed P-256 point');
  const reloaded = vapidKeyPairFromRaw(vapid.publicKey, vapid.privateKey, vapid.subject);
  assert(reloaded.publicKey === vapid.publicKey && reloaded.privateKey === vapid.privateKey, 'Raw VAPID roundtrip must match');

  const authHeader = buildVapidAuthHeader('https://fcm.googleapis.com/fcm/send/sample-token-123', vapid);
  assert(authHeader.startsWith('vapid t=') && authHeader.includes(`, k=${vapid.publicKey}`), 'VAPID header format must follow RFC 8292');
  const jwt = authHeader.slice('vapid t='.length, authHeader.indexOf(', k='));
  const [hdrB64, claimsB64, sigB64] = jwt.split('.');
  const claims = JSON.parse(base64UrlDecode(claimsB64).toString('utf8'));
  assert(claims.aud === 'https://fcm.googleapis.com', 'VAPID aud must be endpoint origin');
  assert(claims.sub === 'mailto:test@cardoso.so', 'VAPID sub must match subject');

  const verifyPubObj = crypto.createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: vapid.privateKeyJwk.x, y: vapid.privateKeyJwk.y } as any,
    format: 'jwk',
  });
  const sigValid = crypto.verify(
    'sha256',
    Buffer.from(`${hdrB64}.${claimsB64}`, 'utf8'),
    { key: verifyPubObj, dsaEncoding: 'ieee-p1363' },
    base64UrlDecode(sigB64)
  );
  assert(sigValid === true, 'VAPID ES256 signature must verify cleanly');
  console.log('  ✅ PASS: RFC 8292 VAPID keypair & ES256 JWT signature verified');

  // 2. Verify RFC 8291 + RFC 8188 (aes128gcm) encryption round-trip decryption
  const clientEcdh = crypto.createECDH('prime256v1');
  clientEcdh.generateKeys();
  const clientPubB64 = base64UrlEncode(clientEcdh.getPublicKey());
  const clientAuthBuf = crypto.randomBytes(16);
  const clientAuthB64 = base64UrlEncode(clientAuthBuf);

  const samplePayload = JSON.stringify({
    type: 'prayer_athan',
    prayerKey: 'maghrib',
    somaliName: 'Maqrib',
    title: '🕌 Waqtiga Salaadda Maqrib (المغرب)',
    audioUrl: '/api/app/prayer-audio/standard.mp3',
  });
  const encrypted = encryptWebPushPayload(Buffer.from(samplePayload, 'utf8'), clientPubB64, clientAuthB64);
  const decrypted = decryptWebPushPayloadAsBrowser(encrypted, clientEcdh, clientAuthBuf);
  assert(decrypted.toString('utf8') === samplePayload, 'Decrypted RFC 8291 payload must match original JSON byte-for-byte');
  console.log('  ✅ PASS: RFC 8291 / RFC 8188 (aes128gcm) Web Push encryption round-trip verified');

  // 3. Test SQLite persistence, scheduler dispatch, deduplication, and 410 Gone pruning
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardoso-prayer-push-test-'));
  const dbPath = path.join(tmpDir, 'prayer-push.db');
  const memory = new SQLiteStudentMemory(dbPath);
  await memory.initialize();

  const capturedRequests: Array<{ url: string; headers: Record<string, string>; body: Uint8Array }> = [];
  let mockStatusCode = 201;

  const pushService1 = new PrayerPushService({
    getDatabase: () => memory.getDatabase(),
    prayerTimesService: new PrayerTimesService(),
    httpFetcher: async (url, init) => {
      capturedRequests.push({ url, headers: init.headers, body: init.body });
      return { status: mockStatusCode, ok: mockStatusCode >= 200 && mockStatusCode < 300 };
    },
  });
  pushService1.initialize();
  const persistedPubKey = pushService1.getPublicVapidKey();

  // Restart simulation: second instance reading same SQLite DB must reuse identical VAPID keys
  const pushService2 = new PrayerPushService({
    getDatabase: () => memory.getDatabase(),
    prayerTimesService: new PrayerTimesService(),
    httpFetcher: async (url, init) => {
      capturedRequests.push({ url, headers: init.headers, body: init.body });
      return { status: mockStatusCode, ok: mockStatusCode >= 200 && mockStatusCode < 300 };
    },
  });
  pushService2.initialize();
  assert(pushService2.getPublicVapidKey() === persistedPubKey, 'VAPID public key must persist across restarts in SQLite');

  const subEndpoint = 'https://fcm.googleapis.com/fcm/send/cardoso-device-001';
  pushService2.upsertSubscription({
    endpoint: subEndpoint,
    keys: { p256dh: clientPubB64, auth: clientAuthB64 },
    enabledPrayers: ['dhuhr', 'maghrib'],
    playDua: true,
    soundEnabled: true,
    sessionId: 'sess_test_1',
  });
  assert(pushService2.getSubscriberCount() === 1, 'Expected 1 stored push subscription');

  // Nov schedule Dhuhr is 11:51 EAT (= 08:51 UTC)
  const novDhuhrDate = new Date('2026-11-30T08:51:00.000Z');
  const sseReceived: any[] = [];
  const offSse = pushService2.addSseListener((payload) => sseReceived.push(payload));

  const dispatch1 = await pushService2.checkAndDispatchDuePrayers(novDhuhrDate);
  assert(dispatch1.duePrayer?.key === 'dhuhr', `Expected due prayer dhuhr, got ${dispatch1.duePrayer?.key}`);
  assert(dispatch1.pushAttempted === 1 && dispatch1.pushDelivered === 1, 'Expected 1 Web Push delivered');
  assert(dispatch1.sseBroadcasted === true && sseReceived.length === 1, 'Expected 1 SSE event emitted');
  assert(capturedRequests.length === 1, 'Expected 1 outbound HTTP push POST');
  assert(capturedRequests[0].headers['Content-Encoding'] === 'aes128gcm', 'Push Content-Encoding must be aes128gcm');
  assert(capturedRequests[0].headers['Urgency'] === 'high', 'Push Urgency must be high');

  // Decrypt actual captured HTTP push body as a real browser!
  const wirePlain = decryptWebPushPayloadAsBrowser(Buffer.from(capturedRequests[0].body), clientEcdh, clientAuthBuf);
  const wireJson = JSON.parse(wirePlain.toString('utf8'));
  assert(wireJson.prayerKey === 'dhuhr' && wireJson.audioUrl === '/api/app/prayer-audio/standard.mp3', 'Wire push JSON invalid');

  // Second tick during the exact same minute must NOT double-send!
  const dispatch2 = await pushService2.checkAndDispatchDuePrayers(novDhuhrDate);
  assert(dispatch2.pushAttempted === 0 && dispatch2.sseBroadcasted === false, 'Duplicate dispatch in same prayer minute must be prevented');

  // 3-minute grace window (+2 min = 11:53 EAT / 08:53 UTC): already-notified device must NOT double-send,
  // while a newly registered/recovered device within the grace window still gets notified once.
  const novDhuhrGraceDate = new Date('2026-11-30T08:53:00.000Z');
  const dispatchGraceExisting = await pushService2.checkAndDispatchDuePrayers(novDhuhrGraceDate);
  assert(
    dispatchGraceExisting.duePrayer?.key === 'dhuhr' &&
      dispatchGraceExisting.pushAttempted === 0 &&
      dispatchGraceExisting.sseBroadcasted === false,
    'Grace window must keep already-notified subscriber deduplicated'
  );

  const lateSubEndpoint = 'https://fcm.googleapis.com/fcm/send/cardoso-device-grace-002';
  pushService2.upsertSubscription({
    endpoint: lateSubEndpoint,
    keys: { p256dh: clientPubB64, auth: clientAuthB64 },
    enabledPrayers: ['dhuhr'],
    playDua: true,
    soundEnabled: true,
    sessionId: 'sess_grace_2',
  });
  const dispatchGraceLate = await pushService2.checkAndDispatchDuePrayers(novDhuhrGraceDate);
  assert(
    dispatchGraceLate.duePrayer?.key === 'dhuhr' &&
      dispatchGraceLate.pushAttempted === 1 &&
      dispatchGraceLate.pushDelivered === 1,
    'Device inside 3-minute grace window after Render restart/cold-start must still receive prayer push'
  );
  const dispatchGraceLateDup = await pushService2.checkAndDispatchDuePrayers(novDhuhrGraceDate);
  assert(dispatchGraceLateDup.pushAttempted === 0, 'Grace-window subscriber must not receive duplicate push');
  pushService2.removeSubscription(lateSubEndpoint);

  // Outside grace window (+3 min = 11:54 EAT / 08:54 UTC): no prayer should be due
  const novDhuhrPastGrace = new Date('2026-11-30T08:54:00.000Z');
  const dispatchPastGrace = await pushService2.checkAndDispatchDuePrayers(novDhuhrPastGrace);
  assert(dispatchPastGrace.duePrayer === null && dispatchPastGrace.pushAttempted === 0, 'Prayer outside 3-minute grace window must not dispatch');

  // Asr (15:08 EAT = 12:08 UTC) is NOT in enabledPrayers ['dhuhr', 'maghrib'], so pushAttempted must be 0
  const novAsrDate = new Date('2026-11-30T12:08:00.000Z');
  const dispatchAsr = await pushService2.checkAndDispatchDuePrayers(novAsrDate);
  assert(dispatchAsr.duePrayer?.key === 'asr' && dispatchAsr.pushAttempted === 0, 'Disabled prayer should not trigger push for user');

  // Test automatic 410 Gone pruning
  mockStatusCode = 410;
  const novMaghribDate = new Date('2026-11-30T14:52:00.000Z'); // 17:52 EAT
  const dispatchGone = await pushService2.checkAndDispatchDuePrayers(novMaghribDate);
  assert(dispatchGone.pushAttempted === 1 && dispatchGone.pushDelivered === 0, '410 response should fail gracefully');
  assert(pushService2.getSubscriberCount() === 0, '410 Gone endpoint must be pruned from SQLite automatically');
  offSse();
  console.log('  ✅ PASS: SQLite VAPID persistence, prayer scheduler dispatch, deduplication & 410 pruning verified');

  // 4. End-to-End Studio Server HTTP Route Tests (Audio streaming + Range 206 + Push APIs + SSE)
  const appTestConfig = { ...config, messaging: { ...config.messaging, mode: 'app' as const } };
  const quota = new QuotaTracker(100, 14);
  const ai = new AIOrchestrator(appTestConfig, quota, 'fake-key-for-test');
  const engine = new StudentAdvisorEngine(memory, ai);
  const transport = new ConsoleSimulatorTransport();

  const server: http.Server = createStudioServer({
    port: 0,
    memory,
    engine,
    transport,
    config: appTestConfig,
    studioPasswordOverride: 'test-pass',
  });

  const invokeServer = (
    method: string,
    urlPath: string,
    opts?: { headers?: Record<string, string>; body?: any }
  ): Promise<{ status: number; headers: Record<string, any>; buffer: Buffer; text: string; json: () => any }> => {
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
        const buffer = Buffer.concat(chunks);
        const text = buffer.toString('utf8');
        resolve({
          status: res.statusCode,
          headers: res.getHeaders(),
          buffer,
          text,
          json: () => JSON.parse(text),
        });
        return res;
      };
      try {
        server.emit('request', req, res);
      } catch (err) {
        reject(err);
      }
    });
  };

  try {
    // External cached Prayer Client JS verification
    const clientJsRes = await invokeServer('GET', '/pwa/prayer-client.js');
    assert(clientJsRes.status === 200, `/pwa/prayer-client.js should return 200, got ${clientJsRes.status}`);
    assert(String(clientJsRes.headers['content-type'] || '').includes('javascript'), '/pwa/prayer-client.js should serve JS');
    assert(
      clientJsRes.text.includes('togglePrayerNotifications') &&
      clientJsRes.text.includes('CARDOSO_PRAYER_PUSH') &&
      clientJsRes.text.includes('/api/app/prayer-events') &&
      clientJsRes.text.includes('isPrayerCurrentlyLive') &&
      clientJsRes.text.includes('markPrayerFinishedToday') &&
      clientJsRes.text.includes('openIosInstallSheet') &&
      clientJsRes.text.includes('SILENT_WAV_DATA_URI') &&
      clientJsRes.text.includes('playAthanViaWebAudioFallback') &&
      clientJsRes.text.includes('pushSubscriptionMatchesVapid') &&
      clientJsRes.text.includes('waitForActiveServiceWorkerReg') &&
      clientJsRes.text.includes('FALLBACK_MONTHLY_SCHEDULES') &&
      clientJsRes.text.includes('buildOfflinePrayerSchedule') &&
      clientJsRes.text.includes('prewarmAthanAudioBuffers') &&
      clientJsRes.text.includes('triggerInstantAthanTest') &&
      clientJsRes.text.includes('triggerDelayedAthanTest') &&
      clientJsRes.text.includes('getNativeAndroidDiagnostics') &&
      clientJsRes.text.includes('isInsideCardosoApk') &&
      clientJsRes.text.includes('openNativeNotifSettings') &&
      clientJsRes.text.includes('inActiveWindow') &&
      clientJsRes.text.includes('visibilitychange'),
      '/pwa/prayer-client.js should expose prayer notification, instant/5s test, native diagnostics, audio unlock/WebAudio fallback, VAPID resync, active-window trigger, iPhone install sheet & SSE engine'
    );
    new vm.Script(clientJsRes.text, { filename: 'prayer-client.js' });
    console.log('  ✅ PASS: /pwa/prayer-client.js serves syntactically valid cached Adhan & iPhone install engine');

    // Service Worker safeShowPrayerNotification + offline shell & audio cache contract verification
    const swRes = await invokeServer('GET', '/sw.js');
    assert(swRes.status === 200, `/sw.js should return 200, got ${swRes.status}`);
    assert(
      swRes.text.includes('safeShowPrayerNotification') &&
        swRes.text.includes('cardoso-ai-pwa-v10') &&
        swRes.text.includes("'/app'") &&
        swRes.text.includes("'/pwa/prayer-client.js'") &&
        swRes.text.includes('ATHAN_AUDIO_ASSETS.map'),
      '/sw.js should expose safeShowPrayerNotification, preserve cardoso-ai-pwa-v10 cache key, precache /app + /pwa/prayer-client.js + Adhan MP3s on install'
    );
    new vm.Script(swRes.text, { filename: 'sw.js' });
    console.log('  ✅ PASS: /sw.js serves syntactically valid service worker with offline shell & notification fallback');

    // Verify /app prayer UI shows Somaliland, iPhone install buttons & BOTH Instant + 5s Background Test buttons!
    const appHtmlRes = await invokeServer('GET', '/app');
    assert(appHtmlRes.status === 200, '/app should return 200');
    assert(appHtmlRes.text.includes('Waqtiga Salaadda (Somaliland'), '/app should display Somaliland label');
    assert(appHtmlRes.text.includes('data-ios-install-btn') && appHtmlRes.text.includes('data-apk-only'), '/app should include dedicated iPhone & Android OS-aware install controls');
    assert(appHtmlRes.text.includes('athanTestNowBtn') && appHtmlRes.text.includes('triggerInstantAthanTest()'), '/app must expose Instant Test Athan button');
    assert(appHtmlRes.text.includes('athanTest5sBtn') && appHtmlRes.text.includes('triggerDelayedAthanTest(5)'), '/app must expose 5s Background Test Athan button');
    assert(appHtmlRes.text.includes('athanNativePermBtn') && appHtmlRes.text.includes('openNativeNotifSettings()'), '/app must expose Android Notification permission helper button');
    assert(appHtmlRes.text.includes('athanApkUpdateBtn') && appHtmlRes.text.includes('/download/cardoso-ai.apk?v=1.0.4'), '/app must expose one-tap APK update button for older APK versions');
    assert(!appHtmlRes.text.includes('Dhageyso Eedanka'), '/app must not render removed manual listen buttons');
    assert(!appHtmlRes.text.includes('Eedanka Subaxda'), '/app must not render removed manual Fajr listen button');
    assert(appHtmlRes.text.includes('togglePrayerNotifications()'), '/app must preserve Enable Adhan & Web Notification button');
    console.log('  ✅ PASS: /app prayer UI verified (Somaliland label, Instant & 5s Test buttons, Android perm button)');

    // Verify /pwa/offline fallback page also includes offline Athan test controls
    const offlineHtmlRes = await invokeServer('GET', '/pwa/offline');
    assert(offlineHtmlRes.status === 200 && offlineHtmlRes.text.includes('testOfflineAthan()'), '/pwa/offline should expose offline Athan test button');

    // Enhanced prayer-times endpoint
    const ptRes = await invokeServer('GET', '/api/app/prayer-times');
    assert(ptRes.status === 200, '/api/app/prayer-times should return 200');
    const pt = ptRes.json();
    assert(pt.status === 'ok' && pt.prayers.length === 5, 'Should return 5 prayers');
    assert(typeof pt.serverNowMs === 'number' && typeof pt.nextPrayerSecondsRemaining === 'number', 'Should expose server clock & countdown');
    assert(pt.prayers[0].audioUrl === '/api/app/prayer-audio/fajr.mp3', 'Fajr should map to fajr.mp3');
    assert(pt.prayers[1].audioUrl === '/api/app/prayer-audio/standard.mp3', 'Dhuhr should map to standard.mp3');

    // Real Human Adhan MP3 streaming (full + Range 206)
    for (const kind of ['standard.mp3', 'fajr.mp3', 'dua.mp3']) {
      const audioRes = await invokeServer('GET', `/api/app/prayer-audio/${kind}`);
      assert(audioRes.status === 200, `/api/app/prayer-audio/${kind} should return 200, got ${audioRes.status}`);
      assert(String(audioRes.headers['content-type'] || '').includes('audio/mpeg'), `${kind} should serve audio/mpeg`);
      assert(audioRes.headers['accept-ranges'] === 'bytes', `${kind} should advertise Accept-Ranges: bytes`);
      assert(audioRes.buffer.length > 50000, `${kind} should serve real human MP3 bytes, got ${audioRes.buffer.length}`);
    }

    const rangeRes = await invokeServer('GET', '/api/app/prayer-audio/standard.mp3', {
      headers: { Range: 'bytes=0-1023' },
    });
    assert(rangeRes.status === 206, `Range request should return 206 Partial Content, got ${rangeRes.status}`);
    assert(rangeRes.buffer.length === 1024, `Range response should be 1024 bytes, got ${rangeRes.buffer.length}`);
    assert(String(rangeRes.headers['content-range'] || '').startsWith('bytes 0-1023/'), 'Content-Range header invalid');
    console.log('  ✅ PASS: /api/app/prayer-audio/{standard,fajr,dua}.mp3 + HTTP Range 206 verified');

    // Web Push config, subscribe, test & unsubscribe endpoints
    const cfgRes = await invokeServer('GET', '/api/app/prayer-push/config');
    assert(cfgRes.status === 200, '/api/app/prayer-push/config should return 200');
    const cfgJson = cfgRes.json();
    assert(cfgJson.status === 'ok' && typeof cfgJson.vapidPublicKey === 'string' && cfgJson.vapidPublicKey.length >= 80, 'VAPID public key invalid');

    const subRes = await invokeServer('POST', '/api/app/prayer-push/subscribe', {
      body: {
        subscription: {
          endpoint: 'https://fcm.googleapis.com/fcm/send/http-test-sub',
          keys: { p256dh: clientPubB64, auth: clientAuthB64 },
        },
        enabledPrayers: ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'],
        playDua: true,
        sessionId: 'web_test_sess_99',
      },
    });
    assert(subRes.status === 201 && subRes.json().status === 'ok' && subRes.json().subscriberCount === 1, 'Subscribe route failed');

    const testDelayedRes = await invokeServer('POST', '/api/app/prayer-push/test', {
      body: {
        sessionId: 'web_test_sess_99',
        prayerKey: 'fajr',
        delaySeconds: 5,
      },
    });
    assert(testDelayedRes.status === 200 && testDelayedRes.json().scheduled === true && testDelayedRes.json().delaySeconds === 5, 'Delayed test route failed');

    const unsubRes = await invokeServer('POST', '/api/app/prayer-push/unsubscribe', {
      body: { endpoint: 'https://fcm.googleapis.com/fcm/send/http-test-sub' },
    });
    assert(unsubRes.status === 200 && unsubRes.json().removed === true && unsubRes.json().subscriberCount === 0, 'Unsubscribe route failed');
    console.log('  ✅ PASS: /api/app/prayer-push/{config,subscribe,test,unsubscribe} routes verified');

    // SSE real-time prayer event stream verification
    let sseReceivedPrayer = false;
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('SSE stream timed out waiting for prayer event')), 5000);
      const socket: any = new PassThrough();
      socket.remoteAddress = '127.0.0.1';
      const req: any = new http.IncomingMessage(socket);
      req.method = 'GET';
      req.url = '/api/app/prayer-events?sessionId=sse_sess_1';
      req.headers = { host: 'localhost', accept: 'text/event-stream' };

      const res: any = new http.ServerResponse(req);
      let streamText = '';
      let triggered = false;
      res.write = (chunk: any) => {
        streamText += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk || '');
        if (!triggered && streamText.includes('event: connected')) {
          triggered = true;
          const pps: PrayerPushService = (server as any).__prayerPushService;
          setImmediate(() => {
            pps.sendTestPrayerNotification({ sessionId: 'sse_sess_1', prayerKey: 'maghrib' }).catch((e) => {
              clearTimeout(timeout);
              reject(e);
            });
          });
        }
        if (streamText.includes('event: prayer') && streamText.includes('"prayerKey":"maghrib"')) {
          sseReceivedPrayer = true;
          clearTimeout(timeout);
          req.emit('close');
          resolve();
        }
        return true;
      };
      res.end = () => res;
      server.emit('request', req, res);
    });
    assert(sseReceivedPrayer, 'SSE stream must receive live prayer event');
    console.log('  ✅ PASS: /api/app/prayer-events SSE stream delivers live prayer Adhan triggers');

    // 5. Transient 503 push failure retries cleanly within grace window & VAPID subject normalizes trailing slash
    const vapidUrlSub = generateVapidKeyPair('https://abaarso-ai.onrender.com/');
    assert(vapidUrlSub.subject === 'https://abaarso-ai.onrender.com', 'VAPID URL subject must strip trailing slashes');

    let transientFailMode = true;
    const retryPushSvc = new PrayerPushService({
      getDatabase: () => memory.getDatabase(),
      prayerTimesService: new PrayerTimesService(),
      httpFetcher: async () => {
        if (transientFailMode) {
          return { status: 503, ok: false, text: async () => 'Service Unavailable' };
        }
        return { status: 201, ok: true };
      },
    });
    retryPushSvc.initialize();
    retryPushSvc.upsertSubscription({
      endpoint: 'https://fcm.googleapis.com/fcm/send/retry-device-01',
      keys: { p256dh: clientPubB64, auth: clientAuthB64 },
      enabledPrayers: ['dhuhr'],
    });
    const decDhuhrMin0 = new Date('2026-12-04T08:57:00.000Z'); // 11:57 EAT
    const decDhuhrMin1 = new Date('2026-12-04T08:58:00.000Z'); // 11:58 EAT (inside grace)
    const firstTry = await retryPushSvc.checkAndDispatchDuePrayers(decDhuhrMin0);
    assert(firstTry.pushAttempted === 1 && firstTry.pushDelivered === 0, '503 failure must not mark subscription sent');
    transientFailMode = false;
    const retryTry = await retryPushSvc.checkAndDispatchDuePrayers(decDhuhrMin1);
    assert(retryTry.pushAttempted === 1 && retryTry.pushDelivered === 1, 'Transient failure must retry & deliver on next tick');
    const dupAfterRetry = await retryPushSvc.checkAndDispatchDuePrayers(decDhuhrMin1);
    assert(dupAfterRetry.pushAttempted === 0, 'Successful retry must stay deduplicated afterward');
    retryPushSvc.removeSubscription('https://fcm.googleapis.com/fcm/send/retry-device-01');

    // 6. PrayerTimesService EAT single-shift check + 3-minute WhatsApp drift grace window
    const ptSvc = new PrayerTimesService();
    const eveningUtc = new Date('2026-12-04T19:30:00.000Z'); // 22:30 EAT (same date 2026-12-04)
    assert(
      ptSvc.getScheduleForEATDate(ptSvc.getEATDate(eveningUtc)).dateStr === '2026-12-04',
      'getScheduleForEATDate must NOT double-shift UTC+3 into next day'
    );
    const dueLate = ptSvc.checkDuePrayer('120363999@g.us', new Date('2026-12-04T08:59:00.000Z'), 3); // 11:59 EAT (+2 min after 11:57 Duhur)
    assert(dueLate?.key === 'dhuhr', 'checkDuePrayer 3-min grace window catches 11:57 Duhur even at 11:59 EAT');
    ptSvc.markPrayerPosted('120363999@g.us', 'dhuhr', new Date('2026-12-04T08:59:00.000Z'));
    assert(
      ptSvc.checkDuePrayer('120363999@g.us', new Date('2026-12-04T08:59:30.000Z'), 3) === null,
      'Marked group prayer stays deduplicated within grace window'
    );

    // 7. Android manifest/receiver/service/activity offline bundled Athan sound, auto-arm & test controls check
    const manifestTxt = fs.readFileSync(path.resolve('android-app/AndroidManifest.xml'), 'utf8');
    const receiverTxt = fs.readFileSync(path.resolve('android-app/src/com/cardoso/ai/PrayerAlarmReceiver.java'), 'utf8');
    const serviceTxt = fs.readFileSync(path.resolve('android-app/src/com/cardoso/ai/AthanPlaybackService.java'), 'utf8');
    const mainActTxt = fs.readFileSync(path.resolve('android-app/src/com/cardoso/ai/MainActivity.java'), 'utf8');
    const bridgeTxt = fs.readFileSync(path.resolve('android-app/src/com/cardoso/ai/CardosoAndroidBridge.java'), 'utf8');
    assert(
      manifestTxt.includes('USE_EXACT_ALARM') &&
        manifestTxt.includes('MY_PACKAGE_REPLACED') &&
        manifestTxt.includes('SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED') &&
        manifestTxt.includes('versionCode="5"') &&
        manifestTxt.includes('versionName="1.0.4"'),
      'AndroidManifest must declare USE_EXACT_ALARM, MY_PACKAGE_REPLACED, exact-alarm state change receiver & v1.0.4 (versionCode="5")'
    );
    assert(
      receiverTxt.includes('postDirectBackupNotification') &&
        receiverTxt.includes('ensureDefaultAlarmsScheduled') &&
        receiverTxt.includes('extractBundledAudioOfflineSync') &&
        receiverTxt.includes('triggerInstantTestAthan') &&
        receiverTxt.includes('acquireHandoffWakeLock') &&
        receiverTxt.includes('R.raw.athan_standard') &&
        serviceTxt.includes('prepareBundledOfflinePlayer') &&
        serviceTxt.includes('openRawResourceFd') &&
        serviceTxt.includes('setWakeMode') &&
        serviceTxt.includes('keepNotificationWithFallbackChime') &&
        bridgeTxt.includes('public class CardosoAndroidBridge') &&
        bridgeTxt.includes('playInstantNativeAthan') &&
        bridgeTxt.includes('getNativeAthanDiagnostics') &&
        bridgeTxt.includes('syncPrayerAlarms') &&
        !mainActTxt.includes('private class CardosoAndroidBridge') &&
        mainActTxt.includes('new CardosoAndroidBridge(this)') &&
        mainActTxt.includes('LOAD_CACHE_ELSE_NETWORK') &&
        mainActTxt.includes('protected void onResume()'),
      'Android APK must expose top-level public CardosoAndroidBridge, auto-arm offline alarms, play bundled R.raw Athan MP3 offline & online, and survive offline WebView boot'
    );
    console.log('  ✅ PASS: Push retry, EAT parity, offline PWA shell/AudioBuffer, Test buttons & Android APK v1.0.4 public bridge verified');

    console.log('\n🎉 All Prayer Web Push, Adhan Audio & SSE tests passed!\n');
  } finally {
    const pps: PrayerPushService | undefined = (server as any).__prayerPushService;
    pps?.stopScheduler();
    await memory.close?.();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runPrayerPushTests().catch((err) => {
  console.error('❌ Prayer Push Test Suite Failed:', err);
  process.exit(1);
});
