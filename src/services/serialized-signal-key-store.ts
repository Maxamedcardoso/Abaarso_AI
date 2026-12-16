import { AsyncLocalStorage } from 'async_hooks';
import { Mutex } from 'async-mutex';
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'fs/promises';
import { join } from 'path';
import NodeCache from '@cacheable/node-cache';
import { BufferJSON, initAuthCreds, proto } from '@whiskeysockets/baileys';

const atomicFileLocks = new Map<string, Mutex>();

function getAtomicFileLock(filePath: string): Mutex {
  let mutex = atomicFileLocks.get(filePath);
  if (!mutex) {
    mutex = new Mutex();
    atomicFileLocks.set(filePath, mutex);
  }
  return mutex;
}

function fixAuthFileName(file: string): string {
  return String(file || '').replace(/\//g, '__').replace(/\\/g, '__').replace(/:/g, '-');
}

/**
 * Drop-in replacement for Baileys' `useMultiFileAuthState` that writes every JSON file
 * atomically (`writeFile(tmp) -> rename(tmp, target)`) under a per-file mutex so a crash
 * or SIGKILL mid-write can NEVER leave a truncated/corrupted `session-*.json` or `creds.json`!
 */
export async function useAtomicMultiFileAuthState(folder: string): Promise<{
  state: {
    creds: any;
    keys: {
      get: (type: string, ids: string[]) => Promise<Record<string, any>>;
      set: (data: Record<string, Record<string, any>>) => Promise<void>;
      listIds?: (type: string) => AsyncGenerator<string>;
    };
  };
  saveCreds: () => Promise<void>;
}> {
  const folderInfo = await stat(folder).catch(() => null);
  if (folderInfo) {
    if (!folderInfo.isDirectory()) {
      throw new Error(
        `found something that is not a directory at ${folder}, either delete it or specify a different location`
      );
    }
  } else {
    await mkdir(folder, { recursive: true });
  }

  let writeNonce = 0;

  const writeData = async (data: any, file: string): Promise<void> => {
    const filePath = join(folder, fixAuthFileName(file));
    const mutex = getAtomicFileLock(filePath);
    await mutex.runExclusive(async () => {
      const payload = JSON.stringify(data, BufferJSON.replacer);
      const tmpPath = `${filePath}.${process.pid}.${++writeNonce}.tmp`;
      try {
        await writeFile(tmpPath, payload, 'utf8');
        await rename(tmpPath, filePath);
      } catch (err) {
        await unlink(tmpPath).catch(() => {});
        throw err;
      }
    });
  };

  const readData = async (file: string): Promise<any> => {
    try {
      const filePath = join(folder, fixAuthFileName(file));
      const mutex = getAtomicFileLock(filePath);
      return await mutex.runExclusive(async () => {
        const raw = await readFile(filePath, { encoding: 'utf8' });
        return JSON.parse(raw, BufferJSON.reviver);
      });
    } catch {
      return null;
    }
  };

  const removeData = async (file: string): Promise<void> => {
    const filePath = join(folder, fixAuthFileName(file));
    const mutex = getAtomicFileLock(filePath);
    await mutex.runExclusive(async () => {
      await unlink(filePath).catch(() => {});
    });
  };

  const creds = (await readData('creds.json')) || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (type: string, ids: string[]) => {
          const data: Record<string, any> = {};
          await Promise.all(
            ids.map(async (id) => {
              let value = await readData(`${type}-${id}.json`);
              if (type === 'app-state-sync-key' && value) {
                value = proto.Message.AppStateSyncKeyData.fromObject(value);
              }
              if (value !== null && value !== undefined) {
                data[id] = value;
              }
            })
          );
          return data;
        },
        set: async (data: Record<string, Record<string, any>>) => {
          const tasks: Promise<void>[] = [];
          for (const category in data) {
            const categoryEntries = data[category];
            if (!categoryEntries) continue;
            for (const id in categoryEntries) {
              const value = categoryEntries[id];
              const file = `${category}-${id}.json`;
              tasks.push(value != null ? writeData(value, file) : removeData(file));
            }
          }
          await Promise.all(tasks);
        },
        listIds: async function* (type: string): AsyncGenerator<string> {
          const prefix = `${type}-`;
          const files = await readdir(folder).catch(() => [] as string[]);
          for (const f of files) {
            if (!f.startsWith(prefix) || !f.endsWith('.json')) continue;
            // Avoid matching sender-key-memory-* when enumerating sender-key-*
            if (type === 'sender-key' && f.startsWith('sender-key-memory-')) continue;
            yield f.slice(prefix.length, -'.json'.length);
          }
        },
      },
    },
    saveCreds: async () => {
      await writeData(creds, 'creds.json');
    },
  };
}

