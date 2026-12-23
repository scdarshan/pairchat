import { Camera, Image as ImageIcon, Mic, Paperclip, Send, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fmtDur, previewOf, type ChatClient, type Msg } from '../client';
import { toast } from '../toast';

const MAX_REC_SEC = 300;

interface Rec {
  rec: MediaRecorder;
  stream: MediaStream;
  ctx: AudioContext | null;
  chunks: Blob[];
  levels: number[];
  startedAt: number;
  timer: ReturnType<typeof setInterval>;
  send: boolean;
}

function toPeaks(levels: number[], n = 40): number[] {
  if (!levels.length) return Array.from({ length: n }, () => 8);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i * levels.length) / n);
    const b = Math.max(a + 1, Math.floor(((i + 1) * levels.length) / n));
    out.push(Math.max(...levels.slice(a, b)));
  }
  const max = Math.max(...out, 0.05);
  return out.map((v) => Math.round(Math.min(1, v / max) * 31));
}

export function Composer({ client, replyTo, onClearReply, onSent, disabled }: { client: ChatClient; replyTo: Msg | null; onClearReply: () => void; onSent: () => void; disabled: boolean }) {
  const [text, setText] = useState('');
  const [attachOpen, setAttachOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [live, setLive] = useState<number[]>([]);
  const ta = useRef<HTMLTextAreaElement>(null);
  const recRef = useRef<Rec | null>(null);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const coarse = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;

  const grow = useCallback(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, []);
  useEffect(grow, [text, grow]);
  useEffect(() => {
    if (replyTo) ta.current?.focus();
  }, [replyTo]);

  const stopTyping = () => {
    if (typingTimer.current) clearTimeout(typingTimer.current);
    typingTimer.current = null;
    client.setTyping(false);
  };

  const sendText = () => {
    const t = text.trim();
    if (!t || disabled) return;
    client.sendText(t, replyTo?.id);
    setText('');
    onClearReply();
    stopTyping();
    onSent();
    if (!coarse) ta.current?.focus();
  };

  const sendFiles = (files: FileList | File[] | null) => {
    if (!files || disabled) return;
    const list = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (!list.length) return toast('Only photos can be sent for now');
    list.slice(0, 10).forEach((f, i) => {
      client.sendImage(f, i === 0 ? text : undefined, i === 0 ? replyTo?.id : undefined).catch(() => toast('Couldn’t read that photo'));
    });
    setText('');
    onClearReply();
    setAttachOpen(false);
    onSent();
  };

  // ---------- voice notes ----------
  const finishRec = useCallback(
    (send: boolean) => {
      const r = recRef.current;
      if (!r) return;
      r.send = send;
      clearInterval(r.timer);
      if (r.rec.state !== 'inactive') r.rec.stop();
      setRecording(false);
      setLive([]);
    },
    [],
  );

  const startRec = async () => {
    if (disabled || recRef.current) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') return toast('Voice notes aren’t supported in this browser');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      return toast('Allow microphone access to send voice notes');
    }
    const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    const levels: number[] = [];
    let ctx: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;
    try {
      ctx = new AudioContext();
      analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(analyser);
    } catch {
      /* waveform is optional */
    }
    const buf = new Uint8Array(512);
    const startedAt = Date.now();
    const timer = setInterval(() => {
      const sec = (Date.now() - startedAt) / 1000;
      setElapsed(sec);
      if (analyser) {
        analyser.getByteTimeDomainData(buf);
        let peak = 0;
        for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i] - 128) / 128);
        levels.push(peak);
        setLive((l) => [...l.slice(-39), peak]);
      }
      if (sec >= MAX_REC_SEC) finishRec(true);
    }, 90);
    const state: Rec = { rec, stream, ctx, chunks, levels, startedAt, timer, send: false };
    recRef.current = state;
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      void ctx?.close().catch(() => undefined);
      const dur = (Date.now() - startedAt) / 1000;
      recRef.current = null;
      if (state.send) {
        if (dur < 0.7) toast('Hold on a little longer to record');
        else {
          const blob = new Blob(chunks, { type: rec.mimeType || mime || 'audio/webm' });
          void client.sendVoice(blob, dur, toPeaks(levels), replyTo?.id);
          onClearReply();
          onSent();
        }
      }
    };
    rec.start(250);
    setElapsed(0);
    setLive([]);
    setRecording(true);
  };
  useEffect(() => () => {
    const r = recRef.current;
    if (r) {
      r.send = false;
      clearInterval(r.timer);
      if (r.rec.state !== 'inactive') r.rec.stop();
    }
  }, []);

  const has = text.trim().length > 0;
  return (
    <div className="safe-b relative border-t" style={{ background: 'var(--panel)', borderColor: 'var(--line)' }}>
      {replyTo && (
        <div className="flex items-center gap-2 border-b px-3 py-2" style={{ borderColor: 'var(--line)' }}>
          <div className="min-w-0 flex-1 rounded-lg border-l-4 px-2 py-1 text-xs" style={{ borderColor: 'var(--accent)', background: 'rgba(128,128,128,.12)' }}>
            <div className="font-semibold" style={{ color: 'var(--accent)' }}>{replyTo.mine ? 'You' : 'Reply'}</div>
            <div className="truncate opacity-80">{previewOf(replyTo)}</div>
          </div>
          <button type="button" aria-label="Cancel reply" onClick={onClearReply} className="flex h-9 w-9 items-center justify-center rounded-full"><X size={18} /></button>
        </div>
      )}
      {recording ? (
        <div className="flex h-[58px] items-center gap-3 px-3" data-testid="recorder">
          <button type="button" data-testid="rec-cancel" aria-label="Discard recording" onClick={() => finishRec(false)} className="flex h-11 w-11 items-center justify-center rounded-full text-red-500"><Trash2 size={22} /></button>
          <span className="rec-dot h-2.5 w-2.5 rounded-full bg-red-500" />
          <span data-testid="rec-time" className="w-12 text-sm tabular-nums">{fmtDur(elapsed)}</span>
          <div className="flex h-8 flex-1 items-center justify-end gap-[2px] overflow-hidden" aria-hidden>
            {live.map((v, i) => <span key={i} className="w-[3px] shrink-0 rounded-full" style={{ height: `${Math.max(10, v * 160)}%`, background: 'var(--muted)' }} />)}
          </div>
          <button type="button" data-testid="rec-send" aria-label="Send voice note" onClick={() => finishRec(true)} className="flex h-11 w-11 items-center justify-center rounded-full text-white" style={{ background: 'var(--hd)' }}><Send size={20} /></button>
        </div>
      ) : (
        <div className="flex items-end gap-1.5 px-2 py-2">
          <div className="relative">
            <button type="button" data-testid="attach-btn" aria-label="Attach" disabled={disabled} onClick={() => setAttachOpen((o) => !o)} className="flex h-11 w-11 items-center justify-center rounded-full disabled:opacity-40" style={{ color: 'var(--muted)' }}><Paperclip size={22} /></button>
            {attachOpen && (
              <div className="pop absolute bottom-12 left-0 z-20 w-44 overflow-hidden rounded-2xl py-1 shadow-xl" style={{ background: 'var(--panel)' }}>
                <label className="flex h-12 cursor-pointer items-center gap-3 px-4 text-sm font-medium"><ImageIcon size={18} style={{ color: 'var(--accent)' }} /> Photo<input data-testid="attach-input" type="file" accept="image/*" multiple hidden onChange={(e) => { sendFiles(e.target.files); e.target.value = ''; }} /></label>
                <label className="flex h-12 cursor-pointer items-center gap-3 px-4 text-sm font-medium"><Camera size={18} style={{ color: 'var(--accent)' }} /> Camera<input data-testid="camera-input" type="file" accept="image/*" capture="environment" hidden onChange={(e) => { sendFiles(e.target.files); e.target.value = ''; }} /></label>
              </div>
            )}
          </div>
          <textarea
            ref={ta}
            data-testid="msg-input"
            rows={1}
            value={text}
            disabled={disabled}
            placeholder="Message"
            enterKeyHint={coarse ? 'enter' : 'send'}
            onChange={(e) => {
              setText(e.target.value);
              client.setTyping(true);
              if (typingTimer.current) clearTimeout(typingTimer.current);
              typingTimer.current = setTimeout(stopTyping, 2500);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !coarse && !e.nativeEvent.isComposing) {
                e.preventDefault();
                sendText();
              }
            }}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/'));
              if (files.length) {
                e.preventDefault();
                sendFiles(files);
              }
            }}
            className="max-h-[132px] min-h-11 flex-1 resize-none rounded-3xl border px-4 py-[10px] text-base leading-6 outline-none"
            style={{ borderColor: 'var(--line)', background: 'transparent', color: 'var(--fg)' }}
          />
          {has ? (
            <button type="button" data-testid="send-btn" aria-label="Send" onClick={sendText} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white" style={{ background: 'var(--hd)' }}><Send size={20} /></button>
          ) : (
            <button type="button" data-testid="mic-btn" aria-label="Record voice note" disabled={disabled} onClick={() => void startRec()} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white disabled:opacity-40" style={{ background: 'var(--hd)' }}><Mic size={21} /></button>
          )}
        </div>
      )}
    </div>
  );
}
