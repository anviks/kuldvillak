import "./instrument";
import { existsSync } from "node:fs";
import * as Sentry from "@sentry/node";
import { sql } from "drizzle-orm";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import { Server } from "socket.io";
import type { DefaultEventsMap } from "socket.io";
import { DEMO_BOARD_ID } from "@kuldvillak/shared";
import type {
    ClientToServerEvents,
    ServerToClientEvents,
} from "@kuldvillak/shared";
import { devAuth, sessionAuth, type Authenticator } from "./auth";
import { DEFAULT_DATABASE_URL, WEB_DIST } from "./paths";
import { createDb, type Database, type Db } from "./db";
import { emailAllowList, fileAllowList, type AllowList } from "./allowlist";
import { OidcClient, type OidcConfig } from "./oidc";
import { registerAuthRoutes } from "./routes/auth";
import { sweepExpired } from "./sessions";
import { getBoard, getBoardOwner, reseedSampleBoard } from "./boards-repo";
import { registerBoardRoutes } from "./routes/boards";
import { registerHandlers, type SocketData } from "./handlers";
import { deleteRoom, loadRooms, saveSnapshot } from "./rooms-store";
import { RoomRegistry } from "./rooms";
import { createWriteQueue } from "./write-queue";

/** The identity provider from the environment, or null if none is configured. */
function resolveOidc(): OidcConfig | null {
    const issuer = process.env.OIDC_ISSUER;
    const clientId = process.env.OIDC_CLIENT_ID;
    const clientSecret = process.env.OIDC_CLIENT_SECRET;
    const publicUrl = process.env.PUBLIC_URL;
    if (!issuer || !clientId || !clientSecret || !publicUrl) return null;

    return {
        issuer,
        clientId,
        clientSecret,
        // Must match the redirect URI registered with the provider exactly.
        redirectUri: new URL("/api/auth/callback", publicUrl).toString(),
    };
}

/**
 * A file when one is configured, the environment otherwise.
 *
 * The file is the better of the two for a running server: adding somebody is a
 * line and a save, where an environment variable means editing the unit and
 * restarting -- and a restart drops every live socket mid-game.
 */
function resolveAllowList(opts: { allowedEmails?: string[] }): AllowList {
    if (opts.allowedEmails) return emailAllowList(opts.allowedEmails.join(","));

    const path = process.env.AUTH_ALLOWED_EMAILS_FILE;
    if (path) return fileAllowList(path);
    return emailAllowList(process.env.AUTH_ALLOWED_EMAILS);
}

/**
 * Real sign-in when a provider is configured, the development stand-in
 * otherwise -- but never the stand-in in production, where a missing
 * configuration would silently treat every visitor as a signed-in user.
 * Failing to boot is the only safe response to that.
 */
function resolveAuth(
    db: Db,
    opts: { oidc?: OidcConfig; allowedEmails?: string[] },
): {
    auth: Authenticator;
    client: OidcClient | null;
    isAllowed: (email: string) => boolean;
} {
    const config = opts.oidc ?? resolveOidc();
    const allowList = resolveAllowList(opts);
    const isAllowed = (email: string) => allowList.allows(email);

    if (config) {
        // A provider with nobody allowed through it locks the owner out of
        // their own boards, which is worth saying now rather than at 3am.
        if (allowList.size === 0) {
            throw new Error(
                `Refusing to start: the allowlist (${allowList.source}) is empty, ` +
                    "so nobody could sign in.",
            );
        }
        return {
            auth: sessionAuth(db, allowList),
            client: new OidcClient(config),
            isAllowed,
        };
    }

    if (process.env.NODE_ENV === "production") {
        throw new Error(
            "Refusing to start: OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET and PUBLIC_URL " +
                "must be set in production. Without them every visitor would be treated as signed in.",
        );
    }
    return { auth: devAuth(), client: null, isAllowed };
}

export interface BuiltServer {
    // FastifyInstance rather than ReturnType<typeof Fastify>: the latter
    // resolves through an overloaded signature and loses the typing on
    // inject(), which silently degrades every test assertion to `any`.
    app: FastifyInstance;
    io: Server<
        ClientToServerEvents,
        ServerToClientEvents,
        DefaultEventsMap,
        SocketData
    >;
    registry: RoomRegistry;
    /** Seeded on first run so a fresh clone is playable without authoring. */
    demoBoardId: string;
    close: () => Promise<void>;
}

