import fs from 'fs';
import path from 'path';
import { Mutex } from 'async-mutex';
import {
  areJidsSameUser,
  encodeSignedDeviceIdentity,
  encodeWAMessage,
  generateSignalPubKey,
  getBinaryNodeChild,
  getBinaryNodeChildBuffer,
  getBinaryNodeChildUInt,
  isJidGroup,
  jidDecode,
  jidEncode,
  jidNormalizedUser,
  normalizeMessageContent,
  proto,
} from '@whiskeysockets/baileys';

export interface CachedOutboundRetryEntry {
  message: proto.IMessage;
  remoteJid?: string;
}

export interface SignalRetryHandlerDeps {
  tenantId: string;
  authDir: string;
  getCachedMessage: (key: {
    id?: string | null;
    remoteJid?: string | null;
    participant?: string | null;
  }) => Promise<proto.IMessage | undefined>;
  getCachedEntry?: (key: {
    id?: string | null;
    remoteJid?: string | null;
    participant?: string | null;
  }) => Promise<CachedOutboundRetryEntry | undefined>;
  getCachedGroupMetadata: (jid: string) => Promise<any | undefined>;
  getAlternateJid?: (jid: string) => string | null;
  onDeviceCacheInvalidate?: (jid: string) => void;
  checkAndIncrementRetryCounter: (msgId: string, participant: string, maxRetries?: number) => {
    allowed: boolean;
    count: number;
  };
  onTrace?: (stage: string, chatId: string, detail: string, msgId?: string) => void;
}

interface RecentRetryDispatch {
  id: string;
  msg: proto.IMessage;
  destinationJid: string;
  activeTargetJid: string;
  isRequesterMe: boolean;
  isGroup: boolean;
  effectiveRetryCount: number;
  usedDirectEnc: boolean;
  fallbackAttempted: boolean;
  sentAt: number;
}

function getMessageType(message: proto.IMessage): string {
  const inner = normalizeMessageContent(message) || message;
  if (
    inner?.pollCreationMessage ||
    inner?.pollCreationMessageV2 ||
    inner?.pollCreationMessageV3
  ) {
    return 'poll';
  }
  return 'text';
}

function getMediaType(message: proto.IMessage): string | undefined {
  const inner = normalizeMessageContent(message) || message;
  if (!inner) return undefined;
  if (inner.imageMessage) return 'image';
  if (inner.videoMessage) return inner.videoMessage.gifPlayback ? 'gif' : 'video';
  if (inner.audioMessage) return inner.audioMessage.ptt ? 'ptt' : 'audio';
  if (inner.contactMessage) return 'vcard';
  if (inner.documentMessage) return 'document';
  if (inner.contactsArrayMessage) return 'contact_array';
  if (inner.liveLocationMessage) return 'livelocation';
  if (inner.stickerMessage) return 'sticker';
  if (inner.listMessage) return 'list';
  if (inner.listResponseMessage) return 'list_response';
  if (inner.buttonsResponseMessage) return 'buttons_response';
  if (inner.orderMessage) return 'order';
  if (inner.productMessage) return 'product';
  if (inner.interactiveResponseMessage) return 'native_flow_response';
  if (inner.groupInviteMessage) return 'url';
  return undefined;
}

/**
 * Builds the exact companion LID JID preserving our linked device ID from `meId`
 * (e.g. `meId="252634...:42@s.whatsapp.net"`, `meLid="98765...@lid"` -> `"98765...:42@lid"`),
 * ensuring SenderKeyName on `addressing_mode="lid"` groups matches the device ID recipients verify!
 */
export function resolveGroupMeLid(meId: string, meLid: string): string {
  const lidDecoded = jidDecode(meLid);
  if (!lidDecoded?.user) return meId;
  const meDevice = lidDecoded.device ?? jidDecode(meId)?.device;
  return jidEncode(lidDecoded.user, 'lid', meDevice);
}

/**
 * Extracts message IDs from a WhatsApp `<receipt type="retry">` binary node.
 */
