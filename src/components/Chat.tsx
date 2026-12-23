import { ArrowDown, Bell, BellOff, Copy, Download, KeyRound, Link2, LogOut, MoreVertical, Pencil, Reply, Share2, ShieldCheck, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ChatClient, previewOf, type Msg } from '../client';
import { safetyCode } from '../crypto';
import { disablePush, enablePush, getPushState, type PushState } from '../push';
import { inviteUrl, store } from '../store';
import { toast } from '../toast';
import { Bubble } from './Bubble';
import { Composer } from './Composer';

const EMOJI = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

function dayLabel(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const y = new Date();
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

export default function Chat({ secret, name, onRename, onLeave }: { secret: string; name: string; onRename: (n: string) => void; onLeave: () => void }) {
  const [client, setClient] = useState<ChatClient | null>(null);
  useEffect(() => {
    const c = new ChatClient(secret, name);
    setClient(c);
    void c.start();
    return () => c.destroy();
    // the client is created once per secret; name changes go through setMyName
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [secret]);
  if (!client) return null;
  return <ChatView client={client} secret={secret} name={name} onRename={onRename} onLeave={onLeave} />;
}

function ChatView({ client, secret, name, onRename, onLeave }: { client: ChatClient; secret: string; name: string; onRename: (n: string) => void; onLeave: () => void }) {
  const st = useSyncExternalStore(client.subscribe, client.getState);
  const list = useRef<HTMLDivElement>(null);
  const [menuFor, setMenuFor] = useState<Msg | null>(null);
  const [replyTo, setReplyTo] = useState<Msg | null>(null);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [topMenu, setTopMenu] = useState(false);
  const [dialog, setDialog] = useState<'invite' | 'safety' | 'rename' | 'clear' | 'leave' | null>(null);
  const [push, setPush] = useState<PushState>('unsupported');
  const [askPush, setAskPush] = useState(false);
  const [showDown, setShowDown] = useState(false);
  const atBottom = useRef(true);
  const firstLoad = useRef(true);
  const lastLen = useRef(0);

  // ---------- notifications ----------
  useEffect(() => {
    void getPushState().then((s) => {
      setPush(s);
      if (s === 'off' && !store.asked()) setAskPush(true);
    });
  }, []);
  const togglePush = async () => {
    if (push === 'ios-install') return toast('On iPhone: tap Share, then “Add to Home Screen”, and open PairChat from there to enable notifications');
    if (push === 'unsupported') return toast('This browser can’t show notifications');
    if (push === 'denied') return toast('Notifications are blocked. Allow them in your browser’s site settings.');
    if (push === 'on') {
      await disablePush(client.space);
      setPush('off');
      return toast('Notifications off');
    }
    const r = await enablePush(client.space);
    setPush(r === 'on' ? 'on' : r === 'denied' ? 'denied' : 'off');
    toast(r === 'on' ? 'Notifications on' : r === 'denied' ? 'Notifications were blocked' : 'Couldn’t turn on notifications');
  };

  // ---------- scrolling ----------
  const toBottom = useCallback((smooth = false) => {
    const el = list.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  }, []);
  useLayoutEffect(() => {
    const n = st.msgs.length;
    const last = st.msgs[n - 1];
    if (firstLoad.current && st.phase === 'ready') {
      toBottom();
      firstLoad.current = false;
    } else if (n > lastLen.current && last) {
      if (atBottom.current || last.mine) toBottom(true);
      else setShowDown(true);
    }
    lastLen.current = n;
  }, [st.msgs, st.phase, toBottom]);

  const onScroll = () => {
    const el = list.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    if (atBottom.current) setShowDown(false);
    if (el.scrollTop < 60 && st.hasMore) {
      const prev = el.scrollHeight;
      void client.loadOlder().then(() => requestAnimationFrame(() => (el.scrollTop += el.scrollHeight - prev)));
    }
  };

  // ---------- read receipts + tab title ----------
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === 'visible' && document.hasFocus() && atBottom.current) client.markRead();
      if (document.visibilityState === 'visible') document.title = 'PairChat';
    };
    check();
    document.addEventListener('visibilitychange', check);
    addEventListener('focus', check);
    return () => {
      document.removeEventListener('visibilitychange', check);
      removeEventListener('focus', check);
    };
  }, [client, st.incoming, st.msgs]);
  useEffect(() => {
    if (st.incoming && document.visibilityState === 'hidden') document.title = '• New message — PairChat';
  }, [st.incoming]);

  const jump = (id: string) => {
    const el = document.getElementById(`m-${id}`);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el?.animate([{ background: 'rgba(15,118,110,.25)' }, { background: 'transparent' }], { duration: 1200 });
  };

  const rows = useMemo(() => {
    const out: ({ sep: string } | Msg)[] = [];
    let day = '';
    for (const m of st.msgs) {
      const d = dayLabel(m.ts);
      if (d !== day) {
        out.push({ sep: d });
        day = d;
      }
      out.push(m);
    }
    return out;
  }, [st.msgs]);

  const partner = st.partnerName || 'Your friend';
  const sub = st.partnerTyping ? 'typing…' : st.partnerOnline ? 'online' : st.partnerSeen ? '' : 'waiting for your friend to join';
  const link = inviteUrl(secret);
  const shareable = typeof navigator !== 'undefined' && 'share' in navigator;

  if (st.phase === 'full') return <Notice title="This chat already has two people" body="A PairChat can only ever be used by two devices. Ask your friend for a fresh invite, or start your own chat." action="Start my own chat" onAction={onLeave} />;
  if (st.phase === 'error') return <Notice title="Can’t connect" body={st.error ?? 'Something went wrong.'} action="Try again" onAction={() => location.reload()} />;

  return (
    <div className="flex h-full flex-col" data-testid="chat">
      {/* header */}
      <header className="safe-t relative z-30 flex items-center gap-3 px-3 text-white shadow" style={{ background: 'var(--hd)' }}>
        <div className="flex h-14 min-w-0 flex-1 items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/20 text-lg font-semibold">{(st.partnerName || '?').slice(0, 1).toUpperCase()}</div>
          <div className="min-w-0">
            <div data-testid="partner-name" className="truncate text-base font-semibold leading-tight">{partner}</div>
            <div data-testid="partner-status" className="truncate text-xs leading-tight text-white/80">{!st.online ? 'connecting…' : sub}</div>
          </div>
        </div>
        <button type="button" data-testid="top-menu" aria-label="Menu" onClick={() => setTopMenu((o) => !o)} className="flex h-11 w-11 items-center justify-center rounded-full"><MoreVertical size={22} /></button>
        {topMenu && (
          <>
            <div className="fixed inset-0 z-30" onClick={() => setTopMenu(false)} />
            <div className="pop absolute right-2 top-14 z-40 w-64 overflow-hidden rounded-2xl py-1 shadow-2xl" style={{ background: 'var(--panel)', color: 'var(--fg)' }}>
              {[
                { icon: <Link2 size={18} />, label: 'Invite link', id: 'invite', on: () => setDialog('invite') },
                { icon: push === 'on' ? <Bell size={18} /> : <BellOff size={18} />, label: push === 'on' ? 'Notifications: on' : 'Turn on notifications', id: 'notify', on: () => void togglePush() },
                { icon: <ShieldCheck size={18} />, label: 'Safety code', id: 'safety', on: () => setDialog('safety') },
                { icon: <Pencil size={18} />, label: 'My name', id: 'rename', on: () => setDialog('rename') },
                { icon: <Trash2 size={18} />, label: 'Clear chat for both', id: 'clear', on: () => setDialog('clear') },
                { icon: <LogOut size={18} />, label: 'Leave chat', id: 'leave', on: () => setDialog('leave') },
              ].map((i) => (
                <button key={i.id} type="button" data-testid={`menu-${i.id}`} onClick={() => { setTopMenu(false); i.on(); }} className="flex h-12 w-full items-center gap-3 px-4 text-left text-sm font-medium hover:bg-black/5">
                  <span style={{ color: 'var(--muted)' }}>{i.icon}</span>{i.label}
                </button>
              ))}
            </div>
          </>
        )}
      </header>
      {!st.online && st.phase === 'ready' && <div className="bg-amber-500 px-3 py-1 text-center text-xs font-medium text-white" data-testid="offline-banner">Reconnecting… your messages will send when you’re back online</div>}

      {/* messages */}
      <div ref={list} onScroll={onScroll} data-testid="messages" className="wallpaper relative flex-1 overflow-y-auto overscroll-contain py-3">
        <div className="mx-auto mb-3 flex w-fit max-w-[88%] items-center gap-2 rounded-xl bg-amber-100/90 px-3 py-2 text-center text-xs text-amber-900 shadow-sm">
          <KeyRound size={14} className="shrink-0" /> Messages and files are end-to-end encrypted. Only the two of you can read them.
        </div>
        {!st.partnerSeen && (
          <div className="pop mx-auto mb-4 w-[min(92%,420px)] rounded-2xl p-4 shadow-md" style={{ background: 'var(--panel)' }} data-testid="invite-card">
            <p className="font-semibold">Invite your friend</p>
            <p className="mt-1 text-sm" style={{ color: 'var(--muted)' }}>Send them this link. It contains the secret key, so share it only with them.</p>
            <input readOnly value={link} data-testid="invite-link" onFocus={(e) => e.currentTarget.select()} className="mt-3 h-11 w-full rounded-xl border px-3 text-sm" style={{ borderColor: 'var(--line)', background: 'transparent', color: 'var(--fg)' }} />
            <div className="mt-3 flex gap-2">
              <button type="button" data-testid="copy-invite" onClick={() => void navigator.clipboard?.writeText(link).then(() => toast('Invite link copied'))} className="flex h-11 flex-1 items-center justify-center gap-2 rounded-xl text-sm font-semibold text-white" style={{ background: 'var(--hd)' }}><Copy size={16} /> Copy link</button>
              {shareable && <button type="button" onClick={() => void navigator.share({ title: 'PairChat', text: 'Join my private chat', url: link }).catch(() => undefined)} className="flex h-11 flex-1 items-center justify-center gap-2 rounded-xl border text-sm font-semibold" style={{ borderColor: 'var(--line)' }}><Share2 size={16} /> Share</button>}
            </div>
          </div>
        )}
        {st.hasMore && <div className="py-2 text-center text-xs" style={{ color: 'var(--muted)' }}>Loading earlier messages…</div>}
        {rows.map((r) =>
          'sep' in r ? (
            <div key={`s-${r.sep}`} className="my-3 flex justify-center"><span className="rounded-lg px-3 py-1 text-xs font-medium shadow-sm" style={{ background: 'var(--panel)', color: 'var(--muted)' }}>{r.sep}</span></div>
          ) : (
            <Bubble key={r.id} m={r} client={client} partnerName={partner} me={name} onMenu={setMenuFor} onReply={setReplyTo} onOpenImage={setLightbox} onJump={jump} />
          ),
        )}
        {st.partnerTyping && (
          <div className="px-3" data-testid="typing"><span className="inline-flex gap-1 rounded-2xl px-3 py-2 shadow-sm" style={{ background: 'var(--them)' }}>{[0, 1, 2].map((i) => <span key={i} className="h-1.5 w-1.5 animate-bounce rounded-full" style={{ background: 'var(--muted)', animationDelay: `${i * 0.15}s` }} />)}</span></div>
        )}
        {showDown && (
          <button type="button" data-testid="scroll-down" onClick={() => { toBottom(true); setShowDown(false); }} className="sticky bottom-2 ml-auto mr-3 flex h-10 items-center gap-1.5 rounded-full px-3 text-sm font-semibold shadow-lg" style={{ background: 'var(--panel)', color: 'var(--accent)' }}><ArrowDown size={16} /> New</button>
        )}
      </div>

      {askPush && push === 'off' && (
        <div className="flex items-center gap-3 border-t px-3 py-2.5" style={{ background: 'var(--panel)', borderColor: 'var(--line)' }} data-testid="notify-banner">
          <Bell size={20} style={{ color: 'var(--accent)' }} />
          <p className="flex-1 text-sm">Get notified instantly when your friend writes</p>
          <button type="button" data-testid="notify-later" onClick={() => { store.setAsked(); setAskPush(false); }} className="h-9 rounded-lg px-3 text-sm font-medium" style={{ color: 'var(--muted)' }}>Later</button>
          <button type="button" data-testid="notify-yes" onClick={() => { store.setAsked(); setAskPush(false); void togglePush(); }} className="h-9 rounded-lg px-3 text-sm font-semibold text-white" style={{ background: 'var(--hd)' }}>Turn on</button>
        </div>
      )}

      <Composer client={client} replyTo={replyTo} onClearReply={() => setReplyTo(null)} onSent={() => { atBottom.current = true; setTimeout(() => toBottom(true), 30); }} disabled={st.phase !== 'ready'} />

      {/* message actions */}
      {menuFor && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={() => setMenuFor(null)} data-testid="msg-actions">
          <div className="pop w-full max-w-sm rounded-t-3xl p-3 sm:rounded-3xl" style={{ background: 'var(--panel)' }} onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex justify-between rounded-2xl px-2 py-1" style={{ background: 'rgba(128,128,128,.12)' }}>
              {EMOJI.map((e) => (
                <button key={e} type="button" data-testid={`react-${e}`} onClick={() => { client.react(menuFor.id, e); setMenuFor(null); }} className="flex h-11 w-11 items-center justify-center rounded-full text-2xl" style={menuFor.reactions[client.device] === e ? { background: 'rgba(15,118,110,.25)' } : undefined}>{e}</button>
              ))}
            </div>
            <ActionBtn icon={<Reply size={18} />} label="Reply" testid="act-reply" onClick={() => { setReplyTo(menuFor); setMenuFor(null); }} />
            {menuFor.kind === 'text' && menuFor.text && <ActionBtn icon={<Copy size={18} />} label="Copy" testid="act-copy" onClick={() => { void navigator.clipboard?.writeText(menuFor.text ?? ''); setMenuFor(null); toast('Copied'); }} />}
            {menuFor.mine && <ActionBtn icon={<Trash2 size={18} />} label="Delete for everyone" danger testid="act-delete" onClick={() => { client.deleteForEveryone(menuFor.id); setMenuFor(null); }} />}
            <p className="px-3 pt-1 text-xs" style={{ color: 'var(--muted)' }}>{previewOf(menuFor).slice(0, 60)}</p>
          </div>
        </div>
      )}

      {lightbox && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/90" onClick={() => setLightbox(null)} data-testid="lightbox">
          <img src={lightbox} alt="Photo" className="max-h-full max-w-full object-contain" />
          <button type="button" aria-label="Close" className="absolute right-3 top-3 flex h-11 w-11 items-center justify-center rounded-full bg-white/15 text-white" onClick={() => setLightbox(null)}><X size={22} /></button>
          <a href={lightbox} download="photo.jpg" aria-label="Save photo" onClick={(e) => e.stopPropagation()} className="absolute right-16 top-3 flex h-11 w-11 items-center justify-center rounded-full bg-white/15 text-white"><Download size={20} /></a>
        </div>
      )}

      {dialog && (
        <Dialog onClose={() => setDialog(null)}>
          {dialog === 'invite' && (
            <>
              <h2 className="text-lg font-bold">Invite link</h2>
              <p className="mt-1 text-sm" style={{ color: 'var(--muted)' }}>Anyone with this link can read your chat. Only two devices can ever join.</p>
              <input readOnly value={link} onFocus={(e) => e.currentTarget.select()} className="mt-3 h-11 w-full rounded-xl border px-3 text-sm" style={{ borderColor: 'var(--line)', background: 'transparent' }} />
              <Btn onClick={() => void navigator.clipboard?.writeText(link).then(() => { toast('Invite link copied'); setDialog(null); })}>Copy link</Btn>
            </>
          )}
          {dialog === 'safety' && <SafetyCode secret={secret} onClose={() => setDialog(null)} />}
          {dialog === 'rename' && <Rename name={name} onSave={(n) => { onRename(n); client.setMyName(n); setDialog(null); }} />}
          {dialog === 'clear' && (
            <>
              <h2 className="text-lg font-bold">Clear chat for both?</h2>
              <p className="mt-1 text-sm" style={{ color: 'var(--muted)' }}>Deletes every message and photo from the server and from both devices. This can’t be undone.</p>
              <Btn danger testid="confirm-clear" onClick={() => void client.clearEverything().then(() => { setDialog(null); toast('Chat cleared'); })}>Clear chat</Btn>
            </>
          )}
          {dialog === 'leave' && (
            <>
              <h2 className="text-lg font-bold">Leave this chat?</h2>
              <p className="mt-1 text-sm" style={{ color: 'var(--muted)' }}>This device forgets the key. Without the invite link you can’t read these messages again. Your friend keeps their copy.</p>
              <Btn danger testid="confirm-leave" onClick={onLeave}>Leave chat</Btn>
            </>
          )}
        </Dialog>
      )}
    </div>
  );
}

