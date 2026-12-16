import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import {
  Curve,
  encodeBigEndian,
  encodeWAMessage,
  generateRegistrationId,
  generateSignalPubKey,
  proto,
  signedKeyPair,
  unpadRandomMax16,
} from '@whiskeysockets/baileys';
// @ts-ignore - internal Baileys libsignal repository for REAL two-party Signal E2EE verification!
import { makeLibSignalRepository } from '@whiskeysockets/baileys/lib/Signal/libsignal.js';
import { WhatsAppBaileysTransport } from '../src/transports/whatsapp-baileys.js';
import { WhatsAppManagerService } from '../src/services/whatsapp-manager.service.js';
import { CloudSnapshotRow, CloudStateSync, ICloudSnapshotStore } from '../src/tenants/cloud-state-sync.js';
import { resolveGroupMeLid } from '../src/services/signal-retry-handler.js';
import {
  installSerializedSignalTransactions,
  makeCleanCacheableKeyStore,
  useAtomicMultiFileAuthState,
} from '../src/services/serialized-signal-key-store.js';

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

/**
 * Helper: Creates a real, independent WhatsApp Signal peer (e.g. a recipient's phone or
 * the owner's primary phone) using Baileys' real `makeLibSignalRepository` + Curve25519 keys.
 */
async function createRealSignalPeer(authDir: string, preKeyStartId: number = 100) {
  const { state } = await useAtomicMultiFileAuthState(authDir);
  const identityKey = Curve.generateKeyPair();
  const sKey = signedKeyPair(identityKey, 1);
  const registrationId = generateRegistrationId();
  state.creds.signedIdentityKey = identityKey;
  state.creds.signedPreKey = sKey;
  state.creds.registrationId = registrationId;

  const cleanStore = makeCleanCacheableKeyStore(state.keys);
  const preKeyPairs: Record<number, { private: Uint8Array; public: Uint8Array }> = {};
  const preKeyRecords: Record<string, any> = {};
  for (let i = 0; i < 10; i++) {
    const id = preKeyStartId + i;
    const kp = Curve.generateKeyPair();
    preKeyPairs[id] = kp;
    preKeyRecords[String(id)] = kp;
  }
  await cleanStore.set({ 'pre-key': preKeyRecords });

  const mockSock: any = {
    authState: {
      creds: state.creds,
      keys: {
        get: cleanStore.get.bind(cleanStore),
        set: cleanStore.set.bind(cleanStore),
      },
    },
  };
  installSerializedSignalTransactions(mockSock, cleanStore);
  const silentLogger: any = {
    level: 'silent',
    trace() {},
    debug() {},
    info() {},
    warn() {},
    error() {},
    fatal() {},
    child() { return this; },
  };
  const sigRepo = makeLibSignalRepository(mockSock.authState, silentLogger);

  let nextKeyCursor = preKeyStartId;
  const issuePreKeyBundle = () => {
    const preKeyId = nextKeyCursor++;
    const pk = preKeyPairs[preKeyId];
    return {
      registrationId,
      identityKey: generateSignalPubKey(identityKey.public),
      signedPreKey: {
        keyId: sKey.keyId,
        publicKey: generateSignalPubKey(sKey.keyPair.public),
        signature: sKey.signature,
      },
      preKey: pk
        ? {
            keyId: preKeyId,
            publicKey: generateSignalPubKey(pk.public),
          }
        : undefined,
      raw: {
        identityPublic: identityKey.public,
        skeyId: sKey.keyId,
        skeyPublic: sKey.keyPair.public,
        skeySignature: sKey.signature,
        preKeyId,
        preKeyPublic: pk?.public,
      },
    };
  };

  return {
    authState: mockSock.authState,
    sigRepo,
    issuePreKeyBundle,
  };
}

