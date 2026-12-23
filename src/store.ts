import { randomId, SECRET_RE } from './crypto';

function get(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function set(k: string, v: string | null) {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* storage unavailable */
  }
}

export const store = {
  secret: () => {
    const s = get('pc:secret');
    return s && SECRET_RE.test(s) ? s : null;
  },
  setSecret: (s: string | null) => set('pc:secret', s),
  device: (): string => {
    let d = get('pc:device');
    if (!d || !/^[\w-]{8,64}$/.test(d)) {
      d = `d${randomId(12)}`;
      set('pc:device', d);
    }
    return d;
  },
  name: () => get('pc:name') ?? '',
  setName: (n: string) => set('pc:name', n.trim().slice(0, 30)),
  partnerName: () => get('pc:partner') ?? '',
  setPartnerName: (n: string) => set('pc:partner', n),
  partnerSeen: () => get('pc:partnerSeen') === '1',
  setPartnerSeen: () => set('pc:partnerSeen', '1'),
  pushOn: () => get('pc:push'),
  setPushOn: (endpoint: string | null) => set('pc:push', endpoint),
  asked: () => get('pc:pushask') === '1',
  setAsked: () => set('pc:pushask', '1'),
  wipe: () => ['pc:secret', 'pc:partner', 'pc:partnerSeen', 'pc:push', 'pc:pushask'].forEach((k) => set(k, null)),
};

/** The invite link: the secret lives in the #fragment, which browsers never send to any server. */
export function inviteUrl(secret: string): string {
  return `${location.origin}${location.pathname}#${secret}`;
}

export function readHashSecret(): string | null {
  const h = location.hash.replace(/^#/, '');
  return SECRET_RE.test(h) ? h : null;
}

/** The service worker can't read localStorage, so it gets its own copy of the (non-extractable) key in IndexedDB. */
export async function saveSwKey(space: string, key: CryptoKey): Promise<void> {
  try {
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open('pairchat', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('keys');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    await new Promise<void>((res, rej) => {
      const tx = db.transaction('keys', 'readwrite');
      tx.objectStore('keys').put(key, space);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
  } catch {
    /* notifications fall back to a generic text */
  }
}

export async function wipeSwKey(): Promise<void> {
  try {
    await new Promise<void>((res) => {
      const r = indexedDB.deleteDatabase('pairchat');
      r.onsuccess = r.onerror = r.onblocked = () => res();
    });
  } catch {
    /* ignore */
  }
}