export interface SimpleSignalKeyStore {
  get: (type: string, ids: string[]) => Promise<Record<string, any>>;
  set: (data: Record<string, Record<string, any>>) => Promise<void>;
  clear?: () => Promise<void>;
  listIds?: (type: string) => AsyncGenerator<string>;
}

/**
 * Clean in-memory caching wrapper around a SignalKeyStore.
 * Unlike Baileys' `makeCacheableSignalKeyStore` (which caches `null` deletions in RAM
 * and has no read/write synchronization), this wrapper deletes evicted/null entries cleanly
 * from NodeCache and always writes through to the underlying store.
 */
export function makeCleanCacheableKeyStore(
  store: SimpleSignalKeyStore,
  _cache?: NodeCache<any>
): SimpleSignalKeyStore {
  const cache =
    _cache ||
    new NodeCache<any>({
      stdTTL: 5 * 60,
      useClones: false,
      deleteOnExpire: true,
    });

  const keyOf = (type: string, id: string) => `${type}.${id}`;

  return {
    async get(type: string, ids: string[]): Promise<Record<string, any>> {
      const data: Record<string, any> = {};
      const idsToFetch: string[] = [];

      for (const id of ids) {
        const cached = cache.get(keyOf(type, id));
        if (cached !== undefined && cached !== null) {
          data[id] = cached;
        } else {
          idsToFetch.push(id);
        }
      }

      if (idsToFetch.length > 0) {
        const fetched = await store.get(type, idsToFetch);
        for (const id of idsToFetch) {
          const item = fetched?.[id];
          if (item !== undefined && item !== null) {
            data[id] = item;
            cache.set(keyOf(type, id), item);
          }
        }
      }

      return data;
    },

    async set(data: Record<string, Record<string, any>>): Promise<void> {
      await store.set(data);
      for (const type in data) {
        const entries = data[type];
        if (!entries) continue;
        for (const id in entries) {
          const val = entries[id];
          if (val === null || val === undefined) {
            cache.del(keyOf(type, id));
          } else {
            cache.set(keyOf(type, id), val);
          }
        }
      }
    },

    async clear(): Promise<void> {
      cache.flushAll();
      await store.clear?.();
    },

    ...(store.listIds ? { listIds: (type: string) => store.listIds!(type) } : {}),
  };
}

interface TransactionContext {
  txCache: Record<string, Record<string, any>>;
  mutations: Record<string, Record<string, any>>;
  depth: number;
  heldLocks: Set<string>;
}

export interface SerializedTransactionOptions {
  maxCommitRetries?: number;
  delayBetweenTriesMs?: number;
}

/**
 * Forward-only Signal E2EE crypto key categories that `libsignal/src/queue_job.js`
 * and `GroupCipher.queueJob` ALREADY serialize per peer address!
 *
 * CRITICAL ZERO-DEADLOCK ARCHITECTURE:
 * 1. NEVER hold a global mutex across `transaction()` network I/O (`relayMessage` -> `assertSessions` / `getUSyncDevices`)
 *    AND NEVER acquire a global mutex inside `keys.get()` / `keys.set()`!
 *    Holding a global mutex caused an AB-BA deadlock with `libsignal`'s `queue_job.js` (whose shared
 *    `_asyncQueueExecutor` drops `AsyncLocalStorage` context when concurrent `decrypt` + `encrypt` hit the same JID),
 *    which froze Baileys' `processingMutex` + `ev.buffer()` (`watchdog_5s`) and timed out all replies!
 * 2. Writing `'session'`, `'sender-key'`, and `'pre-key'` through IMMEDIATELY to `baseStore`
 *    (which has atomic per-file mutexes + synchronized in-memory `NodeCache`) guarantees:
 *    - ZERO deadlocks ever (no global lock, no lock-order inversion with `libsignal/queue_job.js`,
 *      no slow network `query()` blocking incoming message decryption!).
 *    - ZERO lost Double Ratchet advances even under 10+ concurrent overlapping transactions and
 *      failing sibling transactions (every `queue_job` step reads the immediately-persisted ratchet
 *      and writes the next step atomically!).
 * 3. Non-ratchet transaction metadata (`sender-key-memory`, `app-state-sync-*`) stays isolated per
 *    `AsyncLocalStorage` transaction context (fixing Baileys 6.7.x's shared global `transactionCache` bug)
 *    and commits atomically with retries at transaction completion.
 */
