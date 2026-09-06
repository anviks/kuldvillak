import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import { Server } from "socket.io";
import type { DefaultEventsMap } from "socket.io";
import { DEMO_BOARD_ID } from "@kuldvillak/shared";
import type {
    ClientToServerEvents,
    ServerToClientEvents,
} from "@kuldvillak/shared";
import { cloudflareAccessAuth, devAuth, type Authenticator } from "./auth";
import { createDb } from "./db";
import { getBoard, getBoardOwner, reseedSampleBoard } from "./boards-repo";
import { registerBoardRoutes } from "./routes/boards";
import { registerHandlers, type SocketData } from "./handlers";
import { deleteRoom, loadRooms, saveRoom } from "./rooms-store";
import { RoomRegistry } from "./rooms";

const here = dirname(fileURLToPath(import.meta.url));
const WEB_DIST = join(here, "../../web/dist");
const DEFAULT_DB_PATH = join(here, "../data/kuldvillak.db");

/**
 * Cloudflare Access when it is configured, the development stand-in otherwise
 * -- but never the stand-in in production, where a missing configuration would
 * silently treat every visitor as a signed-in user. Failing to boot is the
 * only safe response to that.
 */
function resolveAuthenticator(): Authenticator {
    const teamDomain = process.env.CF_ACCESS_TEAM_DOMAIN;
    const audience = process.env.CF_ACCESS_AUD;
    if (teamDomain && audience) {
        return cloudflareAccessAuth({ teamDomain, audience });
    }
    if (process.env.NODE_ENV === "production") {
        throw new Error(
            "Refusing to start: CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD must be set in production. " +
                "Without them every visitor would be treated as signed in.",
        );
    }
    return devAuth();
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
        databasePath?: string;
        /** Injected by tests so identities can be controlled directly. */
        authenticator?: Authenticator;
        /** Claims ownerless boards on start; see the migration notes. */
        initialOwnerEmail?: string;
    } = {},
): Promise<BuiltServer> {
    const app = Fastify({ logger: opts.logger ?? false });
    const registry = new RoomRegistry();
    const { db, sqlite } = createDb(
        opts.databasePath ?? process.env.DATABASE_PATH ?? DEFAULT_DB_PATH,
        {
            initialOwnerEmail:
                opts.initialOwnerEmail ?? process.env.INITIAL_OWNER_EMAIL,
        },
    );
    const demoBoardId = reseedSampleBoard(db);
    const auth = opts.authenticator ?? resolveAuthenticator();

    app.get("/health", async () => ({ ok: true, rooms: registry.size }));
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
    for (const room of loadRooms(db)) registry.adopt(room);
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
        (boardId, email) => {
            const owner = getBoardOwner(db, boardId);
            if (!owner) return null;
            // Your own board, or the sample specifically -- an orphaned board is
            // not up for grabs.
            const allowed =
                owner.ownerId === email || boardId === DEMO_BOARD_ID;
            if (!allowed) return null;
            return getBoard(db, boardId);
        },
        (room) => saveRoom(db, room),
    );
    registry.startSweeper();

    return {
        app,
        io,
        registry,
        demoBoardId,
        close: async () => {
            registry.stopSweeper();
            registry.clear();
            await io.close();
            await app.close();
            sqlite.close();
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
