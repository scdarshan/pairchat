import { useEffect, useState } from 'react';

type Listener = (m: { id: number; text: string } | null) => void;
let listener: Listener | null = null;
let n = 0;

export function toast(text: string) {
  listener?.({ id: ++n, text });
}

export function ToastHost() {
  const [t, setT] = useState<{ id: number; text: string } | null>(null);
  useEffect(() => {
    listener = setT;
    return () => {
      listener = null;
    };
  }, []);
  useEffect(() => {
    if (!t) return;
    const h = setTimeout(() => setT(null), 3800);
    return () => clearTimeout(h);
  }, [t]);
  if (!t) return null;
  return (
    <div role="status" data-testid="toast" className="pointer-events-none fixed inset-x-0 top-4 z-[100] flex justify-center px-4">
      <div className="pop max-w-sm rounded-xl bg-zinc-900/95 px-4 py-2.5 text-sm text-white shadow-xl">{t.text}</div>
    </div>
  );
}
