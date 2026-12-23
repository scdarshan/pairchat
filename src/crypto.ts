/**
 * End-to-end encryption for PairChat.
 *
 * The invite link carries a random 256-bit secret in its #fragment (browsers never send fragments to servers).
 * From it, HKDF derives (1) a public "space" id the server uses to file ciphertext, and (2) the AES-GCM key.
 * The server only ever sees the space id, random IVs and ciphertext; it can't derive the key from the space id.
 */
const te = new TextEncoder();
const td = new TextDecoder();

export function b64uEncode(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function b64uDecode(s: string): Uint8Array {
  const p = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(p);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;

export function newSecret(): string {
  return b64uEncode(crypto.getRandomValues(new Uint8Array(32)));
}

export function randomId(bytes = 12): string {
  return b64uEncode(crypto.getRandomValues(new Uint8Array(bytes)));
}

export interface Keys {
  /** 40 hex chars: the chat's address on the server. */
  space: string;
  key: CryptoKey;
}

export async function deriveKeys(secret: string): Promise<Keys> {
  if (!SECRET_RE.test(secret)) throw new Error('invalid invite');
  const base = await crypto.subtle.importKey('raw', b64uDecode(secret) as BufferSource, 'HKDF', false, ['deriveBits', 'deriveKey']);
  const salt = te.encode('pairchat-v1');
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: te.encode('space') }, base, 160);
  const space = Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, '0')).join('');
  const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: te.encode('message') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  return { space, key };
}

/** A short code both people can compare out loud to confirm they hold the same key. */
export async function safetyCode(secret: string): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', te.encode(`pairchat-safety:${secret}`));
  const n = Array.from(new Uint8Array(h).slice(0, 10), (b) => (b % 100).toString().padStart(2, '0')).join('');
  return n.match(/.{1,4}/g)!.join(' ');
}

export interface Sealed {
  iv: string;
  ct: string;
}

/** Encrypts JSON. `aad` (the space id) binds the ciphertext to this chat. */
export async function seal(key: CryptoKey, obj: unknown, aad: string): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(aad) }, key, te.encode(JSON.stringify(obj)));
  return { iv: b64uEncode(iv), ct: b64uEncode(new Uint8Array(ct)) };
}

export async function open<T>(key: CryptoKey, s: Sealed, aad: string): Promise<T> {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64uDecode(s.iv) as BufferSource, additionalData: te.encode(aad) }, key, b64uDecode(s.ct) as BufferSource);
  return JSON.parse(td.decode(pt)) as T;
}

/** Encrypts a file. Output = 12-byte IV followed by ciphertext. */
export async function sealBytes(key: CryptoKey, data: Uint8Array, aad: string): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(aad) }, key, data as BufferSource));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv, 0);
  out.set(ct, 12);
  return out;
}

export async function openBytes(key: CryptoKey, data: Uint8Array, aad: string): Promise<Uint8Array> {
  if (data.length < 29) throw new Error('corrupt file');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12), additionalData: te.encode(aad) }, key, data.slice(12));
  return new Uint8Array(pt);
}
