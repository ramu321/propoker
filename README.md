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
- Show my cards: after a hand ends (before the next deal), players who folded, or who won without a showdown, can reveal their hole cards to the table. Shown cards are saved in the hand history
- Pause/resume: the turn clock freezes and no new hand is dealt until someone resumes
- Table themes for everyone at the table (Admin → Table theme): Classic Green, Midnight Blue, Royal Purple, Casino Red, Charcoal, plus holiday boards: Christmas, New Year, Lunar New Year, Valentine's, Holi, St. Patrick's, Easter, 4th of July, Halloween, Diwali, Thanksgiving, Hanukkah. **Auto** (default) switches to the holiday theme around each holiday. Permanent rooms remember the choice
- Board labelled Flop / Turn / River, with the current street highlighted
- Hand helper (on by default, per player): shows your current best hand, e.g. "Two Pair · Kings and 7s". Toggle it in the 🔊 menu
- Table chat and a hand-history log
- Invite link (uses the native share sheet on phones)
- Rebuy when you're busted
- Mobile layout: portrait table, chat in a bottom drawer

## Accounts: same player on every device

On the start screen choose **Log in**, **Sign up** or **Guest**.

- Signed-in players play under their account: same seat on every device. Logging in on a second
  device moves your seat there (the first device is told), so there are no duplicate players.
- **Back where you left off:** after logging in (or reopening the app) you're taken straight back
  to the table you were last at, with the same chips, even after the free server slept or redeployed.
  Pressing *Leave* turns that off until you join another table.
- Permanent rooms you've sat at before don't ask for the PIN again.
- Your name, emoji, photo and hand history (all rooms, all devices) live on your account.
- Passwords are stored as salted scrypt hashes; login tokens are stored hashed. Repeated wrong
  passwords lock that device out for 2 minutes.
- Guests still work (profile and history stay in that browser).

## Permanent rooms (e.g. `/AllInAmigos`)

When creating a table, tick **Permanent room**, choose a name and a 4–8 digit PIN. The table then
lives at `https://<your-app>/AllInAmigos` for good: share the link, and only friends who know the PIN
can join. Players who already entered the PIN reconnect automatically.

- Names: 3–24 letters, numbers, `-` or `_`; not case-sensitive (`/allinamigos` works too).
- The PIN is stored only as a salted scrypt hash. Five wrong PINs from one device lock it out for a minute.
- The room (name, PIN, blinds, buy-in) is kept in the database. If the free server sleeps or
  redeploys, the room comes back on the next visit. A table that was mid-game starts a fresh session.
- Quick tables with a random code still work and need no PIN.
- **Inside a permanent room**, Admin → *Permanent room* lets players change the PIN or delete the room
  (everyone is sent back to the start screen, and the room's saved hands are deleted).
- **Forgotten PIN?** Set a secret `ADMIN_KEY` in Render → Environment. On the start screen choose
  *Create a table → Permanent room → "Name taken and nobody remembers the PIN?"*, enter the room
  name and the admin key to delete it, then create it again. Five wrong keys lock that device out for a minute.

## Live tables saved in the database (no lost hands)

Shortly after every change (each bet, card, chat message, pause…) the server saves the whole table to
Postgres: the deck order, hole cards, board, bets, pots, whose turn it is, the time left, chat and seats.
If the server restarts, redeploys or the free plan puts it to sleep, the next visit restores the table
exactly where it was, **mid-hand**:

- It comes back **paused** and resumes by itself as soon as everyone in the hand has reconnected
  (or anyone presses Resume). A game that was paused on purpose stays paused.
- Players reconnect to their own seats automatically (guests by their saved reconnect token,
  signed-in players by account). Seats of players who don't return within 15 minutes are released.
- Permanent rooms keep their saved state; quick tables unused for a day are cleaned up.
- Login sessions are database-backed too: each signed-in device has a hashed token. Devices unused for
  30 days are signed out, and Profile → *Signed-in devices* lists them with *Log out all other devices*.

## Hand history (saved on the server)

Every completed hand is saved with blinds, each player's starting/ending chips, all hole cards,
the board, every action, pots and winners. Hands are grouped into **sessions** (a new session starts
when someone resets the table). Open **📜 Table history** at the table to browse sessions, see
per-player totals, and expand any hand. Other players' hole cards are shown only if they were
shown at showdown, the same as what everyone saw at the table.

## Self-hosting (Oracle Cloud Always Free or any Ubuntu server)

Everything needed is in the repo: `Dockerfile`, `docker-compose.yml` (app + PostgreSQL + daily backups
+ Caddy HTTPS + optional TURN relay), `deploy/oracle-setup.sh` (one-time server setup),
`deploy/deploy.sh` (update), `deploy/restore-backup.sh`, and a GitHub Actions workflow that tests and
deploys every push to `main`. Step-by-step guide: **[deploy/ORACLE.md](deploy/ORACLE.md)**.

## Database setup (free, about 3 minutes)

Permanent rooms and saved hands need a database, because Render's free server forgets everything
on restart and Render's own free Postgres is deleted after 30 days. Use **Neon** (free forever,
no credit card):

1. Sign up at https://neon.com and create a project (any name/region).
2. Copy the **connection string** (`postgresql://…neon.tech/neondb?sslmode=require`).
3. In Render → your `propoker` service → **Environment** → add `DATABASE_URL` = that string → Save.
4. Render redeploys. The log shows `Storage: Postgres (DATABASE_URL)`. Tables are created automatically.

Without `DATABASE_URL` the server saves to `./data/` JSON files, which is fine for local development.

## Shuffling and dealing

Each hand uses a fresh 52-card deck shuffled with a full Fisher–Yates shuffle driven by the
operating system's cryptographically secure random generator (`crypto.getRandomValues`), using
rejection sampling so all 52! orders are equally likely. Cards are dealt one at a time off the top,
clockwise from the dealer's left, with a burn card before the flop, turn and river, the same way
a real dealer deals. There is no other logic: no seeding, no weighting, nothing that looks at
players or past hands. `test/randomness.test.ts` checks it statistically.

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
