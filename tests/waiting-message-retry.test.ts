import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { encodeBigEndian, proto } from '@whiskeysockets/baileys';
import { WhatsAppBaileysTransport } from '../src/transports/whatsapp-baileys.js';
import { WhatsAppManagerService } from '../src/services/whatsapp-manager.service.js';
import { CloudSnapshotRow, CloudStateSync, ICloudSnapshotStore } from '../src/tenants/cloud-state-sync.js';
import { resolveGroupMeLid } from '../src/services/signal-retry-handler.js';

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

class MemorySnapshotStore implements ICloudSnapshotStore {
  public readonly name = 'memory-test-store';
  public readonly rows = new Map<string, CloudSnapshotRow>();
  async initialize(): Promise<void> {}
  async listSnapshots(): Promise<CloudSnapshotRow[]> {
    return Array.from(this.rows.values());
  }
  async upsertSnapshot(scopeKey: string, payloadGz: Buffer, updatedAt: number): Promise<void> {
    this.rows.set(scopeKey, { scopeKey, payloadGz, updatedAt });
  }
  async deleteSnapshotsByPrefix(prefix: string): Promise<void> {
    for (const k of Array.from(this.rows.keys())) {
      if (k.startsWith(prefix)) this.rows.delete(k);
    }
  }
  async close(): Promise<void> {}
}

