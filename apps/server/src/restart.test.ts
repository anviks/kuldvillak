import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { io as connect, type Socket } from "socket.io-client";
import type { GameState } from "@kuldvillak/shared";
import type { Authenticator } from "./auth";
import { buildServer, type BuiltServer } from "./index";

const testAuth: Authenticator = async (headers) => {
    const raw = headers["x-test-user"];
    const email = Array.isArray(raw) ? raw[0] : raw;
    return email ? { email } : null;
};
const HOST_USER = "host@example.com";

/**
 * A restart needs a real file: the whole question is what survives when the
 * process holding the rooms in memory goes away.
 */
let dir: string;
let dbUrl: string;
let server: BuiltServer;
let url: string;
const sockets: Socket[] = [];

async function start() {
    server = await buildServer({
        databaseUrl: dbUrl,
        authenticator: testAuth,
    });
    await server.app.listen({ port: 0, host: "127.0.0.1" });
    const address = server.app.server.address();
    if (!address || typeof address === "string") throw new Error("no address");
    url = `http://127.0.0.1:${address.port}`;
}

/** Closes the process and brings a fresh one up on the same database. */
async function restart() {
    for (const socket of sockets.splice(0)) socket.disconnect();
    await server.close();
    await start();
}

beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "kuldvillak-restart-"));
    dbUrl = `pglite://${join(dir, "pg")}`;
    await start();
});

afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.disconnect();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
});

/** The host opens the buzzers; on a timed board that is a step of its own. */
const arm = (host: { ask: (event: string) => Promise<unknown> }) =>
    host.ask("armBuzzers");

function open(asUser?: string): Promise<{
    socket: Socket;
    ask: <T = any>(event: string, payload?: unknown) => Promise<T>;
    until: (match: (s: GameState) => boolean) => Promise<GameState>;
    buzz: () => void;
}> {
    return new Promise((resolve) => {
        const socket = connect(url, {
            transports: ["websocket"],
            forceNew: true,
            extraHeaders: asUser ? { "x-test-user": asUser } : undefined,
        });
        sockets.push(socket);
        let latest: GameState | undefined;
        const waiters: {
            match: (s: GameState) => boolean;
            resolve: (s: GameState) => void;
        }[] = [];
        socket.on("state", (state: GameState) => {
            latest = state;
            for (const w of waiters.splice(0)) {
                if (w.match(state)) w.resolve(state);
                else waiters.push(w);
            }
        });
        socket.on("connect", () =>
            resolve({
                socket,
                ask: (event, payload) =>
                    new Promise((res) => {
                        if (payload === undefined) socket.emit(event, res);
                        else socket.emit(event, payload, res);
                    }),
                until: (match) =>
                    new Promise((res, rej) => {
                        if (latest && match(latest)) return res(latest);
                        const timer = setTimeout(
                            () => rej(new Error("timed out")),
                            2000,
                        );
                        waiters.push({
                            match,
                            resolve: (s) => {
                                clearTimeout(timer);
                                res(s);
                            },
                        });
                    }),
                buzz: () => socket.emit("buzz"),
            }),
        );
    });
}

/** A game with one clue already won, so there is a score worth keeping. */
async function gameInProgress() {
    const host = await open(HOST_USER);
    const created = await host.ask("createRoom", {
        boardId: server.demoBoardId,
    });
    const player = await open();
    const joined = await player.ask("joinRoom", {
        code: created.code,
        name: "Mari",
    });

    await host.ask("startGame");
    const board = await host.until((s) => s.phase === "board");
    const clueId = board.categories[0]!.clues[0]!.id;

    await host.ask("openClue", { clueId });
    await arm(host);
    player.buzz();
    await host.until((s) => s.phase === "locked");
    await host.ask("award", { correct: true });
    await host.until((s) => s.phase === "board");

    return { code: created.code, hostToken: created.hostToken, joined, clueId };
}