export async function buildServer(
    opts: {
        logger?: boolean;
        databaseUrl?: string;
        /** Injected by tests so identities can be controlled directly. */
        authenticator?: Authenticator;
        /** Injected by tests, which stand up their own identity provider. */
        oidc?: OidcConfig;
        allowedEmails?: string[];
        /**
         * An already-open database to use instead of connecting.
         *
         * Tests share one per file. Postgres is a real server even when it is
         * PGlite running in-process, and starting one per test costs seconds
         * each; sharing one and emptying it between tests costs milliseconds.
         * An injected database is not closed here, because this did not open it.
         */
        database?: Database;
    } = {},
): Promise<BuiltServer> {
    const app = Fastify({ logger: opts.logger ?? false });
    Sentry.setupFastifyErrorHandler(app);
    const registry = new RoomRegistry();
    // The queue swallows its errors, so they never reach Sentry on their own.
    const writes = createWriteQueue((error, code) => {
        app.log.error({ err: error, code }, "failed to save room");
        Sentry.captureException(error);
    });
    const database =
        opts.database ??
        (await createDb(
            opts.databaseUrl ??
                process.env.DATABASE_URL ??
                DEFAULT_DATABASE_URL,
        ));
    const db = database.db;
    const closeDb = opts.database ? async () => {} : database.close;
    const demoBoardId = await reseedSampleBoard(db);

    const resolved = resolveAuth(db, opts);
    const auth = opts.authenticator ?? resolved.auth;
    // Left over from a previous run, and nobody is coming back for them.
    await sweepExpired(db);

    app.get("/health", async () => ({ ok: true, rooms: registry.size }));
    app.get("/health/ready", async (request, reply) => {
        try {
            await db.execute(sql`select 1`);
            return { ok: true };
        } catch (error) {
            request.log.error({ err: error }, "database not ready");
            return reply.code(503).send({ ok: false });
        }
    });
    registerAuthRoutes(app, db, {
        client: resolved.client,
        isAllowed: resolved.isAllowed,
        // A cookie marked Secure is never sent over the plain HTTP the dev
        // server speaks, so it would simply vanish.
        secureCookies: process.env.NODE_ENV === "production",
    });
    registerBoardRoutes(app, db, auth);

    // In production the API and the built Vue app are one origin behind one
    // hostname, so there is no CORS to configure and no second process to run.
    if (existsSync(WEB_DIST)) {
        await app.register(fastifyStatic, { root: WEB_DIST });
        app.setNotFoundHandler((request, reply) => {
            const isApi =
                request.url.startsWith("/api") ||
                request.url.startsWith("/socket.io");
            if (request.raw.method !== "GET" || isApi) {
                return reply.code(404).send({ error: "Not found" });
            }
            return reply.sendFile("index.html");
        });
    }

    const io = new Server<
        ClientToServerEvents,
        ServerToClientEvents,
        DefaultEventsMap,
        SocketData
    >(app.server, {
        // Default pingInterval is 25s, comfortably inside Cloudflare's 100s
        // idle cutoff for proxied WebSockets. Do not disable the heartbeat.
        serveClient: false,
        cors:
            process.env.NODE_ENV === "production"
                ? undefined
                : { origin: true },
    });

    // Games outlive the process that was running them: a deploy or a reboot
    // mid-game would otherwise cost everyone their scores and their room code.
    for (const room of await loadRooms(db)) registry.adopt(room);
    registry.onEvict = (code) => deleteRoom(db, code);

    // Identity is resolved once per connection rather than per event. Players
    // connect without one and must keep working: only hosting needs a user.
    io.use(async (socket, next) => {
        socket.data.identity = await auth(socket.handshake.headers);
        next();
    });

    // Rooms are snapshots of a board taken at creation, so later edits to the
    // board cannot mutate a game already in progress.
    registerHandlers(
        io,
        registry,
        async (boardId, email) => {
            const owner = await getBoardOwner(db, boardId);
            if (!owner) return null;
            // Your own board, or the sample specifically -- an orphaned board is
            // not up for grabs.
            const allowed =
                owner.ownerId === email || boardId === DEMO_BOARD_ID;
            if (!allowed) return null;
            return getBoard(db, boardId);
        },
        // Failures are reported by the queue rather than raised here: the room
        // in memory is the game, and a snapshot that did not land costs a
        // restart its place, not the players theirs.
        (code, snapshot) => saveSnapshot(db, code, snapshot),
        writes,
    );
    registry.startSweeper();

    return {
        app,
        io,
        registry,
        demoBoardId,
        close: async () => {
            // Writes are queued rather than awaited by the handlers, so a
            // shutdown that does not drain them loses whatever was still in
            // flight -- which on a deploy is the most recent thing that
            // happened in every live game.
            await writes.drain();
            registry.stopSweeper();
            registry.clear();
            await io.close();
            await app.close();
            await closeDb();
        },
    };
}

// Only listen when run directly, so tests can import buildServer freely.
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
    const port = Number(process.env.PORT ?? 3000);
    const host = process.env.HOST ?? "0.0.0.0";
    const { app } = await buildServer({ logger: true });
    await app.listen({ port, host });
    app.log.info(`kuldvillak server listening on http://${host}:${port}`);
}