export function extractRetryReceiptMessageIds(node: any): string[] {
  const ids: string[] = [];
  if (node?.attrs?.id) {
    ids.push(String(node.attrs.id));
  }
  if (Array.isArray(node?.content)) {
    for (const child of node.content) {
      if (child?.tag === 'item' && child?.attrs?.id) {
        ids.push(String(child.attrs.id));
      } else if (child?.tag === 'list' && Array.isArray(child.content)) {
        for (const item of child.content) {
          if (item?.tag === 'item' && item?.attrs?.id) {
            ids.push(String(item.attrs.id));
          }
        }
      }
    }
  }
  return Array.from(new Set(ids.filter(Boolean)));
}

/**
 * Parses an inline `<keys>` + `<registration>` prekey bundle attached inside a `<receipt type="retry">` stanza.
 * Baileys 6.7.x completely ignores this inline bundle — injecting it directly guarantees the recipient's
 * exact latest prekeys are used for re-encryption so "Waiting for this message" resolves immediately!
 */
export function parseInlineRetryPreKeyBundle(node: any): {
  registrationId: number;
  identityKey: Uint8Array;
  signedPreKey: { keyId: number; publicKey: Uint8Array; signature: Uint8Array };
  preKey?: { keyId: number; publicKey: Uint8Array };
} | null {
  try {
    const keysNode = getBinaryNodeChild(node, 'keys');
    if (!keysNode) return null;

    const identity = getBinaryNodeChildBuffer(keysNode, 'identity');
    const skeyNode = getBinaryNodeChild(keysNode, 'skey');
    const keyNode = getBinaryNodeChild(keysNode, 'key');
    const regNode = getBinaryNodeChild(node, 'registration');
    if (!identity || !skeyNode || !regNode) return null;

    const registrationId = getBinaryNodeChildUInt(node, 'registration', 4);
    const skeyId = getBinaryNodeChildUInt(skeyNode, 'id', 3);
    const skeyVal = getBinaryNodeChildBuffer(skeyNode, 'value');
    const skeySig = getBinaryNodeChildBuffer(skeyNode, 'signature');
    if (registrationId === undefined || skeyId === undefined || !skeyVal || !skeySig) {
      return null;
    }

    let preKey: { keyId: number; publicKey: Uint8Array } | undefined;
    if (keyNode) {
      const preKeyId = getBinaryNodeChildUInt(keyNode, 'id', 3);
      const preKeyVal = getBinaryNodeChildBuffer(keyNode, 'value');
      if (preKeyId !== undefined && preKeyVal) {
        preKey = {
          keyId: preKeyId,
          publicKey: generateSignalPubKey(preKeyVal),
        };
      }
    }

    return {
      registrationId,
      identityKey: generateSignalPubKey(identity),
      signedPreKey: {
        keyId: skeyId,
        publicKey: generateSignalPubKey(skeyVal),
        signature: skeySig,
      },
      preKey,
    };
  } catch {
    return null;
  }
}

/**
 * Spec-compliant `<receipt type="retry">` processor fixing every Baileys 6.7.x retry defect that
 * leaves recipients or the owner's primary phone stuck on "Waiting for this message. This may take a while.":
 *
 * 1. Sends a clean direct top-level `<enc v="2" type="pkmsg|msg" count="N">` child for 1-on-1 DM
 *    retries (`device_fanout="false"`), matching WhatsApp Web & whatsmeow (never conflicting `<participants>`),
 *    with automatic `<ack error="479">` fallback recovery.
 * 2. Serializes all retries per target device JID AND executes session reset + key injection +
 *    encryption atomically inside `keys.transaction()` so burst retries never clobber each other!
 * 3. Injects inline `<keys>` prekey bundles immediately when present, and reuses a just-minted fresh
 *    X3DH `pkmsg` session across burst retries within a 15s window (preventing One-Time PreKey storms).
 * 4. Accurately detects `isRequesterMe` even when `me.lid` is missing/empty and wraps owner retries
 *    in `deviceSentMessage` with the exact `recipient` chat JID.
 * 5. For modern `addressing_mode="lid"` WhatsApp groups, encrypts group SenderKey using `meLid`
 *    (preserving companion `:device`) and delivers targeted SKDM + `skmsg` with `count="<N>"`.
 */
