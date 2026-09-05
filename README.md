# Kuldvillak

A JeopardyLabs-style quiz game where **players buzz in from their own phones**.
Host runs the board on a laptop, the projector shows a read-only screen, and everyone
else joins by scanning a QR code.

Milestone 2 (current): boards are authored in a browser editor and stored in SQLite.
The actual Kuldvillak rules come next.

## Quick start

```bash
pnpm install
pnpm dev
```

- Home: http://localhost:5173 → "+ Uus tabel" to author, "Alusta" to play one
- Projector screen: `/screen/<CODE>` (linked from the host console)
- Phone buzzer: `/play/<CODE>` (QR code on both screens)

Vite serves the app on `:5173` and proxies `/socket.io` to the API on `:3000`, so
everything is one origin in dev exactly as it is in production. `pnpm dev` binds to
the LAN, so phones on the same wifi can reach `http://<your-ip>:5173` directly.

```bash
pnpm typecheck  # tsc for the TS packages, vue-tsc for the app
pnpm test     # server integration tests (buzz race, rejoin, host authority)
pnpm build    # builds the Vue app into apps/web/dist
pnpm start    # serves API + built app from a single process on :3000
```

## Layout

```
packages/shared/     zod schemas + domain types imported by BOTH sides
apps/server/         Fastify + Socket.IO; rooms live in memory
apps/web/            Vue 3 + Vite + Tailwind; three surfaces (host/board/play)
```

`packages/shared` is the reason the server is TypeScript: every socket message is
defined exactly once, so a renamed field is a compile error rather than a bug you
discover mid-game with six people watching.

## Type checking

`pnpm typecheck` runs `tsc` over `packages/shared` and `apps/server`, then
`vue-tsc` over `apps/web` -- plain `tsc` cannot see inside `.vue` single-file
components, and the templates are where most of the interesting mistakes live.

TypeScript is pinned to **6.x on purpose**. `vue-tsc` reaches for
`typescript/lib/tsc`, which TypeScript 7 no longer exports, so 7 breaks the
`.vue` half of the check even though vue-tsc's peer range claims `>=5`.

Nothing in `pnpm build` type-checks: Vite strips types with esbuild without
looking at them, so a type error sails straight through the build and the
tests. Run this separately.

## Board authoring

Boards are edited over plain HTTP rather than the socket -- authoring is not a
realtime, multi-party activity, and keeping it REST leaves the game state machine
untouched.

There are no accounts. Authorisation is two secrets:

- the **board id** is unguessable and grants read access (the host needs answers,
  and players never fetch boards directly)
- the **edit token**, sent in an `X-Edit-Token` header, grants write access

The token is returned exactly once, at creation, and kept in `localStorage` along
with the board id -- that list is the only record of which boards you authored.
`/boards/:id/edit?k=<token>` is how you move editing rights to another browser, so
treat that link as the password it is.

Editing autosaves ~600ms after you stop typing. Saves are keyed per field, so
touching two fields in quick succession saves both rather than the second
cancelling the first. Structural changes (adding or removing a category or row)
flush pending edits first, because they replace the whole local board.

A room snapshots its board when it is created, so editing a board mid-game cannot
alter a game in progress. There is a test for exactly that.

The database is a single SQLite file at `apps/server/data/kuldvillak.db`
(`DATABASE_PATH` to override, `:memory:` in tests). Schema is applied with
`CREATE TABLE IF NOT EXISTS` on startup; move to drizzle-kit migrations once the
shape settles and there is data worth preserving.

## How the realtime layer works

- **Server is authoritative.** Clients never mutate game state optimistically; they
  render whatever snapshot last arrived. The server broadcasts the _whole_ room on
  every change rather than diffing — rooms are tiny, and it removes any chance of a
  client drifting out of sync.
- **The buzz race resolves in one handler.** Node runs `socket.on('buzz')` to
  completion before touching another socket, so the first invocation to observe
  `phase === 'clueOpen'` wins and every later one falls out on the phase check. No
  locking, and arrival order at the server decides it. `resolveBuzz` is deliberately
  a small seam so RTT-compensated fair timing can replace it later.
- **Whose pick it is, is tracked but not enforced.** The opening pick goes to
  whoever joined first -- who starts matters too little to ask about. After
  that a correct answer takes control, and a wrong one deliberately leaves it
  alone, so if nobody answers correctly it stays with whoever chose the clue.
  If the holder's seat finally expires the pick passes on, so the board is
  never left without a picker. The host can open any clue regardless -- the
  badge exists to save the host remembering, not to argue with the table.
- **Categories are played from the top down.** Only the topmost unplayed clue
  in a category can be opened, and the server rejects anything else rather than
  relying on the tiles being disabled. This is the one rule that _is_ enforced
  rather than advisory, because the mistake it prevents is irreversible: an
  opened clue is spoiled and cannot be un-seen.
- **Answers reach players only when the host reveals them.** The host socket
  always carries the answer, since judging needs it; everyone else gets the
  same state with `answer` stripped until the host pushes it to the tabloo --
  the moment for telling the room what it was when nobody got it. The reveal
  clears with the clue, so it cannot leak into the next one.
