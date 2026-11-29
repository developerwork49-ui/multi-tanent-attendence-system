/*
 * Counter device storage (browser only): IndexedDB keeps
 *
 *   kv     - the device id, the last student list and register months
 *   queue  - arrivals not yet confirmed by the server (the offline queue)
 *
 * The queue survives closing the browser, power cuts and sign-outs; each
 * item has an id made here, so sending it twice is harmless.
 */

const DB_NAME = "attendance-counter";
const DB_VERSION = 1;

export type QueuedEvent = {
  id: string;
  /** The school the scan was made for (never sent under another school's login). */
  schoolId: number;
  type: "scan" | "arrive";
  code?: string;
  studentId?: number;
  /** Device clock, ISO. */
  at: string;
  /** What the device showed (for the register while waiting). */
  local?: { studentId: number; date: string; time: string };
};

let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
      if (!db.objectStoreNames.contains("queue")) db.createObjectStore("queue", { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

/* If IndexedDB is unavailable (some private windows), keep data in memory:
   the counter still works, it just can't survive closing the tab. */
const memory = { kv: new Map<string, unknown>(), queue: new Map<string, QueuedEvent>() };
let persistent = true;

/** False when scans are kept only in memory (closing the tab would lose unsent scans). */
export const isPersistent = () => persistent;

function run<T>(store: "kv" | "queue", mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const idb = typeof indexedDB === "undefined" ? Promise.reject(new Error("no IndexedDB")) : open();
  return idb.then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        tx.oncomplete = () => resolve(req ? req.result : (undefined as T));
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      }),
    () => {
      persistent = false;
      return fn(memoryStore(store) as unknown as IDBObjectStore) ? (memoryResult as T) : (undefined as T);
    },
  );
}

/* A tiny stand-in with the four IDBObjectStore calls used here. */
let memoryResult: unknown;
function memoryStore(store: "kv" | "queue") {
  const m = memory[store] as Map<string, unknown>;
  const done = (v: unknown) => {
    memoryResult = v;
    return {} as IDBRequest;
  };
  return {
    get: (k: string) => done(m.get(k)),
    getAll: () => done([...m.values()]),
    getAllKeys: () => done([...m.keys()]),
    put: (v: QueuedEvent, k?: string) => {
      m.set(k ?? v.id, v);
    },
    delete: (k: string) => {
      m.delete(k);
    },
  };
}

export const kvGet = <T>(key: string) => run<T | undefined>("kv", "readonly", (s) => s.get(key) as IDBRequest<T | undefined>);
export const kvSet = (key: string, value: unknown) => run("kv", "readwrite", (s) => void s.put(value, key));
export const kvDelete = (key: string) => run("kv", "readwrite", (s) => void s.delete(key));
export const kvKeys = () => run<IDBValidKey[]>("kv", "readonly", (s) => s.getAllKeys());

export const queueAdd = (e: QueuedEvent) => run("queue", "readwrite", (s) => void s.put(e));
export const queueAll = () => run<QueuedEvent[]>("queue", "readonly", (s) => s.getAll() as IDBRequest<QueuedEvent[]>);
export const queueDelete = (ids: string[]) =>
  run("queue", "readwrite", (s) => {
    for (const id of ids) s.delete(id);
  });

/** RFC 4122 v4 id (works without a secure context too). */
export function uuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** This browser's permanent counter-device id. */
export async function deviceId(): Promise<string> {
  const existing = await kvGet<string>("deviceId");
  if (existing) return existing;
  const id = uuid();
  await kvSet("deviceId", id);
  return id;
}

/** Forget the device id (e.g. it was registered by another school). */
export const resetDeviceId = () => kvDelete("deviceId");

/** "Chrome on Windows" - a readable device label. */
export function deviceName(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS X/.test(ua) ? "macOS" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "device";
  return `${browser} on ${os}`;
}

/** Removes the saved student list and register (on sign-out). Keeps the queue and the device id. */
export async function forgetSchoolData(): Promise<void> {
  const keys = await kvKeys();
  await Promise.all(keys.filter((k) => typeof k === "string" && (k === "boot" || k.startsWith("marks:"))).map((k) => kvDelete(k as string)));
}
