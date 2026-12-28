# Kuldvillak

A JeopardyLabs-style quiz game where **players buzz in from their own phones**.
Host runs the board on a laptop, the projector shows a read-only screen, and everyone
else joins by scanning a QR code.

Boards are authored in a browser editor, owned by a signed-in user and stored in
Postgres. A game runs across three surfaces: the host console, a shared screen, and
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

The database is **Postgres**, reached through `DATABASE_URL`. Tests pass
`memory://`, which runs [PGlite](https://pglite.dev) -- genuinely Postgres,
compiled to WebAssembly and running in-process, so every test gets a real
database of its own with the behaviour it is deployed against, and none of it
needs a container to run. `pglite://<dir>` is the same thing on disk, for the
handful of tests that close a database and open it again.

### Migrations

`src/db/schema.ts` is the source of truth. Change it, then:

```bash
pnpm --filter @kuldvillak/server db:generate   # diff schema.ts -> drizzle/NNNN_*.sql
pnpm --filter @kuldvillak/server db:check      # collisions between branches
```

Migrations are applied on startup and recorded in `__drizzle_migrations`, so
each runs exactly once, in order.

This used to come with a serious warning, and the warning is the reason the
database is Postgres. SQLite cannot alter a column in place, so drizzle changed
one by building a new table, copying, dropping the old and renaming -- and with
foreign keys enforced, that `DROP` performed an implicit `DELETE FROM` which
cascaded. Changing a column default on `boards` emptied 45 categories and 230
clues out of a real database. It needed a pragma set outside any transaction, a
`foreign_key_check` afterwards, and a regression test, to be safe.

None of that is expressible here. `ALTER TABLE ... SET DEFAULT` is a catalogue
update: no new table, no copy, no drop, nothing to cascade.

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
AUTH_ALLOWED_EMAILS=you@example.com,friend@example.com
AUTH_ALLOWED_EMAILS_FILE=/etc/kuldvillak/allowed-emails   # or a file; takes precedence
```

Register `https://<your host>/api/auth/callback` as the redirect URI with the
provider; it has to match exactly.

### Publishing the Google app

Google's OAuth client starts in **Testing**, where only accounts listed as test
users can sign in at all. Publishing it removes that list; the allowlist here is
what decides who gets in either way, so the only thing publishing changes is
whose sign-in fails with our message rather than Google's.

Publishing requires an app home page, a privacy policy link and a terms link on
a domain verified in Search Console. Those pages are `apps/web/public/`:
`privacy.html` and `terms.html`, with `.en.html` alongside each and `legal.css`
shared between them. They are static files copied verbatim into the build, so
they are served with no session and no build step between editing and shipping
— and they describe what this app actually stores, so a change to the schema or
the retention rules is a change to them too.

The consent screen only ever needs the two non-sensitive scopes this flow asks
for (`openid email`), so publishing takes no verification review. **Do not
upload an app logo**: that alone puts the app into brand verification and days
of waiting.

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

It comes from one of two places:

- **`AUTH_ALLOWED_EMAILS`**, comma-separated. This is what production uses: the
  list lives in the server's secrets, and changing it restarts the app. Rooms
  are restored from Postgres on boot and clients reconnect on their own, so a
  restart mid-game costs a few seconds rather than the game.
- **`AUTH_ALLOWED_EMAILS_FILE`**, one address per line, `#` comments allowed.
  It is re-read whenever it changes, so there is no restart at all. In a
  container, mount the directory holding it, not the file: bind-mounting a
  single file binds an inode, and editors save by writing a new file and
  renaming over the old one, so the container would keep reading the original.

```
# the people who host
you@example.com
friend@example.com   # joined for the christmas quiz
```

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
  speed but written to the database on every state change, and restored on boot, so a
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

## Deployment (an image, run by the server)

```
phone ──TLS──▶ Cloudflare edge ──▶ cloudflared ──▶ Caddy ──▶ kuldvillak:3000
                                   (token)         (TLS)     (proxy network)
```

This repository produces an image; how and where it runs is the server's
business, declared in the server's own NixOS configuration alongside Caddy,
the tunnel and Postgres.

A release is a git tag. Pushing one builds `ghcr.io/anviks/kuldvillak:<tag>`
(`.github/workflows/image.yml`):

```bash
git tag v1.2.0 && git push origin v1.2.0
```

**Deploying is pinning that tag** in the server's config and rebuilding it, so
the server's config history says what is live and since when. Treat tags as
immutable: moving one rebuilds the image under the same name, and the server
would not notice it had changed.

### Why an image

Before this, a deploy was: build here, `scp` the `dist` folder, run
`pnpm install --prod` there, and then argue with file permissions. The argument
was structural. That directory held `node_modules` written by _you_ over SSH,
read at runtime by a _different_ user, on a filesystem whose modes came from
somewhere else entirely -- three parties with opinions about one directory.

An image removes the directory from the question. The server holds no
`node_modules`, no compiler, no pnpm, no Node and no checkout of this
repository. It also decouples the app from the server's Node: the Postgres
driver is plain JavaScript, so nothing in the image is compiled against a
particular ABI or libc.

### What the image expects

`pnpm build` produces `apps/server/dist` -- the bundled server, the migrations,
the built Vue app, and a manifest of runtime dependencies pinned to the exact
versions installed at build time. The image build installs that manifest and
keeps the result; the lockfile does not travel with it, so without pinning a
build could resolve something that was never tested.

The environment it needs is listed in `.env.example`: `DATABASE_URL`,
`PUBLIC_URL`, the three `OIDC_*` values and `AUTH_ALLOWED_EMAILS`. It mounts
nothing from the host.

- **It runs with a read-only root filesystem**, a tmpfs on `/tmp`, every
  capability dropped and `no-new-privileges`. The app writes nothing to its
  own filesystem; its state lives in Postgres. If the container ever refuses
  to start, the read-only root is the first thing to suspect.
- **It retries the database on boot** for up to 30 seconds rather than trusting
  start-up ordering. "Started" is not "ready" -- Postgres runs recovery before
  it listens.
- **`HOST=0.0.0.0` inside the container**, which sounds worse than it is: the
  network namespace is the boundary, the container publishes no ports, and
  Caddy reaches it by name over the `proxy` network.
- **`/health`** answers while the process is up, and is what the image's
  `HEALTHCHECK` asks. **`/health/ready`** also queries Postgres and returns 503
  without it; that is the one for uptime monitoring.

### Rolling back

Pin the previous tag and rebuild the server. Every release keeps its image, so
any of them can be put back.

A migration that has already run is not undone by going back to the image
before it -- schema changes need their own reversal, which is the usual reason
to prefer additive ones.

### The tunnel

The tunnel is remotely managed: it runs from a token, and which hostname maps
to which service is the "Public Hostname" tab in Cloudflare's Zero Trust
dashboard. Nothing on the server will tell you where `kuldvillak.viks.dev`
points, so if requests are not arriving, that tab is the first place to look.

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
| Buzz         | 10      | the host opens the buzzers |
| Answer       | 10      | someone takes the lock     |
| Final answer | 60      | the final clue appears     |

Those defaults live in `DEFAULT_TIMERS` in `packages/shared`, and only there.
The `boards` columns carry defaults as well, but they are what boards created
before timers existed were given -- `createBoard` writes the shared values
explicitly, so changing the pacing is an edit to one constant rather than a
schema change and a table rebuild.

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
