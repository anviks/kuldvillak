# Kuldvillak

A JeopardyLabs-style quiz game where **players buzz in from their own phones**.
Host runs the board on a laptop, the projector shows a read-only screen, and everyone
else joins by scanning a QR code.

Boards are authored in a browser editor, owned by a signed-in user and stored in
SQLite. A game runs across three surfaces: the host console, a shared screen, and
a buzzer on each player's phone. Games survive a server restart.

The rules in place are the buzzer loop and scoring, top-down category order,
whose turn it is to pick, revealing an answer to the room, a second round at
doubled values, a final wagering round, clue and answer timers, ending the game,
and settling a shared top score. The second round, the final round and the
clock are each optional and each a property of the board. What is not built yet
is listed under [Next milestones](#next-milestones) -- that list is the one
place this README tracks progress, so nothing else here needs updating as it
lands.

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
pnpm build    # bundles the server and the Vue app into apps/server/dist
pnpm start    # runs that build: API + app from a single process on :3000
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

Nothing in `pnpm build` type-checks: both halves strip types with esbuild
without looking at them, so a type error sails straight through the build and
the tests. Run this separately.

## Board authoring

Boards are edited over plain HTTP rather than the socket -- authoring is not a
realtime, multi-party activity, and keeping it REST leaves the game state machine
untouched.

Authoring requires a signed-in user and a board belongs to whoever created it.
Only the owner may read, edit, host or delete it. A board owned by someone else
answers **404, not 403**, so the API never confirms which board ids exist to
people who cannot see them.

**Players never sign in.** Joining is a room code and a name, and always will be
-- nobody signs up to press a buzzer. Only `POST /api/boards`, the editor, and
hosting need an identity.

Every installation ships with one ready-made board of real questions, so the app
is playable before anyone has written anything. It covers all three stages --
two rounds and a final clue -- so none of them needs a board authored before it
can be tried. It is deliberately ownerless: any signed-in user may host it,
nobody may edit it, and it appears in no one's board list -- so the home screen
surfaces it explicitly, via `/api/sample`.

It is replaced from the fixture on **every start**, not merely created when
missing, so improvements to it reach installs that already hold an older copy.
Safe while games are running, because a room snapshots its board at creation.

"Ownerless" is checked against that specific board id rather than treated as a
general rule: a board orphaned by a bad migration must not silently become
world-readable.

Editing autosaves ~600ms after you stop typing. Saves are keyed per field, so
touching two fields in quick succession saves both rather than the second
cancelling the first. Structural changes (adding or removing a category or row)
flush pending edits first, because they replace the whole local board.

A room snapshots its board when it is created, so editing a board mid-game cannot
alter a game in progress. There is a test for exactly that.

The database is a single SQLite file at `apps/server/data/kuldvillak.db`
(`DATABASE_PATH` to override, `:memory:` in tests). Note that WAL mode means the
`.db` file alone is **not** the whole database -- copying it without the `-wal`
sidecar silently gives you an empty or stale snapshot.

### Migrations

`src/db/schema.ts` is the source of truth. Change it, then:

```bash
pnpm --filter @kuldvillak/server db:generate   # diff schema.ts -> drizzle/NNNN_*.sql
pnpm --filter @kuldvillak/server db:check      # collisions between branches
```

Migrations are applied on startup and recorded in `__drizzle_migrations`, so
each runs exactly once, in order. **Review the generated SQL**: SQLite cannot
alter a column in place, so anything beyond adding one becomes a table rebuild.

This replaced a stateless approach that inspected the current shape on each boot
and inferred what to do. It caused two incidents -- an index created before the
column it indexed, and a data fix gated on the presence of an old column, which
made it a one-shot that could never be re-run. Neither is expressible now: steps
are ordered and recorded rather than deduced.

Nothing inspects the schema and guesses. `createDb` opens the file, sets its
pragmas, and runs whatever migrations that database has not run -- there is no
other path to a schema, and no code that behaves differently depending on what
it finds.

A test asserts the migrations produce every table, column and index that
`schema.ts` declares. That disagreement is not hypothetical: `boards_owner_idx`
once lived only in hand-written SQL, so a database built from the schema alone
silently lacked it.

## Authentication

Authors sign in with **OpenID Connect**, run by this app. There is no gateway in
front of the origin: every authoring route checks the session itself.

```
browser ──▶ /api/auth/login ──▶ provider ──▶ /api/auth/callback ──▶ session cookie
```

Endpoints come from the provider's discovery document rather than being written
down, so **the provider is a setting**. Google is what the defaults describe;
pointing `OIDC_ISSUER` at a self-hosted Keycloak, Authentik or Zitadel needs no
code change.

```bash
OIDC_ISSUER=https://accounts.google.com
OIDC_CLIENT_ID=<client id>
OIDC_CLIENT_SECRET=<client secret>
PUBLIC_URL=https://kuldvillak.example.com     # builds the redirect URI
AUTH_ALLOWED_EMAILS_FILE=/etc/kuldvillak/allowed-emails   # preferred
AUTH_ALLOWED_EMAILS=you@example.com,friend@example.com    # or inline
```

Register `https://<your host>/api/auth/callback` as the redirect URI with the
provider; it has to match exactly.

**This replaced Cloudflare Access.** Access gated the origin at the edge, which
was tidy, but its free tier is 50 seats on a plan that bills automatically past
them — not something to leave pointed at a public hostname.

### What has to hold before a session is issued

1. The `id_token` is signed by the provider, checked against its published JWKS.
2. It carries our `client_id` as the audience — a token minted for another
   client of the same provider is not a sign-in here.
3. Its `nonce` matches the sign-in that was actually started here.
4. The `state` matches a cookie set when that sign-in started, which is what
   proves it is the same browser and stops a link signing you in as somebody
   else.
5. `email_verified` is true. Without it, a provider that lets anyone claim any
   address would let them claim one on the allowlist.

Only then does the allowlist decide whether that verified person is allowed in
at all. Being who you say you are and being welcome are separate questions.

### The allowlist

The allowlist is the entire access model. There is **no registration path
anywhere in the app** — nothing to sign up for, reset or lock out — because the
set of people who host a quiz is small and known. Adding somebody is a line;
removing them is deleting one.

Prefer the file. One address per line, `#` comments allowed:

```
# the people who host
you@example.com
friend@example.com   # joined for the christmas quiz
```

It is re-read whenever it changes, so adding a friend is a line and a save.
The environment variable works too, but changing it means editing the unit and
restarting — and a restart drops every live socket in the middle of whatever
game is being played.

**The list is checked on every request, not only at sign-in.** Checking it once
and then issuing a thirty-day cookie would mean removing somebody took up to
thirty days to actually remove them, which is not an allowlist — it is a gate
that once let them through. A request from an address no longer on the list
fails, and every session that address holds is deleted, so a second browser
does not keep working until somebody happens to use it.

An empty list, or a file that is not there, **refuses to boot** rather than
locking the owner out of their own boards. If the file disappears while the
server is running, the last list it read stays in force: anyone able to delete
that file could equally have emptied it, so failing closed protects nobody and
would strand the owner outside their own boards. Comparison ignores case and
spacing, which a hand-edited file will not get right.

### Sessions

A session is 256 random bits in an `HttpOnly`, `SameSite=Lax` cookie, `Secure`
in production. The database stores a SHA-256 of it rather than the token, so a
copy of the file is a list of who was signed in, not a set of working
credentials. They last 30 days, are checked against the database on every
request, and signing out deletes the row — a cookie that survives in a browser
stops meaning anything immediately.

`SameSite=Lax` is the whole of the CSRF defence, and it is enough here: it
still sends the cookie on the provider's redirect back, which is a top-level
navigation, while withholding it from cross-site posts — and every mutation in
this API is a non-GET request.

**Players never sign in.** Joining is a room code and a name, and always will be
— nobody signs up to press a buzzer. A connection carrying no session still
connects; it is only refused _hosting_. Gating the socket itself would break
every phone in the room.

Hosting is authorised on the Socket.IO handshake rather than an HTTP route,
which is why the authenticator takes raw headers instead of a Fastify request:
one function then covers both, and the session cookie is read the same way in
each.

Without a provider configured, the server falls back to a **development
authenticator** that treats every request as the same signed-in user
(`x-dev-user` to act as someone else). That fallback refuses to run when
`NODE_ENV=production`: the server declines to start rather than silently
unlocking itself, which is the only safe response to a missing configuration.

`INITIAL_OWNER_EMAIL` claims any ownerless board (except the sample) for that
address on start. It is idempotent and repeatable on purpose: tying it to the
one-time migration made it impossible to repair a database that had already been
migrated without it.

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
- **A board may end with a wagering round, and need not.** A row in the finals
  table is what gives a board one, so absence is how it stays optional. Only
  players with a positive score take part; wagers are capped at a player's own
  score, enforced server side. The category is shown before wagering and the
  question only afterwards, or wagers would be placed knowing the clue. Answers
  are revealed lowest score first, so the leader is last. A missing wager
  counts as zero, so one absent phone cannot stall the round.
- **Snapshots belong to a viewer, not a kind of viewer.** Every player used to
  see the same state; a final-round wager and answer belong to one person until
  revealed, so each player gets their own copy and attached screens get a public
  one. Revealing is the moment those stop being private -- the host cannot
  judge an answer it cannot see.
- **A game ends when the last clue is judged.** The room moves to `finished`
  by itself, and both paths that consume a clue go through one function, so
  they cannot disagree about when that is. The host can also stop early, which
  abandons whatever was on screen -- people are leaving, not waiting for a
  ruling. Winners are everyone on the highest score, so a tie is reported
  rather than broken.
- **A board may have a second round, and need not.** Categories carry a round,
  so a board is a list of rounds flattened into one table; positions, values
  and shape are all per round. Round two doubles round one, derived from
  position and round rather than authored, so the ladder cannot drift. Play
  pauses at a round break rather than rolling straight on, and the trailing
  player picks first in the new round -- which is what the doubled values are
  for. A single-round board behaves exactly as it always did.
- **Categories are played from the top down.** Only the topmost unplayed clue
  in a category can be opened, and the server rejects anything else rather than
  relying on the tiles being disabled. This is the one rule that _is_ enforced
  rather than advisory, because the mistake it prevents is irreversible: an
  opened clue is spoiled and cannot be un-seen.
- **A buzz is a tap, not a contact.** Firing on `pointerdown` treats the first
  frame of a scroll drag or a pinch as a press, because at that instant the
  three are indistinguishable. It fires on release instead, like any native
  button, and is abandoned if the finger travels too far, gains a second
  pointer, or leaves the button -- so a press stays reconsiderable right up to
  the moment it lifts. `createTapDetector` owns that, and is tested without a
  DOM.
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
- **Games outlive the process running them.** Rooms are kept in memory for
  speed but written to SQLite on every state change, and restored on boot, so a
  deploy or a reboot mid-game does not cost everyone their scores and their room
  code. The host and the phones reconnect through the same token machinery they
  already use for a dropped connection.

    A buzzer lock is deliberately _not_ restored. Players come back at different
    moments, so whoever held it did not win a race the others could still have
    entered; the clue stays open and wrong answers stay spent, but the lock is
    released. Shutting down keeps rooms; only the idle sweeper discards them.

- **A socket belongs to one room at a time.** Every attachment point releases
  whatever the socket was attached to first. Hosting a second game otherwise
  left the socket registered as host of both, and host lookups return the
  _oldest_ match -- so actions silently applied to the abandoned game while the
  console displayed the new one.
- **Seats outlive connections.** iOS Safari suspends backgrounded pages, so a locked
  phone _will_ drop its socket — this is the normal path, not an edge case. Players
  are marked disconnected but keep their name and score for a 5-minute grace period,
  and the phone re-attaches with a token stored in `localStorage`.

## Deployment (Cloudflare Tunnel + a reverse proxy)

```
phone ──TLS──▶ Cloudflare edge ──▶ cloudflared ──▶ Caddy ──▶ node :3000
                                   (token)         (TLS)
```

The app is one process listening on one port. Everything before it is your own
arrangement, and the two decisions that actually affect the app are **where the
proxy runs** (which decides what address the app must bind) and **how the
tunnel is configured** (which decides whether there is a file to edit at all).

### Building a release

`pnpm build` produces `apps/server/dist`, which is the whole deployable:

```
dist/index.js            the server, bundled from source
dist/drizzle/            migrations, applied on every start
dist/public/             the built Vue app
dist/package.json        runtime dependencies, pinned to exact versions
dist/pnpm-workspace.yaml lets better-sqlite3 build its binding on install
```

Only our own code is bundled. Dependencies stay external and are installed at
the destination, because `better-sqlite3` is a native module and has to be
built wherever it actually runs. Versions are pinned to exactly what was
installed at build time — the lockfile does not travel with the artifact, so
without pinning a deploy could resolve something that was never tested.

**Production does not run the source tree.** It used to: `start` was
`tsx src/index.ts`, which meant the dev toolchain and the dev `node_modules`
had to be present on the server, and the deployment directory was the same
directory you edited in — so a `git pull` mutated `node_modules` under a
running process. The build removes both problems.

### Installing it

Once, on the server:

```bash
# Owns the process and nothing else: no password, no home, no shell.
sudo useradd --system --no-create-home --shell /usr/sbin/nologin kuldvillak

sudo install -d -m 755 /srv/kuldvillak          # the deployed build
sudo install -d -m 755 /etc/kuldvillak          # config the service reads
sudo install -m 644 /dev/null /etc/kuldvillak/allowed-emails
sudo install -m 600 /dev/null /etc/kuldvillak.env   # then add the client secret
```

`/var/lib/kuldvillak` is deliberately absent from that list -- `StateDirectory=`
in the unit creates it and gives it to the service user.

Then, for each deploy, from a checkout:

```bash
pnpm install && pnpm build

# node_modules lives at the destination, so it must survive the sync.
rsync -a --delete --exclude node_modules apps/server/dist/ /srv/kuldvillak/

cd /srv/kuldvillak && pnpm install --prod
sudo systemctl restart kuldvillak
```

**Keep the database outside the deploy directory.** `rsync --delete` would
otherwise take it, and with it every board anyone has written. The unit below
puts it in `/var/lib/kuldvillak` via `DATABASE_PATH`.

### The tunnel

`cloudflared` runs in one of two modes, and which one you used decides where
the routing lives.

**Remotely managed** is the dashboard flow, and what the copy-paste install
command from Zero Trust → Networks → Tunnels gives you. The tunnel runs from a
token and **there is no config file on the server at all** -- which hostname
maps to which local service is the "Public Hostname" tab in Cloudflare's UI.

```yaml
# docker-compose.yml
cloudflared:
    image: cloudflare/cloudflared:latest
    restart: unless-stopped
    command: tunnel --no-autoupdate run --token ${CF_TUNNEL_TOKEN}
    networks: [proxy]
```

The catch is that the routing is invisible from the server: nothing you can
`cat` will tell you where `kuldvillak.example.com` points. If a request is not
arriving, that tab is the first place to look, not this repository.

**Locally managed** puts the same rules in `/etc/cloudflared/config.yml` and
runs as `cloudflared tunnel run <name>`:

```yaml
tunnel: <tunnel-id>
credentials-file: /etc/cloudflared/<tunnel-id>.json
ingress:
    - hostname: kuldvillak.example.com
      service: http://caddy:80
    - service: http_status:404
```

`systemctl cat cloudflared | grep ExecStart` settles which you have: a
`--token` means remotely managed, and that file does not exist.

### The reverse proxy

Caddy in a container, terminating TLS itself with a real certificate over the
Cloudflare DNS-01 challenge, so the hop from the edge to the origin is
encrypted rather than trusted:

```caddy
(cf) {
    tls {
        dns cloudflare {env.CF_API_TOKEN}
    }
}

kuldvillak.example.com {
    import cf
    reverse_proxy host.docker.internal:3000
}
```

```yaml
# docker-compose.yml
caddy:
    build: . # caddy-dns/cloudflare is a custom build
    environment:
        CF_API_TOKEN: ${CF_API_TOKEN}
    networks: [proxy]
    extra_hosts:
        - "host.docker.internal:host-gateway" # Linux: reach the host
```

Caddy v2 proxies WebSocket upgrades automatically; there is nothing to add for
Socket.IO. A Caddy running directly on the host is simpler still -- a bare
`reverse_proxy 127.0.0.1:3000` -- and needs no `extra_hosts`, but then read the
next section carefully, because the two arrangements need different `HOST`
values.

### Where the app listens

`HOST` decides which interface the app binds, and the right answer depends
entirely on where the proxy is:

| the proxy is   | `HOST`                    |
| -------------- | ------------------------- |
| on the host    | `127.0.0.1`               |
| in a container | the Docker bridge gateway |

A containerised proxy reaches the host through `host-gateway`, which on Linux
is the default bridge's gateway -- usually `172.17.0.1`, confirmed with
`ip -4 addr show docker0`. A server bound to `127.0.0.1` is invisible from
inside a container, so this is the one setting where copying the wrong line
leaves the tunnel returning 502 with nothing obviously wrong anywhere.

That address is not guaranteed. If Docker's default address pool is ever
reconfigured, the bridge moves, and a service bound to the old address fails to
start at boot rather than at the moment you change it.

**Binding to the bridge reaches further than binding to loopback**: every
container on the host can then talk to the app directly, not only the proxy.
That is acceptable here precisely because the app authenticates every request
itself -- reaching it directly gets you the sign-in page and nothing else.
It would _not_ have been acceptable under Cloudflare Access, where the gate
lived at the edge and anything that got past it was already inside.

**systemd unit** (`/etc/systemd/system/kuldvillak.service`)

```ini
[Unit]
Description=Kuldvillak
After=network-online.target
Wants=network-online.target

[Service]
WorkingDirectory=/srv/kuldvillak
Environment=NODE_ENV=production
Environment=PORT=3000
Environment=HOST=127.0.0.1    # 172.17.0.1 if the proxy is a container
Environment=DATABASE_PATH=/var/lib/kuldvillak/kuldvillak.db
Environment=PUBLIC_URL=https://kuldvillak.example.com
Environment=OIDC_ISSUER=https://accounts.google.com
Environment=OIDC_CLIENT_ID=<client id>
Environment=AUTH_ALLOWED_EMAILS_FILE=/etc/kuldvillak/allowed-emails
# OIDC_CLIENT_SECRET lives here, root-owned and mode 600 -- see below.
EnvironmentFile=/etc/kuldvillak.env
ExecStart=/usr/local/bin/node --enable-source-maps /srv/kuldvillak/index.js
Restart=always
RestartSec=2
User=kuldvillak
Group=kuldvillak

# Creates /var/lib/kuldvillak, hands it to the service user, and makes it the
# one writable path. Everything else the server can reach is read-only.
StateDirectory=kuldvillak
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes

[Install]
WantedBy=multi-user.target
```

### The service user

Every hardening line above constrains a _user_, so running this as root would
leave most of them decorative. The unit runs as `kuldvillak`, which owns a
process and nothing else.

| path                             | owned by      | the service needs |
| -------------------------------- | ------------- | ----------------- |
| `/srv/kuldvillak`                | root (deploy) | read only         |
| `/var/lib/kuldvillak`            | `kuldvillak`  | read + write      |
| `/etc/kuldvillak/allowed-emails` | root, 644     | read              |
| `/etc/kuldvillak.env`            | root, 600     | nothing           |

The deploy directory stays owned by whoever runs `pnpm install --prod`. The
service can execute its own code but not rewrite it, which is what
`ProtectSystem=strict` with a single writable state directory is claiming.

**`StateDirectory=` rather than `ReadWritePaths=`.** They look interchangeable
and are not, and the difference is a first boot that does not work.

Neither option creates anything. `createDb` does try -- it `mkdir`s the
database's parent -- but `ProtectSystem=strict` leaves `/var/lib` read-only
except for the paths granted back, and a path granted back does not spring into
existence, so the `mkdir` is denied. On top of that, `ReadWritePaths=` on a
missing path is itself an error: systemd offers a `-` prefix specifically to
make a missing path non-fatal, which is only meaningful because the default is
not.

`StateDirectory=kuldvillak` creates `/var/lib/kuldvillak`, chowns it to the
service user, and makes it writable, so there is nothing to remember and
nothing to get wrong.

Keeping `ReadWritePaths=/var/lib/kuldvillak` alongside it is harmless but says
nothing: by the time it is evaluated the directory exists, because
`StateDirectory=` just made it.

**Keep `OIDC_CLIENT_SECRET` out of the unit file.** Unit files are
world-readable; put it in a root-owned file instead and pull it in with
`EnvironmentFile=/etc/kuldvillak.env` (mode 600).

Mode 600 owned by root is right even though the service runs as `kuldvillak`:
`EnvironmentFile=` is read by systemd itself, as PID 1, before it drops
privileges. The service user never opens that file and does not need to. It is
worth knowing before loosening the permissions to fix a problem that is not
there.

`DynamicUser=yes` would avoid the `useradd` entirely and is a good fit for a
stateless service. Not for this one: the UID changes between runs, and the whole
state here is a SQLite file plus the `-wal` and `-shm` sidecars that have to stay
accessible across restarts. A fixed UID is one less thing to suspect when a
database will not open.

**`ExecStart` must be an absolute path to a real `node`.** A unit does not
inherit your login shell's environment, so its `PATH` is roughly
`/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin` and nothing
else. Anything installed by a version manager — nvm, fnm, asdf, corepack — sits
in your home directory and is simply invisible here. An `ExecStart` that reads
`/usr/bin/env pnpm start` works every time you try it by hand and then fails on
the next reboot. Install Node system-wide on the server and point at it
directly; `systemctl show -p Environment kuldvillak` tells you what the service
actually got.

**`HOST`** is the one line to check against your own setup rather than copy --
see [Where the app listens](#where-the-app-listens). The default with `HOST`
unset is every interface, which is more than any of these arrangements needs.

### Things to know about Cloudflare in front of a game

- **100-second idle timeout.** Cloudflare closes a proxied WebSocket after 100s with
  no traffic in either direction (Free/Pro; Business/Enterprise allow up to 600s).
  Socket.IO's default 25s heartbeat stays well inside it, which is handled for you —
  but do not disable the heartbeat, and remember this if you ever swap to raw `ws`.
- Confirm **WebSockets** are enabled under Network in the Cloudflare dashboard (on by
  default).
- Add a **cache rule bypassing `/socket.io/*` and `/api/*`**. Vite emits hash-named
  assets, so the rest of the build can be cached hard while `index.html` stays
  uncached. `/api/*` matters more now that sign-in lives there: a cached redirect
  carrying somebody's `Set-Cookie` would be a very bad day.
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

## The clock

A board either plays against a clock or does not, the same way it either has a
second round or does not. Switching it off returns the game to a purely
host-paced one, and nothing else changes.

Three windows, all in seconds and all authored on the board:

| Window       | Default | Starts when                |
| ------------ | ------- | -------------------------- |
| Buzz         | 5       | the host opens the buzzers |
| Answer       | 5       | someone takes the lock     |
| Final answer | 30      | the final clue appears     |

**The buzzers do not open with the clue.** The host puts the clue up, reads it
aloud, then presses _Nupud vabaks_. Starting the window at clue-open would
charge the players for the time the host spends reading, and would punish a
long clue more than a short one. This is what the light does on the show. On an
untimed board there is no window to start, so the buzzers open with the clue
exactly as they always did.

**Running out of answer time counts as a wrong answer** -- the clue's value is
lost and the player is locked out of it. If it did not, buzzing instantly and
saying nothing would be the strongest move on the board. Running out of buzz
time costs nobody anything: the buzzers simply close and the host is told
nobody rang in, leaving them to reveal the answer, re-open the buzzers, or move
on. After any wrong answer the remaining players get a fresh window without the
host having to do anything, since the clue has already been read.

**The server owns every clock.** Clients receive how much is left at the
instant a snapshot was built, never a deadline to count towards, and every
snapshot resets the local countdown. So a phone with a slow connection, a
throttled tab or a badly set system clock loses some of the animation and none
of its time. Nothing on screen decides when a window closes.

**Phones send the final answer as it is typed**, not only when the button is
pressed, because otherwise the clock would close the window on the server while
a perfectly good answer sat unsent in an input.

A restart brings a room back with the buzzers shut and no window running:
everyone was disconnected while the process was down, so whatever was left of a
five-second countdown is not time anybody actually had.

## Next milestones

- Optional RTT-compensated buzz timing for players on uneven connections