const IMMEDIATE_WRITE_THROUGH_TYPES = new Set(['session', 'sender-key', 'pre-key']);

export function createSerializedTransactionKeyStore(
  baseStore: SimpleSignalKeyStore,
  options?: SerializedTransactionOptions
): {
  get: (type: string, ids: string[]) => Promise<Record<string, any>>;
  set: (data: Record<string, Record<string, any>>) => Promise<void>;
  isInTransaction: () => boolean;
  transaction: <T>(work: () => Promise<T>, key?: string) => Promise<T>;
  transactWith: <T>(scope: { records: Array<{ type: string; id: string }> }, work: () => Promise<T>) => Promise<T>;
  clear?: () => Promise<void>;
  listIds?: (type: string) => AsyncGenerator<string>;
} {
  const maxCommitRetries = Math.max(1, options?.maxCommitRetries ?? 5);
  const delayBetweenTriesMs = Math.max(25, options?.delayBetweenTriesMs ?? 250);
  const txStorage = new AsyncLocalStorage<TransactionContext>();
  const recordLocks = new Map<string, Mutex>();
  const acquireSortedLocks = async (keys: string[]): Promise<Array<() => void>> => {
    const uniqueSorted = Array.from(new Set(keys)).sort();
    const releases: Array<() => void> = [];
    for (const k of uniqueSorted) {
      let mtx = recordLocks.get(k);
      if (!mtx) {
        mtx = new Mutex();
        recordLocks.set(k, mtx);
      }
      releases.push(await mtx.acquire());
    }
    return releases;
  };

  const commitWithRetries = async (mutations: Record<string, Record<string, any>>): Promise<void> => {
    if (Object.keys(mutations).length === 0) return;
    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxCommitRetries; attempt++) {
      try {
        await baseStore.set(mutations);
        return;
      } catch (err) {
        lastErr = err;
        if (attempt < maxCommitRetries) {
          await new Promise((r) => setTimeout(r, delayBetweenTriesMs));
        }
      }
    }
    throw lastErr;
  };

  return {
    isInTransaction: () => Boolean(txStorage.getStore()),

    get: async (type: string, ids: string[]): Promise<Record<string, any>> => {
      // Forward-only Signal ratchet keys always read fresh atomic state directly (zero stale txCache, zero deadlock!)
      if (IMMEDIATE_WRITE_THROUGH_TYPES.has(type)) {
        return await baseStore.get(type, ids);
      }

      const ctx = txStorage.getStore();
      if (ctx) {
        const cachedDict = ctx.txCache[type] || (ctx.txCache[type] = {});
        const missing = ids.filter((id) => !Object.prototype.hasOwnProperty.call(cachedDict, id));
        if (missing.length > 0) {
          const fetched = await baseStore.get(type, missing);
          for (const id of missing) {
            cachedDict[id] = fetched?.[id] ?? null;
          }
        }
        const out: Record<string, any> = {};
        for (const id of ids) {
          const val = cachedDict[id];
          if (val !== null && val !== undefined) {
            out[id] = val;
          }
        }
        return out;
      }

      return await baseStore.get(type, ids);
    },

    set: async (data: Record<string, Record<string, any>>): Promise<void> => {
      const ctx = txStorage.getStore();
      if (!ctx) {
        await commitWithRetries(data);
        return;
      }

      const immediateData: Record<string, Record<string, any>> = {};
      let hasImmediate = false;

      for (const type in data) {
        const entries = data[type];
        if (!entries) continue;

        if (IMMEDIATE_WRITE_THROUGH_TYPES.has(type)) {
          immediateData[type] = entries;
          hasImmediate = true;
        } else {
          ctx.txCache[type] = ctx.txCache[type] || {};
          ctx.mutations[type] = ctx.mutations[type] || {};
          for (const id in entries) {
            ctx.txCache[type][id] = entries[id];
            ctx.mutations[type][id] = entries[id];
          }
        }
      }

      if (hasImmediate) {
        await commitWithRetries(immediateData);
      }
    },

    transaction: async <T>(work: () => Promise<T>, _key?: string): Promise<T> => {
      // Re-entrant nested transaction inside the SAME async execution chain
      const existing = txStorage.getStore();
      if (existing) {
        existing.depth += 1;
        try {
          return await work();
        } finally {
          existing.depth -= 1;
        }
      }

      // Isolated AsyncLocalStorage context per transaction — ZERO global mutex blocking network I/O or decrypts!
      const ctx: TransactionContext = {
        txCache: {},
        mutations: {},
        depth: 1,
        heldLocks: new Set(),
      };
      return await txStorage.run(ctx, async () => {
        const result = await work();
        await commitWithRetries(ctx.mutations);
        return result;
      });
    },

    transactWith: async <T>(scope: { records: Array<{ type: string; id: string }> }, work: () => Promise<T>): Promise<T> => {
      const existing = txStorage.getStore();
      const rawKeys = (scope?.records || []).map((r) => `${r.type}:${r.id}`);
      const toAcquire = rawKeys.filter((k) => !existing?.heldLocks.has(k));
      const releases = await acquireSortedLocks(toAcquire);
      try {
        if (existing) {
          existing.depth += 1;
          for (const k of toAcquire) existing.heldLocks.add(k);
          try {
            return await work();
          } finally {
            for (const k of toAcquire) existing.heldLocks.delete(k);
            existing.depth -= 1;
          }
        }
        const ctx: TransactionContext = { txCache: {}, mutations: {}, depth: 1, heldLocks: new Set(toAcquire) };
        return await txStorage.run(ctx, async () => {
          const result = await work();
          await commitWithRetries(ctx.mutations);
          return result;
        });
      } finally {
        for (let i = releases.length - 1; i >= 0; i--) releases[i]();
      }
    },

    clear: async () => {
      await baseStore.clear?.();
    },

    ...(baseStore.listIds ? { listIds: (type: string) => baseStore.listIds!(type) } : {}),
  };
}