- **The console is private, the tabloo is public.** `/screen/:code` is what the
  room sees: categories, values, clue text, scores. The host console carries
  the answers and belongs on the host's own device. The console tracks whether
  a tabloo is attached and points at it while none is, so the hint disappears
  once satisfied instead of nagging.
- **A socket belongs to one room at a time.** Every attachment point releases
  whatever the socket was attached to first. Hosting a second game otherwise
  left the socket registered as host of both, and host lookups return the
  _oldest_ match -- so actions silently applied to the abandoned game while the
  console displayed the new one.
- **Seats outlive connections.** iOS Safari suspends backgrounded pages, so a locked
  phone _will_ drop its socket — this is the normal path, not an edge case. Players
  are marked disconnected but keep their name and score for a 5-minute grace period,
  and the phone re-attaches with a token stored in `localStorage`.

## Deployment (Cloudflare Tunnel + Caddy)

```
phone ──TLS──▶ Cloudflare edge ──▶ cloudflared ──▶ Caddy :8080 ──▶ node :3000
```

**Caddyfile** — TLS is terminated at the Cloudflare edge, so this block is plain HTTP.
Caddy v2 proxies WebSocket upgrades automatically; no extra config needed.

```caddy
:8080 {
    reverse_proxy 127.0.0.1:3000
}
```

**~/.cloudflared/config.yml**

```yaml
tunnel: <tunnel-id>
credentials-file: /home/andreas/.cloudflared/<tunnel-id>.json
ingress:
    - hostname: kuldvillak.example.com
      service: http://127.0.0.1:8080
    - service: http_status:404
```

**systemd unit** (`/etc/systemd/system/kuldvillak.service`)

```ini
[Service]
WorkingDirectory=/home/andreas/projects/kuldvillak
Environment=NODE_ENV=production PORT=3000
ExecStart=/usr/bin/env pnpm start
Restart=always
User=andreas

[Install]
WantedBy=multi-user.target
```

### Things to know about Cloudflare in front of a game

- **100-second idle timeout.** Cloudflare closes a proxied WebSocket after 100s with
  no traffic in either direction (Free/Pro; Business/Enterprise allow up to 600s).
  Socket.IO's default 25s heartbeat stays well inside it, which is handled for you —
  but do not disable the heartbeat, and remember this if you ever swap to raw `ws`.
- Confirm **WebSockets** are enabled under Network in the Cloudflare dashboard (on by
  default).
- Add a **cache rule bypassing `/socket.io/*`**. Vite emits hash-named assets, so the
  rest of the build can be cached hard while `index.html` stays uncached.
- Keep it to **one server process**. Game rooms are in-memory, so a second instance
  would not see the first one's rooms.

## Testing on phones (Tailscale)

WSL2 runs in a NAT'd VM, so a dev server bound to `0.0.0.0` inside WSL is **not**
reachable at the Windows LAN address — phones just time out. The `Network:` URL Vite
prints (`172.24.x.x`) is WSL-internal, not a LAN address.

Rather than punching holes through the Windows and Hyper-V firewalls, run Tailscale
_inside_ WSL. The phone then reaches the dev server over the tailnet, from anywhere —
including real mobile data, which is far closer to how people will actually play.

```bash
# once, inside WSL
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up          # prints a URL; open it and authenticate

# each time you want phones to reach the dev server
tailscale serve --bg 5173  # HTTPS in front of Vite
tailscale serve status     # shows the public https://<host>.<tailnet>.ts.net URL
```

Install the Tailscale app on the phone, sign into the same account, then open that
`https://…ts.net` URL. Turn off `tailscale serve --bg 5173` again with
`tailscale serve --https=443 off`.

### Why HTTPS matters here

The **Screen Wake Lock API requires a secure context.** Over plain
`http://<lan-ip>:5173` it is unavailable, so `useWakeLock` in `PlayView.vue` silently
does nothing and phones sleep mid-game. `tailscale serve` provides a real
Let's Encrypt certificate on the `.ts.net` name, so wake lock works in testing exactly
as it will behind the Cloudflare tunnel.

This requires **HTTPS certificates enabled** for your tailnet (Admin console → DNS →
HTTPS Certificates). `tailscale serve` will tell you if it is off.

Vite rejects requests with an unrecognised `Host` header, so `.ts.net` is listed in
`server.allowedHosts` in `apps/web/vite.config.ts`. Without that you get a bare
"Blocked request" page rather than the app.

### Caveats

- **Latency is not representative.** WSL is behind NAT, so Tailscale may fail to make
  a direct connection and fall back to a DERP relay. Fine for checking that buzzing,
  reconnection and wake lock behave; not a fair measure of how fast the buzzer _feels_.
  Check `tailscale status` — a `relay` connection is slower than a `direct` one.
- **Only port 5173 is needed.** Vite proxies `/socket.io` to `:3000` inside WSL, so the
  API port never crosses the VM boundary.
- `tailscaled` runs under systemd (already enabled here), so it comes back on its own
  after a WSL restart. `tailscale serve` config also persists.

## Next milestones

- Kuldvillak scoring rules and the final wager round
- Optional RTT-compensated buzz timing for players on uneven connections
