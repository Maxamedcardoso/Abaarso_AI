import fs from 'fs';
import os from 'os';
import path from 'path';
import { MessageRouter } from '../src/pipeline/message-router.js';
import { WhatsAppManagerService } from '../src/services/whatsapp-manager.service.js';
import {
  isMemberSpotlightTopic,
  isVerifiedRealPhoneNumber,
  isValidMemberDisplayName,
} from '../src/services/poll-quiz.service.js';
import { config } from '../src/config/env.js';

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
  console.log('RUNNING TEST SUITE: !poll Authentic Member Numbers, Natural "poll samee" & 100% Silent Admin Guard');
  console.log('========================================');

  // ─── 1. Unit checks: real phone validator, display name validator & Somali spotlight topic typos ───
  assert(isMemberSpotlightTopic('xubnaha'), 'Recognizes xubnaha');
  assert(isMemberSpotlightTopic('xubahana'), 'Recognizes common Somali typo "xubahana" (never falls back to AI fake numbers!)');
  assert(isMemberSpotlightTopic('xubno groupka'), 'Recognizes xubno groupka');
  assert(isVerifiedRealPhoneNumber('252634700001'), 'Valid 12-digit Somali E.164 phone passes');
  assert(!isVerifiedRealPhoneNumber('184930294829102'), '15-digit WhatsApp @lid ID is strictly REJECTED as a phone number');
  assert(!isVerifiedRealPhoneNumber('20938475610293'), '14-digit WhatsApp @lid ID is strictly REJECTED as a phone number');
  assert(!isVerifiedRealPhoneNumber('00000000000'), 'Repeated-zero fake number is rejected');
  assert(isValidMemberDisplayName('Safa Mohamed'), 'Real human display name passes');
  assert(!isValidMemberDisplayName('184930294829102'), 'Raw 15-digit LID string rejected as display name');
  assert(!isValidMemberDisplayName('184930294829102@lid'), 'Raw @lid JID rejected as display name');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cardoso-poll-stealth-'));
  try {
    const authDir = path.join(tmpRoot, 'auth');
    fs.mkdirSync(authDir, { recursive: true });
    const waManager = new WhatsAppManagerService({
      authDir,
      statusStoragePath: path.join(tmpRoot, 'statuses.json'),
    });
    const BOT_JID = '252634000001@s.whatsapp.net';
    const GROUP_JID = '120363000777999@g.us';
    waManager.setBotJid(BOT_JID);

    const createdPolls: Array<{ title: string; values: string[] }> = [];
    const sentMessages: Array<{ chatId: string; text: string }> = [];
    const engineCalls: string[] = [];

    const mockSocket: any = {
      user: { id: '252634000001:1@s.whatsapp.net' },
      groupMetadata: async () => ({
        id: GROUP_JID,
        subject: 'Asxaabta Hargeysa',
        participants: [
          { id: BOT_JID, admin: 'admin' },
          { id: '252634700001@s.whatsapp.net', notify: 'Cali Yare' },
          { id: '252634700002@s.whatsapp.net', notify: 'Safa Mohamed' },
          { id: '184930294829102@lid', phoneNumber: '252634700005@s.whatsapp.net', notify: 'Hodan Nuur' },
          { id: '252634700009@s.whatsapp.net' }, // Verified real phone without name
          { id: '209384756102938@lid' }, // Unresolved nameless 15-digit LID (MUST NEVER appear!)
          { id: '991122334455667@lid', notify: '991122334455667' }, // LID with fake numeric name (MUST NEVER appear!)
          { id: '198765432109876@s.whatsapp.net' }, // 15-digit LID masquerading as @s.whatsapp.net (MUST NEVER appear!)
        ],
      }),
      sendMessage: async (_jid: string, payload: any) => {
        if (payload?.poll) {
          createdPolls.push({ title: payload.poll.name, values: payload.poll.values });
        }
        return { key: { id: `poll_${createdPolls.length}`, remoteJid: _jid, fromMe: true } };
      },
    };
    waManager.setSocket(mockSocket);

    const mockTransport: any = {
      name: 'whatsapp_baileys',
      isConnected: true,
      getBotNumber: () => '252634000001',
      getBotLid: () => null,
      getSocket: () => mockSocket,
      sendMessage: async (chatId: string, text: string) => {
        sentMessages.push({ chatId, text });
        return true;
      },
      onMessage: () => {},
      getStatus: () => ({ name: 'whatsapp_baileys', connected: true, activeChats: 1, lastActivity: Date.now() }),
    };

    const mockEngine: any = {
      processMessage: async (input: any) => {
        engineCalls.push(input.content);
        return { replyText: 'Wcs walaal, sidee tahay?', studentId: 's1', intent: 'general', language: 'so', latencyMs: 5 };
      },
    };

    const router = new MessageRouter(mockEngine, config, undefined, undefined, undefined, {
      whatsappManager: waManager,
      burstWindowMs: 0,
      enablePingPongGuard: false,
    });

    // ─── 2. Admin runs `!poll +xubahana +2 5m` -> ZERO fake LID numbers in options! ───
    await router.handleIncomingMessage(
      {
        id: 'admin_poll_1',
        senderId: BOT_JID,
        chatId: GROUP_JID,
        isGroup: true,
        isFromMe: true,
        isMentioned: true,
        content: '!poll +xubahana +2 5m',
        rawTimestamp: Date.now(),
      },
      mockTransport
    );

    assert(createdPolls.length === 2, `Created 2 member spotlight polls for "!poll +xubahana" (got ${createdPolls.length})`);
    const allPollOptions = createdPolls.flatMap((p) => p.values);
    assert(
      allPollOptions.includes('Cali Yare') &&
        allPollOptions.includes('Safa Mohamed') &&
        allPollOptions.includes('Hodan Nuur') &&
        allPollOptions.includes('+252634700009'),
      `Poll options contain authentic real members & verified real phone only (options=${JSON.stringify(allPollOptions)})`
    );
    assert(
      !allPollOptions.some((o) => /209384756102938|991122334455667|198765432109876|184930294829102/.test(o)),
      'Poll options contain ZERO fake 14-15 digit @lid numbers!'
    );

    waManager.getPollQuiz().disposeTimersOnly();

    // ─── 3. Regular user says "poll samee" -> warm human "Waayahay, waan samayn doonaa walaal." ───
    sentMessages.length = 0;
    const regularUser = '252634888111@s.whatsapp.net';

    await router.handleIncomingMessage(
      {
        id: 'reg_poll_dm_1',
        senderId: regularUser,
        chatId: regularUser,
        isGroup: false,
        isMentioned: false,
        content: 'poll samee',
        rawTimestamp: Date.now(),
      },
      mockTransport
    );
    assert(
      sentMessages.length === 1 && sentMessages[0].text === 'Waayahay, waan samayn doonaa walaal.',
      `Regular user DM "poll samee" replies warmly like a human (got "${sentMessages[0]?.text}")`
    );

    sentMessages.length = 0;
    await router.handleIncomingMessage(
      {
        id: 'reg_poll_grp_tag',
        senderId: regularUser,
        chatId: GROUP_JID,
        isGroup: true,
        isMentioned: true,
        content: '@252634000001 codbixin noo samee',
        rawTimestamp: Date.now(),
      },
      mockTransport
    );
    assert(
      sentMessages.length === 1 && sentMessages[0].text === 'Waayahay, waan samayn doonaa walaal.',
      `Regular user tagged group "codbixin noo samee" replies warmly (got "${sentMessages[0]?.text}")`
    );

    sentMessages.length = 0;
    await router.handleIncomingMessage(
      {
        id: 'reg_poll_grp_untag',
        senderId: regularUser,
        chatId: GROUP_JID,
        isGroup: true,
        isMentioned: false,
        content: 'poll samee',
        rawTimestamp: Date.now(),
      },
      mockTransport
    );
    assert(
      sentMessages.length === 0,
      'Untagged group "poll samee" stays silent (normal group rule)'
    );

    // ─── 4. Regular user sending ANY admin command -> 100% SILENT (ZERO "Amarkan Admin-ka" leak!) ───
    const blockedAdminCommands = [
      '!poll +diinta',
      '!status Hacker test',
      '!kick 252634700001',
      '!curfew on 23 6',
      '!autoadd on',
      '!ghost',
      '!inactive 30',
      '!schedule 12:00 test',
      '!info',
      '!fariin Salaan dhammaan',
      '!dir-group test | hi',
      '!jooji-group',
      '!views-group on',
      '!maamul on',
      '!off',
      '!on',
      '!admin stats',
      '!ban 252634700001',
      '.kick 252634700001',
      '/status test',
    ];

    sentMessages.length = 0;
    engineCalls.length = 0;
    for (let i = 0; i < blockedAdminCommands.length; i++) {
      const cmd = blockedAdminCommands[i];
      await router.handleIncomingMessage(
        {
          id: `unauth_dm_${i}`,
          senderId: regularUser,
          chatId: regularUser,
          isGroup: false,
          isMentioned: false,
          content: cmd,
          rawTimestamp: Date.now(),
        },
        mockTransport
      );
      await router.handleIncomingMessage(
        {
          id: `unauth_grp_${i}`,
          senderId: regularUser,
          chatId: GROUP_JID,
          isGroup: true,
          isMentioned: true,
          content: cmd,
          rawTimestamp: Date.now(),
        },
        mockTransport
      );
    }

    assert(
      sentMessages.length === 0 && engineCalls.length === 0,
      `ALL ${blockedAdminCommands.length * 2} unauthorized admin commands (DM + Group) stayed 100% SILENT with ZERO bot/admin leaks (sent=${sentMessages.length}, aiCalls=${engineCalls.length})`
    );

    // ─── 5. Explicit !cardoso / @cardoso STILL replies normally for regular users! ───
    sentMessages.length = 0;
    engineCalls.length = 0;
    await router.handleIncomingMessage(
      {
        id: 'reg_cardoso_1',
        senderId: regularUser,
        chatId: regularUser,
        isGroup: false,
        isMentioned: true,
        content: '!cardoso asc',
        rawTimestamp: Date.now(),
      },
      mockTransport
    );
    await router.handleIncomingMessage(
      {
        id: 'reg_cardoso_2',
        senderId: regularUser,
        chatId: GROUP_JID,
        isGroup: true,
        isMentioned: true,
        content: '@cardoso sidee tahay?',
        rawTimestamp: Date.now(),
      },
      mockTransport
    );
    assert(
      sentMessages.length === 2 && engineCalls.length === 2,
      `!cardoso and @cardoso still reply normally for regular users (sent=${sentMessages.length})`
    );

    // ─── 6. Normal Somali words ("war naga daa", "aamus", "hurdo wanaagsan") are NOT hijacked by admin guards! ───
    sentMessages.length = 0;
    engineCalls.length = 0;
    for (const phrase of ['war naga daa', 'aamus', 'hurdo wanaagsan']) {
      await router.handleIncomingMessage(
        {
          id: `norm_${phrase}`,
          senderId: regularUser,
          chatId: regularUser,
          isGroup: false,
          isMentioned: false,
          content: phrase,
          rawTimestamp: Date.now(),
        },
        mockTransport
      );
    }
    assert(
      engineCalls.length === 3 && sentMessages.length === 3,
      `Normal Somali phrases ("war naga daa", "aamus", "hurdo wanaagsan") reach human AI instead of admin command guards (calls=${engineCalls.length})`
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
}

runTests().catch((err) => {
  console.error('❌ Test Suite Failed:', err);
  process.exit(1);
});
