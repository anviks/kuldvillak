import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { Server } from "socket.io";
import type {
    ClientToServerEvents,
    ServerToClientEvents,
} from "@kuldvillak/shared";
import { PLACEHOLDER_BOARD } from "./board-fixture";
import { registerHandlers } from "./handlers";
import { RoomRegistry } from "./rooms";

const here = dirname(fileURLToPath(import.meta.url));
const WEB_DIST = join(here, "../../web/dist");

export interface BuiltServer {
    app: ReturnType<typeof Fastify>;
    io: Server<ClientToServerEvents, ServerToClientEvents>;
    registry: RoomRegistry;
    close: () => Promise<void>;
}

export async function buildServer(
    opts: { logger?: boolean } = {},
): Promise<BuiltServer> {
    const app = Fastify({ logger: opts.logger ?? false });
    const registry = new RoomRegistry();

    app.get("/health", async () => ({ ok: true, rooms: registry.size }));

    // In production the API and the built Vue app are one origin behind one
    // hostname, so there is no CORS to configure and no second process to run.
    if (existsSync(WEB_DIST)) {
        await app.register(fastifyStatic, { root: WEB_DIST });
        app.setNotFoundHandler((request, reply) => {
            if (
                request.raw.method !== "GET" ||
                request.url.startsWith("/socket.io")
            ) {
                return reply.code(404).send({ error: "Not found" });
            }
            return reply.sendFile("index.html");
        });
    }

    const io = new Server<ClientToServerEvents, ServerToClientEvents>(
        app.server,
        {
            // Default pingInterval is 25s, comfortably inside Cloudflare's 100s idle
            // cutoff for proxied WebSockets. Do not disable the heartbeat.
            serveClient: false,
            cors:
                process.env.NODE_ENV === "production"
                    ? undefined
                    : { origin: true },
        },
    );

    registerHandlers(io, registry, PLACEHOLDER_BOARD);
    registry.startSweeper();

    return {
        app,
        io,
        registry,
        close: async () => {
            registry.stopSweeper();
            registry.clear();
            await io.close();
            await app.close();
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
