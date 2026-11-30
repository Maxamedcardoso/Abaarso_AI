/**
 * Group Mention, Number Tagging, @all Mass-Tag Blocking & Stealth Human Reply Utilities
 *
 * Designed so that any connected WhatsApp account (owner or tenant) behaves 100% like
 * a real human in group chats:
 * - Responds when directly @tagged (PN or LID), swipe-replied to, or when its phone number
 *   is mentioned in the group message.
 * - Stays 100% silent on @all / @everyone / @dhammaan / !tagall / native group mentions /
 *   mass tags (4+ people tagged at once).
 * - Strips raw @number / @lid mention tokens before passing the message to the AI.
 * - Handles bare tag-only pings ("@25263...") with an ultra-short human reply instead of "!help".
 */

export interface MassMentionCheck {
  isMass: boolean;
  reason?: string;
}

export interface DirectGroupMentionResult {
  isMentioned: boolean;
  isMassMention: boolean;
  matchType: 'native_tag' | 'lid_tag' | 'number_mention' | 'reply_to_bot' | 'mass_blocked' | 'none';
  reason?: string;
}

// Words used to tag/ping everyone in a WhatsApp group (English, Somali, Arabic)
const MASS_MENTION_TEXT_RE =
  /(?:^|[\s([{"'.,!?;:\-])@(?:all|everyone|everybody|here|dhammaan|dhamaan|dhamman|dhammaantiin|dhamaantiin|dhammantiin|kooxda|group|members|xubnaha|tagall|tag[\-_]?all)(?!\.[a-z]{2,})\b/i;

const MASS_MENTION_ARABIC_RE =
  /(?:^|[\s([{"'.,!?;:\-])@(?:الكل|الجميع)(?=$|[\s)\]}"'.,!?;:\-])/;

const MASS_MENTION_CMD_RE =
  /^[!./#](?:tagall|dhammaan|dhamaan|everyone|all)\b/i;

/** Threshold at or above which a multi-user tag is treated as a group broadcast/announcement. */
export const MASS_MENTION_JID_THRESHOLD = 4;

/**
 * Detects whether a group message is an @all / @everyone / @dhammaan / mass tag
 * that the bot MUST stay completely silent on.
 */
export function isMassGroupMention(
  text: string,
  mentionedJids?: string[],
  groupMentions?: string[]
): MassMentionCheck {
  // 1. WhatsApp native groupMentions (@everyone / group mention metadata)
  if (Array.isArray(groupMentions) && groupMentions.length > 0) {
    return { isMass: true, reason: 'native_group_mention' };
  }

  // 2. Explicit @all / @everyone / @dhammaan / !tagall text triggers
  const cleanText = (text || '').trim();
  if (cleanText) {
    if (
      MASS_MENTION_TEXT_RE.test(cleanText) ||
      MASS_MENTION_ARABIC_RE.test(cleanText) ||
      MASS_MENTION_CMD_RE.test(cleanText)
    ) {
      return { isMass: true, reason: 'text_all_mention' };
    }
  }

  // 3. Mentioned JIDs inspection (broadcast/group JID or mass-tagging 4+ unique participants)
  if (Array.isArray(mentionedJids) && mentionedJids.length > 0) {
    const uniqueUsers = new Set<string>();
    for (const rawJid of mentionedJids) {
      const jid = String(rawJid || '').trim().toLowerCase();
      if (!jid) continue;
      if (jid === 'status@broadcast' || jid.endsWith('@g.us') || jid === 'all' || jid === 'everyone') {
        return { isMass: true, reason: 'group_jid_mention' };
      }
      const userPart = jid.split('@')[0].split(':')[0].replace(/\D/g, '') || jid.split('@')[0];
      if (userPart) uniqueUsers.add(userPart);
    }
    if (uniqueUsers.size >= MASS_MENTION_JID_THRESHOLD) {
      return { isMass: true, reason: `mass_tag_${uniqueUsers.size}_users` };
    }
  }

  return { isMass: false };
}

/**
 * Builds exact safe digit variants for a phone number (international, local 0xx, bare local)
 * to recognize phone mentions cleanly without false positives on short numbers/years.
 */
export function buildPhoneVariants(rawPhone: string): string[] {
  const digits = String(rawPhone || '').replace(/\D/g, '').replace(/^00/, '');
  if (digits.length < 8) return [];

  const variants = new Set<string>();
  variants.add(digits);

  // Somali numbers: 252 + 9 digits (e.g. 252634949642 -> 0634949642, 634949642)
  if (digits.startsWith('252') && digits.length >= 11) {
    const local = digits.slice(3);
    if (local.length >= 8) {
      variants.add(local);
      variants.add(`0${local}`);
    }
  } else if (digits.startsWith('0') && digits.length >= 9) {
    const bare = digits.slice(1);
    if (bare.length >= 8) {
      variants.add(bare);
      if (bare.startsWith('6') || bare.startsWith('7')) {
        variants.add(`252${bare}`);
      }
    }
  } else if (digits.length >= 10) {
    // Generic international -> 0 + last 9 digits
    const tail9 = digits.slice(-9);
    variants.add(`0${tail9}`);
  }

  return Array.from(variants);
}

/**
 * Checks whether any of the connected account's phone numbers is written/mentioned
 * directly in the group message text (e.g. "0634949642 xagee?", "+252 63 494 9642", "@252634949642").
 */
export function isBotPhoneMentionedInText(text: string, botPhones: string[]): boolean {
  if (!text || !botPhones || botPhones.length === 0) return false;

  const variantSet = new Set<string>();
  for (const p of botPhones) {
    for (const v of buildPhoneVariants(p)) {
      variantSet.add(v);
    }
  }
  if (variantSet.size === 0) return false;

  const candidateMatches = text.match(/(?:^|[^\d])[@+]?(\d[\d\s\-().]{6,17}\d)(?!\d)/g);
  if (!candidateMatches) return false;

  for (const raw of candidateMatches) {
    const cand = raw.replace(/\D/g, '').replace(/^00/, '');
    if (cand.length < 8) continue;
    if (variantSet.has(cand)) return true;
    if (cand.startsWith('0') && variantSet.has(cand.slice(1))) return true;
  }

  return false;
}

/**
 * Unified direct-tag & number-mention detector for WhatsApp group chats.
 * Always blocks @all / @everyone / @dhammaan / mass-tags first.
 */
export function detectDirectGroupMention(params: {
  text: string;
  mentionedJids?: string[];
  groupMentions?: string[];
  isReplyingToBot?: boolean;
  botPhones: string[];
  botLids?: string[];
}): DirectGroupMentionResult {
  const { text, mentionedJids = [], groupMentions, isReplyingToBot, botPhones, botLids = [] } = params;

  // 1. Strict @all / mass-mention guard — NEVER respond to group-wide pings!
  const massCheck = isMassGroupMention(text, mentionedJids, groupMentions);
  if (massCheck.isMass) {
    return {
      isMentioned: false,
      isMassMention: true,
      matchType: 'mass_blocked',
      reason: massCheck.reason,
    };
  }

  // 2. Direct swipe-reply / quote to the bot's message
  if (isReplyingToBot) {
    return { isMentioned: true, isMassMention: false, matchType: 'reply_to_bot' };
  }

  const cleanPhones = new Set<string>();
  for (const p of botPhones || []) {
    for (const v of buildPhoneVariants(p)) {
      cleanPhones.add(v);
    }
  }
  const cleanLids = new Set<string>();
  for (const l of botLids || []) {
    const clean = String(l || '').split('@')[0].split(':')[0].replace(/\D/g, '');
    if (clean.length >= 6) cleanLids.add(clean);
  }

  // 3. Native WhatsApp @mention in mentionedJids (supports both PN JID and LID JID)
  for (const rawJid of mentionedJids) {
    const userPart = String(rawJid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
    if (!userPart) continue;
    if (cleanLids.has(userPart)) {
      return { isMentioned: true, isMassMention: false, matchType: 'lid_tag' };
    }
    if (cleanPhones.has(userPart)) {
      return { isMentioned: true, isMassMention: false, matchType: 'native_tag' };
    }
  }

  // 4. Text-based @lid mention (e.g., "@184930294829102") or phone number mention ("0634949642", "252634949642")
  if (text) {
    for (const lid of cleanLids) {
      const lidRe = new RegExp(`(?:^|[^\\d])@${lid}(?!\\d)`, 'i');
      if (lidRe.test(text)) {
        return { isMentioned: true, isMassMention: false, matchType: 'lid_tag' };
      }
    }
    if (isBotPhoneMentionedInText(text, botPhones)) {
      return { isMentioned: true, isMassMention: false, matchType: 'number_mention' };
    }
  }

  return { isMentioned: false, isMassMention: false, matchType: 'none' };
}

/**
 * Escapes special regex characters in a literal string.
 */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strips raw self-mention tags (@25263..., @063..., @<botLid>, or leading/trailing own number callouts)
 * so the AI sees only the human message intended for the account owner.
 */
export function stripSelfMentionsFromGroupText(
  text: string,
  botPhones: string[],
  botLids?: string[]
): string {
  let out = (text || '').trim();
  if (!out) return '';

  const atTokens = new Set<string>();
  const plainPhoneVariants: string[] = [];

  for (const l of botLids || []) {
    const clean = String(l || '').split('@')[0].split(':')[0].replace(/\D/g, '');
    if (clean.length >= 6) atTokens.add(clean);
  }
  for (const p of botPhones || []) {
    for (const v of buildPhoneVariants(p)) {
      atTokens.add(v);
      plainPhoneVariants.push(v);
    }
  }

  // 1. Remove explicit @<phone> / @+<phone> / @<lid> mentions anywhere in the text
  for (const tok of atTokens) {
    const re = new RegExp(`(?:^|\\s)@\\+?0*${escapeRegExp(tok)}(?!\\d)`, 'gi');
    out = out.replace(re, ' ');
  }

  // 2. Remove standalone leading/trailing own phone number callouts (e.g. "0634949642 xagee?" -> "xagee?")
  //    without stripping a number embedded inside a sentence like "lambarkaagu ma 0634949642 baa?".
  if (plainPhoneVariants.length > 0) {
    const variantSet = new Set(plainPhoneVariants);
    // Check leading phone token
    const leadingMatch = out.match(/^\s*[+@]?(\d[\d\s\-().]{6,17}\d)(?=\s|$|[,:;\-!?])/);
    if (leadingMatch) {
      const cand = leadingMatch[1].replace(/\D/g, '').replace(/^00/, '');
      if (variantSet.has(cand) || (cand.startsWith('0') && variantSet.has(cand.slice(1)))) {
        out = out.slice(leadingMatch[0].length);
      }
    }
    // Check trailing phone token
    const trailingMatch = out.match(/(?:^|[\s,:;\-])[@+]?(\d[\d\s\-().]{6,17}\d)\s*$/);
    if (trailingMatch) {
      const cand = trailingMatch[1].replace(/\D/g, '').replace(/^00/, '');
      if (variantSet.has(cand) || (cand.startsWith('0') && variantSet.has(cand.slice(1)))) {
        out = out.slice(0, out.length - trailingMatch[0].length);
      }
    }
  }

  // Clean leftover leading punctuation & collapsed spaces
  out = out.replace(/^[\s,:;\-]+/, '').replace(/\s+/g, ' ').trim();
  return out;
}

/**
 * Natural ultra-short human response when someone in a group ONLY tags the user
 * with no extra text (e.g. "@252634949642"). Never exposes AI / !help menus!
 */
export function pickBareGroupTagReply(gender: 'male' | 'female' | 'unknown' = 'unknown'): string {
  const pool =
    gender === 'male'
      ? ['Haa sxb?', 'Haye sxb, maxaa jira?', 'Haa, ii waran sxb?', 'Waan maqlayaa sxb']
      : gender === 'female'
        ? ['Haa wll?', 'Haye abaayo, maxaa jira?', 'Haa wll, ii waran?']
        : ['Haa wll?', 'Haye, maxaa jira?', 'Haa, ii waran?'];
  return pool[Math.floor(Math.random() * pool.length)];
}