describe("surviving a restart", () => {
    it("keeps the room, its scores and its played clues", async () => {
        const { code, hostToken, clueId } = await gameInProgress();
        await restart();

        const host = await open(HOST_USER);
        const res = await host.ask("hostRejoin", { code, hostToken });
        expect(res.ok).toBe(true);

        const state = await host.until((s) => s.code === code);
        expect(state.players[0]!.score).toBe(100);
        expect(state.categories[0]!.clues[0]!.used).toBe(true);
        expect(state.categories[0]!.clues[0]!.id).toBe(clueId);
        expect(state.phase).toBe("board");
    });

    it("lets a player return to their own seat and score", async () => {
        const { code, joined } = await gameInProgress();
        await restart();

        const player = await open();
        const res = await player.ask("rejoin", {
            code,
            playerId: joined.playerId,
            token: joined.token,
        });
        expect(res.ok).toBe(true);

        const state = await player.until((s) =>
            s.players.some((p) => p.id === joined.playerId && p.connected),
        );
        expect(state.players.find((p) => p.id === joined.playerId)!.score).toBe(
            100,
        );
    });

    it("keeps whose turn it is to pick", async () => {
        const { code, hostToken, joined } = await gameInProgress();
        await restart();

        const host = await open(HOST_USER);
        await host.ask("hostRejoin", { code, hostToken });
        const state = await host.until((s) => s.code === code);
        expect(state.control).toBe(joined.playerId);
    });

    it("releases a buzzer lock rather than restoring it", async () => {
        const host = await open(HOST_USER);
        const created = await host.ask("createRoom", {
            boardId: server.demoBoardId,
        });
        const player = await open();
        await player.ask("joinRoom", { code: created.code, name: "Mari" });
        await host.ask("startGame");
        const board = await host.until((s) => s.phase === "board");

        await host.ask("openClue", {
            clueId: board.categories[0]!.clues[0]!.id,
        });
        await arm(host);
        player.buzz();
        await host.until((s) => s.phase === "locked");

        await restart();

        const back = await open(HOST_USER);
        await back.ask("hostRejoin", {
            code: created.code,
            hostToken: created.hostToken,
        });
        const state = await back.until((s) => s.code === created.code);

        // Players come back at different moments, so whoever held the lock did
        // not win a race the others could still have entered. The clue stays
        // open so the room keeps its place.
        expect(state.phase).toBe("clueOpen");
        expect(state.lockedBy).toBeNull();
        expect(state.activeClue).not.toBeNull();
    });

    it("comes back with the buzzers shut rather than mid-countdown", async () => {
        const host = await open(HOST_USER);
        const created = await host.ask("createRoom", {
            boardId: server.demoBoardId,
        });
        const player = await open();
        await player.ask("joinRoom", { code: created.code, name: "Mari" });
        await host.ask("startGame");
        const board = await host.until((s) => s.phase === "board");

        await host.ask("openClue", {
            clueId: board.categories[0]!.clues[0]!.id,
        });
        await arm(host);
        await host.until((s) => s.armed);

        await restart();

        const back = await open(HOST_USER);
        await back.ask("hostRejoin", {
            code: created.code,
            hostToken: created.hostToken,
        });
        const state = await back.until((s) => s.code === created.code);

        // Everyone was disconnected while the process was down, so what was
        // left of the window is not time anybody actually had. The host reads
        // the clue again and opens the buzzers again.
        expect(state.phase).toBe("clueOpen");
        expect(state.armed).toBe(false);
        expect(state.timer).toBeNull();
        expect(state.activeClue).not.toBeNull();
    });

    it("shows returning players as away until they actually return", async () => {
        const { code, hostToken } = await gameInProgress();
        await restart();

        const host = await open(HOST_USER);
        await host.ask("hostRejoin", { code, hostToken });
        const state = await host.until((s) => s.code === code);
        expect(state.players).toHaveLength(1);
        expect(state.players[0]!.connected).toBe(false);
    });
});