export class SignalRetryHandler {
  private readonly deps: SignalRetryHandlerDeps;
  private readonly perJidLocks = new Map<string, Mutex>();
  private readonly recentFreshSessions = new Map<string, number>();
  private readonly recentRetryDispatches = new Map<string, RecentRetryDispatch>();
  private static readonly BURST_FRESH_SESSION_WINDOW_MS = 15_000;

  constructor(deps: SignalRetryHandlerDeps) {
    this.deps = deps;
  }

  private getJidLock(jid: string): Mutex {
    const key = String(jid || 'default');
    let lock = this.perJidLocks.get(key);
    if (!lock) {
      lock = new Mutex();
      this.perJidLocks.set(key, lock);
      if (this.perJidLocks.size > 400) {
        const oldest = this.perJidLocks.keys().next().value;
        if (oldest && oldest !== key) this.perJidLocks.delete(oldest);
      }
    }
    return lock;
  }

  public clearFreshSessionMarker(jid?: string): void {
    if (!jid) {
      this.recentFreshSessions.clear();
      return;
    }
    this.recentFreshSessions.delete(jid);
    const bareUser = jid.split('@')[0]?.split(':')[0];
    if (bareUser) {
      for (const k of Array.from(this.recentFreshSessions.keys())) {
        if (k.split('@')[0]?.split(':')[0] === bareUser) {
          this.recentFreshSessions.delete(k);
        }
      }
    }
  }

  private async clearSessionForJid(socket: any, jid: string): Promise<void> {
    const sigRepo = socket?.signalRepository;
    const keys = socket?.authState?.keys;
    if (!jid || !sigRepo || typeof sigRepo.jidToSignalProtocolAddress !== 'function') return;

    try {
      const signalId = String(sigRepo.jidToSignalProtocolAddress(jid));
      if (!signalId) return;
      await keys?.set?.({ session: { [signalId]: null } });
      const safeFile = path.join(
        this.deps.authDir,
        `session-${signalId.replace(/\//g, '__').replace(/:/g, '-')}.json`
      );
      if (fs.existsSync(safeFile)) {
        try {
          fs.unlinkSync(safeFile);
        } catch {}
      }
    } catch {}
  }

  private async hasLiveSessionForJid(socket: any, jid: string): Promise<boolean> {
    const sigRepo = socket?.signalRepository;
    const keys = socket?.authState?.keys;
    if (!jid || !sigRepo || typeof sigRepo.jidToSignalProtocolAddress !== 'function' || typeof keys?.get !== 'function') {
      return false;
    }
    try {
      const signalId = String(sigRepo.jidToSignalProtocolAddress(jid));
      if (!signalId) return false;
      const res = await keys.get('session', [signalId]);
      return Boolean(res?.[signalId]);
    } catch {
      return false;
    }
  }

  private async sendReceiptAck(socket: any, node: any): Promise<void> {
    try {
      const attrs = node?.attrs || {};
      const ack: any = {
        tag: 'ack',
        attrs: {
          id: attrs.id,
          to: attrs.from,
          class: 'receipt',
        },
      };
      if (attrs.type) ack.attrs.type = attrs.type;
      if (attrs.participant) ack.attrs.participant = attrs.participant;
      if (attrs.recipient) ack.attrs.recipient = attrs.recipient;
      await socket.sendNode(ack);
    } catch {}
  }

  private recordRetryDispatch(entry: RecentRetryDispatch): void {
    this.recentRetryDispatches.delete(entry.id);
    this.recentRetryDispatches.set(entry.id, entry);
    const cutoff = Date.now() - 120_000;
    for (const [k, v] of this.recentRetryDispatches.entries()) {
      if (v.sentAt < cutoff || this.recentRetryDispatches.size > 200) {
        this.recentRetryDispatches.delete(k);
      } else {
        break;
      }
    }
  }

