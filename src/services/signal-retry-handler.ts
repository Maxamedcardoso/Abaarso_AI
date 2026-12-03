import fs from 'fs';
import path from 'path';
import {
  areJidsSameUser,
  encodeSignedDeviceIdentity,
  encodeWAMessage,
  generateSignalPubKey,
  getBinaryNodeChild,
  getBinaryNodeChildBuffer,
  getBinaryNodeChildren,
  getBinaryNodeChildUInt,
  isJidGroup,
  jidDecode,
  jidEncode,
  jidNormalizedUser,
  proto,
} from '@whiskeysockets/baileys';

export interface SignalRetryHandlerDeps {
  tenantId: string;
  authDir: string;
  getCachedMessage: (key: {
    id?: string | null;
    remoteJid?: string | null;
    participant?: string | null;
  }) => Promise<proto.IMessage | undefined>;
  getCachedGroupMetadata: (jid: string) => Promise<any | undefined>;
  getAlternateJid?: (jid: string) => string | null;
  checkAndIncrementRetryCounter: (msgId: string, participant: string, maxRetries?: number) => {
    allowed: boolean;
    count: number;
  };
  onTrace?: (stage: string, chatId: string, detail: string, msgId?: string) => void;
}

function getMessageType(message: proto.IMessage): string {
  if (
    message.pollCreationMessage ||
    message.pollCreationMessageV2 ||
    message.pollCreationMessageV3
  ) {
    return 'poll';
  }
  return 'text';
}

function getMediaType(message: proto.IMessage): string | undefined {
  if (message.imageMessage) return 'image';
  if (message.videoMessage) return message.videoMessage.gifPlayback ? 'gif' : 'video';
  if (message.audioMessage) return message.audioMessage.ptt ? 'ptt' : 'audio';
  if (message.contactMessage) return 'vcard';
  if (message.documentMessage) return 'document';
  if (message.contactsArrayMessage) return 'contact_array';
  if (message.liveLocationMessage) return 'livelocation';
  if (message.stickerMessage) return 'sticker';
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
 * Spec-compliant `<receipt type="retry">` processor fixing 4 critical Baileys 6.7.x bugs that caused
 * recipients to get stuck on "Waiting for this message. This may take a while.":
 *
 * 1. Never drops retry receipts due to Baileys 6.7.x's broken `fromMe` check when `attrs.recipient` is present or LID differs.
 * 2. Purges corrupted local Signal session for the requesting device AND injects inline `<keys>` prekey bundles attached to the retry stanza (or forces fresh `assertSessions` if no inline `<keys>`).
 * 3. Always includes `count="<retryCount>"` on `<enc>` nodes AND `<device-identity>` on `pkmsg` so iOS/Android WhatsApp clients immediately accept and decrypt the retry!
 * 4. For modern `addressing_mode="lid"` WhatsApp groups, encrypts group SenderKey using `meLid` (not PN `meId`) and delivers fresh SKDM + `skmsg` cleanly to the exact requesting member!
 */
export class SignalRetryHandler {
  private readonly deps: SignalRetryHandlerDeps;

  constructor(deps: SignalRetryHandlerDeps) {
    this.deps = deps;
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

    const isRequesterMe = Boolean(
      (meId && areJidsSameUser(requesterJid, meId)) ||
      (meLid && areJidsSameUser(requesterJid, meLid))
    );

    const remoteJid = isGroup
      ? fromAttr
      : isRequesterMe && recipientAttr
        ? recipientAttr
        : fromAttr;

    // Look up cached outbound payloads BEFORE deciding whether to intercept!
    // If none of the IDs exist in our outbound cache, return false so Baileys default handler can still inspect them.
    const resolvedMsgs: Array<{ id: string; msg: proto.IMessage }> = [];
    for (const id of ids) {
      const found = await this.deps.getCachedMessage({
        id,
        remoteJid,
        participant: requesterJid,
      });
      if (found) {
        resolvedMsgs.push({ id, msg: found });
      }
    }

    if (resolvedMsgs.length === 0) {
      return false;
    }

    const retryNode = getBinaryNodeChild(node, 'retry');
    const wireRetryCount = Math.max(1, Number(retryNode?.attrs?.count || 1));
    const inlineBundle = parseInlineRetryPreKeyBundle(node);

    try {
      const counter = this.deps.checkAndIncrementRetryCounter(resolvedMsgs[0].id, requesterJid, 5);
      if (!counter.allowed) {
        console.warn(
          `⚠️ [SignalRetry:${this.deps.tenantId}] Max retry limit reached (${counter.count}) for msg=${resolvedMsgs[0].id} requester=${requesterJid}.`
        );
        return true;
      }

      const effectiveRetryCount = Math.max(wireRetryCount, counter.count);
      const keys = socket?.authState?.keys;
      const sigRepo = socket?.signalRepository;
      if (!keys || !sigRepo) {
        return false;
      }

      // 1. Establish a guaranteed clean, fresh Signal session with the EXACT requesting device!
      let activeTargetJid = requesterJid;
      await this.clearSessionForJid(socket, activeTargetJid);

      if (inlineBundle && typeof sigRepo.injectE2ESession === 'function') {
        await sigRepo.injectE2ESession({
          jid: activeTargetJid,
          session: inlineBundle,
        });
        console.log(
          `🔑 [SignalRetry:${this.deps.tenantId}] Injected inline <keys> prekey bundle directly from retry receipt for ${activeTargetJid} (retry #${effectiveRetryCount}).`
        );
      } else if (typeof socket.assertSessions === 'function') {
        try {
          await socket.assertSessions([activeTargetJid], true);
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
          } else {
            throw assertErr;
          }
        }
      }

      const account = socket?.authState?.creds?.account;
      const runInsideTx = async (fn: () => Promise<void>) => {
        if (typeof keys.transaction === 'function') {
          await keys.transaction(fn);
        } else {
          await fn();
        }
      };

      await runInsideTx(async () => {
        if (isGroup) {
          const groupData = await this.deps.getCachedGroupMetadata(remoteJid);
          const addressingMode: 'lid' | 'pn' =
            groupData?.addressingMode === 'lid' || activeTargetJid.endsWith('@lid') ? 'lid' : 'pn';
          const effectiveGroupMeId =
            addressingMode === 'lid' && meLid ? resolveGroupMeLid(meId, meLid) : meId;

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
          // 1-on-1 DM Targeted Retry: encrypt ONLY for the requesting device with `count="<N>"` & `<device-identity>`!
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
                tag: 'participants',
                attrs: {},
                content: [
                  {
                    tag: 'to',
                    attrs: { jid: activeTargetJid },
                    content: [
                      {
                        tag: 'enc',
                        attrs: encAttrs,
                        content: encRes.ciphertext,
                      },
                    ],
                  },
                ],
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

            await socket.sendNode(stanza);
            console.log(
              `✅ [SignalRetry:${this.deps.tenantId}] Sent spec-compliant DM retry #${effectiveRetryCount} for msg=${id} -> ${activeTargetJid} (${encRes.type}, inlineKeys=${Boolean(inlineBundle)})`
            );
            this.deps.onTrace?.(
              'retry_resend',
              destinationJid,
              `Spec DM retry #${effectiveRetryCount} (${encRes.type}${inlineBundle ? '+keys' : ''})`,
              id
            );
          }
        }
      });

      return true;
    } catch (err: any) {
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