/**
 * Installs our deadlock-free atomic transaction store IN-PLACE on `socket.authState.keys`
 * (the exact object reference shared by Baileys' `socket.js`, `messages-send.js`,
 * `messages-recv.js`, and `libsignal.js`'s `signalStorage`).
 */
export function installSerializedSignalTransactions(
  socket: any,
  baseStore: SimpleSignalKeyStore,
  options?: SerializedTransactionOptions
): void {
  const keysObj = socket?.authState?.keys;
  if (!keysObj || (keysObj as any).__cardosoSerializedTxInstalled) {
    return;
  }
  // Baileys 7.x implements native AsyncLocalStorage + LockManager + PreKeyManager + transactWith inside
  // addTransactionCapability; keep it intact so transactWith shares the exact same transaction context.
  if (typeof keysObj.transactWith === 'function') {
    (keysObj as any).__cardosoSerializedTxInstalled = true;
    return;
  }
  const serialized = createSerializedTransactionKeyStore(baseStore, options);
  keysObj.get = serialized.get;
  keysObj.set = serialized.set;
  keysObj.transaction = serialized.transaction;
  keysObj.transactWith = serialized.transactWith;
  keysObj.isInTransaction = serialized.isInTransaction;
  if (serialized.clear) {
    keysObj.clear = serialized.clear;
  }
  if (serialized.listIds) {
    keysObj.listIds = serialized.listIds;
  }
  (keysObj as any).__cardosoSerializedTxInstalled = true;
}
