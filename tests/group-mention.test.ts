import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  buildPhoneVariants,
  detectDirectGroupMention,
  isBotPhoneMentionedInText,
  isMassGroupMention,
  pickBareGroupTagReply,
  stripSelfMentionsFromGroupText,
} from '../src/pipeline/group-mention.js';
import { WhatsAppManagerService } from '../src/services/whatsapp-manager.service.js';
import { MessageRouter } from '../src/pipeline/message-router.js';
import { StudentAdvisorEngine } from '../src/advisor/advisor-engine.js';
import { PromptBuilder } from '../src/advisor/prompt-builder.js';
import { RateLimiter } from '../src/pipeline/rate-limiter.js';
import { MessageDeduplicator } from '../src/pipeline/deduplicator.js';
import { SQLiteStudentMemory } from '../src/memory/sqlite-memory.js';
import { IMessagingTransport, IncomingMessage, OutgoingMessageOptions } from '../src/transports/transport.interface.js';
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

async function runGroupMentionTests() {
  console.log('\n========================================');
  console.log('RUNNING TEST SUITE: Group Tag, Number Mention, @all Shield & !off group');
  console.log('========================================');

  const BOT_PHONE = '252634949642';
  const BOT_LID = '184930294829102';
  const GROUP_A = '120363000001@g.us';
  const GROUP_B = '120363000002@g.us';
  const OWNER_DM = `${BOT_PHONE}@s.whatsapp.net`;

  // ── 1. Phone variants & plain-text phone mention detection ────────────────
  const variants = buildPhoneVariants(BOT_PHONE);
  assert(variants.includes('252634949642'), 'Builds full international variant');
  assert(variants.includes('0634949642'), 'Builds Somali local 063 variant');
  assert(variants.includes('634949642'), 'Builds bare 9-digit local variant');

  assert(isBotPhoneMentionedInText('0634949642 xagee joogtaa?', [BOT_PHONE]), 'Detects Somali local number mention (063...)');
  assert(isBotPhoneMentionedInText('+252 63 494 9642 soo gal', [BOT_PHONE]), 'Detects spaced +252 number mention');
  assert(isBotPhoneMentionedInText('@252634949642 ii waran', [BOT_PHONE]), 'Detects @252... text mention');
  assert(isBotPhoneMentionedInText('634949642 ma joogtaa', [BOT_PHONE]), 'Detects bare 9-digit number mention');
  assert(!isBotPhoneMentionedInText('0634999999 xagee joogtaa?', [BOT_PHONE]), 'Does NOT match another person phone number');
  assert(!isBotPhoneMentionedInText('qiimuhu waa 2026 dollar', [BOT_PHONE]), 'Does NOT false-positive on short numbers/years');

  // ── 2. @all / @everyone / @dhammaan / mass-tag shield ─────────────────────
  assert(isMassGroupMention('@all asxaabta soo gala').isMass, 'Blocks @all in text');
  assert(isMassGroupMention('Salaan @everyone kulan baa jira').isMass, 'Blocks @everyone in text');
  assert(isMassGroupMention('@dhammaan war cusub').isMass, 'Blocks @dhammaan in text');
  assert(isMassGroupMention('@dhamaan dadka kooxda').isMass, 'Blocks @dhamaan spelling variant');
  assert(isMassGroupMention('@dhammaantiin soo dhawoow').isMass, 'Blocks @dhammaantiin');
  assert(isMassGroupMention('!tagall asxaabta').isMass, 'Blocks !tagall command');
  assert(isMassGroupMention('hello', ['111@s.whatsapp.net', '222@s.whatsapp.net', '333@s.whatsapp.net', `${BOT_PHONE}@s.whatsapp.net`]).isMass, 'Blocks hidden mass-tag with 4+ mentionedJids');
  assert(isMassGroupMention('kulan', [], [GROUP_A]).isMass, 'Blocks WhatsApp native groupMentions (@everyone)');
  assert(isMassGroupMention('ogeysiis', ['status@broadcast']).isMass, 'Blocks status@broadcast mention');
  assert(!isMassGroupMention('emailka waa info@all.com', [`${BOT_PHONE}@s.whatsapp.net`]).isMass, 'Does NOT false-block email domain info@all.com');
  assert(!isMassGroupMention('@252634949642 @252634111222 kaalaya', [`${BOT_PHONE}@s.whatsapp.net`, '252634111222@s.whatsapp.net']).isMass, 'Allows small direct tag of 2 friends');

  // ── 3. detectDirectGroupMention (PN, LID, number, reply, @all override) ───
  const mPn = detectDirectGroupMention({
    text: `@${BOT_PHONE} xagee joogtaa?`,
    mentionedJids: [`${BOT_PHONE}@s.whatsapp.net`],
    botPhones: [BOT_PHONE],
    botLids: [BOT_LID],
  });
  assert(mPn.isMentioned && !mPn.isMassMention && mPn.matchType === 'native_tag', 'Detects native PN @tag');

  const mLid = detectDirectGroupMention({
    text: `@${BOT_LID} ii waran`,
    mentionedJids: [`${BOT_LID}@lid`],
    botPhones: [BOT_PHONE],
    botLids: [BOT_LID],
  });
  assert(mLid.isMentioned && !mLid.isMassMention && mLid.matchType === 'lid_tag', 'Detects native LID @tag');

  const mNum = detectDirectGroupMention({
    text: '0634949642 soo gal group-ka',
    mentionedJids: [],
    botPhones: [BOT_PHONE],
    botLids: [BOT_LID],
  });
  assert(mNum.isMentioned && mNum.matchType === 'number_mention', 'Detects plain-text phone mention without native @tag');

  const mAllWithBotJid = detectDirectGroupMention({
    text: '@all asxaabta soo gala',
    mentionedJids: [`${BOT_PHONE}@s.whatsapp.net`],
    botPhones: [BOT_PHONE],
    botLids: [BOT_LID],
  });
  assert(!mAllWithBotJid.isMentioned && mAllWithBotJid.isMassMention, '@all overrides even if bot JID is in mentionedJids');

  // ── 4. Self-mention stripping & bare tag human reply ──────────────────────
  assert(
    stripSelfMentionsFromGroupText(`@${BOT_PHONE} xagee joogtaa?`, [BOT_PHONE], [BOT_LID]) === 'xagee joogtaa?',
    'Strips @<botPhone> cleanly from group query'
  );
  assert(
    stripSelfMentionsFromGroupText(`@${BOT_LID}, ii waran sxb`, [BOT_PHONE], [BOT_LID]) === 'ii waran sxb',
    'Strips @<botLid> and trailing comma cleanly'
  );
  assert(
    stripSelfMentionsFromGroupText(`0634949642 ma joogtaa?`, [BOT_PHONE], [BOT_LID]) === 'ma joogtaa?',
    'Strips leading own local phone callout cleanly'
  );
  assert(
    stripSelfMentionsFromGroupText(`@${BOT_PHONE}`, [BOT_PHONE], [BOT_LID]) === '',
    'Bare tag strips down to empty string'
  );
  assert(
    stripSelfMentionsFromGroupText('Lambarkaagu ma 0634949642 baa?', [BOT_PHONE], [BOT_LID]) === 'Lambarkaagu ma 0634949642 baa?',
    'Preserves phone number embedded inside a real question'
  );

  const bareMale = pickBareGroupTagReply('male');
  assert(bareMale.length > 0 && bareMale.length < 35 && !bareMale.includes('CARDOSO'), `Bare group tag male reply is short & human ("${bareMale}")`);

  // ── 5. PromptBuilder Stealth Group Human Directive ────────────────────────
  const groupPrompt = PromptBuilder.buildSystemInstruction({
    detectedLanguage: 'so',
    isGroupChat: true,
    isDirectGroupTag: true,
    ownerDisplayName: 'Maxamed Daahir',
    userGender: 'male',
    userName: 'Cali',
  });
  assert(groupPrompt.includes('WHATSAPP GROUP CHAT MODE (100% REAL HUMAN'), 'Group prompt enables 100% real human stealth mode');
  assert(groupPrompt.includes('HADALO GAAGAABAN'), 'Group prompt enforces ultra-short replies');
  assert(groupPrompt.includes('STRICTLY FORBIDDEN IN GROUPS'), 'Group prompt forbids CARDOSO AI / bot leaks');

  // ── 6. Full Router + Manager + Advisor integration tests ──────────────────
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardoso-grp-mention-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const authDir = path.join(tmpDir, 'auth');
  fs.mkdirSync(authDir, { recursive: true });

  const memory = new SQLiteStudentMemory(dbPath);
  await memory.initialize();
  const waManager = new WhatsAppManagerService({ authDir, statusStoragePath: path.join(tmpDir, 'statuses.json') });
  waManager.setBotJid(`${BOT_PHONE}@s.whatsapp.net`);

  const capturedPrompts: Array<{ prompt: string; systemInstruction?: string }> = [];
  let nextAiReply = 'Waan joogaa sxb, maxaa jira?';
  const fakeAI: any = {
    generateResponse: async (prompt: string, _history: any[], opts: any) => {
      capturedPrompts.push({ prompt, systemInstruction: opts?.systemInstruction });
      return { text: nextAiReply, provider: 'mock' };
    },
    getQuotaStatus: () => ({ dailyUsed: 0, dailyLimit: 1000 }),
  };

  const engine = new StudentAdvisorEngine(memory, fakeAI, {
    ownerDisplayName: 'Maxamed Daahir',
    tenantCategory: 'personal',
  });

  const testConfig: AppConfig = {
    nodeEnv: 'test',
    gemini: { apiKey: 'test', apiKeys: ['test'], model: 'mock', dailyLimit: 1000, rpmLimit: 60 },
    llamaFallback: { enabled: false, url: '', model: '' },
    messaging: { mode: 'console', groupResponseMode: 'mention_only', prefix: '!cardoso' },
    security: { adminPhoneNumbers: [BOT_PHONE], allowedGroups: [], webhookVerifyToken: 'tok' },
    database: { path: dbPath, retentionDays: 30, maxContextMessages: 14 },
    server: { port: 3000 },
  };

  const sentMessages: Array<{ chatId: string; text: string; options?: OutgoingMessageOptions }> = [];
  const mockTransport: IMessagingTransport = {
    name: 'mock_console',
    isConnected: true,
    start: async () => {},
    stop: async () => {},
    onMessage: () => {},
    getStatus: () => ({ name: 'mock_console', connected: true, activeChats: 1, lastActivity: null }),
    getBotNumber: () => BOT_PHONE,
    getBotLid: () => BOT_LID,
    getSocket: () => ({ user: { id: `${BOT_PHONE}:0@s.whatsapp.net`, lid: `${BOT_LID}:0@lid` } }),
    sendMessage: async (chatId: string, text: string, options?: OutgoingMessageOptions) => {
      sentMessages.push({ chatId, text, options });
      return true;
    },
  };

  const router = new MessageRouter(
    engine,
    testConfig,
    new MessageDeduplicator(),
    new RateLimiter(50, 60000),
    memory,
    {
      whatsappManager: waManager,
      burstWindowMs: 0,
      enablePingPongGuard: false,
    }
  );

  // 6a. Normal unmentioned group message -> ignored silently
  sentMessages.length = 0;
  const rUnmentioned = await router.handleIncomingMessage(
    {
      id: 'gm_1',
      senderId: '252634111001@s.whatsapp.net',
      senderName: 'Cali',
      chatId: GROUP_A,
      isGroup: true,
      content: 'Asxaabta ciyaarta goormay bilaabmaysaa?',
      rawTimestamp: Date.now(),
      isMentioned: false,
    },
    mockTransport
  );
  assert(!rUnmentioned.handled && sentMessages.length === 0, 'Unmentioned group chatter is completely ignored');

  // 6b. Direct native @tag in group -> strips @25263... and replies like a real human!
  sentMessages.length = 0;
  capturedPrompts.length = 0;
  const rTag = await router.handleIncomingMessage(
    {
      id: 'gm_2',
      senderId: '252634111002@s.whatsapp.net',
      senderName: 'Cali',
      chatId: GROUP_A,
      isGroup: true,
      content: `@${BOT_PHONE} xagee joogtaa caawa?`,
      mentionedJids: [`${BOT_PHONE}@s.whatsapp.net`],
      rawTimestamp: Date.now(),
      isMentioned: true,
      isDirectPersonalTag: true,
    },
    mockTransport
  );
  assert(rTag.handled && sentMessages.length === 1 && sentMessages[0].chatId === GROUP_A, 'Replies to direct native @tag in group');
  assert(sentMessages[0].text === 'Waan joogaa sxb, maxaa jira?', 'Sends short human reply text');
  assert(
    capturedPrompts.length === 1 &&
      !capturedPrompts[0].prompt.includes(`@${BOT_PHONE}`) &&
      capturedPrompts[0].prompt.includes('xagee joogtaa caawa?'),
    'Strips raw @number before sending query to AI'
  );
  assert(
    Boolean(capturedPrompts[0].systemInstruction?.includes('WHATSAPP GROUP CHAT MODE')),
    'Injects stealth human group prompt into AI call'
  );

  // 6c. Plain-text phone number mention (no native @tag, isMentioned=false) -> auto-detected & replies!
  sentMessages.length = 0;
  const rNum = await router.handleIncomingMessage(
    {
      id: 'gm_3',
      senderId: '252634111003@s.whatsapp.net',
      senderName: 'Axmed',
      chatId: GROUP_A,
      isGroup: true,
      content: '0634949642 ma nooshahay sxb?',
      rawTimestamp: Date.now(),
      isMentioned: false,
    },
    mockTransport
  );
  assert(rNum.handled && sentMessages.length === 1 && sentMessages[0].chatId === GROUP_A, 'Detects and replies to plain-text phone number mention in group');

  // 6d. Bare @tag with NO extra words -> replies naturally ("Haa sxb?"), NEVER leaks "!help" or "CARDOSO AI"!
  sentMessages.length = 0;
  capturedPrompts.length = 0;
  const rBare = await router.handleIncomingMessage(
    {
      id: 'gm_4',
      senderId: '252634111004@s.whatsapp.net',
      senderName: 'Cali',
      chatId: GROUP_A,
      isGroup: true,
      content: `@${BOT_PHONE}`,
      mentionedJids: [`${BOT_PHONE}@s.whatsapp.net`],
      rawTimestamp: Date.now(),
      isMentioned: true,
      isDirectPersonalTag: true,
    },
    mockTransport
  );
  assert(rBare.handled && sentMessages.length === 1, 'Replies to bare @tag ping in group');
  assert(
    !sentMessages[0].text.includes('CARDOSO') && !sentMessages[0].text.includes('!tirtir') && sentMessages[0].text.length < 35,
    `Bare @tag gives short human reply without leaking !help ("${sentMessages[0].text}")`
  );

  // 6e. Tagging with "help" / "i caawi" in stealth group mode -> NEVER leaks CARDOSO AI Help Menu!
  sentMessages.length = 0;
  nextAiReply = 'Haa sxb, maxaa jira ii sheeg?';
  const rHelpStealth = await router.handleIncomingMessage(
    {
      id: 'gm_5',
      senderId: '252634111005@s.whatsapp.net',
      senderName: 'Cali',
      chatId: GROUP_A,
      isGroup: true,
      content: `@${BOT_PHONE} help`,
      mentionedJids: [`${BOT_PHONE}@s.whatsapp.net`],
      rawTimestamp: Date.now(),
      isMentioned: true,
      isDirectPersonalTag: true,
    },
    mockTransport
  );
  assert(
    rHelpStealth.handled && sentMessages.length === 1 && !sentMessages[0].text.includes('CARDOSO AI'),
    'Stealth group tag with "help" stays human and NEVER leaks bot help menu'
  );

  // 6f. @all / @everyone / @dhammaan / 4+ mass-tag -> 100% SILENT!
  sentMessages.length = 0;
  for (const [idx, payload] of [
    { content: '@all asxaabta soo gala', mentionedJids: [`${BOT_PHONE}@s.whatsapp.net`] },
    { content: '@everyone kulan degdeg ah', mentionedJids: [`${BOT_PHONE}@s.whatsapp.net`] },
    { content: '@dhammaan warbixin', mentionedJids: [`${BOT_PHONE}@s.whatsapp.net`] },
    {
      content: 'Asxaabta kaalaya',
      mentionedJids: [`${BOT_PHONE}@s.whatsapp.net`, '252634100001@s.whatsapp.net', '252634100002@s.whatsapp.net', '252634100003@s.whatsapp.net'],
    },
  ].entries()) {
    const resAll = await router.handleIncomingMessage(
      {
        id: `gm_all_${idx}`,
        senderId: '252634111010@s.whatsapp.net',
        senderName: 'AdminKale',
        chatId: GROUP_A,
        isGroup: true,
        content: payload.content,
        mentionedJids: payload.mentionedJids,
        rawTimestamp: Date.now(),
        isMentioned: true,
      },
      mockTransport
    );
    assert(!resAll.handled && sentMessages.length === 0, `Stays 100% silent on mass/all mention case #${idx + 1} ("${payload.content}")`);
  }

  // 6g. Non-admin trying `!off group` in group -> blocked silently, group stays ON!
  sentMessages.length = 0;
  await router.handleIncomingMessage(
    {
      id: 'gm_nonadmin_off',
      senderId: '252634999000@s.whatsapp.net',
      senderName: 'Stranger',
      chatId: GROUP_A,
      isGroup: true,
      content: '!off group',
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  assert(waManager.isGroupAIEnabled(GROUP_A) && sentMessages.length === 0, 'Non-admin cannot run !off group and gets no bot reply in group');

  // 6h. Owner runs `!off group` INSIDE Group A -> disables Group A, sends confirmation privately to Owner DM (stealth!)
  sentMessages.length = 0;
  const rOffGroupA = await router.handleIncomingMessage(
    {
      id: 'gm_off_a',
      senderId: OWNER_DM,
      chatId: GROUP_A,
      isGroup: true,
      isFromMe: true,
      content: '!off group',
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  assert(rOffGroupA.handled && !waManager.isGroupAIEnabled(GROUP_A), '!off group inside Group A disables Group A');
  assert(waManager.isGroupAIEnabled(GROUP_B), '!off group inside Group A leaves Group B active');
  assert(
    sentMessages.length === 1 && sentMessages[0].chatId === OWNER_DM,
    'Confirmation for !off group inside a group goes privately to Owner DM (zero leak in public group)'
  );

  // Persistence check across restarts
  const waManagerReloaded = new WhatsAppManagerService({ authDir, statusStoragePath: path.join(tmpDir, 'statuses.json') });
  assert(!waManagerReloaded.isGroupAIEnabled(GROUP_A) && waManagerReloaded.isGroupAIEnabled(GROUP_B), '!off group state persists across restarts');

  // Tagging bot in muted Group A -> 100% SILENT!
  sentMessages.length = 0;
  const rTagMutedA = await router.handleIncomingMessage(
    {
      id: 'gm_muted_a_tag',
      senderId: '252634111020@s.whatsapp.net',
      senderName: 'Cali',
      chatId: GROUP_A,
      isGroup: true,
      content: `@${BOT_PHONE} xagee joogtaa?`,
      mentionedJids: [`${BOT_PHONE}@s.whatsapp.net`],
      rawTimestamp: Date.now(),
      isMentioned: true,
      isDirectPersonalTag: true,
    },
    mockTransport
  );
  assert(!rTagMutedA.handled && sentMessages.length === 0, 'Muted Group A stays 100% silent even when directly tagged');

  // Tagging bot in Group B -> STILL replies!
  sentMessages.length = 0;
  const rTagActiveB = await router.handleIncomingMessage(
    {
      id: 'gm_active_b_tag',
      senderId: '252634111021@s.whatsapp.net',
      senderName: 'Cali',
      chatId: GROUP_B,
      isGroup: true,
      content: `@${BOT_PHONE} maxaa cusub?`,
      mentionedJids: [`${BOT_PHONE}@s.whatsapp.net`],
      rawTimestamp: Date.now(),
      isMentioned: true,
      isDirectPersonalTag: true,
    },
    mockTransport
  );
  assert(rTagActiveB.handled && sentMessages.length === 1 && sentMessages[0].chatId === GROUP_B, 'Unmuted Group B still replies when tagged');

  // 6i. Owner runs `!on group` INSIDE Group A -> re-enables Group A!
  sentMessages.length = 0;
  const rOnGroupA = await router.handleIncomingMessage(
    {
      id: 'gm_on_a',
      senderId: OWNER_DM,
      chatId: GROUP_A,
      isGroup: true,
      isFromMe: true,
      content: '!on group',
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  assert(rOnGroupA.handled && waManager.isGroupAIEnabled(GROUP_A), '!on group inside Group A re-enables Group A');

  // 6j. Owner runs `!off group` in PRIVATE DM -> disables ALL groups globally!
  sentMessages.length = 0;
  const rOffGlobal = await router.handleIncomingMessage(
    {
      id: 'dm_off_group',
      senderId: OWNER_DM,
      chatId: OWNER_DM,
      isGroup: false,
      isFromMe: true,
      content: '!off group',
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  assert(rOffGlobal.handled && !waManager.isGlobalGroupAIEnabled(), '!off group in DM disables ALL groups globally');
  assert(!waManager.isGroupAIEnabled(GROUP_A) && !waManager.isGroupAIEnabled(GROUP_B), 'Both Group A and Group B are muted after DM !off group');

  sentMessages.length = 0;
  const rTagGlobalOff = await router.handleIncomingMessage(
    {
      id: 'gm_global_off_tag',
      senderId: '252634111022@s.whatsapp.net',
      senderName: 'Cali',
      chatId: GROUP_B,
      isGroup: true,
      content: `@${BOT_PHONE} soo jawaab`,
      mentionedJids: [`${BOT_PHONE}@s.whatsapp.net`],
      rawTimestamp: Date.now(),
      isMentioned: true,
      isDirectPersonalTag: true,
    },
    mockTransport
  );
  assert(!rTagGlobalOff.handled && sentMessages.length === 0, 'All groups stay 100% silent after global !off group');

  // 6k. Owner runs `!on group` in DM -> re-enables ALL groups globally!
  sentMessages.length = 0;
  const rOnGlobal = await router.handleIncomingMessage(
    {
      id: 'dm_on_group',
      senderId: OWNER_DM,
      chatId: OWNER_DM,
      isGroup: false,
      isFromMe: true,
      content: '!on group',
      rawTimestamp: Date.now(),
      isMentioned: true,
    },
    mockTransport
  );
  assert(rOnGlobal.handled && waManager.isGlobalGroupAIEnabled(), '!on group in DM re-enables ALL groups globally');

  // 6l. Stealth error & rate-limit suppression in group tag mode
  sentMessages.length = 0;
  nextAiReply = '[CARDOSO AI Error]: Gemini API request failed 429';
  const rErrStealth = await router.handleIncomingMessage(
    {
      id: 'gm_err_stealth',
      senderId: '252634111030@s.whatsapp.net',
      senderName: 'Cali',
      chatId: GROUP_A,
      isGroup: true,
      content: `@${BOT_PHONE} war bal eeg`,
      mentionedJids: [`${BOT_PHONE}@s.whatsapp.net`],
      rawTimestamp: Date.now(),
      isMentioned: true,
      isDirectPersonalTag: true,
    },
    mockTransport
  );
  assert(!rErrStealth.handled && sentMessages.length === 0, 'Suppresses AI error banner in stealth group mode (zero cover blown)');

  // Tight rate-limiter router test -> silent in stealth group mode!
  const tightRouter = new MessageRouter(
    engine,
    testConfig,
    new MessageDeduplicator(),
    new RateLimiter(1, 60000),
    memory,
    { whatsappManager: waManager, burstWindowMs: 0, enablePingPongGuard: false }
  );
  nextAiReply = 'Haa sxb';
  sentMessages.length = 0;
  await tightRouter.handleIncomingMessage(
    {
      id: 'gm_rl_1',
      senderId: '252634111040@s.whatsapp.net',
      senderName: 'Cali',
      chatId: GROUP_A,
      isGroup: true,
      content: `@${BOT_PHONE} waran`,
      mentionedJids: [`${BOT_PHONE}@s.whatsapp.net`],
      rawTimestamp: Date.now(),
      isMentioned: true,
      isDirectPersonalTag: true,
    },
    mockTransport
  );
  sentMessages.length = 0;
  const rRateLimited = await tightRouter.handleIncomingMessage(
    {
      id: 'gm_rl_2',
      senderId: '252634111040@s.whatsapp.net',
      senderName: 'Cali',
      chatId: GROUP_A,
      isGroup: true,
      content: `@${BOT_PHONE} waran mar kale`,
      mentionedJids: [`${BOT_PHONE}@s.whatsapp.net`],
      rawTimestamp: Date.now(),
      isMentioned: true,
      isDirectPersonalTag: true,
    },
    mockTransport
  );
  assert(!rRateLimited.handled && sentMessages.length === 0, 'Rate-limited stealth group tag stays silent (never leaks CARDOSO AI Cooldown)');

  // Cleanup
  memory.close();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {}

  console.log(`\nGroup Mention Test Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

runGroupMentionTests().catch((err) => {
  console.error('Unhandled error in group-mention.test.ts:', err);
  process.exit(1);
});
