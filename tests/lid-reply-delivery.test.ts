import fs from 'fs';
import os from 'os';
import path from 'path';
import { WhatsAppBaileysTransport } from '../src/transports/whatsapp-baileys.js';
import { WhatsAppManagerService } from '../src/services/whatsapp-manager.service.js';
import { TenantRegistry } from '../src/tenants/tenant-registry.js';
import { TenantManager } from '../src/tenants/tenant-manager.js';
import { config } from '../src/config/env.js';
import { botPeerRegistry, BotPingPongGuard } from '../src/pipeline/bot-peer-guard.js';
import { OutboundQueue } from '../src/transports/outbound-queue.js';
import { GeminiProvider } from '../src/ai/gemini.provider.js';
import { QuotaTracker } from '../src/ai/quota-tracker.js';
import { proto } from '@whiskeysockets/baileys';

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) {
    console.log(`  [PASS] ${message}`);
    passed++;
  } else {
    console.error(`  [FAIL] ${message}`);
    failed++;
  }
}

export async function runLidReplyDeliveryTests(): Promise<{ passed: boolean; message: string }> {
  console.log('\n========================================');
  console.log('RUNNING TEST SUITE: Subscriber @lid DM Reply Delivery, Signal Self-Heal & Zero Seen-Zone');
  console.log('========================================');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardoso-lid-delivery-'));
  const prevPace = process.env.WHATSAPP_TYPING_PACE_MS;
  const prevBurst = process.env.WHATSAPP_BURST_MS;
  process.env.WHATSAPP_TYPING_PACE_MS = '0';
  process.env.WHATSAPP_BURST_MS = '0';

  try {
    const authDir = path.join(tmpDir, 'auth_sub');
    fs.mkdirSync(authDir, { recursive: true });
    const waManager = new WhatsAppManagerService({
      authDir,
      statusStoragePath: path.join(tmpDir, 'statuses.json'),
    });
    waManager.setBotJid('252634555111@s.whatsapp.net');

    const transport = new WhatsAppBaileysTransport({
      authDir,
      tenantId: 't_sub_lid_test',
      allowedPhone: '252634555111',
      whatsappManager: waManager,
      autoSyncContactsOnEmpty: false,
      allowEnvSessionRestore: false,
    });

    const readReceipts: any[] = [];
    const sentMessages: Array<{ jid: string; payload: any; options?: any }> = [];

    const mockSocket: any = {
      user: { id: '252634555111:12@s.whatsapp.net' },
      authState: { creds: { me: { id: '252634555111:12@s.whatsapp.net' } }, keys: { set: async () => {} } },
      readMessages: async (keys: any[]) => {
        readReceipts.push(...keys);
      },
      sendPresenceUpdate: async () => {},
      sendMessage: async (jid: string, payload: any, options?: any) => {
        sentMessages.push({ jid, payload, options });
        return { key: { id: `sent_${sentMessages.length}`, remoteJid: jid, fromMe: true } };
      },
      end: () => {},
    };
    (transport as any).socket = mockSocket;
    (transport as any).connected = true;

    // ─── Test 1: Zero premature "Seen-Zone" when handler stays silent ────────
    let receivedIncoming: any = null;
    transport.onMessage(async (msg) => {
      receivedIncoming = msg;
      // Intentionally do NOT reply (e.g., [SILENCE], !off, BotPeerGuard, unmentioned group)
    });

    await (transport as any).processIncomingBaileysMessage(
      {
        key: {
          id: 'lid_silent_1',
          remoteJid: '184930294829102@lid',
          senderPn: '252634777888@s.whatsapp.net',
          fromMe: false,
        },
        pushName: 'Khadar',
        message: { conversation: 'ok' },
        messageTimestamp: Math.floor(Date.now() / 1000),
      },
      'notify'
    );

    assert(
      readReceipts.length === 0,
      `Zero premature "Seen" receipt when bot does not reply (readReceipts=${readReceipts.length})`
    );
    assert(
      receivedIncoming?.chatId === '252634777888@s.whatsapp.net' &&
        receivedIncoming?.senderId === '252634777888@s.whatsapp.net' &&
        receivedIncoming?.senderPhone === '252634777888',
      `Incoming @lid private DM with senderPn normalizes to canonical @s.whatsapp.net (got chatId=${receivedIncoming?.chatId}, phone=${receivedIncoming?.senderPhone})`
    );

    // ─── Test 2: Replying to @lid DM marks Seen ONLY on reply & sends to @s.whatsapp.net ──
    transport.onMessage(async (msg) => {
      await transport.sendMessage(msg.chatId, 'Wcs sxb, maxaa jira?', {
        replyToMessageId: msg.id,
      });
    });

    await (transport as any).processIncomingBaileysMessage(
      {
        key: {
          id: 'lid_reply_2',
          remoteJid: '184930294829102@lid',
          senderPn: '252634777888@s.whatsapp.net',
          fromMe: false,
        },
        pushName: 'Khadar',
        message: { conversation: 'asc sxb' },
        messageTimestamp: Math.floor(Date.now() / 1000),
      },
      'notify'
    );

    assert(
      readReceipts.length === 1 && readReceipts[0]?.id === 'lid_reply_2',
      `Marks message Seen ONLY right when an actual reply is sent (readReceipts=${readReceipts.length})`
    );
    assert(
      sentMessages.length === 1 &&
        sentMessages[0].jid === '252634777888@s.whatsapp.net' &&
        sentMessages[0].options?.quoted === undefined,
      `Delivers reply to @s.whatsapp.net without broken cross-JID @lid quote (jid=${sentMessages[0]?.jid}, hasQuoted=${Boolean(sentMessages[0]?.options?.quoted)})`
    );

    // ─── Test 3: Follow-up @lid DM WITHOUT inline senderPn resolves via cached lidToPnMap ──
    sentMessages.length = 0;
    await (transport as any).processIncomingBaileysMessage(
      {
        key: {
          id: 'lid_followup_3',
          remoteJid: '184930294829102@lid',
          fromMe: false,
        },
        pushName: 'Khadar',
        message: { conversation: 'xagee joogtaa caawa?' },
        messageTimestamp: Math.floor(Date.now() / 1000),
      },
      'notify'
    );

    assert(
      sentMessages.length === 1 && sentMessages[0].jid === '252634777888@s.whatsapp.net',
      `Follow-up @lid DM without senderPn resolves via cached lidToPnMap to @s.whatsapp.net (got ${sentMessages[0]?.jid})`
    );

    // ─── Test 4: Baileys 6.7.9 creds.me.lid === undefined crash guard ────────
    let relaySawSafeLid = false;
    const crashTestSocket: any = {
      user: { id: '252634555111:12@s.whatsapp.net' },
      authState: { creds: { me: { id: '252634555111:12@s.whatsapp.net' } } }, // lid is undefined!
      relayMessage: async (jid: string) => {
        // Exact line from Baileys 6.7.9 messages-send.js:412 that previously threw TypeError:
        const lidPart = crashTestSocket.authState.creds?.me?.lid.split(':')[0] || '252634555111';
        relaySawSafeLid = jid.endsWith('@lid') && lidPart === '252634555111';
        return 'msg_ok';
      },
    };
    transport.installStatusHooks(crashTestSocket);
    await crashTestSocket.relayMessage('999888777666@lid', { conversation: 'hi' }, {});
    assert(
      relaySawSafeLid,
      'Baileys 6.7.9 relayMessage guard prevents creds.me.lid.split(":") TypeError crash on newly paired devices'
    );

    // ─── Test 5: Signal encryptMessage self-heals 1-on-1 DM instead of silently dropping! ──
    let dmEncryptAttempts = 0;
    let assertSessionsCalled = 0;
    const guardSocket: any = {
      user: { id: '252634555111:12@s.whatsapp.net' },
      authState: { creds: { me: { id: '252634555111:12@s.whatsapp.net' } }, keys: { set: async () => {} } },
      assertSessions: async () => {
        assertSessionsCalled++;
      },
      signalRepository: {
        jidToSignalProtocolAddress: (j: string) => j,
        encryptMessage: async ({ jid }: { jid: string; data: Buffer }) => {
          dmEncryptAttempts++;
          if (jid.startsWith('252634777888') && dmEncryptAttempts === 1) {
            throw new Error('No session record');
          }
          if (jid.startsWith('252634000000')) {
            throw new Error('No session record');
          }
          return { type: 'pkmsg', ciphertext: Buffer.from('encrypted-ok') };
        },
      },
      sendNode: async (frame: any) => frame,
      relayMessage: async (jid: string) => {
        if (jid === 'status@broadcast') {
          // Simulate status@broadcast encountering an un-sessioned contact
          const res = await guardSocket.signalRepository.encryptMessage({
            jid: '252634000000@s.whatsapp.net',
            data: Buffer.from('status-skdm'),
          });
          return res;
        }
        return 'ok';
      },
    };
    transport.installSignalAndSendGuards(guardSocket);
    transport.installStatusHooks(guardSocket);

    const dmEnc = await guardSocket.signalRepository.encryptMessage({
      jid: '252634777888@s.whatsapp.net',
      data: Buffer.from('hello'),
    });
    assert(
      assertSessionsCalled === 1 && dmEnc.ciphertext.toString() === 'encrypted-ok',
      `1-on-1 DM encryptMessage self-heals "No session record" via assertSessions + retry (assertCalls=${assertSessionsCalled})`
    );

    // Primary recipient device that STILL has no session must throw (NOT silently return 0-byte buffer!)
    let primaryDmThrew = false;
    try {
      await guardSocket.signalRepository.encryptMessage({
        jid: '252634000000@s.whatsapp.net',
        data: Buffer.from('hello'),
      });
    } catch {
      primaryDmThrew = true;
    }
    assert(
      primaryDmThrew,
      'Primary 1-on-1 DM recipient with unrecoverable session throws cleanly instead of silently dropping to 0 bytes'
    );

    // Status@broadcast STILL gracefully skips un-sessioned contact without crashing status post!
    const statusRes = await guardSocket.relayMessage(
      'status@broadcast',
      { extendedTextMessage: { text: 'test' } },
      { statusJidList: ['252634000000@s.whatsapp.net'] }
    );
    assert(
      Buffer.isBuffer(statusRes?.ciphertext) && statusRes.ciphertext.length === 0,
      'status@broadcast still gracefully skips un-sessioned contact without crashing status posting'
    );

    // sendNode guard rejects non-status stanza if ALL participant nodes had empty ciphertext
    let emptyParticipantsThrew = false;
    try {
      await guardSocket.sendNode({
        tag: 'message',
        attrs: { to: '252634777888@s.whatsapp.net', id: 'm1' },
        content: [
          {
            tag: 'participants',
            attrs: {},
            content: [
              { tag: 'to', attrs: { jid: '252634777888@s.whatsapp.net' }, content: [{ tag: 'enc', attrs: {}, content: Buffer.alloc(0) }] },
            ],
          },
        ],
      });
    } catch {
      emptyParticipantsThrew = true;
    }
    assert(
      emptyParticipantsThrew,
      'sendNode aborts non-status stanza instead of silently transmitting empty <participants> ghost message'
    );

    // ─── Test 6: Dual-target fallback in sendMessage (PN fails -> retries original @lid!) ──
    const fallbackTargets: string[] = [];
    const fallbackSocket: any = {
      user: { id: '252634555111:12@s.whatsapp.net' },
      readMessages: async () => {},
      sendPresenceUpdate: async () => {},
      sendMessage: async (jid: string) => {
        fallbackTargets.push(jid);
        if (jid.endsWith('@s.whatsapp.net')) {
          throw new Error('PN session rejected');
        }
        return { key: { id: 'fallback_lid_ok', remoteJid: jid, fromMe: true } };
      },
      end: () => {},
    };
    (transport as any).socket = fallbackSocket;
    transport.recordLidPnMapping('184930294829102@lid', '252634777888@s.whatsapp.net');
    const fallbackOk = await transport.sendMessage('252634777888@s.whatsapp.net', 'Haye sxb');
    assert(
      fallbackOk === true && fallbackTargets.includes('184930294829102@lid'),
      `sendMessage automatically falls back to alternate @lid when PN send throws (targets=${JSON.stringify(fallbackTargets)})`
    );

    await transport.stop();
    waManager.setSocket(null);

    // ─── Test 7: Full End-to-End Registered Personal Subscriber Flow ─────────
    botPeerRegistry.clearForTests();
    const regDbPath = path.join(tmpDir, 'tenants_registry.db');
    const registry = new TenantRegistry(regDbPath);
    registry.initialize();
    const testConfig = {
      ...config,
      database: { ...config.database, path: path.join(tmpDir, 'owner.db') },
      security: { ...config.security, adminPhoneNumbers: ['252634949642'] },
      messaging: { ...config.messaging, mode: 'baileys' as const },
    };
    const manager = new TenantManager(registry, testConfig, { startSockets: false });
    await manager.initialize();

    const subCtx = await manager.createAndStartSubscriber({
      name: 'Axmed Jaamac',
      phone: '252634666111',
      category: 'personal',
      planTier: 'trial_free',
      durationDays: 30,
    });

    // Wire a mock connected socket onto the subscriber transport & stub AI response
    const subSent: Array<{ jid: string; text: string }> = [];
    const subReads: string[] = [];
    (subCtx.ai as any).generateResponse = async () => ({
      text: 'Haye sxb, waa caadi maxaa jira?',
      provider: 'gemini',
      modelUsed: 'mock',
      latencyMs: 5,
    });
    const subTransport = subCtx.transport!;
    (subTransport as any).socket = {
      user: { id: '252634666111:4@s.whatsapp.net' },
      readMessages: async (keys: any[]) => {
        for (const k of keys) subReads.push(k.id);
      },
      sendPresenceUpdate: async () => {},
      sendMessage: async (jid: string, payload: any) => {
        subSent.push({ jid, text: String(payload?.text || '') });
        return { key: { id: `sub_reply_${subSent.length}`, remoteJid: jid, fromMe: true } };
      },
      end: () => {},
    };
    (subTransport as any).connected = true;

    // Normal human (NOT owner, NOT another bot) messages the registered subscriber via @lid + senderPn
    await (subTransport as any).processIncomingBaileysMessage(
      {
        key: {
          id: 'normal_human_dm_1',
          remoteJid: '777555333111@lid',
          senderPn: '252634999222@s.whatsapp.net',
          fromMe: false,
        },
        pushName: 'Faarax',
        message: { conversation: 'sxb xagee joogtaa caawa?' },
        messageTimestamp: Math.floor(Date.now() / 1000),
      },
      'notify'
    );

    assert(
      subSent.length === 1 &&
        subSent[0].jid === '252634999222@s.whatsapp.net' &&
        subSent[0].text.includes('Haye sxb'),
      `Registered Personal subscriber replies cleanly to normal human @lid DM via @s.whatsapp.net (sent=${JSON.stringify(subSent)})`
    );
    assert(
      subReads.length === 1 && subReads[0] === 'normal_human_dm_1',
      `Registered Personal subscriber marks normal human DM Seen ONLY upon replying (reads=${JSON.stringify(subReads)})`
    );

    // ─── Test 8: Anti-Stall — Normal human replying 5 times in 3-5s intervals is NEVER muted by BotPingPongGuard ──
    const humanPp = new BotPingPongGuard();
    let humanMuted = false;
    let fakeClock = 1_700_000_000_000;
    for (let turn = 1; turn <= 6; turn++) {
      const check = humanPp.checkIncomingTurn('252634999222@s.whatsapp.net', fakeClock);
      if (check.blocked) {
        humanMuted = true;
        break;
      }
      humanPp.recordBotReply('252634999222@s.whatsapp.net', fakeClock + 1500);
      fakeClock += 5500; // Human replies 4 seconds after bot sent — totally normal WhatsApp chat!
    }
    assert(
      !humanMuted,
      'BotPingPongGuard NEVER falsely mutes a normal human chatting at 3-5s intervals'
    );

    // ─── Test 9: Anti-Freeze — OutboundQueue watchdog timeout unblocks queue after a hung send ──
    const testQueue = new OutboundQueue(5, 10, 80);
    let hungRejected = false;
    const hungPromise = testQueue
      .enqueue(() => new Promise<string>(() => { /* intentionally never resolves */ }))
      .catch(() => {
        hungRejected = true;
      });
    const nextResult = await testQueue.enqueue(async () => 'unblocked-ok');
    await hungPromise;
    assert(
      hungRejected && nextResult === 'unblocked-ok',
      'OutboundQueue watchdog times out hung sends so subsequent chats NEVER freeze'
    );

    // ─── Test 10: Anti-Echo False-Positive — Bot saying "Haye sxb" NEVER drops another human's "Haye sxb" ──
    const beforeEchoCount = subSent.length;
    await subTransport.sendMessage('252634111000@s.whatsapp.net', 'Haye sxb, waa caadi maxaa jira?');
    await (subTransport as any).processIncomingBaileysMessage(
      {
        key: {
          id: 'human_same_text_1',
          remoteJid: '252634888333@s.whatsapp.net',
          fromMe: false,
        },
        pushName: 'Maxamuud',
        message: { conversation: 'Haye sxb, waa caadi maxaa jira?' },
        messageTimestamp: Math.floor(Date.now() / 1000),
      },
      'notify'
    );
    assert(
      subSent.length >= beforeEchoCount + 2,
      `Another human sending text the bot previously sent is NEVER dropped as an echo (sentCount=${subSent.length})`
    );

    // ─── Test 11: Mid-Reconnect Resilience — sendMessage waits briefly if reconnectTimer is active ──
    (subTransport as any).connected = false;
    (subTransport as any).reconnectTimer = setTimeout(() => {
      (subTransport as any).connected = true;
      (subTransport as any).reconnectTimer = null;
    }, 150);
    const reconnectedSendOk = await subTransport.sendMessage('252634888333@s.whatsapp.net', 'Waan soo laabtay sxb');
    assert(
      reconnectedSendOk === true,
      'sendMessage waits briefly during active socket reconnect instead of dropping the reply immediately'
    );

    // ─── Test 12: Zero Seen-Zone even when sendMessage FAILS completely ──────
    const failReads: string[] = [];
    const failTransport = new WhatsAppBaileysTransport({
      authDir,
      tenantId: 't_fail_no_seen',
      whatsappManager: waManager,
      autoSyncContactsOnEmpty: false,
      allowEnvSessionRestore: false,
    });
    (failTransport as any).connected = true;
    (failTransport as any).socket = {
      user: { id: '252634555111:12@s.whatsapp.net' },
      readMessages: async (keys: any[]) => {
        for (const k of keys) failReads.push(k.id);
      },
      sendPresenceUpdate: async () => {},
      sendMessage: async () => {
        throw new Error('assertSessions 400 bad-request');
      },
      relayMessage: async () => {
        throw new Error('relay also failed');
      },
      end: () => {},
    };
    (failTransport as any).rawMessages.set('msg_fail_1', {
      key: { id: 'msg_fail_1', remoteJid: '252634111999@s.whatsapp.net', fromMe: false },
      message: { conversation: 'asc' },
    });
    const failedOk = await failTransport.sendMessage('252634111999@s.whatsapp.net', 'Wcs', {
      replyToMessageId: 'msg_fail_1',
    });
    assert(
      failedOk === false && failReads.length === 0,
      `Failed sendMessage NEVER marks incoming DM as Seen (ok=${failedOk}, reads=${failReads.length})`
    );
    assert(
      failTransport.getDmTraces().some((t) => t.stage === 'send_err'),
      'Failed DM send is recorded cleanly in DM diagnostic traces for !info'
    );

    // ─── Test 13: USync Device Guard gracefully degrades on new @lid error ───
    const usyncSocket: any = {
      executeUSyncQuery: async () => {
        throw new Error('USync device protocol error 404');
      },
    };
    failTransport.installSignalAndSendGuards(usyncSocket);
    const degradedRes = await usyncSocket.executeUSyncQuery({ protocols: [{ name: 'devices' }] });
    assert(
      Array.isArray(degradedRes?.list) && degradedRes.list.length === 0,
      'USync device error degrades to empty list so Baileys still delivers to primary phone (device 0)'
    );

    // ─── Test 14: Fallback #3 Primary-Device Direct Relay + creds.me.lid guard on sendMessage ──
    const relayCalls: Array<{ jid: string; participant?: string }> = [];
    const relayReads: string[] = [];
    const primaryFallbackSocket: any = {
      user: { id: '252634555111:12@s.whatsapp.net' },
      authState: { creds: { me: { id: '252634555111:12@s.whatsapp.net' } } }, // lid intentionally undefined!
      readMessages: async (keys: any[]) => {
        for (const k of keys) relayReads.push(k.id);
      },
      sendPresenceUpdate: async () => {},
      sendMessage: async () => {
        // Verify creds.me.lid was already guarded BEFORE sendMessage ran!
        if (primaryFallbackSocket.authState.creds.me.lid == null) {
          throw new TypeError("Cannot read properties of undefined (reading 'split')");
        }
        throw new Error('assertSessions failed on stale companion device');
      },
      relayMessage: async (jid: string, _msg: any, opts: any) => {
        relayCalls.push({ jid, participant: opts?.participant?.jid });
        return opts?.messageId || 'relay_ok_1';
      },
      end: () => {},
    };
    (failTransport as any).socket = primaryFallbackSocket;
    (failTransport as any).rawMessages.set('msg_lid_only_1', {
      key: { id: 'msg_lid_only_1', remoteJid: '99887766554433@lid', fromMe: false },
      message: { conversation: 'asc walaal' },
    });
    const relayFallbackOk = await failTransport.sendMessage('99887766554433@lid', 'Wcs sxb!', {
      replyToMessageId: 'msg_lid_only_1',
    });
    assert(
      relayFallbackOk === true &&
        primaryFallbackSocket.authState.creds.me.lid === '' &&
        relayCalls.length === 1 &&
        relayCalls[0].jid === '99887766554433@lid' &&
        relayCalls[0].participant === '99887766554433@lid' &&
        relayReads.length === 1 &&
        relayReads[0] === 'msg_lid_only_1',
      `Fallback #3 primary-device relay delivers to @lid & marks Seen ONLY after success (relayCalls=${JSON.stringify(relayCalls)})`
    );

    // ─── Test 15: Stuck Baileys ev.buffer() flushed even when resyncAppState throws ──
    let buffering = false;
    let flushCount = 0;
    (failTransport as any).socket = {
      resyncAppState: async () => {
        buffering = true; // simulates Baileys ev.createBufferedFunction calling ev.buffer()
        throw new Error('appStateSyncKey missing');
      },
      ev: {
        isBuffering: () => buffering,
        flush: () => {
          buffering = false;
          flushCount++;
          return true;
        },
      },
      end: () => {},
    };
    await failTransport.syncContactsFromWhatsApp(true);
    assert(
      buffering === false && flushCount >= 1,
      `Failed syncContactsFromWhatsApp ALWAYS flushes Baileys event buffer in finally (buffering=${buffering}, flushes=${flushCount})`
    );

    // ─── Test 16: Incoming CIPHERTEXT DM triggers immediate prekey retry + DM trace ──
    const retryNodes: Array<{ id: string; forceKeys: boolean }> = [];
    (failTransport as any).socket = {
      sendRetryRequest: async (node: any, forceKeys: boolean) => {
        retryNodes.push({ id: node?.attrs?.id, forceKeys: Boolean(forceKeys) });
      },
      end: () => {},
    };
    const fakeRawNode = { tag: 'message', attrs: { id: 'ct_dm_1', from: '252634123789@s.whatsapp.net', t: String(Math.floor(Date.now() / 1000)) } };
    (failTransport as any).rawDmStanzas.set('ct_dm_1', { node: fakeRawNode, receivedAt: Date.now() });
    await (failTransport as any).processIncomingBaileysMessage(
      {
        key: { id: 'ct_dm_1', remoteJid: '252634123789@s.whatsapp.net', fromMe: false },
        messageStubType: proto.WebMessageInfo.StubType.CIPHERTEXT,
        messageStubParameters: ['Bad MAC'],
      },
      'notify'
    );
    assert(
      retryNodes.length === 1 && retryNodes[0].id === 'ct_dm_1' && retryNodes[0].forceKeys === true,
      `Incoming CIPHERTEXT DM triggers immediate prekey retry with forceIncludeKeys=true (retries=${JSON.stringify(retryNodes)})`
    );
    assert(
      failTransport.getDmTraces().some((t) => t.stage === 'ciphertext_fail' && t.messageId === 'ct_dm_1'),
      'Incoming CIPHERTEXT DM is recorded in DM diagnostic traces for !info'
    );

    await failTransport.stop();

    // ─── Test 17: Disconnected mounted subscriber NEVER poisons botPeerRegistry ──
    botPeerRegistry.clearForTests();
    const offlineSub = await manager.createAndStartSubscriber({
      name: 'Offline Sub',
      phone: '252634777000',
      category: 'personal',
      planTier: 'trial_free',
      durationDays: 30,
    });
    assert(
      botPeerRegistry.isOtherLocalBot('owner', '252634777000') === false,
      `Unconnected subscriber (${offlineSub.tenantId}) is NOT registered as an active bot in botPeerRegistry`
    );

    // ─── Test 18: Single-key GeminiProvider fails over IMMEDIATELY on 429 without wasting a retry ──
    const modelCalls: string[] = [];
    const gp = new GeminiProvider('fake-single-key', 'gemini-flash-lite-latest', new QuotaTracker(100, 100, tmpDir));
    (gp as any).clients = [
      {
        getGenerativeModel: ({ model }: { model: string }) => ({
          generateContent: async () => {
            modelCalls.push(model);
            if (model === 'gemini-flash-lite-latest') {
              const e: any = new Error('[429 Too Many Requests] quota exceeded');
              e.status = 429;
              throw e;
            }
            return { response: { text: () => 'Wcs sxb!' } };
          },
        }),
      },
    ];
    const fastFailRes = await gp.generateResponse('asc sxb', [], { temperature: 0.7 });
    assert(
      fastFailRes.text === 'Wcs sxb!' &&
        modelCalls.length === 2 &&
        modelCalls[0] === 'gemini-flash-lite-latest' &&
        modelCalls[1] === 'gemini-2.5-flash-lite',
      `Single-key 429 fails over immediately to next model without wasting retry (calls=${JSON.stringify(modelCalls)})`
    );

    // ─── Test 15: Automatic error=463 anti-ban pause & PN-400->LID preference cache ──
    const guardTransport = new WhatsAppBaileysTransport({ authDir: path.join(tmpDir, 'guard_463'), tenantId: 't_463_guard' });
    const t463 = 1_790_000_000_000;
    assert(!guardTransport.isReachout463Paused(t463), 'Fresh transport starts without error=463 cooldown');
    guardTransport.recordReachout463(t463, '12279479275615@lid');
    assert(!guardTransport.isReachout463Paused(t463 + 1000), 'Single error=463 does not immediately pause proactive sends');
    guardTransport.recordReachout463(t463 + 5000, '50861657071851@lid');
    assert(guardTransport.isReachout463Paused(t463 + 6000), 'Repeated error=463 within 5m activates 60m anti-ban cooldown');
    assert(!guardTransport.isReachout463Paused(t463 + 61 * 60_000), 'error=463 cooldown expires cleanly after 60m');
    guardTransport.recordReachout463(t463 + 70 * 60_000, 'a@lid');
    guardTransport.recordReachout463(t463 + 70 * 60_000 + 2000, 'b@lid');
    guardTransport.clearReachout463OnCleanDmAck();
    assert(!guardTransport.isReachout463Paused(t463 + 70 * 60_000 + 3000), 'Clean 1:1 DM ACK lifts error=463 cooldown immediately');
    (guardTransport as any).markPnPrefersLid('252636759326@s.whatsapp.net', Object.assign(new Error('bad-request'), { data: 400 }), t463);
    assert(
      (guardTransport as any).shouldPreferLidForPn('252636759326@s.whatsapp.net', t463 + 1000) === true &&
        (guardTransport as any).shouldPreferLidForPn('252636759326@s.whatsapp.net', t463 + 31 * 60_000) === false,
      'PN 400 bad-request caches @lid preference for 30m and expires cleanly'
    );

    await manager.shutdown();
    registry.close();
    botPeerRegistry.clearForTests();
  } finally {
    if (prevPace === undefined) delete process.env.WHATSAPP_TYPING_PACE_MS;
    else process.env.WHATSAPP_TYPING_PACE_MS = prevPace;
    if (prevBurst === undefined) delete process.env.WHATSAPP_BURST_MS;
    else process.env.WHATSAPP_BURST_MS = prevBurst;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }

  console.log(`\nLID Reply Delivery Test Summary: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) {
    process.exitCode = 1;
  }
  return { passed: failed === 0, message: `${passed} passed, ${failed} failed` };
}

if (process.argv[1]?.endsWith('lid-reply-delivery.test.ts')) {
  runLidReplyDeliveryTests();
}
