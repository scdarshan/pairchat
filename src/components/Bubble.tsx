import { AlertCircle, Check, CheckCheck, Clock, Pause, Play } from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import { fmtDur, type ChatClient, type MediaRef, type Msg } from '../client';

const time = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const URL_RE = /(https?:\/\/[^\s<]+)/g;

function Linkified({ text }: { text: string }) {
  const parts = text.split(URL_RE);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 ? (
          <a key={i} href={p} target="_blank" rel="noopener noreferrer" className="underline" style={{ color: 'var(--accent)' }}>
            {p}
          </a>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}

export function Ticks({ m }: { m: Msg }) {
  if (!m.mine) return null;
  const common = { 'data-testid': 'tick', 'data-state': m.status } as const;
  if (m.status === 'pending') return <Clock size={13} {...common} className="opacity-60" />;
  if (m.status === 'failed') return <AlertCircle size={14} {...common} className="text-red-500" />;
  if (m.status === 'sent') return <Check size={15} {...common} className="opacity-60" />;
  return <CheckCheck size={16} {...common} style={{ color: m.status === 'read' ? 'var(--tick)' : undefined }} className={m.status === 'read' ? '' : 'opacity-60'} />;
}

function useMedia(client: ChatClient, m?: MediaRef) {
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    if (!m) return;
    let live = true;
    setErr(false);
    client
      .mediaUrl(m)
      .then((u) => live && setUrl(u))
      .catch(() => live && setErr(true));
    return () => {
      live = false;
    };
  }, [client, m]);
  return { url, err };
}

function ImageBubble({ m, client, onOpen, pending }: { m: MediaRef; client: ChatClient; onOpen: (url: string) => void; pending: boolean }) {
  const { url, err } = useMedia(client, m);
  const ratio = m.w && m.h ? m.w / m.h : 4 / 3;
  const w = Math.min(280, Math.max(140, ratio >= 1 ? 280 : 280 * ratio));
  return (
    <button
      type="button"
      data-testid="img-bubble"
      data-loaded={url ? '1' : '0'}
      onClick={() => url && onOpen(url)}
      className="relative block overflow-hidden rounded-xl"
      style={{ width: w, aspectRatio: String(ratio), backgroundImage: m.th ? `url(${m.th})` : undefined, backgroundSize: 'cover', backgroundColor: 'rgba(128,128,128,.25)' }}
    >
      {m.th && !url && <div className="absolute inset-0 backdrop-blur-md" />}
      {url && <img src={url} alt="Photo" className="absolute inset-0 h-full w-full object-cover" draggable={false} />}
      {(pending || (!url && !err)) && <div className="absolute inset-0 flex items-center justify-center"><div className="h-7 w-7 animate-spin rounded-full border-2 border-white/80 border-t-transparent" /></div>}
      {err && <div className="absolute inset-0 flex items-center justify-center text-xs text-white/90">Couldn’t load</div>}
    </button>
  );
}

const SPEEDS = [1, 1.5, 2];
function VoiceBubble({ m, client, mine }: { m: MediaRef; client: ChatClient; mine: boolean }) {
  const { url } = useMedia(client, m);
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [speed, setSpeed] = useState(1);
  const dur = m.d ?? 0;
  const bars = m.pk && m.pk.length ? m.pk : Array.from({ length: 36 }, (_, i) => 6 + ((i * 7) % 12));
  useEffect(() => {
    if (!url) return;
    const a = new Audio(url);
    a.preload = 'metadata';
    a.onended = () => {
      setPlaying(false);
      setPos(0);
    };
    a.ontimeupdate = () => setPos(a.currentTime);
    audio.current = a;
    return () => {
      a.pause();
      audio.current = null;
    };
  }, [url]);
  const toggle = () => {
    const a = audio.current;
    if (!a) return;
    if (playing) {
      a.pause();
      setPlaying(false);
    } else {
      document.querySelectorAll('audio').forEach((x) => x.pause());
      a.playbackRate = speed;
      void a.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
    }
  };
  const frac = dur ? Math.min(1, pos / dur) : 0;
  return (
    <div data-testid="voice-bubble" data-ready={url ? '1' : '0'} className="flex w-[230px] items-center gap-2.5 py-0.5">
      <button type="button" data-testid="voice-play" onClick={toggle} disabled={!url} aria-label={playing ? 'Pause' : 'Play'} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white disabled:opacity-50" style={{ background: 'var(--hd)' }}>
        {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" className="ml-0.5" />}
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex h-8 items-center gap-[2px]" aria-hidden>
          {bars.map((v, i) => (
            <span key={i} className="w-[3px] shrink-0 rounded-full" style={{ height: `${Math.max(12, (v / 31) * 100)}%`, background: i / bars.length <= frac ? 'var(--accent)' : 'var(--muted)', opacity: i / bars.length <= frac ? 1 : 0.45 }} />
          ))}
        </div>
        <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--muted)' }}>
          <span>{fmtDur(playing || pos ? pos : dur)}</span>
          <button type="button" onClick={() => { const n = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]; setSpeed(n); if (audio.current) audio.current.playbackRate = n; }} className="rounded px-1 font-semibold" aria-label="Playback speed">{speed}x</button>
        </div>
      </div>
      <span className="sr-only">{mine ? 'Your' : 'Their'} voice message</span>
    </div>
  );
}

interface Props {
  m: Msg;
  client: ChatClient;
  partnerName: string;
  me: string;
  onMenu: (m: Msg) => void;
  onReply: (m: Msg) => void;
  onOpenImage: (url: string) => void;
  onJump: (id: string) => void;
}

