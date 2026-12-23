// Sends Web Push for PairPaint rooms and PairChat chats (shared sender). Runs on Supabase Edge Functions (Deno).
// Secrets (set in Supabase, never in the repo or the frontend): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT.
// It talks to Postgres with the public anon key through narrow RPCs only; no service-role key is used.
import webpush from 'npm:web-push@3.6.7';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-client-info',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

const URL_ = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const PUB = Deno.env.get('VAPID_PUBLIC_KEY') ?? '';
const PRIV = Deno.env.get('VAPID_PRIVATE_KEY') ?? '';
const SUBJECT = Deno.env.get('VAPID_SUBJECT') ?? 'mailto:admin@example.com';
if (PUB && PRIV) webpush.setVapidDetails(SUBJECT, PUB, PRIV);

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T | null> {
  const r = await fetch(`${URL_}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: ANON, Authorization: `Bearer ${ANON}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!r.ok) return null;
  const t = await r.text();
  return t ? (JSON.parse(t) as T) : null;
}

// eslint-disable-next-line no-control-regex
const clean = (s: unknown, n: number) => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method === 'GET') return PUB && PRIV ? json({ key: PUB }) : json({ error: 'push not configured' }, 503);
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  if (!PUB || !PRIV) return json({ error: 'push not configured' }, 503);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: 'bad json' }, 400);
  }
  const room = String(body.room ?? '');
  const device = String(body.device ?? '');
  const event = String(body.event ?? '');
  if (!/^[0-9a-f]{40}$/.test(room) || !/^[\w-]{8,64}$/.test(device) || !['join', 'draw', 'test', 'chat'].includes(event)) return json({ error: 'bad request' }, 400);
  if (event === 'chat') {
    // The notification text is encrypted by the sender's device; this function only forwards it.
    const id = String(body.id ?? '');
    const iv = String(body.iv ?? '');
    const ct = String(body.ct ?? '');
    if (!/^[\w-]{8,40}$/.test(id) || !/^[\w-]{10,32}$/.test(iv) || !/^[\w-]{1,3000}$/.test(ct)) return json({ error: 'bad request' }, 400);
    const chatTargets = await rpc<{ endpoint: string; p256dh: string; auth: string; url: string }[]>('push_targets', { p_hash: room, p_device: device, p_event: 'chat' });
    if (!chatTargets || chatTargets.length === 0) return json({ sent: 0 });
    let n = 0;
    const errs: string[] = [];
    await Promise.all(
      chatTargets.map(async (t) => {
        try {
          await webpush.sendNotification({ endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } }, JSON.stringify({ kind: 'chat', space: room, id, iv, ct, url: t.url }), { TTL: 604800, urgency: 'high' });
          n++;
        } catch (e) {
          const code = (e as { statusCode?: number }).statusCode;
          errs.push(String(code ?? (e as Error).message).slice(0, 80));
          if (code === 404 || code === 410) await rpc('push_forget', { p_hash: room, p_endpoint: t.endpoint });
        }
      }),
    );
    return json({ sent: n, failed: errs.length ? errs : undefined });
  }
  const who = clean(body.name, 30) || 'Your partner';
  const roomName = clean(body.roomName, 60);

  // 'test' bypasses the cooldown by using a throwaway event name that push_targets treats as join
  const targets = await rpc<{ endpoint: string; p256dh: string; auth: string; url: string }[]>('push_targets', {
    p_hash: room,
    p_device: device,
    p_event: event === 'test' ? 'join' : event,
  });
  if (!targets || targets.length === 0) return json({ sent: 0 });

  const payload = JSON.stringify(
    event === 'draw'
      ? { title: `${who} is drawing`, body: roomName ? `Come and paint in “${roomName}”` : 'Come and paint together', tag: `draw-${room}` }
      : { title: `${who} joined your room`, body: roomName ? `“${roomName}” — tap to jump in` : 'Tap to jump in', tag: `join-${room}` },
  );
  let sent = 0;
  const errors: string[] = [];
  await Promise.all(
    targets.map(async (t) => {
      try {
        await webpush.sendNotification(
          { endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } },
          JSON.stringify({ ...JSON.parse(payload), url: t.url }),
          { TTL: 3600, urgency: 'normal' },
        );
        sent++;
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        errors.push(String(code ?? (e as Error).message).slice(0, 80));
        if (code === 404 || code === 410) await rpc('push_forget', { p_hash: room, p_endpoint: t.endpoint });
      }
    }),
  );
  return json({ sent, failed: errors.length ? errors : undefined });
});
