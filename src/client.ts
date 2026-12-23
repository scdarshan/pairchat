import type { RealtimeChannel } from '@supabase/supabase-js';
import { deriveKeys, open, openBytes, randomId, seal, sealBytes, type Sealed } from './crypto';
import { sendPush } from './push';
import { saveSwKey, store } from './store';
import { supabase } from './supabase';

export interface MediaRef {
  /** storage path inside the encrypted-files bucket */
  p: string;
  mime: string;
  size: number;
  w?: number;
  h?: number;
  /** voice duration in seconds */
  d?: number;
  /** tiny blurred preview (data URL) shown while the photo loads */
  th?: string;
  /** voice waveform peaks 0-31 */
  pk?: number[];
}
export interface Reply {
  id: string;
  n: string;
  s: string;
}
type Payload =
  | { k: 'text'; t: string; rp?: Reply; ts: number; n?: string }
  | { k: 'img'; m: MediaRef; t?: string; rp?: Reply; ts: number; n?: string }
  | { k: 'voice'; m: MediaRef; rp?: Reply; ts: number; n?: string }
  | { k: 'del'; to: string; ts: number }
  | { k: 'react'; to: string; e: string; ts: number }
  | { k: 'name'; n: string; ts: number };

interface Row {
  /** missing on the instant client-to-client copy; the database copy follows with the number */
  seq?: number;
  id: string;
  sender: string;
  iv: string;
  ct: string;
  created_at?: string;
  at?: string;
}

export type Status = 'pending' | 'failed' | 'sent' | 'delivered' | 'read';
export interface Msg {
  id: string;
  seq: number | null;
  mine: boolean;
  sender: string;
  ts: number;
  kind: 'text' | 'img' | 'voice';
  text?: string;
  media?: MediaRef;
  reply?: Reply;
  deleted: boolean;
  reactions: Record<string, string>;
  status: Status;
}
export interface ChatState {
  phase: 'connecting' | 'ready' | 'full' | 'error';
  error?: string;
  online: boolean;
  msgs: Msg[];
  partnerName: string;
  partnerOnline: boolean;
  partnerTyping: boolean;
  partnerSeen: boolean;
  hasMore: boolean;
  /** incremented whenever a message from my partner arrives */
  incoming: number;
}

const PAGE = 60;
const BUCKET = 'chat';

interface Internal extends Omit<Msg, 'status' | 'mine'> {
  payload?: Payload;
  failed?: boolean;
}

export const previewOf = (p: { kind: string; text?: string; media?: MediaRef }) =>
  p.kind === 'img' ? `\u{1F4F7} ${p.text?.trim() || 'Photo'}` : p.kind === 'voice' ? `\u{1F3A4} Voice message ${fmtDur(p.media?.d ?? 0)}` : (p.text ?? '').slice(0, 140);

