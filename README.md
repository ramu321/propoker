# Poker Pros: Texas Hold'em with Friends (Angular + Node)

Real-time multiplayer No-Limit Texas Hold'em with **voice and video chat**, in the spirit of Kosmi.
Create a table, share the link, and friends join with their camera and mic. No bots.

- **Client:** Angular 19 (standalone components, signals, zoneless)
- **Server:** Node + Socket.IO. It runs the game, so nobody can cheat by editing the client.
- **Voice/video:** WebRTC peer-to-peer mesh. The server only relays signaling.

## Quick start (local)

```bash
npm install        # also installs /server dependencies
npm run dev        # server on :3000 + Angular on :4200
```

Open http://localhost:4200 → **Create a table** → click **Invite 🔗** → open the link in another browser window (or an incognito window) to join as a second player.

To play from phones/laptops on the **same Wi-Fi**, see "Camera/mic need HTTPS" below.

## How it works

```
 Browser A ──┐                         ┌── Browser B
  Angular    │   Socket.IO (game +     │   Angular
             ├── signaling) ─ Server ──┤
             │                         │
             └──── WebRTC audio/video ─┘   (direct, peer-to-peer)
```

1. **Rooms:** `room:create` gives you a 6-character code. Up to 10 players per table. The creator is marked with a ★, but **every player** can use the table controls: deal, pause/resume, and reset chips/blinds.
2. **Server is the source of truth:** clients send intentions (`game:act`, `game:start`, `game:rebuy`). Each player receives a personal `TableView` that hides everyone else's hole cards until showdown.
3. **Turn clock:** each player has 20/30/60 s (chosen at creation). When time runs out the server auto-checks or folds. Disconnected players get 5 s.
4. **Reconnects:** a token in `localStorage` puts you back in your seat with your chips after a refresh or network drop. Seats are held for 2 minutes.
5. **Join mid-game:** new players sit out until the next hand is dealt.
6. **Voice/video:** whoever joins calls everyone already at the table. Each connection always carries one audio and one video track. Mute and camera-off just disable the track, so the call never needs to be renegotiated. The mic/cam state is broadcast so others see 🔇 or your avatar.

## Features

- Full NLHE rules: blinds, heads-up blinds, min-raise, short all-ins that don't reopen betting, side pots, split pots, odd chips, dead money
- Video in each seat (your own is mirrored), with a mute indicator and a disconnected indicator
- Profiles: username, emoji, and a profile photo (upload or take one). Photos are resized to 128 px and shared with the table
- Personal hand history and stats (hands played, win rate, net chips, biggest win, best hand). Saved in your browser
- Real card and chip sounds (Casino Audio by Kenney.nl, CC0) for deal, call, bet, raise, re-raise, all-in, fold, flop, turn, river and wins, plus optional spoken callouts. See `public/sounds/`
- Pause/resume: the turn clock freezes and no new hand is dealt until someone resumes
- Board labelled Flop / Turn / River, with the current street highlighted
- Table chat and a hand-history log
- Invite link (uses the native share sheet on phones)
- Rebuy when you're busted
- Mobile layout: portrait table, chat in a bottom drawer

## Camera/mic need HTTPS

Browsers only allow camera/mic on `https://` or `http://localhost`. To play with friends:

**Option A: tunnel (quickest).** Build and run the server, then expose it:
```bash
npm run prod                 # builds Angular and serves everything on :3000
npx cloudflared tunnel --url http://localhost:3000    # or: ngrok http 3000
```
Share the `https://…` URL it prints.

**Option B: free hosting on Render (recommended).** The repo includes a `render.yaml` blueprint:
1. Open https://render.com/deploy?repo=https://github.com/ramu321/propoker and sign in with GitHub.
2. Click **Apply**. Render builds the app and gives you an `https://propoker.onrender.com`-style URL.
3. Share that URL. Every push to `main` redeploys automatically.

Free-tier caveats: the service sleeps after 15 minutes with no traffic and takes about a minute to wake on the next visit. Rooms are kept in memory, so a sleep, restart or redeploy ends any open tables.

**Option C: other hosts.** Any Node host that supports WebSockets (Render, Railway, Fly.io, a VPS):
- Build command: `npm install && npm run build`
- Start command: `npm --prefix server start`
- The server serves the Angular app and the socket on the same port (`PORT` env var).

## TURN server (important for real-world video)

STUN alone works for most home networks. Some networks block peer-to-peer (corporate Wi-Fi, some mobile carriers). For those, video only works through a TURN relay. Set these env vars on the server (no rebuild needed, because the client fetches them from `/ice-servers`):

```bash
TURN_URL=turn:your-turn-host:3478,turns:your-turn-host:5349
TURN_USERNAME=...
TURN_PASSWORD=...
```

You can self-host [coturn](https://github.com/coturn/coturn) or use a hosted service (Metered, Twilio, Cloudflare Calls TURN).

## Scaling note

A mesh means each player uploads their video to every other player. At 320×240 this is fine for a 6–9 player poker table. For bigger rooms, swap `MediaService` for an SFU (LiveKit, mediasoup). The rest of the app doesn't change.

## Project structure

```
src/app/
  poker/
    models.ts, deck.ts, hand-evaluator.ts, poker-engine.ts   # pure TS rules engine (shared with server)
    protocol.ts            # socket event + TableView types (shared with server)
    socket.service.ts      # Socket.IO connection
    game.service.ts        # create/join/act/chat, reconnect, state signal
    media.service.ts       # camera/mic + WebRTC mesh
  components/
    lobby.component.ts     # create/join, name, avatar, camera/mic choice
    table.component.ts     # felt, seats, pot, header controls, chat/log panel
    seat.component.ts      # video tile / avatar, cards, chips, turn timer
    video-tile.component.ts, remote-audio.component.ts
    action-bar.component.ts, card.component.ts
server/
  src/index.ts             # HTTP + Socket.IO wiring, static hosting, /ice-servers
  src/room.ts              # Room: seats, host, turn timer, reconnects, per-player views
  test/room.test.ts
test/engine.test.ts
```

## Tests

```bash
npm test
```
Runs rules tests, 3,000 random hands checking chip totals, and room tests: hidden cards, turn enforcement, reconnect, timeouts, 9-seat cap, and 300 hands with players joining and leaving mid-hand.

## Credits

Card and chip sounds: *Casino Audio* by Kenney (www.kenney.nl), CC0.