  /**
   * Automatic recovery if WhatsApp server ever responds with `<ack class="message" error="479|463|421"/>`
   * to a targeted direct-`<enc>` retry stanza: performs ONE clean `<participants>` fan-out fallback resend!
   */
  public async handleServerAckError(socket: any, node: any): Promise<boolean> {
    const attrs = node?.attrs;
    if (!attrs || attrs.class !== 'message' || !attrs.error || !attrs.id) return false;
    const msgId = String(attrs.id);
    const entry = this.recentRetryDispatches.get(msgId);
    if (!entry || entry.fallbackAttempted || Date.now() - entry.sentAt > 60_000) {
      return false;
    }

    // Clear burst session cache so future retries always re-negotiate fresh keys
    this.clearFreshSessionMarker(entry.activeTargetJid);

    // Only attempt stanza-shape fallback on SMAX/protocol errors (e.g. 479) for direct-enc DM retries
    if (entry.isGroup || !entry.usedDirectEnc || String(attrs.error) !== '479') {
      return false;
    }

    entry.fallbackAttempted = true;
    const keys = socket?.authState?.keys;
    const sigRepo = socket?.signalRepository;
    if (!keys || !sigRepo) return false;

    const lock = this.getJidLock(entry.activeTargetJid);
    try {
      await lock.runExclusive(async () => {
        const runInsideTx = async (fn: () => Promise<void>) => {
          if (typeof keys.transaction === 'function') {
            await keys.transaction(fn, `retry-fallback:${entry.activeTargetJid}`);
          } else {
            await fn();
          }
        };

        await runInsideTx(async () => {
          const payloadToEncrypt: proto.IMessage = entry.isRequesterMe
            ? {
                deviceSentMessage: {
                  destinationJid: entry.destinationJid,
                  message: entry.msg,
                },
                messageContextInfo: entry.msg.messageContextInfo,
              }
            : entry.msg;

          const bytes = encodeWAMessage(payloadToEncrypt);
          const encRes = await sigRepo.encryptMessage({
            jid: entry.activeTargetJid,
            data: bytes,
          });
          const mediaType = getMediaType(entry.msg);
          const encAttrs: Record<string, string> = {
            v: '2',
            type: encRes.type,
            count: String(entry.effectiveRetryCount),
            ...(mediaType ? { mediatype: mediaType } : {}),
          };
          const contentNodes: any[] = [
            {
              tag: 'participants',
              attrs: {},
              content: [
                {
                  tag: 'to',
                  attrs: { jid: entry.activeTargetJid },
                  content: [{ tag: 'enc', attrs: encAttrs, content: encRes.ciphertext }],
                },
              ],
            },
          ];
          const account = socket?.authState?.creds?.account;
          if (encRes.type === 'pkmsg' && account) {
            contentNodes.push({
              tag: 'device-identity',
              attrs: {},
              content: encodeSignedDeviceIdentity(account, true),
            });
          }
          const stanzaAttrs: Record<string, string> = {
            id: entry.id,
            type: getMessageType(entry.msg),
            to: entry.isRequesterMe ? entry.activeTargetJid : entry.destinationJid,
          };
          if (entry.isRequesterMe) {
            stanzaAttrs.recipient = entry.destinationJid;
          }
          await socket.sendNode({
            tag: 'message',
            attrs: stanzaAttrs,
            content: contentNodes,
          });
          console.warn(
            `🩹 [SignalRetry:${this.deps.tenantId}] Recovered from ack error=479 via <participants> fallback for msg=${entry.id} -> ${entry.activeTargetJid}`
          );
          this.deps.onTrace?.(
            'retry_fallback',
            entry.destinationJid,
            `479 fallback resend (${encRes.type})`,
            entry.id
          );
        });
      });
      return true;
    } catch (err: any) {
      console.warn(
        `⚠️ [SignalRetry:${this.deps.tenantId}] 479 fallback resend failed for ${msgId}:`,
        err?.message || err
      );
      return false;
    }
  }

