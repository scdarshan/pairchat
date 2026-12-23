# PairChat

A private, end-to-end encrypted chat for exactly two people. Text, photos, voice notes, read ticks, typing/online status,
replies, reactions, delete-for-everyone and instant push notifications. Works in any modern browser and installs to a phone's
home screen. Companion to [PairPaint](https://github.com/scdarshan/pairpaint); shares its Supabase project.

**Live:** https://scdarshan.github.io/pairchat/

## How the encryption works

- Starting a chat creates a random 256-bit secret. It lives only in the invite link's `#fragment` (browsers never send the
  fragment to a server) and in each device's local storage.
- From the secret, HKDF-SHA256 derives (1) a 160-bit **space id** that addresses the chat on the server and (2) a non-extractable
  **AES-256-GCM** key. The server can't turn the space id back into the key.
- Every message, reaction, delete and display name is a JSON blob encrypted with a fresh random IV and bound to the chat
  (`additionalData = space id`). Photos and voice notes are encrypted on the device before upload; storage holds opaque bytes.
- Push notification text is encrypted by the sender too. The Edge Function forwards the ciphertext and the service worker
  decrypts it on the receiving device with a copy of the key kept in IndexedDB.
- The server therefore sees: who (random device ids), when, how big, and the ciphertext. It never sees text, names, photos or audio.
- **Safety code** (menu): both people can compare it out loud to confirm they hold the same key.
- Only **two devices** can ever join a chat (enforced server-side); a third gets "already has two people". Honest limits: there is no
  forward secrecy (one shared long-lived key), and anyone who gets the invite link before the second device joins can join instead.
  Share it privately.

## Features

Text with links, reply/quote, reactions, delete for everyone, photos (resized to 1600 px, EXIF stripped, blurred placeholder,
lightbox), voice notes (live waveform, play/pause, 1x/1.5x/2x), sent/delivered/read ticks, typing and online indicator,
day separators, infinite scroll history, offline queue with retry, dark mode, safe-area aware phone layout, clear chat for both.

Speed: the sealed message goes straight to your friend's open app over a realtime channel at the same time it is saved
(median ~100 ms end to end in tests); the saved copy adds the sequence number used for read receipts.

## Stack

React + TypeScript + Vite + Tailwind. Supabase: Postgres (ciphertext + narrow security-definer RPCs, RLS on, no direct table
access), Realtime (broadcast + presence), Storage (encrypted files), one Edge Function for Web Push. Hosted on GitHub Pages
(`docs/` on `main`). No service-role key is used anywhere; the browser only has the public anon key.

## Develop

```bash
cp .env.example .env     # public Supabase URL + anon key
npm i
npm run dev
npm test                 # unit tests (crypto)
npx playwright test      # two real browser contexts against the real backend, incl. voice, photos, push
npm run build            # writes docs/ for GitHub Pages
```

Database: `supabase/migrations/20261223000000_chat.sql`. Push sender: `supabase/functions/push` (secrets
`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` live in Supabase, never in the repo).

iPhone: web push only works once the site is added to the Home Screen (Share → Add to Home Screen).
