// Picking a verification up again after a reload, a closed tab or a phone call (CCR-20).
//
// A link opens once: /c/v1/open binds the session to a key pair made in this browser. The page
// keeps that pair, with the capture token, in IndexedDB, so a reload signs with the same key
// instead of asking for a link that no longer opens. The private key is a non-extractable
// CryptoKey: the browser stores it but no script can read its bytes. The entry is removed when
// the verification ends, and anything older than two days is removed on the next visit.

export interface Saved {
  id: string;
  token: string;
  pair: CryptoKeyPair;
  at: number;
}

const DB = 'kyc-capture';
const STORE = 'sessions';
const MAX_AGE_MS = 2 * 86400 * 1000;

function db(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null); // private modes and locked-down browsers: no resume, nothing else changes
    }
  });
}

async function tx<T>(
  mode: IDBTransactionMode,
  work: (s: IDBObjectStore) => IDBRequest<T> | null,
): Promise<T | null> {
  const d = await db();
  if (!d) return null;
  return new Promise((resolve) => {
    try {
      const t = d.transaction(STORE, mode);
      const r = work(t.objectStore(STORE));
      t.oncomplete = () => {
        d.close();
        resolve(r ? (r.result ?? null) : null);
      };
      t.onerror = t.onabort = () => {
        d.close();
        resolve(null);
      };
    } catch {
      d.close();
      resolve(null);
    }
  });
}

export async function save(id: string, token: string, pair: CryptoKeyPair): Promise<void> {
  await tx('readwrite', (s) => s.put({ id, token, pair, at: Date.now() } satisfies Saved));
}

export async function load(id: string, now = Date.now()): Promise<Saved | null> {
  const all = (await tx<Saved[]>('readonly', (s) => s.getAll() as IDBRequest<Saved[]>)) ?? [];
  const stale = all.filter((x) => now - x.at > MAX_AGE_MS).map((x) => x.id);
  if (stale.length) await tx('readwrite', (s) => (stale.forEach((k) => s.delete(k)), null));
  const hit = all.find((x) => x.id === id && now - x.at <= MAX_AGE_MS);
  return hit && typeof hit.token === 'string' && hit.pair?.privateKey ? hit : null;
}

export async function forget(id: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(id));
}