  /**
   * Attempts to handle a non-status `<receipt type="retry">` stanza directly.
   * Returns `true` if we handled (and acked) it; `false` to delegate back to Baileys default handler
   * (e.g. non-retry receipts, `status@broadcast`, or receipts for messages we did not send).
   */
  public async tryHandleRetryReceipt(socket: any, node: any): Promise<boolean> {
    const attrs = node?.attrs;
    if (!attrs || attrs.type !== 'retry') return false;
    if (attrs.from === 'status@broadcast' || attrs.recipient === 'status@broadcast') {
      return false;
    }

    const ids = extractRetryReceiptMessageIds(node);
    if (ids.length === 0) return false;

    const fromAttr = String(attrs.from || '').trim();
    const participantAttr = attrs.participant ? String(attrs.participant).trim() : '';
    const recipientAttr = attrs.recipient ? String(attrs.recipient).trim() : '';
    const isGroup = isJidGroup(fromAttr);

    const meId = String(socket?.authState?.creds?.me?.id || socket?.user?.id || '').trim();
    const meLid = String(socket?.authState?.creds?.me?.lid || (socket?.user as any)?.lid || '').trim();

    const requesterJid = participantAttr || fromAttr;
    if (!requesterJid) return false;

    const matchesMeDirectly = Boolean(
      (meId && areJidsSameUser(requesterJid, meId)) ||
      (meLid && areJidsSameUser(requesterJid, meLid))
    );

    const recipientIsAnotherPeer = Boolean(
      !isGroup &&
      recipientAttr &&
      (!meId || !areJidsSameUser(recipientAttr, meId)) &&
      (!meLid || !areJidsSameUser(recipientAttr, meLid))
    );

    const initialRemoteJid = isGroup
      ? fromAttr
      : (matchesMeDirectly || recipientIsAnotherPeer) && recipientAttr
        ? recipientAttr
        : fromAttr;

    // Look up cached outbound payloads BEFORE deciding whether to intercept!
    // If none of the IDs exist in our outbound cache, return false so Baileys default handler can still inspect them.
    const resolvedMsgs: Array<{ id: string; msg: proto.IMessage; cachedRemoteJid?: string }> = [];
    for (const id of ids) {
      if (this.deps.getCachedEntry) {
        const entry = await this.deps.getCachedEntry({
          id,
          remoteJid: initialRemoteJid,
          participant: requesterJid,
        });
        if (entry?.message) {
          resolvedMsgs.push({ id, msg: entry.message, cachedRemoteJid: entry.remoteJid });
          continue;
        }
      }
      const found = await this.deps.getCachedMessage({
        id,
        remoteJid: initialRemoteJid,
        participant: requesterJid,
      });
      if (found) {
        resolvedMsgs.push({ id, msg: found });
      }
    }

    if (resolvedMsgs.length === 0) {
      return false;
    }

    const cachedRemoteJid = resolvedMsgs[0]?.cachedRemoteJid || '';

    // Bulletproof self-device detection:
    // - `matchesMeDirectly`: requester matches `me.id` or `me.lid` (covers PN, LID, and self-chat)
    // - `recipientIsAnotherPeer`: non-group receipt carries `attrs.recipient` pointing to another user
    //   (WhatsApp ONLY sets `recipient=<peer>` on a DM receipt when `from` is one of OUR OWN devices,
    //   catching owner LID retries even before `creds.me.lid` is populated — without false-positiving
    //   on unmapped third-party `@lid` retries where `recipient` is absent or points to us!).
    const isRequesterMe = Boolean(matchesMeDirectly || recipientIsAnotherPeer);

    // Backfill missing `creds.me.lid` if our own companion/primary device just retried from `@lid`!
    if (isRequesterMe && requesterJid.endsWith('@lid') && socket?.authState?.creds?.me && !socket.authState.creds.me.lid) {
      const bareLid = jidNormalizedUser(requesterJid);
      if (bareLid) {
        socket.authState.creds.me.lid = bareLid;
      }
    }

    const remoteJid = isGroup
      ? fromAttr
      : isRequesterMe
        ? (recipientAttr || cachedRemoteJid || fromAttr)
        : (fromAttr || cachedRemoteJid);

    const retryNode = getBinaryNodeChild(node, 'retry');
    const wireRetryCount = Math.max(1, Number(retryNode?.attrs?.count || 1));
    const inlineBundle = parseInlineRetryPreKeyBundle(node);

    // Always evict stale USync device cache for the retrying peer/chat so subsequent messages see latest devices
    try {
      this.deps.onDeviceCacheInvalidate?.(requesterJid);
      if (remoteJid && remoteJid !== requesterJid) {
        this.deps.onDeviceCacheInvalidate?.(remoteJid);
      }
    } catch {}

    const jidLock = this.getJidLock(requesterJid);

    try {
      await jidLock.runExclusive(async () => {
        const counter = this.deps.checkAndIncrementRetryCounter(resolvedMsgs[0].id, requesterJid, 5);
        if (!counter.allowed) {
          console.warn(
            `⚠️ [SignalRetry:${this.deps.tenantId}] Max retry limit reached (${counter.count}) for msg=${resolvedMsgs[0].id} requester=${requesterJid}.`
          );
          return;
        }

        const effectiveRetryCount = Math.max(wireRetryCount, counter.count);
        const keys = socket?.authState?.keys;
        const sigRepo = socket?.signalRepository;
        if (!keys || !sigRepo) {
          return;
        }

        const account = socket?.authState?.creds?.account;
        const runInsideTx = async (fn: () => Promise<void>) => {
          if (typeof keys.transaction === 'function') {
            await keys.transaction(fn, `retry:${requesterJid}`);
          } else {
            await fn();
          }
        };

        await runInsideTx(async () => {
          // 1. Establish or reuse a clean X3DH Signal session with the EXACT requesting device!
          let activeTargetJid = requesterJid;
          const lastFreshAt = this.recentFreshSessions.get(activeTargetJid) || 0;
          const withinBurstWindow =
            Date.now() - lastFreshAt < SignalRetryHandler.BURST_FRESH_SESSION_WINDOW_MS;

          if (inlineBundle && typeof sigRepo.injectE2ESession === 'function') {
            // Inline `<keys>` attached by recipient (retry #2+ or identity rotation):
            // ALWAYS purge stale session & inject the recipient's exact latest prekey bundle!
            await this.clearSessionForJid(socket, activeTargetJid);
            await sigRepo.injectE2ESession({
              jid: activeTargetJid,
              session: inlineBundle,
            });
            this.recentFreshSessions.set(activeTargetJid, Date.now());
            console.log(
              `🔑 [SignalRetry:${this.deps.tenantId}] Injected inline <keys> prekey bundle directly from retry receipt for ${activeTargetJid} (retry #${effectiveRetryCount}).`
            );
          } else if (withinBurstWindow && effectiveRetryCount === 1 && (await this.hasLiveSessionForJid(socket, activeTargetJid))) {
            // Burst retry #1 for a 2nd/3rd/4th consecutive message right after we JUST established a
            // fresh X3DH `pkmsg` session for this exact device: reuse that coherent session instead
            // of burning 8 One-Time PreKeys in 2 seconds!
            console.log(
              `♻️ [SignalRetry:${this.deps.tenantId}] Reusing freshly established session for burst retry #1 -> ${activeTargetJid} (msg=${resolvedMsgs[0].id}).`
            );
          } else if (typeof socket.assertSessions === 'function') {
            await this.clearSessionForJid(socket, activeTargetJid);
            try {
              await socket.assertSessions([activeTargetJid], true);
              this.recentFreshSessions.set(activeTargetJid, Date.now());
            } catch (assertErr: any) {
              // If PN <-> LID alternate exists and direct assert failed, try alternate JID cleanly
              const altJid = !isGroup && this.deps.getAlternateJid ? this.deps.getAlternateJid(activeTargetJid) : null;
              if (altJid && altJid !== activeTargetJid) {
                console.warn(
                  `🩹 [SignalRetry:${this.deps.tenantId}] assertSessions failed for ${activeTargetJid} (${assertErr?.message || assertErr}); retrying via alternate JID ${altJid}`
                );
                activeTargetJid = altJid;
                await this.clearSessionForJid(socket, activeTargetJid);
                await socket.assertSessions([activeTargetJid], true);
                this.recentFreshSessions.set(activeTargetJid, Date.now());
              } else {
                throw assertErr;
              }
            }
          }

          if (isGroup) {
            const groupData = await this.deps.getCachedGroupMetadata(remoteJid);
            const addressingMode: 'lid' | 'pn' =
              groupData?.addressingMode === 'lid' || activeTargetJid.endsWith('@lid') ? 'lid' : 'pn';
            const freshMeLid = String(
              socket?.authState?.creds?.me?.lid || (socket?.user as any)?.lid || meLid || ''
            ).trim();
            const effectiveGroupMeId =
              addressingMode === 'lid' && freshMeLid ? resolveGroupMeLid(meId, freshMeLid) : meId;

            // Clear sender-key-memory so future messages re-distribute keys cleanly;
            // on retry #2+ also rotate our group SenderKey to iteration 0 so stuck members recover 100%!
            await keys.set({ 'sender-key-memory': { [remoteJid]: null } });
            if (effectiveRetryCount >= 2 && effectiveGroupMeId && typeof sigRepo.jidToSignalProtocolAddress === 'function') {
              try {
                const meAddr = String(sigRepo.jidToSignalProtocolAddress(effectiveGroupMeId));
                await keys.set({ 'sender-key': { [`${remoteJid}::${meAddr}`]: null } });
              } catch {}
            }

            for (const { id, msg } of resolvedMsgs) {
              const bytes = encodeWAMessage(msg);
              const { ciphertext: skCiphertext, senderKeyDistributionMessage } =
                await sigRepo.encryptGroupMessage({
                  group: remoteJid,
                  data: bytes,
                  meId: effectiveGroupMeId,
                });

              const skdmPayload: proto.IMessage = {
                senderKeyDistributionMessage: {
                  axolotlSenderKeyDistributionMessage: senderKeyDistributionMessage,
                  groupId: remoteJid,
                },
              };
              const skdmEnc = await sigRepo.encryptMessage({
                jid: activeTargetJid,
                data: encodeWAMessage(skdmPayload),
              });

              const mediaType = getMediaType(msg);
              const skEncAttrs: Record<string, string> = {
                v: '2',
                type: 'skmsg',
                count: String(effectiveRetryCount),
                ...(mediaType ? { mediatype: mediaType } : {}),
              };
              const skdmEncAttrs: Record<string, string> = {
                v: '2',
                type: skdmEnc.type,
                count: String(effectiveRetryCount),
              };

              const contentNodes: any[] = [
                {
                  tag: 'participants',
                  attrs: {},
                  content: [
                    {
                      tag: 'to',
                      attrs: { jid: activeTargetJid },
                      content: [
                        {
                          tag: 'enc',
                          attrs: skdmEncAttrs,
                          content: skdmEnc.ciphertext,
                        },
                      ],
                    },
                  ],
                },
                {
                  tag: 'enc',
                  attrs: skEncAttrs,
                  content: skCiphertext,
                },
              ];

              if (skdmEnc.type === 'pkmsg' && account) {
                contentNodes.push({
                  tag: 'device-identity',
                  attrs: {},
                  content: encodeSignedDeviceIdentity(account, true),
                });
              }

              const stanza = {
                tag: 'message',
                attrs: {
                  id,
                  type: getMessageType(msg),
                  to: remoteJid,
                  participant: activeTargetJid,
                  addressing_mode: addressingMode,
                },
                content: contentNodes,
              };

              await socket.sendNode(stanza);
              console.log(
                `✅ [SignalRetry:${this.deps.tenantId}] Sent spec-compliant GROUP retry #${effectiveRetryCount} for msg=${id} -> ${activeTargetJid} (group=${remoteJid}, mode=${addressingMode}, skdm=${skdmEnc.type})`
              );
              this.deps.onTrace?.(
                'retry_resend',
                remoteJid,
                `Spec GROUP retry #${effectiveRetryCount} (${addressingMode}, ${skdmEnc.type})`,
                id
              );
            }
          } else {
            // 1-on-1 DM Targeted Retry:
            // WhatsApp's exact protocol for `device_fanout="false"` single-device retries uses a
            // DIRECT top-level `<enc v="2" type="pkmsg|msg" count="N">` child (NOT `<participants>`)!
            const decodedRemote = jidDecode(remoteJid);
            const destinationJid = decodedRemote?.user
              ? jidEncode(decodedRemote.user, decodedRemote.server === 'lid' ? 'lid' : 's.whatsapp.net')
              : jidNormalizedUser(remoteJid) || remoteJid;

            for (const { id, msg } of resolvedMsgs) {
              const payloadToEncrypt: proto.IMessage = isRequesterMe
                ? {
                    deviceSentMessage: {
                      destinationJid,
                      message: msg,
                    },
                    messageContextInfo: msg.messageContextInfo,
                  }
                : msg;

              const bytes = encodeWAMessage(payloadToEncrypt);
              const encRes = await sigRepo.encryptMessage({
                jid: activeTargetJid,
                data: bytes,
              });

              const mediaType = getMediaType(msg);
              const encAttrs: Record<string, string> = {
                v: '2',
                type: encRes.type,
                count: String(effectiveRetryCount),
                ...(mediaType ? { mediatype: mediaType } : {}),
              };

              const contentNodes: any[] = [
                {
                  tag: 'enc',
                  attrs: encAttrs,
                  content: encRes.ciphertext,
                },
              ];

              if (encRes.type === 'pkmsg' && account) {
                contentNodes.push({
                  tag: 'device-identity',
                  attrs: {},
                  content: encodeSignedDeviceIdentity(account, true),
                });
              }

              const stanzaAttrs: Record<string, string> = {
                id,
                type: getMessageType(msg),
                to: activeTargetJid,
                device_fanout: 'false',
              };
              if (isRequesterMe) {
                stanzaAttrs.recipient = destinationJid;
              }

              const stanza = {
                tag: 'message',
                attrs: stanzaAttrs,
                content: contentNodes,
              };

              this.recordRetryDispatch({
                id,
                msg,
                destinationJid,
                activeTargetJid,
                isRequesterMe,
                isGroup: false,
                effectiveRetryCount,
                usedDirectEnc: true,
                fallbackAttempted: false,
                sentAt: Date.now(),
              });

              await socket.sendNode(stanza);
              console.log(
                `✅ [SignalRetry:${this.deps.tenantId}] Sent spec-compliant DM retry #${effectiveRetryCount} for msg=${id} -> ${activeTargetJid} (${encRes.type}, directEnc=true, self=${isRequesterMe}, inlineKeys=${Boolean(inlineBundle)})`
              );
              this.deps.onTrace?.(
                'retry_resend',
                destinationJid,
                `Spec DM retry #${effectiveRetryCount} (${encRes.type}${inlineBundle ? '+keys' : ''}${isRequesterMe ? ',self' : ''})`,
                id
              );
            }
          }
        });
      });

      return true;
    } catch (err: any) {
      this.clearFreshSessionMarker(requesterJid);
      console.error(
        `❌ [SignalRetry:${this.deps.tenantId}] Error fulfilling retry for ${resolvedMsgs[0]?.id} (${requesterJid}):`,
        err?.message || err
      );
      this.deps.onTrace?.(
        'retry_err',
        remoteJid,
        String(err?.message || err).slice(0, 100),
        resolvedMsgs[0]?.id
      );
      return true;
    } finally {
      await this.sendReceiptAck(socket, node);
    }
  }

