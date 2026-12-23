import { Lock, MessageCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import Chat from './components/Chat';
import { newSecret } from './crypto';
import { registerSw } from './push';
import { readHashSecret, store, wipeSwKey } from './store';
import { supabase } from './supabase';

export default function App() {
  const [secret, setSecret] = useState<string | null>(() => store.secret());
  const [name, setName] = useState(() => store.name());
  const [incoming, setIncoming] = useState<string | null>(() => readHashSecret());
  useEffect(() => {
    void registerSw();
    const h = () => setIncoming(readHashSecret());
    addEventListener('hashchange', h);
    return () => removeEventListener('hashchange', h);
  }, []);

  if (!supabase) return <Shell><p className="text-center text-sm">This build has no backend configured.</p></Shell>;

  const finish = (s: string, n: string) => {
    store.setName(n);
    if (s !== store.secret()) {
      store.wipe();
      store.setSecret(s);
    }
    history.replaceState(null, '', location.pathname + location.search);
    setName(n.trim());
    setSecret(s);
    setIncoming(null);
  };

  // An invite link was opened that is different from the chat already on this device
  if (incoming && incoming !== secret) {
    return <Onboard mode="join" hadChat={!!secret} initialName={name} onDone={(n) => finish(incoming, n)} onCancel={() => { history.replaceState(null, '', location.pathname); setIncoming(null); }} />;
  }
  if (!secret) return <Onboard mode="create" initialName={name} onDone={(n) => finish(newSecret(), n)} />;
  if (!name) return <Onboard mode="name" initialName="" onDone={(n) => { store.setName(n); setName(n.trim()); }} />;
  return (
    <Chat
      secret={secret}
      name={name}
      onRename={(n) => { store.setName(n); setName(n); }}
      onLeave={() => {
        store.wipe();
        void wipeSwKey();
        setSecret(null);
      }}
    />
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="wallpaper flex h-full items-center justify-center p-5">
      <div className="pop w-full max-w-sm rounded-3xl p-6 shadow-xl" style={{ background: 'var(--panel)' }}>{children}</div>
    </div>
  );
}

function Onboard({ mode, initialName, hadChat, onDone, onCancel }: { mode: 'create' | 'join' | 'name'; initialName: string; hadChat?: boolean; onDone: (name: string) => void; onCancel?: () => void }) {
  const [name, setName] = useState(initialName);
  const ok = name.trim().length > 0;
  const title = mode === 'join' ? 'You’re invited' : 'PairChat';
  const sub =
    mode === 'join'
      ? 'Someone shared a private chat with you. Pick the name they’ll see.'
      : mode === 'name'
        ? 'Pick the name your friend will see.'
        : 'A private chat for two. Messages, photos and voice notes are end-to-end encrypted, so only the two of you can read them.';
  return (
    <Shell>
      <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-2xl text-white" style={{ background: 'var(--hd)' }}>
        <MessageCircle size={28} />
      </div>
      <h1 className="text-2xl font-bold">{title}</h1>
      <p className="mt-1.5 text-sm" style={{ color: 'var(--muted)' }}>{sub}</p>
      {hadChat && <p className="mt-3 rounded-lg bg-amber-100 px-3 py-2 text-xs text-amber-900">This replaces the chat currently on this device.</p>}
      <form
        className="mt-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) onDone(name);
        }}
      >
        <label className="text-xs font-medium" style={{ color: 'var(--muted)' }} htmlFor="nm">Your name</label>
        <input
          id="nm"
          data-testid="name-input"
          autoFocus
          maxLength={30}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Darshan"
          className="mt-1 h-12 w-full rounded-xl border px-3.5 text-base outline-none focus:ring-2"
          style={{ borderColor: 'var(--line)', background: 'transparent', color: 'var(--fg)' }}
        />
        <button type="submit" disabled={!ok} data-testid={mode === 'join' ? 'join-chat' : 'start-chat'} className="mt-4 h-12 w-full rounded-xl text-base font-semibold text-white disabled:opacity-40" style={{ background: 'var(--hd)' }}>
          {mode === 'join' ? 'Join chat' : mode === 'name' ? 'Continue' : 'Start a private chat'}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className="mt-2 h-11 w-full rounded-xl text-sm font-medium" style={{ color: 'var(--muted)' }}>Cancel</button>
        )}
      </form>
      {mode === 'create' && (
        <p className="mt-5 flex items-start gap-2 text-xs" style={{ color: 'var(--muted)' }}>
          <Lock size={14} className="mt-0.5 shrink-0" />
          You’ll get an invite link for your friend. The secret key is inside that link and never reaches any server.
        </p>
      )}
    </Shell>
  );
}