export function fmtDur(s: number): string {
  const t = Math.max(0, Math.round(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

export class ChatClient {
  readonly device = store.device();
  space = '';
  private key!: CryptoKey;
  private ch: RealtimeChannel | null = null;
  private msgs = new Map<string, Internal>();
  private seenRows = new Set<string>();
  private marks = { delivered: 0, read: 0 };
  private maxTheirSeq = 0;
  private ackedDelivered = 0;
  private ackedRead = 0;
  private minSeq = Infinity;
  private maxSeq = 0;
  private listeners = new Set<() => void>();
  private typingTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTypingSent = 0;
  private poll: ReturnType<typeof setInterval> | null = null;
  private urls = new Map<string, Promise<string>>();
  private localUrls = new Map<string, string>();
  private destroyed = false;
  private syncing = false;
  private state: ChatState = {
    phase: 'connecting',
    online: true,
    msgs: [],
    partnerName: store.partnerName(),
    partnerOnline: false,
    partnerTyping: false,
    partnerSeen: store.partnerSeen(),
    hasMore: false,
    incoming: 0,
  };

  constructor(
    private secret: string,
    public myName: string,
  ) {}

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getState = () => this.state;

  private emit(patch: Partial<ChatState> = {}) {
    const arr = [...this.msgs.values()].sort((a, b) => (a.seq ?? Infinity) - (b.seq ?? Infinity) || a.ts - b.ts);
    this.state = {
      ...this.state,
      ...patch,
      msgs: arr.map((m) => ({ ...m, mine: m.sender === this.device, status: this.statusOf(m) })),
    };
    this.listeners.forEach((f) => f());
  }

  private statusOf(m: Internal): Status {
    if (m.failed) return 'failed';
    if (m.seq === null) return 'pending';
    if (m.seq <= this.marks.read) return 'read';
    if (m.seq <= this.marks.delivered) return 'delivered';
    return 'sent';
  }

  // ---------------- lifecycle ----------------
  async start() {
    if (!supabase) return this.emit({ phase: 'error', error: 'This build has no backend configured.' });
    try {
      const k = await deriveKeys(this.secret);
      this.space = k.space;
      this.key = k.key;
      await saveSwKey(this.space, this.key);
      const { error } = await supabase.rpc('chat_open', { p_space: this.space, p_device: this.device });
      if (error) {
        return this.emit({ phase: /full/i.test(error.message) ? 'full' : 'error', error: error.message });
      }
    } catch (e) {
      return this.emit({ phase: 'error', error: e instanceof Error ? e.message : String(e) });
    }
    if (this.destroyed) return;
    this.ch = supabase
      .channel(`chat:${this.space}`, { config: { broadcast: { self: false }, presence: { key: this.device } } })
      .on('broadcast', { event: 'msg' }, (m) => void this.ingest([m.payload as Row & { at?: string }], true))
      .on('broadcast', { event: 'mark' }, (m) => this.onMark(m.payload as { device: string; delivered: number; read: number }))
      .on('broadcast', { event: 'clear' }, () => this.onCleared())
      .on('broadcast', { event: 'typing' }, (m) => this.onTyping(m.payload as { d: string; on: boolean }))
      .on('presence', { event: 'sync' }, () => this.onPresence())
      .subscribe((status) => {
        if (this.destroyed) return;
        if (status === 'SUBSCRIBED') {
          void this.ch?.track({ d: this.device });
          this.emit({ online: true });
          void this.sync();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          this.emit({ online: false });
        }
      });
    this.poll = setInterval(() => document.visibilityState === 'visible' && void this.sync(), 20000);
    document.addEventListener('visibilitychange', this.onVisible);
    addEventListener('online', this.onVisible);
  }

  destroy() {
    this.destroyed = true;
    if (this.poll) clearInterval(this.poll);
    document.removeEventListener('visibilitychange', this.onVisible);
    removeEventListener('online', this.onVisible);
    if (this.ch) void supabase?.removeChannel(this.ch);
    this.localUrls.forEach((u) => URL.revokeObjectURL(u));
    this.listeners.clear();
  }

  private onVisible = () => {
    if (document.visibilityState === 'visible') void this.sync();
  };

  /** Catch up on anything missed (first load, reconnects, tab wake-ups). */
  private async sync() {
    if (!supabase || this.syncing || this.destroyed) return;
    this.syncing = true;
    try {
      if (this.maxSeq === 0 && this.msgs.size === 0) {
        const { data, error } = await supabase.rpc('chat_history', { p_space: this.space, p_device: this.device, p_before: null, p_limit: PAGE });
        if (error) throw error;
        await this.ingest(data as Row[], false);
        this.emit({ phase: 'ready', hasMore: (data as Row[]).length >= PAGE });
        this.announceIfNew();
      } else {
        let more = true;
        while (more) {
          const { data, error } = await supabase.rpc('chat_since', { p_space: this.space, p_device: this.device, p_after: this.maxSeq });
          if (error) throw error;
          await this.ingest(data as Row[], false);
          more = (data as Row[]).length >= 500;
        }
        this.emit({ phase: 'ready' });
      }
      const { data: marks } = await supabase.rpc('chat_marks', { p_space: this.space, p_device: this.device });
      for (const r of (marks ?? []) as { device: string; delivered: number; read: number }[]) this.onMark(r);
      this.emit({ online: true });
    } catch (e) {
      this.emit({ online: false, ...(this.state.phase === 'connecting' ? { phase: 'error' as const, error: e instanceof Error ? e.message : 'Could not reach the server' } : {}) });
    } finally {
      this.syncing = false;
    }
  }

  async loadOlder() {
    if (!supabase || !this.state.hasMore || !isFinite(this.minSeq)) return;
    const { data } = await supabase.rpc('chat_history', { p_space: this.space, p_device: this.device, p_before: this.minSeq, p_limit: PAGE });
    await this.ingest((data ?? []) as Row[], false, true);
    this.emit({ hasMore: ((data ?? []) as Row[]).length >= PAGE });
  }

  // ---------------- incoming ----------------
  private async ingest(rows: Row[], live: boolean, older = false) {
    let fromThem = 0;
    for (const r of rows) {
      if (this.seenRows.has(r.id)) {
        // already shown (optimistic or instant copy): attach the server sequence number
        const m = this.msgs.get(r.id);
        if (r.seq !== undefined) {
          if (m && m.seq === null) m.seq = r.seq;
          this.minSeq = Math.min(this.minSeq, r.seq);
          if (!older) this.maxSeq = Math.max(this.maxSeq, r.seq);
          if (m && m.sender !== this.device && m.kind) this.maxTheirSeq = Math.max(this.maxTheirSeq, r.seq);
        }
        continue;
      }
      this.seenRows.add(r.id);
      if (r.seq !== undefined) {
        this.minSeq = Math.min(this.minSeq, r.seq);
        if (!older) this.maxSeq = Math.max(this.maxSeq, r.seq);
      }
      let p: Payload;
      try {
        p = await open<Payload>(this.key, { iv: r.iv, ct: r.ct } as Sealed, this.space);
      } catch {
        continue; // not decryptable: ignore (wrong key or tampered)
      }
      const mine = r.sender === this.device;
      this.apply(p, r);
      if (!mine && (p.k === 'text' || p.k === 'img' || p.k === 'voice')) {
        fromThem++;
        if (r.seq !== undefined) this.maxTheirSeq = Math.max(this.maxTheirSeq, r.seq);
      }
      if (!mine && !this.state.partnerSeen) {
        store.setPartnerSeen();
        this.state = { ...this.state, partnerSeen: true };
      }
    }
    this.emit(fromThem && (live || !older) ? { incoming: this.state.incoming + fromThem } : {});
    if (this.maxTheirSeq > this.ackedDelivered) void this.ack('delivered', this.maxTheirSeq);
  }

  private apply(p: Payload, r: Row) {
    const existing = this.msgs.get(r.id);
    if (p.k === 'text' || p.k === 'img' || p.k === 'voice') {
      const m: Internal = existing ?? {
        id: r.id,
        seq: r.seq ?? null,
        sender: r.sender,
        ts: p.ts,
        kind: p.k === 'text' ? 'text' : p.k,
        deleted: false,
        reactions: {},
      };
      m.seq = r.seq ?? m.seq;
      m.kind = p.k === 'text' ? 'text' : p.k;
      m.text = p.k === 'text' ? p.t : p.k === 'img' ? p.t : undefined;
      m.media = p.k === 'text' ? undefined : p.m;
      m.reply = p.rp;
      m.ts = p.ts;
      m.failed = false;
      if (p.n && r.sender !== this.device && p.n !== this.state.partnerName) {
        store.setPartnerName(p.n);
        this.state = { ...this.state, partnerName: p.n };
      }
      if (this.tombstones.has(r.id)) m.deleted = true;
      this.msgs.set(r.id, m);
    } else if (p.k === 'del') {
      const t = this.msgs.get(p.to);
      if (t && t.sender === r.sender) {
        t.deleted = true;
        t.text = undefined;
        t.media = undefined;
      } else if (!t) this.tombstones.add(p.to);
    } else if (p.k === 'react') {
      const t = this.msgs.get(p.to);
      if (t) {
        if (p.e) t.reactions = { ...t.reactions, [r.sender]: p.e };
        else {
          const n = { ...t.reactions };
          delete n[r.sender];
          t.reactions = n;
        }
      }
    } else if (p.k === 'name' && r.sender !== this.device) {
      store.setPartnerName(p.n);
      this.state = { ...this.state, partnerName: p.n };
    }
  }
  private tombstones = new Set<string>();

  private onMark(m: { device: string; delivered: number; read: number }) {
    if (m.device === this.device) return;
    this.marks = { delivered: Math.max(this.marks.delivered, m.delivered), read: Math.max(this.marks.read, m.read) };
    this.emit();
  }

  private onCleared() {
    this.msgs.clear();
    this.seenRows.clear();
    this.tombstones.clear();
    this.marks = { delivered: 0, read: 0 };
    this.maxSeq = this.maxTheirSeq = this.ackedDelivered = this.ackedRead = 0;
    this.minSeq = Infinity;
    this.emit({ hasMore: false });
  }

  private onTyping(p: { d: string; on: boolean }) {
    if (p.d === this.device) return;
    if (this.typingTimer) clearTimeout(this.typingTimer);
    this.emit({ partnerTyping: p.on });
    if (p.on) this.typingTimer = setTimeout(() => this.emit({ partnerTyping: false }), 5000);
  }

  private onPresence() {
    const others = Object.keys(this.ch?.presenceState() ?? {}).filter((k) => k !== this.device);
    this.emit({ partnerOnline: others.length > 0 });
  }

  private async ack(kind: 'delivered' | 'read', upto: number) {
    if (!supabase) return;
    if (kind === 'delivered') this.ackedDelivered = Math.max(this.ackedDelivered, upto);
    else {
      this.ackedRead = Math.max(this.ackedRead, upto);
      this.ackedDelivered = Math.max(this.ackedDelivered, upto);
    }
    await supabase.rpc('chat_mark', { p_space: this.space, p_device: this.device, p_kind: kind, p_upto: upto });
  }

  /** Call while the chat is on screen and focused: marks everything received as read. */
  markRead() {
    if (this.maxTheirSeq > this.ackedRead) void this.ack('read', this.maxTheirSeq);
  }

  setTyping(on: boolean) {
    if (!this.ch) return;
    const now = Date.now();
    if (on && now - this.lastTypingSent < 2500) return;
    this.lastTypingSent = on ? now : 0;
    void this.ch.send({ type: 'broadcast', event: 'typing', payload: { d: this.device, on } });
  }

  // ---------------- sending ----------------
  private replyOf(id?: string): Reply | undefined {
    const t = id ? this.msgs.get(id) : undefined;
    if (!t) return undefined;
    return { id: t.id, n: t.sender === this.device ? this.myName : this.state.partnerName || 'Friend', s: previewOf(t).slice(0, 80) };
  }

  private async dispatch(id: string, p: Payload, notifyText?: string): Promise<void> {
    if (!supabase) return;
    const sealed = await seal(this.key, p, this.space);
    if (notifyText !== undefined) void this.notify(id, notifyText);
    // instant copy straight to my friend's open app; the database copy (with its sequence number) follows
    void this.ch?.send({ type: 'broadcast', event: 'msg', payload: { id, sender: this.device, iv: sealed.iv, ct: sealed.ct } });
    const m = this.msgs.get(id);
    if (m) m.failed = false;
    const { data, error } = await supabase.rpc('chat_send', { p_space: this.space, p_device: this.device, p_id: id, p_iv: sealed.iv, p_ct: sealed.ct });
    const cur = this.msgs.get(id);
    if (error || !data) {
      if (cur) {
        cur.failed = true;
        cur.payload = p;
      }
      this.emit();
      return;
    }
    this.seenRows.add(id);
    if (cur) {
      cur.seq = (data as { seq: number }).seq;
      cur.payload = undefined;
      this.maxSeq = Math.max(this.maxSeq, cur.seq);
    }
    this.emit();
  }

  private async notify(id: string, text: string) {
    try {
      sendPush(this.space, id, await seal(this.key, { t: this.myName, b: text }, this.space));
    } catch {
      /* best effort */
    }
  }

  private addLocal(m: Internal) {
    this.msgs.set(m.id, m);
    this.emit();
  }

  sendText(text: string, replyTo?: string) {
    const t = text.trim();
    if (!t) return;
    const id = randomId();
    const p: Payload = { k: 'text', t: t.slice(0, 4000), rp: this.replyOf(replyTo), ts: Date.now(), n: this.myName };
    this.addLocal({ id, seq: null, sender: this.device, ts: p.ts, kind: 'text', text: p.t, reply: p.rp, deleted: false, reactions: {}, payload: p });
    void this.dispatch(id, p, previewOf({ kind: 'text', text: p.t }));
  }

  async sendImage(file: Blob, caption?: string, replyTo?: string) {
    const id = randomId();
    const prep = await prepareImage(file);
    const path = `${this.space}/${randomId(16)}`;
    const m: MediaRef = { p: path, mime: 'image/jpeg', size: prep.blob.size, w: prep.w, h: prep.h, th: prep.thumb };
    const p: Payload = { k: 'img', m, t: caption?.trim() || undefined, rp: this.replyOf(replyTo), ts: Date.now(), n: this.myName };
    this.localUrls.set(path, URL.createObjectURL(prep.blob));
    this.urls.set(path, Promise.resolve(this.localUrls.get(path)!));
    this.addLocal({ id, seq: null, sender: this.device, ts: p.ts, kind: 'img', text: p.t, media: m, reply: p.rp, deleted: false, reactions: {}, payload: p });
    if (!(await this.upload(path, prep.blob))) return this.fail(id, p);
    await this.dispatch(id, p, previewOf({ kind: 'img', text: p.t }));
  }

  async sendVoice(blob: Blob, durationSec: number, peaks: number[], replyTo?: string) {
    const id = randomId();
    const path = `${this.space}/${randomId(16)}`;
    const m: MediaRef = { p: path, mime: blob.type || 'audio/webm', size: blob.size, d: durationSec, pk: peaks };
    const p: Payload = { k: 'voice', m, rp: this.replyOf(replyTo), ts: Date.now(), n: this.myName };
    this.localUrls.set(path, URL.createObjectURL(blob));
    this.urls.set(path, Promise.resolve(this.localUrls.get(path)!));
    this.addLocal({ id, seq: null, sender: this.device, ts: p.ts, kind: 'voice', media: m, reply: p.rp, deleted: false, reactions: {}, payload: p });
    if (!(await this.upload(path, blob))) return this.fail(id, p);
    await this.dispatch(id, p, previewOf({ kind: 'voice', media: m }));
  }

  private fail(id: string, p: Payload) {
    const m = this.msgs.get(id);
    if (m) {
      m.failed = true;
      m.payload = p;
    }
    this.emit();
  }

  private async upload(path: string, blob: Blob): Promise<boolean> {
    if (!supabase) return false;
    const enc = await sealBytes(this.key, new Uint8Array(await blob.arrayBuffer()), this.space);
    const { error } = await supabase.storage.from(BUCKET).upload(path, new Blob([enc as BlobPart], { type: 'application/octet-stream' }), { contentType: 'application/octet-stream', upsert: true });
    return !error;
  }

  retry(id: string) {
    const m = this.msgs.get(id);
    const p = m?.payload;
    if (!m || !p) return;
    m.failed = false;
    this.emit();
    if (p.k === 'img' || p.k === 'voice') {
      const url = this.localUrls.get(p.m.p);
      void (async () => {
        if (url) {
          const blob = await (await fetch(url)).blob();
          if (!(await this.upload(p.m.p, blob))) return this.fail(id, p);
        }
        await this.dispatch(id, p);
      })();
    } else void this.dispatch(id, p);
  }

  discard(id: string) {
    this.msgs.delete(id);
    this.emit();
  }

  deleteForEveryone(id: string) {
    const m = this.msgs.get(id);
    if (!m || m.sender !== this.device) return;
    const path = m.media?.p;
    m.deleted = true;
    m.text = undefined;
    m.media = undefined;
    this.emit();
    void this.dispatch(randomId(), { k: 'del', to: id, ts: Date.now() });
    if (path && supabase) void supabase.storage.from(BUCKET).remove([path]);
  }

  react(id: string, emoji: string) {
    const m = this.msgs.get(id);
    if (!m) return;
    const mine = m.reactions[this.device];
    const e = mine === emoji ? '' : emoji;
    const n = { ...m.reactions };
    if (e) n[this.device] = e;
    else delete n[this.device];
    m.reactions = n;
    this.emit();
    void this.dispatch(randomId(), { k: 'react', to: id, e, ts: Date.now() });
  }

  setMyName(name: string) {
    this.myName = name;
    store.setName(name);
    if (this.space) this.announceIfNew();
  }

  /** Tells my partner my name once per name (it is also attached to every message). */
  private announceIfNew() {
    const k = `pc:announced:${this.space}`;
    try {
      if (!this.myName || localStorage.getItem(k) === this.myName) return;
      localStorage.setItem(k, this.myName);
    } catch {
      /* ignore */
    }
    void this.dispatch(randomId(), { k: 'name', n: this.myName, ts: Date.now() });
  }

  async clearEverything() {
    if (!supabase) return;
    const { data } = await supabase.storage.from(BUCKET).list(this.space, { limit: 1000 });
    if (data?.length) await supabase.storage.from(BUCKET).remove(data.map((f) => `${this.space}/${f.name}`));
    await supabase.rpc('chat_clear', { p_space: this.space, p_device: this.device });
    this.onCleared();
  }

  // ---------------- media ----------------
  mediaUrl(m: MediaRef): Promise<string> {
    let p = this.urls.get(m.p);
    if (!p) {
      p = (async () => {
        if (!supabase) throw new Error('offline');
        const { data, error } = await supabase.storage.from(BUCKET).download(m.p);
        if (error || !data) throw error ?? new Error('missing');
        const plain = await openBytes(this.key, new Uint8Array(await data.arrayBuffer()), this.space);
        const url = URL.createObjectURL(new Blob([plain as BlobPart], { type: m.mime }));
        this.localUrls.set(m.p, url);
        return url;
      })();
      p.catch(() => this.urls.delete(m.p));
      this.urls.set(m.p, p);
    }
    return p;
  }
}

/** Shrinks a photo to at most 1600px and re-encodes it as JPEG (also strips location metadata). */
export async function prepareImage(file: Blob): Promise<{ blob: Blob; w: number; h: number; thumb: string }> {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h);
  const blob = await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('encode failed'))), 'image/jpeg', 0.82));
  const tw = 24;
  const th = Math.max(1, Math.round((tw * h) / w));
  const t = document.createElement('canvas');
  t.width = tw;
  t.height = th;
  t.getContext('2d')!.drawImage(bmp, 0, 0, tw, th);
  bmp.close();
  return { blob, w, h, thumb: t.toDataURL('image/jpeg', 0.5) };
}
