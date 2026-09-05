import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import { Server } from "socket.io";
import type {
    ClientToServerEvents,
    ServerToClientEvents,
} from "@kuldvillak/shared";
import { createDb } from "./db";
import { ensureDemoBoard, getBoard } from "./boards-repo";
import { registerBoardRoutes } from "./routes/boards";
import { registerHandlers } from "./handlers";
import { RoomRegistry } from "./rooms";

const here = dirname(fileURLToPath(import.meta.url));
const WEB_DIST = join(here, "../../web/dist");
const DEFAULT_DB_PATH = join(here, "../data/kuldvillak.db");

export interface BuiltServer {
    // FastifyInstance rather than ReturnType<typeof Fastify>: the latter
    // resolves through an overloaded signature and loses the typing on
    // inject(), which silently degrades every test assertion to `any`.
    app: FastifyInstance;
    io: Server<ClientToServerEvents, ServerToClientEvents>;
    registry: RoomRegistry;
    /** Seeded on first run so a fresh clone is playable without authoring. */
    demoBoardId: string;
    close: () => Promise<void>;
}

export async function buildServer(
    opts: { logger?: boolean; databasePath?: string } = {},
): Promise<BuiltServer> {
    const app = Fastify({ logger: opts.logger ?? false });
    const registry = new RoomRegistry();
    const { db, sqlite } = createDb(
        opts.databasePath ?? process.env.DATABASE_PATH ?? DEFAULT_DB_PATH,
    );
    const demoBoardId = ensureDemoBoard(db);

    app.get("/health", async () => ({ ok: true, rooms: registry.size }));
    registerBoardRoutes(app, db);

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

    const io = new Server<ClientToServerEvents, ServerToClientEvents>(
        app.server,
        {
            // Default pingInterval is 25s, comfortably inside Cloudflare's 100s
            // idle cutoff for proxied WebSockets. Do not disable the heartbeat.
            serveClient: false,
            cors:
                process.env.NODE_ENV === "production"
                    ? undefined
                    : { origin: true },
        },
    );

    // Rooms are snapshots of a board taken at creation, so later edits to the
    // board cannot mutate a game already in progress.
    registerHandlers(io, registry, (boardId) => getBoard(db, boardId));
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