export const Bubble = memo(function Bubble({ m, client, onMenu, onReply, onOpenImage, onJump }: Props) {
  const press = useRef<{ t: ReturnType<typeof setTimeout> | null; x: number; y: number; dx: number }>({ t: null, x: 0, y: 0, dx: 0 });
  const [dx, setDx] = useState(0);
  const reactions = Object.values(m.reactions);
  const counts = reactions.reduce<Record<string, number>>((a, e) => ((a[e] = (a[e] ?? 0) + 1), a), {});
  const mineReact = m.reactions[client.device];

  const down = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse') return;
    press.current = { t: setTimeout(() => onMenu(m), 480), x: e.clientX, y: e.clientY, dx: 0 };
  };
  const move = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' || !press.current) return;
    const ddx = e.clientX - press.current.x;
    const ddy = e.clientY - press.current.y;
    if (Math.abs(ddy) > 14 || Math.abs(ddx) > 10) {
      if (press.current.t) clearTimeout(press.current.t);
      press.current.t = null;
    }
    if (Math.abs(ddy) < 24 && ddx > 0) {
      press.current.dx = Math.min(ddx, 80);
      setDx(press.current.dx);
    }
  };
  const up = () => {
    if (press.current.t) clearTimeout(press.current.t);
    press.current.t = null;
    if (press.current.dx > 56 && !m.deleted) onReply(m);
    press.current.dx = 0;
    setDx(0);
  };

  return (
    <div id={`m-${m.id}`} data-testid="msg" data-id={m.id} data-from={m.mine ? 'me' : 'them'} data-kind={m.kind} data-deleted={m.deleted ? '1' : '0'} className={`msg-in group flex ${m.mine ? 'justify-end' : 'justify-start'} px-3 ${reactions.length ? 'mb-4' : 'mb-1'}`}>
      <div className="relative max-w-[82%]" style={{ transform: dx ? `translateX(${dx}px)` : undefined, transition: dx ? 'none' : 'transform .15s' }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onContextMenu={(e) => { e.preventDefault(); onMenu(m); }}>
        <div className="relative rounded-2xl px-2.5 py-1.5 shadow-sm" style={{ background: m.mine ? 'var(--me)' : 'var(--them)', borderTopRightRadius: m.mine ? 6 : undefined, borderTopLeftRadius: m.mine ? undefined : 6 }}>
          {!m.deleted && (
            <button type="button" aria-label="Message options" data-testid="msg-menu" onClick={() => onMenu(m)} className="absolute -top-2 hidden h-6 w-6 items-center justify-center rounded-full text-xs shadow group-hover:flex [@media(pointer:coarse)]:hidden" style={{ [m.mine ? 'left' : 'right']: -8, background: 'var(--panel)', color: 'var(--muted)' } as React.CSSProperties}>
              ⌄
            </button>
          )}
          {m.reply && !m.deleted && (
            <button type="button" onClick={() => onJump(m.reply!.id)} className="mb-1 block w-full rounded-lg border-l-4 px-2 py-1 text-left text-xs" style={{ background: 'rgba(128,128,128,.14)', borderColor: 'var(--accent)' }}>
              <div className="font-semibold" style={{ color: 'var(--accent)' }}>{m.reply.n}</div>
              <div className="line-clamp-2 opacity-80">{m.reply.s}</div>
            </button>
          )}
          {m.deleted ? (
            <p data-testid="deleted" className="px-1 py-0.5 text-sm italic" style={{ color: 'var(--muted)' }}>🚫 This message was deleted</p>
          ) : m.kind === 'img' && m.media ? (
            <>
              <ImageBubble m={m.media} client={client} onOpen={onOpenImage} pending={m.status === 'pending'} />
              {m.text && <p data-testid="msg-text" className="bubble-text px-1 pt-1 text-[15px] leading-snug"><Linkified text={m.text} /></p>}
            </>
          ) : m.kind === 'voice' && m.media ? (
            <VoiceBubble m={m.media} client={client} mine={m.mine} />
          ) : (
            <p data-testid="msg-text" className="bubble-text px-1 text-[15px] leading-snug"><Linkified text={m.text ?? ''} />
              <span className="inline-block w-[74px]" aria-hidden />
            </p>
          )}
          <div className={`flex items-center justify-end gap-1 px-1 text-[11px] ${m.kind === 'text' && !m.deleted ? '-mt-4' : 'mt-0.5'}`} style={{ color: 'var(--muted)' }}>
            <span>{time(m.ts)}</span>
            <Ticks m={m} />
          </div>
          {m.status === 'failed' && (
            <div className="mt-1 flex justify-end gap-3 text-xs font-semibold text-red-500">
              <button type="button" data-testid="retry" onClick={() => client.retry(m.id)}>Retry</button>
              <button type="button" onClick={() => client.discard(m.id)}>Discard</button>
            </div>
          )}
        </div>
        {reactions.length > 0 && (
          <div data-testid="reactions" className={`absolute -bottom-3.5 ${m.mine ? 'right-2' : 'left-2'} flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-xs shadow`} style={{ background: 'var(--panel)', outline: mineReact ? '1.5px solid var(--accent)' : undefined }}>
            {Object.entries(counts).map(([e, n]) => <span key={e}>{e}{n > 1 ? n : ''}</span>)}
          </div>
        )}
      </div>
    </div>
  );
});