async function runWaitingMessageRetryTests(): Promise<void> {
  console.log('\n========================================');
  console.log('RUNNING TEST SUITE: WhatsApp "Waiting for this message" Prevention & Signal Retry Cache');
  console.log('========================================');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cardoso-waiting-msg-'));

  try {
    const authDir = path.join(tmpRoot, 'auth_tenant');
    fs.mkdirSync(authDir, { recursive: true });

    const waManager = new WhatsAppManagerService({
      authDir,
      statusStoragePath: path.join(tmpRoot, 'statuses.json'),
    });

    const transport1 = new WhatsAppBaileysTransport({
      authDir,
      tenantId: 't_retry_test',
      whatsappManager: waManager,
      autoSyncContactsOnEmpty: false,
      allowEnvSessionRestore: false,
    });

    // ─── Test 1: Universal socket.sendMessage caching + ZERO in-flight race condition ───
    let releaseSend!: () => void;
    const sendGate = new Promise<void>((r) => {
      releaseSend = r;
    });
    const clearedKeys: any[] = [];
    const mockSocket: any = {
      user: { id: '252634111222:12@s.whatsapp.net', lid: '9988776655:12@lid' },
      authState: {
        creds: { me: { id: '252634111222:12@s.whatsapp.net', lid: '9988776655:12@lid' } },
        keys: {
          set: async (data: any) => {
            clearedKeys.push(data);
          },
        },
      },
      signalRepository: {
        jidToSignalProtocolAddress: (jid: string) => {
          const user = jid.split('@')[0].split(':')[0];
          const dev = jid.includes(':') ? jid.split(':')[1].split('@')[0] : '0';
          return `${user}.${dev}`;
        },
        encryptMessage: async () => ({ type: 'pkmsg', ciphertext: Buffer.from('ok') }),
      },
      sendNode: async (f: any) => f,
      sendMessage: async (jid: string, content: any, options?: any) => {
        // Hold send in-flight so we can simulate an instant <receipt type="retry"> race!
        await sendGate;
        return {
          key: { id: options?.messageId || 'DIRECT_MSG_1', remoteJid: jid, fromMe: true },
          message: { extendedTextMessage: { text: content.text } },
        };
      },
      relayMessage: async () => 'relayed_ok',
      end: () => {},
    };

    (transport1 as any).socket = mockSocket;
    (transport1 as any).connected = true;
    transport1.installSignalAndSendGuards(mockSocket);
    transport1.installStatusHooks(mockSocket);

    // Trigger direct socket.sendMessage (simulating whatsappManager / statusReactor / pollQuiz!)
    const inFlightSendPromise = mockSocket.sendMessage(
      '252634999888@s.whatsapp.net',
      { text: 'Asc walaal, fariintani marna ma noqonayso Waiting for this message!' },
      { messageId: 'RACE_MSG_001' }
    );

    // Immediately fire getMessageForRetry WHILE sendMessage is STILL in-flight!
    const retryPromise = transport1.getMessageForRetry({
      id: 'RACE_MSG_001',
      remoteJid: '252634999888@s.whatsapp.net',
      participant: '252634999888@s.whatsapp.net',
    });

    // Now release the in-flight send
    setTimeout(() => releaseSend(), 40);
    await inFlightSendPromise;
    const recoveredFromRace = await retryPromise;

    assert(
      recoveredFromRace?.extendedTextMessage?.text === 'Asc walaal, fariintani marna ma noqonayso Waiting for this message!',
      'In-flight retry receipt awaits pending sendMessage and recovers exact proto.IMessage (zero race condition)'
    );
    assert(
      clearedKeys.length === 0,
      'Retry #1 fulfills cleanly without prematurely wiping Signal session'
    );

    // ─── Test 2: Repeated retry (#2) self-heals corrupted DM Signal session BEFORE assertSessions ───
    const sessionDiskFile = path.join(authDir, 'session-252634999888.0.json');
    fs.writeFileSync(sessionDiskFile, '{"corrupt":true}', 'utf8');

    const recoveredOnRetry2 = await transport1.getMessageForRetry({
      id: 'RACE_MSG_001',
      remoteJid: '252634999888@s.whatsapp.net',
      participant: '252634999888@s.whatsapp.net',
    });

    assert(
      recoveredOnRetry2?.extendedTextMessage?.text === 'Asc walaal, fariintani marna ma noqonayso Waiting for this message!',
      'Retry #2 still returns exact cached proto.IMessage'
    );
    assert(
      clearedKeys.some((k) => k?.session?.['252634999888.0'] === null) && !fs.existsSync(sessionDiskFile),
      'Retry #2 proactively purges corrupted pairwise Signal session (cache + disk) before Baileys assertSessions'
    );

    // ─── Test 3: Direct relayMessage pre-caches BEFORE origRelay runs & Group Retry #2 resets SenderKey ───
    let cachedBeforeOrigRelay = false;
    const rawRelaySocket: any = {
      user: mockSocket.user,
      authState: mockSocket.authState,
      signalRepository: mockSocket.signalRepository,
      relayMessage: async (_jid: string, _msg: any, opts: any) => {
        // Verify cache is ALREADY populated before a single byte leaves origRelay!
        const hit = await transport1.getMessageForRetry({
          id: opts?.messageId,
          remoteJid: '120363000111222@g.us',
          participant: '252634555666:1@s.whatsapp.net',
        });
        cachedBeforeOrigRelay = Boolean(hit?.conversation === 'Group announcement test');
        return opts?.messageId;
      },
    };
    transport1.installStatusHooks(rawRelaySocket);
    await rawRelaySocket.relayMessage(
      '120363000111222@g.us',
      { conversation: 'Group announcement test' },
      { messageId: 'GRP_RELAY_001' }
    );
    assert(
      cachedBeforeOrigRelay,
      'wrappedRelay caches non-status payload BEFORE origRelay transmits on the wire'
    );

    // Second group retry (#2) from same participant must purge BOTH pairwise session AND group sender-key + sender-key-memory!
    clearedKeys.length = 0;
    const grpRetry2 = await transport1.getMessageForRetry({
      id: 'GRP_RELAY_001',
      remoteJid: '120363000111222@g.us',
      participant: '252634555666:1@s.whatsapp.net',
    });
    assert(grpRetry2?.conversation === 'Group announcement test', 'Group retry #2 returns exact group payload');
    assert(
      clearedKeys.some((k) => k?.session?.['252634555666.1'] === null) &&
        clearedKeys.some((k) => k?.['sender-key-memory']?.['120363000111222@g.us'] === null) &&
        clearedKeys.some((k) => k?.['sender-key']?.['120363000111222@g.us::252634111222.12'] === null),
      'Group retry #2 purges corrupted participant session AND resets group sender-key + sender-key-memory for fresh SKDM'
    );

    // ─── Test 4: Disk persistence survives complete restart / Render redeploy! ───
    transport1.flushOutboundRetryCacheSync();
    const cacheFilePath = path.join(authDir, 'outbound-retry-cache.json');
    assert(fs.existsSync(cacheFilePath), 'flushOutboundRetryCacheSync writes outbound-retry-cache.json to authDir');

    const transportAfterRestart = new WhatsAppBaileysTransport({
      authDir,
      tenantId: 't_retry_test',
      whatsappManager: waManager,
      autoSyncContactsOnEmpty: false,
      allowEnvSessionRestore: false,
    });

    const recoveredAfterRestart = await transportAfterRestart.getMessageForRetry({
      id: 'RACE_MSG_001',
      remoteJid: '252634999888@s.whatsapp.net',
    });
    const recoveredGroupAfterRestart = await transportAfterRestart.getMessageForRetry({
      id: 'GRP_RELAY_001',
      remoteJid: '120363000111222@g.us',
    });

    assert(
      recoveredAfterRestart?.extendedTextMessage?.text === 'Asc walaal, fariintani marna ma noqonayso Waiting for this message!' &&
        recoveredGroupAfterRestart?.conversation === 'Group announcement test',
      'New transport instance after server restart recovers outbound messages from outbound-retry-cache.json'
    );

    // ─── Test 5: CloudStateSync preserves working Signal sessions & group keys across Render restarts while excluding status@broadcast & .tmp! ───
    const cloudDir = path.join(tmpRoot, 'cloud_root');
    const ownerAuth = path.join(cloudDir, 'owner_auth');
    fs.mkdirSync(ownerAuth, { recursive: true });
    fs.writeFileSync(path.join(ownerAuth, 'creds.json'), JSON.stringify({ registered: true, me: { id: '252634111222:1@s.whatsapp.net' } }));
    fs.writeFileSync(path.join(ownerAuth, 'pre-key-42.json'), JSON.stringify({ private: 'abc', public: 'def' }));
    fs.writeFileSync(path.join(ownerAuth, 'app-state-sync-key-1.json'), JSON.stringify({ keyData: 'xyz' }));
    fs.writeFileSync(path.join(ownerAuth, 'outbound-retry-cache.json'), fs.readFileSync(cacheFilePath, 'utf8'));
    // Active Signal sessions & group keys that MUST survive Render deploys (preventing mass cold-boot Waiting-for-message!)
    fs.writeFileSync(path.join(ownerAuth, 'session-252634999888.0.json'), '{"activeRatchet":1}');
    fs.writeFileSync(path.join(ownerAuth, 'sender-key-120363000111222@g.us--252634111222--1.json'), '{"activeGroupKey":1}');
    // Ephemeral status@broadcast & .tmp files that MUST stay excluded
    fs.writeFileSync(path.join(ownerAuth, 'sender-key-status@broadcast--252634111222--1.json'), '{"statusKey":1}');
    fs.writeFileSync(path.join(ownerAuth, 'sender-key-memory-status@broadcast.json'), '{"statusMem":1}');
    fs.writeFileSync(path.join(ownerAuth, 'creds.json.tmp'), '{"temp":1}');

    const store = new MemorySnapshotStore();
    const syncUpload = new CloudStateSync({
      store,
      baseDataDir: cloudDir,
      registryDbPath: path.join(cloudDir, 'reg.db'),
      ownerDbPath: path.join(cloudDir, 'owner.db'),
      ownerAuthDir: ownerAuth,
      debounceMs: 20,
    });
    await syncUpload.initialize();
    syncUpload.markDirty('tenant:owner:auth', true);
    await syncUpload.flushDirtyNow();

    const uploadedRow = store.rows.get('tenant:owner:auth');
    assert(Boolean(uploadedRow), 'CloudStateSync uploaded tenant:owner:auth snapshot');
    const uploadedBundle = JSON.parse(zlib.gunzipSync(uploadedRow!.payloadGz).toString('utf8'));
    assert(
      Boolean(uploadedBundle['creds.json']) &&
        Boolean(uploadedBundle['pre-key-42.json']) &&
        Boolean(uploadedBundle['app-state-sync-key-1.json']) &&
        Boolean(uploadedBundle['outbound-retry-cache.json']) &&
        Boolean(uploadedBundle['session-252634999888.0.json']) &&
        Boolean(uploadedBundle['sender-key-120363000111222@g.us--252634111222--1.json']),
      'CloudStateSync preserves durable creds, pre-keys, outbound-retry-cache & working Signal sessions/group keys across deploys'
    );
    assert(
      !uploadedBundle['sender-key-status@broadcast--252634111222--1.json'] &&
        !uploadedBundle['sender-key-memory-status@broadcast.json'] &&
        !uploadedBundle['creds.json.tmp'],
      'CloudStateSync excludes transient .tmp and status@broadcast sender-key files from snapshot'
    );

    // Wipe container disk & restore
    fs.rmSync(ownerAuth, { recursive: true, force: true });
    const syncRestore = new CloudStateSync({
      store,
      baseDataDir: cloudDir,
      registryDbPath: path.join(cloudDir, 'reg.db'),
      ownerDbPath: path.join(cloudDir, 'owner.db'),
      ownerAuthDir: ownerAuth,
      debounceMs: 20,
    });
    await syncRestore.initialize();
    await syncRestore.restoreAllIfMissing();

    assert(
      fs.existsSync(path.join(ownerAuth, 'creds.json')) &&
        fs.existsSync(path.join(ownerAuth, 'pre-key-42.json')) &&
        fs.existsSync(path.join(ownerAuth, 'outbound-retry-cache.json')) &&
        fs.existsSync(path.join(ownerAuth, 'session-252634999888.0.json')) &&
        fs.existsSync(path.join(ownerAuth, 'sender-key-120363000111222@g.us--252634111222--1.json')),
      'CloudStateSync restore brings back durable creds, pre-keys, outbound retry cache AND working Signal sessions cleanly'
    );
    assert(
      !fs.existsSync(path.join(ownerAuth, 'sender-key-status@broadcast--252634111222--1.json')) &&
        !fs.existsSync(path.join(ownerAuth, 'sender-key-memory-status@broadcast.json')),
      'CloudStateSync restore keeps status@broadcast sender keys fresh at iteration 0'
    );

    // ─── Test 6: Spec-compliant SignalRetryHandler fixes Baileys 6.7.x broken `fromMe` drop, injects inline `<keys>`, sets `count="2"` on `<enc>` & `<device-identity>`! ───
    const wsMock = new EventEmitter();
    let legacyBaileysReceiptCalls = 0;
    wsMock.on('CB:receipt', () => {
      legacyBaileysReceiptCalls++;
    });

    const specSentNodes: any[] = [];
    const specInjectedBundles: Array<{ jid: string; session: any }> = [];
    const specClearedSessions: string[] = [];
    const specGroupEncryptMeIds: string[] = [];

    const specSock: any = {
      ws: wsMock,
      user: { id: '252634111222:42@s.whatsapp.net', lid: '999888777666@lid' },
      authState: {
        creds: {
          me: { id: '252634111222:42@s.whatsapp.net', lid: '999888777666@lid' },
          account: {
            details: Buffer.from([1, 2, 3, 4]),
            accountSignatureKey: Buffer.alloc(32, 7),
            accountSignature: Buffer.alloc(64, 8),
            deviceSignature: Buffer.alloc(64, 9),
          },
        },
        keys: {
          set: async (data: any) => {
            if (data?.session) {
              for (const [k, v] of Object.entries(data.session)) {
                if (v === null) specClearedSessions.push(k);
              }
            }
          },
          transaction: async (fn: () => Promise<void>) => fn(),
        },
      },
      signalRepository: {
        jidToSignalProtocolAddress: (jid: string) => {
          const user = jid.split('@')[0].split(':')[0];
          const dev = jid.includes(':') ? jid.split(':')[1].split('@')[0] : '0';
          return `${user}.${dev}`;
        },
        injectE2ESession: async (args: { jid: string; session: any }) => {
          specInjectedBundles.push(args);
        },
        encryptMessage: async ({ jid }: { jid: string; data: Buffer }) => ({
          type: 'pkmsg',
          ciphertext: Buffer.from(`enc-for-${jid}`),
        }),
        encryptGroupMessage: async ({ group, meId }: { group: string; meId: string; data: Uint8Array }) => {
          specGroupEncryptMeIds.push(`${group}::${meId}`);
          return {
            ciphertext: Buffer.from('group-skmsg-bytes'),
            senderKeyDistributionMessage: Buffer.from('group-skdm-bytes'),
          };
        },
      },
      groupMetadata: async (jid: string) => ({
        id: jid,
        addressingMode: jid.includes('lidgrp') ? 'lid' : 'pn',
        participants: [{ id: '184930294829102@lid' }],
      }),
      assertSessions: async () => true,
      sendNode: async (node: any) => {
        specSentNodes.push(node);
      },
      sendMessage: async (jid: string, _c: any, opts?: any) => ({
        key: { id: opts?.messageId || 'SPEC_1', remoteJid: jid, fromMe: true },
        message: { conversation: 'Spec retry payload' },
      }),
      relayMessage: async () => 'ok',
      end: () => {},
    };

    const transportSpec = new WhatsAppBaileysTransport({
      authDir,
      tenantId: 't_spec_retry',
      whatsappManager: waManager,
      autoSyncContactsOnEmpty: false,
      allowEnvSessionRestore: false,
    });
    (transportSpec as any).socket = specSock;
    transportSpec.installSignalAndSendGuards(specSock);
    transportSpec.cacheOutboundRetryMessage('DM_SPEC_001', { conversation: 'Waad arki kartaa fariintan!' }, '252634777555@s.whatsapp.net');
    transportSpec.cacheOutboundRetryMessage('GRP_LID_001', { conversation: 'Group LID message!' }, '120363lidgrp@g.us');

    // Emit <receipt type="retry"> WITH `recipient` attr (which Baileys 6.7.24 dropped!) AND inline `<keys>`!
    wsMock.emit('CB:receipt', {
      tag: 'receipt',
      attrs: {
        id: 'DM_SPEC_001',
        type: 'retry',
        from: '252634777555@s.whatsapp.net',
        recipient: '252634111222@s.whatsapp.net',
        t: '1700000000',
      },
      content: [
        { tag: 'retry', attrs: { count: '2', id: 'DM_SPEC_001', v: '1' } },
        { tag: 'registration', attrs: {}, content: encodeBigEndian(12345678, 4) },
        {
          tag: 'keys',
          attrs: {},
          content: [
            { tag: 'identity', attrs: {}, content: Buffer.alloc(32, 1) },
            {
              tag: 'skey',
              attrs: {},
              content: [
                { tag: 'id', attrs: {}, content: encodeBigEndian(77, 3) },
                { tag: 'value', attrs: {}, content: Buffer.alloc(32, 2) },
                { tag: 'signature', attrs: {}, content: Buffer.alloc(64, 3) },
              ],
            },
            {
              tag: 'key',
              attrs: {},
              content: [
                { tag: 'id', attrs: {}, content: encodeBigEndian(88, 3) },
                { tag: 'value', attrs: {}, content: Buffer.alloc(32, 4) },
              ],
            },
          ],
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 60));

    assert(legacyBaileysReceiptCalls === 0, 'Spec SignalRetryHandler intercepted DM retry cleanly without double-running Baileys broken listener');
    assert(specClearedSessions.includes('252634777555.0'), 'Purged stale session before injecting inline <keys> prekey bundle');
    assert(
      specInjectedBundles.length === 1 &&
        specInjectedBundles[0].jid === '252634777555@s.whatsapp.net' &&
        specInjectedBundles[0].session.registrationId === 12345678 &&
        specInjectedBundles[0].session.signedPreKey?.keyId === 77 &&
        specInjectedBundles[0].session.preKey?.keyId === 88,
      'Directly injected recipient inline <keys> prekey bundle from <receipt type="retry">!'
    );

    const dmRetryMsgStanza = specSentNodes.find((n) => n?.tag === 'message' && n?.attrs?.id === 'DM_SPEC_001');
    const dmRetryAckStanza = specSentNodes.find((n) => n?.tag === 'ack' && n?.attrs?.id === 'DM_SPEC_001');
    const dmEncNode = dmRetryMsgStanza?.content?.find((c: any) => c.tag === 'participants')?.content?.[0]?.content?.[0];
    const dmDevIdNode = dmRetryMsgStanza?.content?.find((c: any) => c.tag === 'device-identity');
    assert(
      Boolean(
        dmRetryMsgStanza &&
          dmRetryMsgStanza.attrs.to === '252634777555@s.whatsapp.net' &&
          dmRetryMsgStanza.attrs.device_fanout === 'false' &&
          dmEncNode?.attrs?.type === 'pkmsg' &&
          dmEncNode?.attrs?.count === '2' &&
          dmDevIdNode &&
          dmRetryAckStanza?.attrs?.type === 'retry'
      ),
      'Sent spec-compliant DM retry stanza with count="2", pkmsg, <device-identity>, device_fanout="false" & <ack>!'
    );

    // ─── Test 7: Group LID retry + outbound encryptGroupMessage automatically uses `meLid` preserving companion `:42` device ID! ───
    assert(
      resolveGroupMeLid('252634111222:42@s.whatsapp.net', '999888777666@lid') === '999888777666:42@lid',
      'resolveGroupMeLid preserves companion device :42 when me.lid omits device suffix'
    );

    wsMock.emit('CB:receipt', {
      tag: 'receipt',
      attrs: {
        id: 'GRP_LID_001',
        type: 'retry',
        from: '120363lidgrp@g.us',
        participant: '184930294829102@lid',
        t: '1700000001',
      },
      content: [{ tag: 'retry', attrs: { count: '1', id: 'GRP_LID_001', v: '1' } }],
    });
    await new Promise((r) => setTimeout(r, 60));

    const grpRetryStanza = specSentNodes.find((n) => n?.tag === 'message' && n?.attrs?.id === 'GRP_LID_001');
    const grpSkEnc = grpRetryStanza?.content?.find((c: any) => c.tag === 'enc' && c.attrs?.type === 'skmsg');
    assert(
      Boolean(
        grpRetryStanza &&
          grpRetryStanza.attrs.to === '120363lidgrp@g.us' &&
          grpRetryStanza.attrs.participant === '184930294829102@lid' &&
          grpRetryStanza.attrs.addressing_mode === 'lid' &&
          grpSkEnc?.attrs?.count === '1' &&
          specGroupEncryptMeIds.includes('120363lidgrp@g.us::999888777666:42@lid')
      ),
      'Group LID retry encrypted SenderKey with meLid (:42@lid) + delivered targeted SKDM + skmsg with count="1" & addressing_mode="lid"!'
    );

    // ─── Test 8: Outbound encryptGroupMessage wrapper uses meLid for LID groups & keeps PN for PN groups / status@broadcast ───
    specGroupEncryptMeIds.length = 0;
    await specSock.signalRepository.encryptGroupMessage({
      group: '120363lidgrp@g.us',
      meId: '252634111222:42@s.whatsapp.net',
      data: Buffer.from('hello lid group'),
    });
    await specSock.signalRepository.encryptGroupMessage({
      group: '120363pngrp@g.us',
      meId: '252634111222:42@s.whatsapp.net',
      data: Buffer.from('hello pn group'),
    });
    await specSock.signalRepository.encryptGroupMessage({
      group: 'status@broadcast',
      meId: '252634111222:42@s.whatsapp.net',
      data: Buffer.from('hello status'),
    });
    assert(
      specGroupEncryptMeIds[0] === '120363lidgrp@g.us::999888777666:42@lid' &&
        specGroupEncryptMeIds[1] === '120363pngrp@g.us::252634111222:42@s.whatsapp.net' &&
        specGroupEncryptMeIds[2] === 'status@broadcast::252634111222:42@s.whatsapp.net',
      'Outbound encryptGroupMessage automatically uses meLid for LID groups while keeping PN for PN groups & status@broadcast!'
    );

    // Non-retry receipts (read/delivery) MUST pass straight through to Baileys default handler untouched!
    wsMock.emit('CB:receipt', {
      tag: 'receipt',
      attrs: { id: 'READ_001', type: 'read', from: '252634777555@s.whatsapp.net' },
    });
    assert(legacyBaileysReceiptCalls === 1, 'Non-retry receipts (read/delivery) pass straight through to Baileys untouched');

    await transportSpec.stop();

    // Verify proto.Message.fromObject roundtrip with rich media/quoted payload
    const richMsg: proto.IMessage = {
      extendedTextMessage: {
        text: 'Jawaab buuxda oo quoted ah',
        contextInfo: { stanzaId: 'ORIG_123', participant: '252634999888@s.whatsapp.net' },
      },
    };
    transport1.cacheOutboundRetryMessage('RICH_001', richMsg, '252634999888@s.whatsapp.net');
    transport1.flushOutboundRetryCacheSync();
    const transportRichCheck = new WhatsAppBaileysTransport({
      authDir,
      tenantId: 't_retry_test',
      whatsappManager: waManager,
      autoSyncContactsOnEmpty: false,
      allowEnvSessionRestore: false,
    });
    const richRecovered = await transportRichCheck.getMessageForRetry({ id: 'RICH_001' });
    assert(
      richRecovered?.extendedTextMessage?.text === 'Jawaab buuxda oo quoted ah' &&
        richRecovered?.extendedTextMessage?.contextInfo?.stanzaId === 'ORIG_123',
      'Persisted outbound retry cache preserves full quoted contextInfo proto structure cleanly'
    );

    await transport1.stop();
    await transportAfterRestart.stop();
    await transportRichCheck.stop();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) {
    process.exit(1);
  }
}

runWaitingMessageRetryTests().catch((err) => {
  console.error('❌ Waiting-Message Retry Test Suite Failed:', err);
  process.exit(1);
});