  /**
   * Wraps Baileys' `CB:receipt` WebSocket listener so non-status `<receipt type="retry">` stanzas for our
   * sent messages are handled by our spec-compliant `tryHandleRetryReceipt` (preventing Baileys 6.7.x's
   * silent `fromMe` drop, ignored `<keys>`, missing `count` attribute, and double-sending!).
   */
  public installOnSocket(socket: any): void {
    const ws = socket?.ws;
    if (!ws || typeof ws.listeners !== 'function' || (ws as any).__cardosoSpecRetryInstalled) {
      return;
    }
    (ws as any).__cardosoSpecRetryInstalled = true;

    const existingListeners = ws.listeners('CB:receipt').slice();
    ws.removeAllListeners('CB:receipt');

    ws.on('CB:receipt', (node: any) => {
      const attrs = node?.attrs;
      const isNonStatusRetry =
        attrs?.type === 'retry' &&
        attrs?.from !== 'status@broadcast' &&
        attrs?.recipient !== 'status@broadcast';

      if (!isNonStatusRetry) {
        for (const fn of existingListeners) {
          try {
            fn.call(ws, node);
          } catch {}
        }
        return;
      }

      this.tryHandleRetryReceipt(socket, node)
        .then((handled) => {
          if (!handled) {
            for (const fn of existingListeners) {
              try {
                fn.call(ws, node);
              } catch {}
            }
          }
        })
        .catch(() => {
          for (const fn of existingListeners) {
            try {
              fn.call(ws, node);
            } catch {}
          }
        });
    });
  }
}
