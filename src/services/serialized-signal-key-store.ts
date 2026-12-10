import { AsyncLocalStorage } from 'async_hooks';
import { Mutex } from 'async-mutex';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'fs/promises';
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
  return String(file || '').replace(/\//g, '__').replace(/:/g, '-');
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
  };
}

interface TransactionContext {
  txCache: Record<string, Record<string, any>>;
  mutations: Record<string, Record<string, any>>;
  depth: number;
}

export interface SerializedTransactionOptions {
  maxCommitRetries?: number;
  delayBetweenTriesMs?: number;
}

/**
 * Creates a strictly mutex-serialized, AsyncLocalStorage-isolated SignalKeyStoreWithTransaction.
 *
 * Fixes Baileys 6.7.x's catastrophic `addTransactionCapability` race condition where concurrent
 * `relayMessage`, `handleMessage`, `sendRetryRequest`, and `uploadPreKeys` calls shared ONE
 * mutable `transactionCache`/`mutations` object without any mutex — causing nested transactions
 * to skip commits or a failing transaction to silently wipe ALREADY-TRANSMITTED Signal Double
 * Ratchet updates (resulting in permanent "Waiting for this message" on both phones!).
 */
export function createSerializedTransactionKeyStore(
  baseStore: SimpleSignalKeyStore,
  options?: SerializedTransactionOptions
): {
  get: (type: string, ids: string[]) => Promise<Record<string, any>>;
  set: (data: Record<string, Record<string, any>>) => Promise<void>;
  isInTransaction: () => boolean;
  transaction: <T>(work: () => Promise<T>) => Promise<T>;
  clear?: () => Promise<void>;
} {
  const maxCommitRetries = Math.max(1, options?.maxCommitRetries ?? 5);
  const delayBetweenTriesMs = Math.max(25, options?.delayBetweenTriesMs ?? 250);
  const txMutex = new Mutex();
  const txStorage = new AsyncLocalStorage<TransactionContext>();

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

      // Non-transactional read waits for any in-flight transaction commit so it NEVER sees
      // half-advanced Signal Double Ratchet state.
      return await txMutex.runExclusive(async () => baseStore.get(type, ids));
    },

    set: async (data: Record<string, Record<string, any>>): Promise<void> => {
      const ctx = txStorage.getStore();
      if (ctx) {
        for (const type in data) {
          const entries = data[type];
          if (!entries) continue;
          ctx.txCache[type] = ctx.txCache[type] || {};
          ctx.mutations[type] = ctx.mutations[type] || {};
          for (const id in entries) {
            ctx.txCache[type][id] = entries[id];
            ctx.mutations[type][id] = entries[id];
          }
        }
        return;
      }

      // Non-transactional write waits for any in-flight transaction to finish first so it
      // NEVER clobbers an active send/decrypt transaction.
      await txMutex.runExclusive(async () => {
        await baseStore.set(data);
      });
    },

    transaction: async <T>(work: () => Promise<T>): Promise<T> => {
      // Re-entrant nested transaction inside the SAME async execution chain:
      // join the active context cleanly without deadlocking on txMutex.
      const existing = txStorage.getStore();
      if (existing) {
        existing.depth += 1;
        try {
          return await work();
        } finally {
          existing.depth -= 1;
        }
      }

      // Top-level transaction: strictly serialized via FIFO mutex with isolated context.
      return await txMutex.runExclusive(async () => {
        const ctx: TransactionContext = {
          txCache: {},
          mutations: {},
          depth: 1,
        };
        return await txStorage.run(ctx, async () => {
          const result = await work();
          await commitWithRetries(ctx.mutations);
          return result;
        });
      });
    },

    clear: async () => {
      await txMutex.runExclusive(async () => {
        await baseStore.clear?.();
      });
    },
  };
}

/**
 * Installs our mutex-serialized transaction store IN-PLACE on `socket.authState.keys`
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
  const serialized = createSerializedTransactionKeyStore(baseStore, options);
  keysObj.get = serialized.get;
  keysObj.set = serialized.set;
  keysObj.transaction = serialized.transaction;
  keysObj.isInTransaction = serialized.isInTransaction;
  if (serialized.clear) {
    keysObj.clear = serialized.clear;
  }
  (keysObj as any).__cardosoSerializedTxInstalled = true;
}
