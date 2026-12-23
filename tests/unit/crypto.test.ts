import { describe, expect, it } from 'vitest';
import { b64uDecode, b64uEncode, deriveKeys, newSecret, open, openBytes, safetyCode, seal, sealBytes, SECRET_RE } from '../../src/crypto';

// getRandomValues is capped at 64 KiB per call
const rnd = (n: number) => {
  const o = new Uint8Array(n);
  for (let i = 0; i < n; i += 65536) crypto.getRandomValues(o.subarray(i, Math.min(n, i + 65536)));
  return o;
};

describe('crypto', () => {
  it('secrets are 256-bit url-safe and unique', () => {
    const a = newSecret();
    expect(a).toMatch(SECRET_RE);
    expect(newSecret()).not.toBe(a);
  });

  it('base64url round-trips arbitrary bytes, including big buffers', () => {
    const big = rnd(70000);
    expect(b64uDecode(b64uEncode(big))).toEqual(big);
    expect(b64uEncode(new Uint8Array([251, 255, 254]))).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('both people derive the same space and key; the space id does not reveal the secret', async () => {
    const s = newSecret();
    const a = await deriveKeys(s);
    const b = await deriveKeys(s);
    expect(a.space).toBe(b.space);
    expect(a.space).toMatch(/^[0-9a-f]{40}$/);
    expect(a.space).not.toContain(s.slice(0, 8));
    const other = await deriveKeys(newSecret());
    expect(other.space).not.toBe(a.space);
  });

  it('keys are not extractable', async () => {
    const { key } = await deriveKeys(newSecret());
    await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow();
  });

  it('encrypts and decrypts messages; ciphertext hides the plaintext; IVs are never reused', async () => {
    const { space, key } = await deriveKeys(newSecret());
    const msg = { k: 'text', t: 'meet at 6 \u{1F600} secret-word' };
    const s1 = await seal(key, msg, space);
    const s2 = await seal(key, msg, space);
    expect(s1.iv).not.toBe(s2.iv);
    expect(s1.ct).not.toBe(s2.ct);
    expect(JSON.stringify(s1)).not.toContain('secret-word');
    expect(await open(key, s1, space)).toEqual(msg);
  });

  it('rejects tampering, the wrong key and a message moved to another chat', async () => {
    const a = await deriveKeys(newSecret());
    const b = await deriveKeys(newSecret());
    const s = await seal(a.key, { k: 'text', t: 'hi' }, a.space);
    const flipped = b64uDecode(s.ct);
    flipped[0] ^= 1;
    await expect(open(a.key, { iv: s.iv, ct: b64uEncode(flipped) }, a.space)).rejects.toThrow();
    await expect(open(b.key, s, b.space)).rejects.toThrow();
    await expect(open(a.key, s, b.space)).rejects.toThrow(); // wrong AAD
  });

  it('encrypts files (IV + ciphertext) and detects corruption', async () => {
    const { space, key } = await deriveKeys(newSecret());
    const data = rnd(300000);
    const enc = await sealBytes(key, data, space);
    expect(enc.length).toBe(data.length + 12 + 16);
    expect(await openBytes(key, enc, space)).toEqual(data);
    enc[500] ^= 1;
    await expect(openBytes(key, enc, space)).rejects.toThrow();
    await expect(openBytes(key, new Uint8Array(10), space)).rejects.toThrow();
  });

  it('safety code is stable per secret and differs between secrets', async () => {
    const s = newSecret();
    expect(await safetyCode(s)).toBe(await safetyCode(s));
    expect(await safetyCode(s)).toMatch(/^(\d{4} ){4}\d{4}$/);
    expect(await safetyCode(newSecret())).not.toBe(await safetyCode(s));
  });
});
