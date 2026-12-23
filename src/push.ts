import { supabase, supabaseUrl } from './supabase';
import { b64uDecode, b64uEncode } from './crypto';
import { store } from './store';

export type PushState = 'unsupported' | 'ios-install' | 'denied' | 'off' | 'on';

const FN = () => `${supabaseUrl}/functions/v1/push`;
const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
/** Directory the app is served from, e.g. "/pairchat/". */
const basePath = () => location.pathname.replace(/[^/]*$/, '');

export function pushSupported(): boolean {
  return !!supabase && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export async function registerSw(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  try {
    return (await navigator.serviceWorker.getRegistration(basePath())) ?? (await navigator.serviceWorker.register(`${basePath()}sw.js`, { scope: basePath() }));
  } catch {
    return null;
  }
}

export async function getPushState(): Promise<PushState> {
  if (!pushSupported()) return isIos() && !isStandalone() && !!supabase ? 'ios-install' : 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  try {
    const reg = await navigator.serviceWorker.getRegistration(basePath());
    const sub = await reg?.pushManager.getSubscription();
    if (sub && store.pushOn() === sub.endpoint) return 'on';
  } catch {
    /* fall through */
  }
  return 'off';
}

export async function enablePush(space: string): Promise<'on' | 'denied' | 'error'> {
  if (!supabase || !pushSupported()) return 'error';
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return perm === 'denied' ? 'denied' : 'error';
  try {
    const k = await fetch(FN()).then((r) => (r.ok ? r.json() : Promise.reject(new Error('push not configured'))));
    const reg = await registerSw();
    if (!reg) return 'error';
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uDecode(k.key) as BufferSource });
    const raw = (b: ArrayBuffer | null) => (b ? b64uEncode(new Uint8Array(b)) : '');
    const { error } = await supabase.rpc('push_subscribe', {
      p_hash: space,
      p_device: store.device(),
      p_endpoint: sub.endpoint,
      p_p256dh: raw(sub.getKey('p256dh')),
      p_auth: raw(sub.getKey('auth')),
      p_url: basePath(),
    });
    if (error) throw error;
    store.setPushOn(sub.endpoint);
    return 'on';
  } catch {
    return 'error';
  }
}

export async function disablePush(space: string): Promise<void> {
  try {
    const endpoint = store.pushOn();
    store.setPushOn(null);
    if (supabase && endpoint) await supabase.rpc('push_unsubscribe', { p_hash: space, p_endpoint: endpoint });
    const reg = await navigator.serviceWorker.getRegistration(basePath());
    await (await reg?.pushManager.getSubscription())?.unsubscribe();
  } catch {
    /* best effort */
  }
}

/** Tells the server to wake my partner's devices. The text inside is encrypted; the server just forwards it. */
export function sendPush(space: string, id: string, sealed: { iv: string; ct: string }): void {
  if (!supabase) return;
  void fetch(FN(), {
    method: 'POST',
    keepalive: true,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ room: space, device: store.device(), event: 'chat', id, iv: sealed.iv, ct: sealed.ct }),
  }).catch(() => undefined);
}