async function runWaitingMessageRetryTests(): Promise<void> {
  console.log('\n========================================');
  console.log('RUNNING TEST SUITE: WhatsApp "Waiting for this message" Permanent Fix & Real libsignal E2EE');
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

    const inFlightSendPromise = mockSocket.sendMessage(
      '252634999888@s.whatsapp.net',
      { text: 'Asc walaal, fariintani marna ma noqonayso Waiting for this message!' },
      { messageId: 'RACE_MSG_001' }
    );

    const retryPromise = transport1.getMessageForRetry({
      id: 'RACE_MSG_001',
      remoteJid: '252634999888@s.whatsapp.net',
      participant: '252634999888@s.whatsapp.net',
    });

    setTimeout(() => releaseSend(), 40);
    await inFlightSendPromise;
    const recoveredFromRace = await retryPromise;

    assert(
      recoveredFromRace?.extendedTextMessage?.text === 'Asc walaal, fariintani marna ma noqonayso Waiting for this message!',
      'In-flight retry receipt awaits pending sendMessage and recovers exact proto.IMessage (zero race condition)'
    );
    assert(clearedKeys.length === 0, 'Retry #1 fulfills cleanly without prematurely wiping Signal session');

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
    assert(cachedBeforeOrigRelay, 'wrappedRelay caches non-status payload BEFORE origRelay transmits on the wire');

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

    // ─── Test 5: CloudStateSync preserves durable auth + retry cache while EXCLUDING stale Signal ratchets across Render deploys! ───
    const cloudDir = path.join(tmpRoot, 'cloud_root');
    const ownerAuth = path.join(cloudDir, 'owner_auth');
    fs.mkdirSync(ownerAuth, { recursive: true });
    fs.writeFileSync(path.join(ownerAuth, 'creds.json'), JSON.stringify({ registered: true, me: { id: '252634111222:1@s.whatsapp.net' } }));
    fs.writeFileSync(path.join(ownerAuth, 'pre-key-42.json'), JSON.stringify({ private: 'abc', public: 'def' }));
    fs.writeFileSync(path.join(ownerAuth, 'app-state-sync-key-1.json'), JSON.stringify({ keyData: 'xyz' }));
    fs.writeFileSync(path.join(ownerAuth, 'outbound-retry-cache.json'), fs.readFileSync(cacheFilePath, 'utf8'));
    // Ephemeral forward-only Signal ratchets that MUST NOT be rolled back across Render zero-downtime deploys!
    fs.writeFileSync(path.join(ownerAuth, 'session-252634999888.0.json'), '{"staleRatchet":1}');
    fs.writeFileSync(path.join(ownerAuth, 'sender-key-120363000111222@g.us--252634111222--1.json'), '{"staleGroupKey":1}');
    fs.writeFileSync(path.join(ownerAuth, 'sender-key-memory-120363000111222@g.us.json'), '{"staleMem":1}');
    fs.writeFileSync(path.join(ownerAuth, 'sender-key-status@broadcast--252634111222--1.json'), '{"statusKey":1}');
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
        Boolean(uploadedBundle['outbound-retry-cache.json']),
      'CloudStateSync preserves durable creds, pre-keys, app-state keys & outbound-retry-cache across deploys'
    );
    assert(
      !uploadedBundle['session-252634999888.0.json'] &&
        !uploadedBundle['sender-key-120363000111222@g.us--252634111222--1.json'] &&
        !uploadedBundle['sender-key-memory-120363000111222@g.us.json'] &&
        !uploadedBundle['sender-key-status@broadcast--252634111222--1.json'] &&
        !uploadedBundle['creds.json.tmp'],
      'CloudStateSync EXCLUDES ephemeral session-*, sender-key-*, sender-key-memory-* & .tmp files so Render deploys NEVER restore rolled-back ratchets!'
    );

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
        !fs.existsSync(path.join(ownerAuth, 'session-252634999888.0.json')) &&
        !fs.existsSync(path.join(ownerAuth, 'sender-key-120363000111222@g.us--252634111222--1.json')),
      'CloudStateSync cold-boot restore brings back durable creds/pre-keys/retry-cache with clean fresh X3DH startup (zero rolled-back sessions)'
    );

    // ─── Test 6: Spec-compliant SignalRetryHandler emits direct `<enc>` (NO `<participants>` conflict!), injects inline `<keys>`, sets `count="2"` & `<device-identity>`! ───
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
          get: async () => ({}),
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
    const dmDirectEncNode = dmRetryMsgStanza?.content?.find((c: any) => c.tag === 'enc');
    const dmParticipantsNode = dmRetryMsgStanza?.content?.find((c: any) => c.tag === 'participants');
    const dmDevIdNode = dmRetryMsgStanza?.content?.find((c: any) => c.tag === 'device-identity');
    assert(
      Boolean(
        dmRetryMsgStanza &&
          dmRetryMsgStanza.attrs.to === '252634777555@s.whatsapp.net' &&
          dmRetryMsgStanza.attrs.device_fanout === 'false' &&
          dmDirectEncNode?.attrs?.type === 'pkmsg' &&
          dmDirectEncNode?.attrs?.count === '2' &&
          !dmParticipantsNode &&
          dmDevIdNode &&
          dmRetryAckStanza?.attrs?.type === 'retry'
      ),
      'Sent spec-compliant DM retry stanza with DIRECT top-level <enc count="2"> (ZERO <participants> conflict!), pkmsg, <device-identity>, device_fanout="false" & <ack>!'
    );

    // ─── Test 6b: Automatic `<ack class="message" error="479"/>` fallback resend (fires once, never loops!) ───
    const msgCountBefore479 = specSentNodes.filter((n) => n?.tag === 'message' && n?.attrs?.id === 'DM_SPEC_001').length;
    wsMock.emit('CB:ack', {
      tag: 'ack',
      attrs: { class: 'message', id: 'DM_SPEC_001', from: '252634777555@s.whatsapp.net', error: '479' },
    });
    await new Promise((r) => setTimeout(r, 50));
    const afterFirst479 = specSentNodes.filter((n) => n?.tag === 'message' && n?.attrs?.id === 'DM_SPEC_001');
    const fallbackStanza = afterFirst479[afterFirst479.length - 1];
    wsMock.emit('CB:ack', {
      tag: 'ack',
      attrs: { class: 'message', id: 'DM_SPEC_001', from: '252634777555@s.whatsapp.net', error: '479' },
    });
    await new Promise((r) => setTimeout(r, 40));
    const afterSecond479 = specSentNodes.filter((n) => n?.tag === 'message' && n?.attrs?.id === 'DM_SPEC_001');
    assert(
      afterFirst479.length === msgCountBefore479 + 1 &&
        Boolean(fallbackStanza?.content?.find((c: any) => c.tag === 'participants')) &&
        !fallbackStanza?.attrs?.device_fanout &&
        afterSecond479.length === afterFirst479.length,
      'Automatic <ack error="479"> recovery resends ONCE via <participants> fallback and never loops'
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

    wsMock.emit('CB:receipt', {
      tag: 'receipt',
      attrs: { id: 'READ_001', type: 'read', from: '252634777555@s.whatsapp.net' },
    });
    assert(legacyBaileysReceiptCalls === 1, 'Non-retry receipts (read/delivery) pass straight through to Baileys untouched');

    // ─── Test 9: REAL libsignal Concurrent Transaction Stress Test (ZERO Lost Ratchet Advances!) ───
    const botPeer = await createRealSignalPeer(path.join(tmpRoot, 'real_bot_auth'), 200);
    const recipPeer = await createRealSignalPeer(path.join(tmpRoot, 'real_recip_auth'), 300);
    const ownerPhonePeer = await createRealSignalPeer(path.join(tmpRoot, 'real_owner_phone_auth'), 400);

    const botJid = '252634949642:42@s.whatsapp.net';
    const recipJid = '252905883288@s.whatsapp.net';
    const ownerLidJid = '277923424645192@lid';

    // Initialize real X3DH session Bot -> Recipient
    await botPeer.sigRepo.injectE2ESession({ jid: recipJid, session: recipPeer.issuePreKeyBundle() });

    // Launch 10 CONCURRENT overlapping transactions + 2 throwing concurrent transactions!
    const concurrentCiphertexts: Array<{ index: number; type: 'pkmsg' | 'msg'; ciphertext: Buffer }> = [];
    const txPromises: Promise<void>[] = [];
    for (let i = 0; i < 10; i++) {
      const idx = i;
      txPromises.push(
        botPeer.authState.keys.transaction(async () => {
          // Small staggered delay to maximize overlap pressure
          await new Promise((r) => setTimeout(r, (idx % 3) * 5));
          const encoded = encodeWAMessage({ conversation: `Concurrent message #${idx}` });
          const enc = await botPeer.sigRepo.encryptMessage({ jid: recipJid, data: encoded });
          concurrentCiphertexts.push({ index: idx, type: enc.type, ciphertext: enc.ciphertext });
        })
      );
      if (idx === 3 || idx === 7) {
        txPromises.push(
          botPeer.authState.keys
            .transaction(async () => {
              await botPeer.authState.keys.set({ session: { 'dummy.0': { broken: true } } });
              throw new Error('Simulated concurrent transaction failure');
            })
            .catch(() => {})
        );
      }
    }
    await Promise.all(txPromises);

    let all10DecryptedCleanly = concurrentCiphertexts.length === 10;
    for (const item of concurrentCiphertexts) {
      try {
        const plainBuf = await recipPeer.sigRepo.decryptMessage({
          jid: botJid,
          type: item.type,
          ciphertext: item.ciphertext,
        });
        const decoded = proto.Message.decode(unpadRandomMax16(plainBuf));
        if (decoded.conversation !== `Concurrent message #${item.index}`) {
          all10DecryptedCleanly = false;
        }
      } catch (decErr: any) {
        console.error(`  [DEBUG] Concurrent decrypt failed at #${item.index}:`, decErr?.message);
        all10DecryptedCleanly = false;
      }
    }
    assert(
      all10DecryptedCleanly,
      'REAL libsignal: 10 overlapping concurrent transactions + 2 throwing transactions lost ZERO ratchet advances & all 10 decrypted cleanly!'
    );

    // ─── Test 10: REAL libsignal End-to-End Screenshot Reproduction (5 Burst Retries + Inline <keys> Rotation + Owner @lid Retry with Missing me.lid!) ───
    const e2eWs = new EventEmitter();
    const e2eSentStanzas: any[] = [];
    let assertSessionsCount = 0;

    botPeer.authState.creds.me = { id: botJid }; // Intentionally OMIT `lid` to test owner `@lid` self-detection!
    botPeer.authState.creds.account = {
      details: Buffer.from([10, 20, 30]),
      accountSignatureKey: Buffer.alloc(32, 5),
      accountSignature: Buffer.alloc(64, 6),
      deviceSignature: Buffer.alloc(64, 7),
    };

    const e2eSock: any = {
      ws: e2eWs,
      user: { id: botJid },
      authState: botPeer.authState,
      signalRepository: botPeer.sigRepo,
      assertSessions: async (jids: string[]) => {
        assertSessionsCount++;
        for (const j of jids) {
          if (j.startsWith('252905883288')) {
            await botPeer.sigRepo.injectE2ESession({ jid: j, session: recipPeer.issuePreKeyBundle() });
          } else if (j.startsWith('277923424645192')) {
            await botPeer.sigRepo.injectE2ESession({ jid: j, session: ownerPhonePeer.issuePreKeyBundle() });
          }
        }
        return true;
      },
      sendNode: async (node: any) => {
        e2eSentStanzas.push(node);
      },
      sendMessage: async () => ({}),
      relayMessage: async () => 'ok',
      end: () => {},
    };

    const e2eTransport = new WhatsAppBaileysTransport({
      authDir: path.join(tmpRoot, 'real_bot_auth'),
      tenantId: 't_e2e_real',
      whatsappManager: waManager,
      autoSyncContactsOnEmpty: false,
      allowEnvSessionRestore: false,
    });
    (e2eTransport as any).socket = e2eSock;
    e2eTransport.installSignalAndSendGuards(e2eSock);

    // Cache 5 consecutive outbound replies sent to +252 905 883 288
    const burstTexts = [
      'Wcs walaal, sidee tahay?',
      'Haa waan kaa caawin karaa lambarkaas.',
      'Fariintii 3aad waa kan.',
      'Fariintii 4aad waa la arkaa!',
      'Fariintii 5aad waligeed ma istaagayso!',
    ];
    for (let i = 0; i < burstTexts.length; i++) {
      e2eTransport.cacheOutboundRetryMessage(`BURST_${i + 1}`, { conversation: burstTexts[i] }, recipJid);
    }

    // Fire ALL 5 `<receipt type="retry" count="1">` SIMULTANEOUSLY (reproducing the screenshot burst!)
    for (let i = 0; i < burstTexts.length; i++) {
      e2eWs.emit('CB:receipt', {
        tag: 'receipt',
        attrs: { id: `BURST_${i + 1}`, type: 'retry', from: recipJid, t: String(1700000100 + i) },
        content: [{ tag: 'retry', attrs: { count: '1', id: `BURST_${i + 1}`, v: '1' } }],
      });
    }
    await new Promise((r) => setTimeout(r, 250));

    let all5BurstDecrypted = true;
    for (let i = 0; i < burstTexts.length; i++) {
      const stanza = e2eSentStanzas.find((n) => n?.tag === 'message' && n?.attrs?.id === `BURST_${i + 1}`);
      const encNode = stanza?.content?.find((c: any) => c.tag === 'enc');
      if (!stanza || !encNode || stanza.content.some((c: any) => c.tag === 'participants')) {
        all5BurstDecrypted = false;
        break;
      }
      try {
        const plain = await recipPeer.sigRepo.decryptMessage({
          jid: botJid,
          type: encNode.attrs.type,
          ciphertext: encNode.content,
        });
        const decoded = proto.Message.decode(unpadRandomMax16(plain));
        if (decoded.conversation !== burstTexts[i]) {
          all5BurstDecrypted = false;
        }
      } catch (err: any) {
        console.error(`  [DEBUG] Burst #${i + 1} decrypt failed:`, err?.message);
        all5BurstDecrypted = false;
      }
    }
    assert(
      all5BurstDecrypted && assertSessionsCount === 1,
      `REAL libsignal: 5 simultaneous burst retries serialized cleanly with 1 fresh X3DH session (assertCalls=${assertSessionsCount}) & ALL 5 decrypted byte-for-byte!`
    );

    // Now Recipient reinstalls WhatsApp (brand-new identity key!) and sends retry #2 with REAL inline `<keys>`!
    const recipReinstalledPeer = await createRealSignalPeer(path.join(tmpRoot, 'real_recip_reinstalled'), 500);
    const freshBundle = recipReinstalledPeer.issuePreKeyBundle();
    e2eSentStanzas.length = 0;

    e2eWs.emit('CB:receipt', {
      tag: 'receipt',
      attrs: { id: 'BURST_1', type: 'retry', from: recipJid, t: '1700000200' },
      content: [
        { tag: 'retry', attrs: { count: '2', id: 'BURST_1', v: '1' } },
        { tag: 'registration', attrs: {}, content: encodeBigEndian(freshBundle.registrationId, 4) },
        {
          tag: 'keys',
          attrs: {},
          content: [
            { tag: 'identity', attrs: {}, content: freshBundle.raw.identityPublic },
            {
              tag: 'skey',
              attrs: {},
              content: [
                { tag: 'id', attrs: {}, content: encodeBigEndian(freshBundle.raw.skeyId, 3) },
                { tag: 'value', attrs: {}, content: freshBundle.raw.skeyPublic },
                { tag: 'signature', attrs: {}, content: freshBundle.raw.skeySignature },
              ],
            },
            {
              tag: 'key',
              attrs: {},
              content: [
                { tag: 'id', attrs: {}, content: encodeBigEndian(freshBundle.raw.preKeyId, 3) },
                { tag: 'value', attrs: {}, content: freshBundle.raw.preKeyPublic },
              ],
            },
          ],
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 120));

    const inlineRetryStanza = e2eSentStanzas.find((n) => n?.tag === 'message' && n?.attrs?.id === 'BURST_1');
    const inlineEncNode = inlineRetryStanza?.content?.find((c: any) => c.tag === 'enc');
    let inlineDecryptedText = '';
    if (inlineEncNode) {
      const plain = await recipReinstalledPeer.sigRepo.decryptMessage({
        jid: botJid,
        type: inlineEncNode.attrs.type,
        ciphertext: inlineEncNode.content,
      });
      inlineDecryptedText = proto.Message.decode(unpadRandomMax16(plain)).conversation || '';
    }
    assert(
      inlineDecryptedText === burstTexts[0] && inlineEncNode?.attrs?.count === '2',
      'REAL libsignal: Recipient who rotated identity + attached inline <keys> decrypted retry #2 byte-for-byte!'
    );

    // Now Owner's OWN primary phone retries from `@lid` (`277923424645192@lid`) with `recipient="252905883288@s.whatsapp.net"` while `creds.me.lid` was MISSING!
    e2eSentStanzas.length = 0;
    e2eWs.emit('CB:receipt', {
      tag: 'receipt',
      attrs: {
        id: 'BURST_2',
        type: 'retry',
        from: ownerLidJid,
        recipient: recipJid,
        t: '1700000300',
      },
      content: [{ tag: 'retry', attrs: { count: '1', id: 'BURST_2', v: '1' } }],
    });
    await new Promise((r) => setTimeout(r, 120));

    const ownerRetryStanza = e2eSentStanzas.find((n) => n?.tag === 'message' && n?.attrs?.id === 'BURST_2');
    const ownerEncNode = ownerRetryStanza?.content?.find((c: any) => c.tag === 'enc');
    let ownerDecryptedDest = '';
    let ownerDecryptedText = '';
    if (ownerEncNode) {
      const plain = await ownerPhonePeer.sigRepo.decryptMessage({
        jid: botJid,
        type: ownerEncNode.attrs.type,
        ciphertext: ownerEncNode.content,
      });
      const decoded = proto.Message.decode(unpadRandomMax16(plain));
      ownerDecryptedDest = decoded.deviceSentMessage?.destinationJid || '';
      ownerDecryptedText = decoded.deviceSentMessage?.message?.conversation || '';
    }
    assert(
      ownerRetryStanza?.attrs?.to === ownerLidJid &&
        ownerRetryStanza?.attrs?.recipient === recipJid &&
        ownerRetryStanza?.attrs?.device_fanout === 'false' &&
        !ownerRetryStanza?.content?.some((c: any) => c.tag === 'participants') &&
        ownerDecryptedDest === recipJid &&
        ownerDecryptedText === burstTexts[1] &&
        botPeer.authState.creds.me.lid === ownerLidJid,
      'REAL libsignal: Owner primary phone @lid retry (even when me.lid was missing!) auto-detected self, backfilled me.lid, and decrypted exact deviceSentMessage!'
    );

    // ─── Test 11: `<notification type="encrypt"><identity/></notification>` & `<notification type="devices">` Auto-Heal! ───
    (e2eTransport as any).userDevicesCache.set('252905883288', [{ user: '252905883288', device: 0 }]);
    const sessBeforeNotif = await botPeer.authState.keys.get('session', ['252905883288.0']);
    e2eWs.emit('CB:notification', {
      tag: 'notification',
      attrs: { id: 'NOTIF_ID_1', type: 'encrypt', from: recipJid },
      content: [{ tag: 'identity', attrs: {} }],
    });
    await new Promise((r) => setTimeout(r, 80));
    const sessAfterNotif = await botPeer.authState.keys.get('session', ['252905883288.0']);
    const devCacheAfterNotif = (e2eTransport as any).userDevicesCache.get('252905883288');
    assert(
      Boolean(sessBeforeNotif['252905883288.0']) &&
        !sessAfterNotif['252905883288.0'] &&
        devCacheAfterNotif === undefined,
      '<notification type="encrypt"><identity/></notification> immediately purges stale peer session AND evicts userDevicesCache!'
    );

    // Test `<notification type="devices">` `<remove>` purges removed device session & evicts device cache
    await botPeer.authState.keys.set({ session: { '252905883288.3': { oldDevice: true } } });
    (e2eTransport as any).userDevicesCache.set('252905883288', [{ user: '252905883288', device: 3 }]);
    e2eWs.emit('CB:notification', {
      tag: 'notification',
      attrs: { id: 'NOTIF_DEV_1', type: 'devices', from: recipJid },
      content: [
        {
          tag: 'remove',
          attrs: { jid: recipJid },
          content: [{ tag: 'device', attrs: { jid: '252905883288:3@s.whatsapp.net' } }],
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 80));
    const removedDevSess = await botPeer.authState.keys.get('session', ['252905883288.3']);
    assert(
      !removedDevSess['252905883288.3'] && (e2eTransport as any).userDevicesCache.get('252905883288') === undefined,
      '<notification type="devices"> purges removed device session & evicts stale USync device cache!'
    );

    // ─── Test 12: Cross-JID LID Ciphertext Guard & Fake `<myPhone>@lid` Node Strip! ───
    const encryptCalledJids: string[] = [];
    const sentFramesGuard: any[] = [];
    const crossGuardSock: any = {
      user: { id: '252634111222:42@s.whatsapp.net', lid: '999888777666:42@lid' },
      authState: { creds: { me: { id: '252634111222:42@s.whatsapp.net', lid: '999888777666:42@lid' } }, keys: { set: async () => {} } },
      assertSessions: async () => true,
      signalRepository: {
        jidToSignalProtocolAddress: (j: string) => j,
        encryptMessage: async ({ jid }: { jid: string; data: Buffer }) => {
          encryptCalledJids.push(jid);
          if (encryptCalledJids.length === 1) {
            throw new Error('No session record');
          }
          return { type: 'pkmsg', ciphertext: Buffer.from(`clean-${jid}`) };
        },
      },
      sendNode: async (frame: any) => {
        sentFramesGuard.push(frame);
        return frame;
      },
      end: () => {},
    };
    transportSpec.installSignalAndSendGuards(crossGuardSock);

    const ownerEncRes = await crossGuardSock.signalRepository.encryptMessage({
      jid: '252634111222:0@s.whatsapp.net',
      data: Buffer.from('test-owner-pn'),
    });
    assert(
      encryptCalledJids.every((j) => j === '252634111222:0@s.whatsapp.net') &&
        ownerEncRes.ciphertext.toString() === 'clean-252634111222:0@s.whatsapp.net',
      'wrappedEncrypt heals exact PN JID via assertSessions and NEVER substitutes mismatched @lid ciphertext into @s.whatsapp.net!'
    );

    await crossGuardSock.sendNode({
      tag: 'message',
      attrs: { id: 'STRIP_LID_1', to: '123456789012345@lid', type: 'text' },
      content: [
        {
          tag: 'participants',
          attrs: {},
          content: [
            { tag: 'to', attrs: { jid: '252634111222@lid' }, content: [{ tag: 'enc', attrs: { v: '2', type: 'msg' }, content: Buffer.from('bad') }] },
            { tag: 'to', attrs: { jid: '123456789012345@lid' }, content: [{ tag: 'enc', attrs: { v: '2', type: 'pkmsg' }, content: Buffer.from('good') }] },
          ],
        },
      ],
    });
    const strippedPartNodes = sentFramesGuard[0]?.content?.[0]?.content || [];
    assert(
      strippedPartNodes.length === 1 && strippedPartNodes[0]?.attrs?.jid === '123456789012345@lid',
      'wrappedSendNode strips malformed `<myPhone>@lid` participant node while preserving valid recipient node'
    );

    // ─── Test 13: REAL libsignal Deadlock Immunity (Slow Network Transaction NEVER Blocks Concurrent Incoming Decrypts!) ───
    const dlBot = await createRealSignalPeer(path.join(tmpRoot, 'dl_bot_auth'), 600);
    const dlRecip = await createRealSignalPeer(path.join(tmpRoot, 'dl_recip_auth'), 700);
    const dlBotJid = '252674949642:1@s.whatsapp.net';
    const dlRecipJid = '252634949642@s.whatsapp.net';

    // Establish bidirectional Signal sessions
    await dlBot.sigRepo.injectE2ESession({ jid: dlRecipJid, session: dlRecip.issuePreKeyBundle() });
    const initEnc = await dlBot.sigRepo.encryptMessage({
      jid: dlRecipJid,
      data: encodeWAMessage({ conversation: 'Handshake hello' }),
    });
    await dlRecip.sigRepo.decryptMessage({ jid: dlBotJid, type: initEnc.type, ciphertext: initEnc.ciphertext });

    // Prepare 5 incoming messages from recipient -> bot (simulating live handleMessage bursts!)
    const incomingCiphertexts: Array<{ type: 'pkmsg' | 'msg'; ciphertext: Buffer; text: string }> = [];
    for (let i = 0; i < 5; i++) {
      const txt = `Incoming live chat #${i + 1}`;
      const enc = await dlRecip.sigRepo.encryptMessage({
        jid: dlBotJid,
        data: encodeWAMessage({ conversation: txt }),
      });
      incomingCiphertexts.push({ type: enc.type, ciphertext: enc.ciphertext, text: txt });
    }

    // Start a slow 600ms network-bound transaction (simulating relayMessage waiting on assertSessions/query)
    // AND simultaneously decrypt all 5 incoming messages + encrypt concurrently on the EXACT SAME JID!
    const dlStart = Date.now();
    const slowTxPromise = dlBot.authState.keys.transaction(async () => {
      await new Promise((r) => setTimeout(r, 600));
      return await dlBot.sigRepo.encryptMessage({
        jid: dlRecipJid,
        data: encodeWAMessage({ conversation: 'Slow outbound reply after network wait' }),
      });
    });

    // While slowTxPromise is mid-flight, decrypt all 5 incoming messages outside transaction (just like Baileys handleMessage!)
    const decryptedIncoming = await Promise.all(
      incomingCiphertexts.map(async (item) => {
        const plain = await dlBot.sigRepo.decryptMessage({
          jid: dlRecipJid,
          type: item.type,
          ciphertext: item.ciphertext,
        });
        return proto.Message.decode(unpadRandomMax16(plain)).conversation || '';
      })
    );
    const decryptElapsedMs = Date.now() - dlStart;
    const slowOutboundEnc = await slowTxPromise;
    const recipReadSlow = proto.Message.decode(
      unpadRandomMax16(
        await dlRecip.sigRepo.decryptMessage({
          jid: dlBotJid,
          type: slowOutboundEnc.type,
          ciphertext: slowOutboundEnc.ciphertext,
        })
      )
    ).conversation;

    assert(
      decryptElapsedMs < 450 &&
        decryptedIncoming.every((t, idx) => t === `Incoming live chat #${idx + 1}`) &&
        recipReadSlow === 'Slow outbound reply after network wait',
      `REAL libsignal deadlock immunity: 5 concurrent incoming decrypts completed in ${decryptElapsedMs}ms (unblocked by 600ms outbound transaction) & outbound reply decrypted cleanly!`
    );

    // ─── Test 14: sendMedia() 400 bad-request recovers cleanly via Primary-Device Direct Relay (NO redundant retry!) ───
    let mediaSendAttempts = 0;
    let mediaDirectRelayTarget = '';
    const mediaFallbackSock: any = {
      user: { id: '252674949642:1@s.whatsapp.net', lid: '111222333444:1@lid' },
      authState: { creds: { me: { id: '252674949642:1@s.whatsapp.net', lid: '111222333444:1@lid' } }, keys: { set: async () => {} } },
      waUploadToServer: async () => ({ mediaUrl: 'https://mmg.whatsapp.net/test-media', directPath: '/v/t62/test' }),
      sendMessage: async () => {
        mediaSendAttempts++;
        const err: any = new Error('bad-request');
        err.data = 400;
        throw err;
      },
      relayMessage: async (jid: string, _msg: any, opts: any) => {
        mediaDirectRelayTarget = `${jid}|${opts?.participant?.jid || ''}`;
        return opts?.messageId || 'RELAY_MEDIA_OK';
      },
      sendPresenceUpdate: async () => {},
      end: () => {},
    };
    const mediaFallbackTransport = new WhatsAppBaileysTransport({
      authDir,
      tenantId: 't_media_fallback',
      whatsappManager: waManager,
      autoSyncContactsOnEmpty: false,
      allowEnvSessionRestore: false,
    });
    (mediaFallbackTransport as any).socket = mediaFallbackSock;
    (mediaFallbackTransport as any).connected = true;

    const mediaRecovered = await mediaFallbackTransport.sendMedia('252634949642@s.whatsapp.net', {
      type: 'image',
      dataBuffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]),
      mimeType: 'image/jpeg',
      caption: 'Fallback media test',
    });
    assert(
      mediaRecovered === true &&
        mediaSendAttempts === 1 &&
        mediaDirectRelayTarget === '252634949642@s.whatsapp.net|252634949642@s.whatsapp.net',
      `sendMedia() recovered from 400 bad-request via primary-device direct relay in 1 attempt (attempts=${mediaSendAttempts}, target=${mediaDirectRelayTarget})!`
    );
    await mediaFallbackTransport.stop();

    await e2eTransport.stop();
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