function ActionBtn({ icon, label, onClick, danger, testid }: { icon: React.ReactNode; label: string; onClick: () => void; danger?: boolean; testid: string }) {
  return (
    <button type="button" data-testid={testid} onClick={onClick} className={`flex h-12 w-full items-center gap-3 rounded-xl px-3 text-left text-[15px] font-medium hover:bg-black/5 ${danger ? 'text-red-500' : ''}`}>{icon}{label}</button>
  );
}

function Btn({ children, onClick, danger, testid }: { children: React.ReactNode; onClick: () => void; danger?: boolean; testid?: string }) {
  return (
    <button type="button" data-testid={testid} onClick={onClick} className="mt-4 h-12 w-full rounded-xl text-base font-semibold text-white" style={{ background: danger ? '#dc2626' : 'var(--hd)' }}>{children}</button>
  );
}

function Dialog({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="pop w-full max-w-sm rounded-3xl p-5" style={{ background: 'var(--panel)' }} onClick={(e) => e.stopPropagation()}>
        {children}
        <button type="button" onClick={onClose} className="mt-2 h-11 w-full rounded-xl text-sm font-medium" style={{ color: 'var(--muted)' }}>Close</button>
      </div>
    </div>
  );
}

function SafetyCode({ secret }: { secret: string; onClose: () => void }) {
  const [code, setCode] = useState('…');
  useEffect(() => {
    void safetyCode(secret).then(setCode);
  }, [secret]);
  return (
    <>
      <h2 className="text-lg font-bold">Safety code</h2>
      <p className="mt-1 text-sm" style={{ color: 'var(--muted)' }}>Read this out to your friend (call, in person). If their code is the same, nobody swapped the key.</p>
      <p data-testid="safety-code" className="mt-4 text-center text-2xl font-semibold tracking-wider tabular-nums">{code}</p>
    </>
  );
}

function Rename({ name, onSave }: { name: string; onSave: (n: string) => void }) {
  const [v, setV] = useState(name);
  return (
    <>
      <h2 className="text-lg font-bold">My name</h2>
      <input autoFocus maxLength={30} value={v} onChange={(e) => setV(e.target.value)} className="mt-3 h-12 w-full rounded-xl border px-3.5 text-base" style={{ borderColor: 'var(--line)', background: 'transparent', color: 'var(--fg)' }} data-testid="rename-input" />
      <Btn testid="rename-save" onClick={() => v.trim() && onSave(v.trim())}>Save</Btn>
    </>
  );
}

function Notice({ title, body, action, onAction }: { title: string; body: string; action: string; onAction: () => void }) {
  return (
    <div className="wallpaper flex h-full items-center justify-center p-5">
      <div className="w-full max-w-sm rounded-3xl p-6 text-center shadow-xl" style={{ background: 'var(--panel)' }}>
        <h1 className="text-xl font-bold">{title}</h1>
        <p className="mt-2 text-sm" style={{ color: 'var(--muted)' }}>{body}</p>
        <Btn onClick={onAction}>{action}</Btn>
      </div>
    </div>
  );
}
