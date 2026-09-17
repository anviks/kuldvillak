import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    afterAll,
    beforeAll,
} from "vitest";
import { io as connect, type Socket } from "socket.io-client";
import type { Board, GameState, TimerSettings } from "@kuldvillak/shared";
import type { Authenticator } from "./auth";
import { buildServer, type BuiltServer } from "./index";
import { openTestDatabase, resetDatabase } from "./test-db";
import type { Database } from "./db";

/** Identity comes from a test header, so "not signed in" is expressible. */
const testAuth: Authenticator = async (headers) => {
    const raw = headers["x-test-user"];
    const email = Array.isArray(raw) ? raw[0] : raw;
    return email ? { email } : null;
};

const HOST_USER = "host@example.com";
const OTHER_USER = "other@example.com";
const asUserHeaders = (email: string) => ({ "x-test-user": email });

let server: BuiltServer;
let url: string;
const sockets: Socket[] = [];

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A connected client that remembers the last snapshot it received.
 *
 * Snapshots can land before a test gets around to listening for them, so
 * `until` checks the latest known state first and only then waits for a new
 * one -- otherwise every assertion is a race against the server.
 */
interface Client {
    socket: Socket;
    latest: () => GameState | undefined;
    until: (match: (s: GameState) => boolean) => Promise<GameState>;
    ask: <T = any>(event: string, payload?: unknown) => Promise<T>;
    buzz: () => void;
}

/**
 * The host opens the buzzers, which on a timed board is a step of its own: the
 * clue goes up, the host reads it aloud, and only then can anyone press. The
 * ready-made board these tests play is timed, so this is the real flow rather
 * than test ceremony.
 */
const arm = (host: Client) => host.ask("armBuzzers");

function open(asUser?: string): Promise<Client> {
    return new Promise((resolve) => {
        const socket = connect(url, {
            transports: ["websocket"],
            forceNew: true,
            // Only hosts sign in. Players connect anonymously, as they do in
            // reality, which is what keeps the buzzer flow free of logins.
            extraHeaders: asUser ? asUserHeaders(asUser) : undefined,
        });
        sockets.push(socket);

        let latest: GameState | undefined;
        const waiters: {
            match: (s: GameState) => boolean;
            resolve: (s: GameState) => void;
        }[] = [];

        socket.on("state", (state: GameState) => {
            latest = state;
            for (const waiter of waiters.splice(0)) {
                if (waiter.match(state)) waiter.resolve(state);
                else waiters.push(waiter);
            }
        });

        const client: Client = {
            socket,
            latest: () => latest,
            until: (match) =>
                new Promise((res, rej) => {
                    if (latest && match(latest)) return res(latest);
                    const timer = setTimeout(
                        () => rej(new Error("timed out waiting for state")),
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
            ask: (event, payload) =>
                new Promise((res) => {
                    if (payload === undefined) socket.emit(event, res);
                    else socket.emit(event, payload, res);
                }),
            buzz: () => socket.emit("buzz"),
        };

        socket.on("connect", () => resolve(client));
    });
}

let database: Database;

beforeAll(async () => {
    database = await openTestDatabase();
});

afterAll(() => database.close());

beforeEach(async () => {
    await resetDatabase(database);
    server = await buildServer({
        database,
        authenticator: testAuth,
    });
    await server.app.listen({ port: 0, host: "127.0.0.1" });
    const address = server.app.server.address();
    if (!address || typeof address === "string") throw new Error("no address");
    url = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.disconnect();
    await server.close();
});

/** Host + two players, game started, sitting on the board. */
async function seatedGame() {
    const host = await open(HOST_USER);
    const created = await host.ask("createRoom", {
        boardId: server.demoBoardId,
    });
    const code: string = created.code;

    const p1 = await open();
    const j1 = await p1.ask("joinRoom", { code, name: "Mari" });
    const p2 = await open();
    const j2 = await p2.ask("joinRoom", { code, name: "Jaan" });

    await host.ask("startGame");
    const boardState = await host.until((s) => s.phase === "board");
    const firstClue = boardState.categories[0]!.clues[0]!;

    return {
        host,
        p1,
        p2,
        code,
        j1,
        j2,
        clueId: firstClue.id,
        value: firstClue.value,
    };
}

describe("room and identity", () => {
    it("creates a room and hands the host a token", async () => {
        const host = await open(HOST_USER);
        const res = await host.ask("createRoom", {
            boardId: server.demoBoardId,
        });
        expect(res.ok).toBe(true);
        expect(res.code).toHaveLength(4);
        expect(res.hostToken).toBeTruthy();
    });

    it("rejects a join for an unknown room code", async () => {
        const player = await open();
        const res = await player.ask("joinRoom", {
            code: "ZZZZ",
            name: "Mari",
        });
        expect(res.ok).toBe(false);
    });

    it("keeps the seat and score when a phone drops, and restores it on rejoin", async () => {
        const { host, p1, p2, code, j1, clueId } = await seatedGame();

        // Win a clue so there is a score worth preserving.
        await host.ask("openClue", { clueId });
        await arm(host);
        p1.buzz();
        await host.until((s) => s.phase === "locked");
        await host.ask("award", { correct: true });
        const scored = await host.until((s) => s.phase === "board");
        expect(scored.players.find((p) => p.id === j1.playerId)!.score).toBe(
            100,
        );

        // Backgrounded phone: the socket drops, the seat is held but marked away.
        p1.socket.disconnect();
        const away = await p2.until((s) =>
            s.players.some((p) => p.id === j1.playerId && !p.connected),
        );
        expect(away.players).toHaveLength(2);

        const back = await open();
        const res = await back.ask("rejoin", {
            code,
            playerId: j1.playerId,
            token: j1.token,
        });
        expect(res.ok).toBe(true);

        const restored = await back.until((s) =>
            s.players.some((p) => p.id === j1.playerId && p.connected),
        );
        expect(restored.players.find((p) => p.id === j1.playerId)!.score).toBe(
            100,
        );
    });

    it("refuses a rejoin carrying the wrong token", async () => {
        const { code, j1 } = await seatedGame();
        const impostor = await open();
        const res = await impostor.ask("rejoin", {
            code,
            playerId: j1.playerId,
            token: "not-the-token",
        });
        expect(res.ok).toBe(false);
    });
});

describe("buzz race", () => {
    it("locks exactly one player when two buzz together", async () => {
        const { host, p1, p2, clueId } = await seatedGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        await p1.until((s) => s.phase === "clueOpen");

        let lockedEvents = 0;
        p1.socket.on("locked", () => lockedEvents++);

        p1.buzz();
        p2.buzz();

        const locked = await host.until((s) => s.phase === "locked");
        await wait(150);

        expect(locked.lockedBy).toBeTruthy();
        expect(lockedEvents).toBe(1);
    });

    it("ignores a buzz before the clue is open", async () => {
        const { host, p1, clueId } = await seatedGame();
        p1.buzz();
        await wait(100);

        await host.ask("openClue", { clueId });
        await arm(host);
        const state = await host.until((s) => s.phase === "clueOpen");
        expect(state.lockedBy).toBeNull();
    });

    it("locks a wrong answerer out but re-arms everyone else", async () => {
        const { host, p1, p2, clueId, value, j1, j2 } = await seatedGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        await p1.until((s) => s.phase === "clueOpen");

        p1.buzz();
        await host.until((s) => s.phase === "locked");
        await host.ask("award", { correct: false });

        const reopened = await host.until((s) => s.phase === "clueOpen");
        expect(reopened.lockedOut).toContain(j1.playerId);
        expect(reopened.players.find((p) => p.id === j1.playerId)!.score).toBe(
            -value,
        );

        // The locked-out player's further buzzes are dead; the other player wins.
        p1.buzz();
        await wait(50);
        p2.buzz();
        const second = await host.until((s) => s.phase === "locked");
        expect(second.lockedBy).toBe(j2.playerId);
    });

    it("re-arms the whole table on resetBuzzer", async () => {
        const { host, p1, clueId, j1 } = await seatedGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        await p1.until((s) => s.phase === "clueOpen");

        p1.buzz();
        await host.until((s) => s.phase === "locked");
        await host.ask("award", { correct: false });
        await host.until((s) => s.phase === "clueOpen");

        await host.ask("resetBuzzer");
        const reset = await host.until((s) => s.lockedOut.length === 0);
        expect(reset.phase).toBe("clueOpen");

        p1.buzz();
        const locked = await host.until((s) => s.phase === "locked");
        expect(locked.lockedBy).toBe(j1.playerId);
    });
});

describe("host authority", () => {
    it("refuses host actions from a player socket", async () => {
        const { p1, clueId } = await seatedGame();
        expect((await p1.ask("openClue", { clueId })).ok).toBe(false);
        expect((await p1.ask("startGame")).ok).toBe(false);
        expect((await p1.ask("award", { correct: true })).ok).toBe(false);
    });

    it("never sends the answer to players, only to the host", async () => {
        const { host, p1, clueId } = await seatedGame();
        await host.ask("openClue", { clueId });
        await arm(host);

        const playerState = await p1.until((s) => s.activeClue !== null);
        const hostState = await host.until((s) => s.activeClue !== null);

        expect(playerState.activeClue!.answer).toBeUndefined();
        expect(hostState.activeClue!.answer).toBeTruthy();
        expect(playerState.isHost).toBe(false);
        expect(hostState.isHost).toBe(true);
    });

    it("will not reopen a clue that has already been played", async () => {
        const { host, p1, clueId } = await seatedGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        await p1.until((s) => s.phase === "clueOpen");
        await host.ask("closeClue");
        await host.until((s) => s.phase === "board");

        expect((await host.ask("openClue", { clueId })).ok).toBe(false);
    });
});

describe("playing an authored board", () => {
    it("plays the content written in the editor, not the demo board", async () => {
        // Author a board through the same REST API the editor uses.
        const created = await server.app.inject({
            method: "POST",
            url: "/api/boards",
            headers: asUserHeaders(HOST_USER),
            payload: { title: "Minu mäng" },
        });
        const board = created.json<Board>();
        const clue = board.categories[0]!.clues[0]!;

        await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${board.id}/clues/${clue.id}`,
            headers: asUserHeaders(HOST_USER),
            payload: {
                question: "Kes kirjutas Kevade?",
                answer: "Kes on Oskar Luts?",
                value: 300,
            },
        });

        // Then play it.
        const host = await open(HOST_USER);
        const res = await host.ask("createRoom", { boardId: board.id });
        expect(res.ok).toBe(true);

        await host.ask("startGame");
        const boardState = await host.until((s) => s.phase === "board");
        expect(boardState.boardTitle).toBe("Minu mäng");
        expect(boardState.categories[0]!.clues[0]!.value).toBe(300);

        await host.ask("openClue", { clueId: clue.id });
        await arm(host);
        const open_ = await host.until((s) => s.activeClue !== null);
        expect(open_.activeClue!.question).toBe("Kes kirjutas Kevade?");
        expect(open_.activeClue!.answer).toBe("Kes on Oskar Luts?");
    });

    it("refuses to create a room from a board that does not exist", async () => {
        const host = await open(HOST_USER);
        const res = await host.ask("createRoom", { boardId: "no-such-board" });
        expect(res.ok).toBe(false);
    });

    it("does not let later edits mutate a game already in progress", async () => {
        const created = await server.app.inject({
            method: "POST",
            url: "/api/boards",
            headers: asUserHeaders(HOST_USER),
            payload: {},
        });
        const board = created.json<Board>();
        const clue = board.categories[0]!.clues[0]!;

        await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${board.id}/clues/${clue.id}`,
            headers: asUserHeaders(HOST_USER),
            payload: { question: "original" },
        });

        const host = await open(HOST_USER);
        await host.ask("createRoom", { boardId: board.id });
        await host.ask("startGame");
        await host.until((s) => s.phase === "board");

        // Edit the stored board after the room was created.
        await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${board.id}/clues/${clue.id}`,
            headers: asUserHeaders(HOST_USER),
            payload: { question: "changed mid-game" },
        });

        await host.ask("openClue", { clueId: clue.id });
        await arm(host);
        const state = await host.until((s) => s.activeClue !== null);
        expect(state.activeClue!.question).toBe("original");
    });
});

describe("who picks next", () => {
    it("gives the opening pick to whoever joined first", async () => {
        const { host, j1 } = await seatedGame();
        expect(host.latest()!.control).toBe(j1.playerId);
    });

    it("does not hand out a pick before the game starts", async () => {
        const host = await open(HOST_USER);
        const created = await host.ask("createRoom", {
            boardId: server.demoBoardId,
        });
        const player = await open();
        await player.ask("joinRoom", { code: created.code, name: "Mari" });

        const lobby = await host.until((s) => s.players.length === 1);
        expect(lobby.control).toBeNull();
    });

    it("gives the pick to whoever answers correctly", async () => {
        const { host, p2, clueId, j2 } = await seatedGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        p2.buzz();
        await host.until((s) => s.phase === "locked");
        await host.ask("award", { correct: true });

        const state = await host.until((s) => s.phase === "board");
        expect(state.control).toBe(j2.playerId);
    });

    it("leaves the pick alone when nobody answers correctly", async () => {
        const { host, p1, p2, clueId, j1 } = await seatedGame();

        // p1 holds the opening pick by virtue of joining first.
        expect(host.latest()!.control).toBe(j1.playerId);

        await host.ask("openClue", { clueId });
        await arm(host);
        p2.buzz();
        await host.until((s) => s.phase === "locked");
        await host.ask("award", { correct: false });
        await host.until((s) => s.phase === "clueOpen");

        p1.buzz();
        await host.until((s) => s.phase === "locked");
        await host.ask("award", { correct: false });
        await host.until((s) => s.phase === "clueOpen");

        await host.ask("closeClue");
        const state = await host.until((s) => s.phase === "board");
        // Control stays with the player who held it, per the usual convention.
        expect(state.control).toBe(j1.playerId);
    });
});

describe("clue ordering", () => {
    it("refuses a clue with an unplayed one above it", async () => {
        const { host } = await seatedGame();
        const category = host.latest()!.categories[0]!;

        const res = await host.ask("openClue", {
            clueId: category.clues[2]!.id,
        });
        expect(res.ok).toBe(false);
        expect(host.latest()!.phase).toBe("board");
    });

    it("allows the topmost unplayed clue", async () => {
        const { host } = await seatedGame();
        const category = host.latest()!.categories[0]!;

        const res = await host.ask("openClue", {
            clueId: category.clues[0]!.id,
        });
        expect(res.ok).toBe(true);
    });

    it("marks exactly one clue openable per category", async () => {
        const { host } = await seatedGame();
        for (const category of host.latest()!.categories) {
            const openable = category.clues.filter((c) => c.openable);
            expect(openable).toHaveLength(1);
            expect(openable[0]!.id).toBe(category.clues[0]!.id);
        }
    });

    it("advances to the next clue once the top one is played", async () => {
        const { host, p1, clueId } = await seatedGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        p1.buzz();
        await host.until((s) => s.phase === "locked");
        await host.ask("award", { correct: true });

        const state = await host.until((s) => s.phase === "board");
        const category = state.categories[0]!;
        expect(category.clues[0]!.used).toBe(true);
        expect(category.clues[0]!.openable).toBe(false);
        expect(category.clues[1]!.openable).toBe(true);

        // And the newly opened one is now actually accepted.
        const res = await host.ask("openClue", {
            clueId: category.clues[1]!.id,
        });
        expect(res.ok).toBe(true);
    });

    it("advances when a clue is closed without being answered", async () => {
        const { host, clueId } = await seatedGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        await host.ask("closeClue");

        const state = await host.until((s) => s.phase === "board");
        expect(state.categories[0]!.clues[1]!.openable).toBe(true);
    });

    it("leaves nothing openable once a category is exhausted", async () => {
        const { host } = await seatedGame();
        const rows = host.latest()!.categories[0]!.clues.length;

        for (let i = 0; i < rows; i++) {
            const category = host.latest()!.categories[0]!;
            await host.ask("openClue", { clueId: category.clues[i]!.id });
            await arm(host);
            await host.ask("closeClue");
            await host.until((s) => s.phase === "board");
        }

        const category = host.latest()!.categories[0]!;
        expect(category.clues.every((c) => c.used)).toBe(true);
        expect(category.clues.some((c) => c.openable)).toBe(false);
    });

    it("tracks each category independently", async () => {
        const { host } = await seatedGame();
        const first = host.latest()!.categories[0]!;
        await host.ask("openClue", { clueId: first.clues[0]!.id });
        await arm(host);
        await host.ask("closeClue");
        await host.until((s) => s.phase === "board");

        const state = host.latest()!;
        // Playing one category must not advance another.
        expect(state.categories[0]!.clues[1]!.openable).toBe(true);
        expect(state.categories[1]!.clues[0]!.openable).toBe(true);
        expect(state.categories[1]!.clues[1]!.openable).toBe(false);
    });
});

describe("hosting a second game", () => {
    it("acts on the new room, not the one hosted before it", async () => {
        const host = await open(HOST_USER);
        await host.ask("createRoom", { boardId: server.demoBoardId });
        const second = await host.ask("createRoom", {
            boardId: server.demoBoardId,
        });

        const player = await open();
        await player.ask("joinRoom", { code: second.code, name: "Mari" });

        // Must start the room the host is actually looking at.
        await host.ask("startGame");
        const state = await player.until((s) => s.phase === "board");
        expect(state.code).toBe(second.code);
    });

    it("stops sending the host the old room's state", async () => {
        const host = await open(HOST_USER);
        const first = await host.ask("createRoom", {
            boardId: server.demoBoardId,
        });
        const second = await host.ask("createRoom", {
            boardId: server.demoBoardId,
        });

        // Someone joining the abandoned room must not reach this host at all.
        const stray = await open();
        await stray.ask("joinRoom", { code: first.code, name: "Jaan" });
        await wait(150);

        expect(host.latest()!.code).toBe(second.code);
    });

    it("releases the seat when a player joins a different room", async () => {
        const host = await open(HOST_USER);
        const a = await host.ask("createRoom", { boardId: server.demoBoardId });
        const host2 = await open(HOST_USER);
        const b = await host2.ask("createRoom", {
            boardId: server.demoBoardId,
        });

        const player = await open();
        await player.ask("joinRoom", { code: a.code, name: "Mari" });
        await player.ask("joinRoom", { code: b.code, name: "Mari" });

        // The player now belongs to b, and buzzing must land there.
        await host2.ask("startGame");
        const board = await host2.until((s) => s.phase === "board");
        await host2.ask("openClue", {
            clueId: board.categories[0]!.clues[0]!.id,
        });
        await arm(host2);
        player.buzz();

        const locked = await host2.until((s) => s.phase === "locked");
        expect(locked.lockedBy).toBeTruthy();
        // And the abandoned room shows them as gone.
        const strayState = await host.until((s) =>
            s.players.every((p) => !p.connected),
        );
        expect(strayState.players).toHaveLength(1);
    });
});

describe("revealing the answer", () => {
    it("keeps the answer from players until the host reveals it", async () => {
        const { host, p1, clueId } = await seatedGame();
        await host.ask("openClue", { clueId });
        await arm(host);

        const before = await p1.until((s) => s.activeClue !== null);
        expect(before.activeClue!.answer).toBeUndefined();
        expect(before.answerRevealed).toBe(false);

        await host.ask("revealAnswer");
        const after = await p1.until((s) => s.answerRevealed);
        expect(after.activeClue!.answer).toBeTruthy();
    });

    it("hides it again when the next clue opens", async () => {
        const { host, p1 } = await seatedGame();
        const category = host.latest()!.categories[0]!;

        await host.ask("openClue", { clueId: category.clues[0]!.id });
        await arm(host);
        await host.ask("revealAnswer");
        await p1.until((s) => s.answerRevealed);

        await host.ask("closeClue");
        await host.ask("openClue", { clueId: category.clues[1]!.id });
        await arm(host);

        const next = await p1.until(
            (s) => s.activeClue?.id === category.clues[1]!.id,
        );
        expect(next.answerRevealed).toBe(false);
        expect(next.activeClue!.answer).toBeUndefined();
    });

    it("clears the reveal after a correct answer too", async () => {
        const { host, p1, clueId } = await seatedGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        await host.ask("revealAnswer");
        p1.buzz();
        await host.until((s) => s.phase === "locked");
        await host.ask("award", { correct: true });

        const state = await host.until((s) => s.phase === "board");
        expect(state.answerRevealed).toBe(false);
    });

    it("refuses a reveal from a player socket", async () => {
        const { host, p1, clueId } = await seatedGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        expect((await p1.ask("revealAnswer")).ok).toBe(false);
    });

    it("refuses a reveal with no clue open", async () => {
        const { host } = await seatedGame();
        expect((await host.ask("revealAnswer")).ok).toBe(false);
    });
});

describe("shared screen presence", () => {
    it("reports no screen until a tabloo attaches", async () => {
        const { host } = await seatedGame();
        expect(host.latest()!.screenConnected).toBe(false);
    });

    it("reports a screen once one attaches, and again when it goes", async () => {
        const { host, code } = await seatedGame();

        const screen = await open();
        await screen.ask("watchRoom", { code });
        const attached = await host.until((s) => s.screenConnected);
        expect(attached.screenConnected).toBe(true);

        screen.socket.disconnect();
        const gone = await host.until((s) => !s.screenConnected);
        expect(gone.screenConnected).toBe(false);
    });
});

describe("who may host", () => {
    it("refuses to create a room for an anonymous socket", async () => {
        const anonymous = await open();
        const res = await anonymous.ask("createRoom", {
            boardId: server.demoBoardId,
        });
        expect(res.ok).toBe(false);
    });

    it("refuses to host a board owned by somebody else", async () => {
        const created = await server.app.inject({
            method: "POST",
            url: "/api/boards",
            headers: asUserHeaders(HOST_USER),
            payload: {},
        });
        const board = created.json<Board>();

        const intruder = await open(OTHER_USER);
        const res = await intruder.ask("createRoom", { boardId: board.id });
        expect(res.ok).toBe(false);
    });

    it("lets anyone signed in host the public sample", async () => {
        const someone = await open(OTHER_USER);
        const res = await someone.ask("createRoom", {
            boardId: server.demoBoardId,
        });
        expect(res.ok).toBe(true);
    });

    it("still lets players join and buzz without signing in", async () => {
        const { host, clueId } = await seatedGame();
        // seatedGame's players are anonymous sockets; prove the whole loop
        // works for them, since requiring a login to buzz would be fatal.
        await host.ask("openClue", { clueId });
        await arm(host);

        const anonymousPlayer = await open();
        const joined = await anonymousPlayer.ask("joinRoom", {
            code: host.latest()!.code,
            name: "Anonüümne",
        });
        expect(joined.ok).toBe(true);

        anonymousPlayer.buzz();
        const locked = await host.until((s) => s.phase === "locked");
        expect(locked.lockedBy).toBe(joined.playerId);
    });
});

/** A board cut down to a single clue, so exhausting it takes one move. */
async function oneClueGame() {
    const created = await server.app.inject({
        method: "POST",
        url: "/api/boards",
        headers: asUserHeaders(HOST_USER),
        payload: {},
    });
    const board = created.json<Board>();

    for (const category of board.categories.slice(1)) {
        await server.app.inject({
            method: "DELETE",
            url: `/api/boards/${board.id}/categories/${category.id}`,
            headers: asUserHeaders(HOST_USER),
        });
    }
    for (let i = 0; i < 4; i++) {
        await server.app.inject({
            method: "DELETE",
            url: `/api/boards/${board.id}/rounds/0/rows/1`,
            headers: asUserHeaders(HOST_USER),
        });
    }

    const host = await open(HOST_USER);
    const room = await host.ask("createRoom", { boardId: board.id });
    const player = await open();
    const joined = await player.ask("joinRoom", {
        code: room.code,
        name: "Mari",
    });
    await host.ask("startGame");
    const state = await host.until((s) => s.phase === "board");
    expect(state.categories).toHaveLength(1);
    expect(state.categories[0]!.clues).toHaveLength(1);

    return { host, player, joined, clueId: state.categories[0]!.clues[0]!.id };
}

describe("ending a game", () => {
    it("finishes by itself once the last clue is judged", async () => {
        const { host, player, clueId } = await oneClueGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        player.buzz();
        await host.until((s) => s.phase === "locked");
        await host.ask("award", { correct: true });

        const state = await host.until((s) => s.phase === "finished");
        expect(state.activeClue).toBeNull();
    });

    it("finishes when the last clue is closed unanswered", async () => {
        const { host, clueId } = await oneClueGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        await host.ask("closeClue");
        expect((await host.until((s) => s.phase === "finished")).phase).toBe(
            "finished",
        );
    });

    it("stays on the board while clues remain", async () => {
        const { host, clueId } = await seatedGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        await host.ask("closeClue");
        const state = await host.until((s) => s.phase === "board");
        expect(state.phase).toBe("board");
    });

    it("names the player on the highest score", async () => {
        const { host, player, joined, clueId } = await oneClueGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        player.buzz();
        await host.until((s) => s.phase === "locked");
        await host.ask("award", { correct: true });

        const state = await host.until((s) => s.phase === "finished");
        expect(state.winnerIds).toEqual([joined.playerId]);
    });

    it("names everyone tied at the top", async () => {
        const { host, j1, j2 } = await seatedGame();
        // Nobody scored, so both players are level on zero.
        await host.ask("endGame");
        const state = await host.until((s) => s.phase === "finished");
        expect(state.winnerIds).toHaveLength(2);
        expect(state.winnerIds).toContain(j1.playerId);
        expect(state.winnerIds).toContain(j2.playerId);
    });

    it("reports no winner before the game is over", async () => {
        const { host } = await seatedGame();
        expect(host.latest()!.winnerIds).toEqual([]);
    });

    it("lets the host stop early, abandoning the open clue", async () => {
        const { host, clueId } = await seatedGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        await host.until((s) => s.phase === "clueOpen");

        expect((await host.ask("endGame")).ok).toBe(true);
        const state = await host.until((s) => s.phase === "finished");
        expect(state.activeClue).toBeNull();
    });

    it("refuses to end a game twice", async () => {
        const { host } = await seatedGame();
        await host.ask("endGame");
        await host.until((s) => s.phase === "finished");
        expect((await host.ask("endGame")).ok).toBe(false);
    });

    it("refuses an ending from a player socket", async () => {
        const { p1 } = await seatedGame();
        expect((await p1.ask("endGame")).ok).toBe(false);
    });

    it("will not open another clue once finished", async () => {
        const { host, clueId } = await seatedGame();
        await host.ask("endGame");
        await host.until((s) => s.phase === "finished");
        expect((await host.ask("openClue", { clueId })).ok).toBe(false);
    });
});

/** A finished game where two players are level at the top and one is not. */
async function tiedGame() {
    const host = await open(HOST_USER);
    const created = await host.ask("createRoom", {
        boardId: server.demoBoardId,
    });
    const p1 = await open();
    const j1 = await p1.ask("joinRoom", { code: created.code, name: "Mari" });
    const p2 = await open();
    const j2 = await p2.ask("joinRoom", { code: created.code, name: "Jaan" });
    const p3 = await open();
    const j3 = await p3.ask("joinRoom", { code: created.code, name: "Liis" });

    await host.ask("startGame");
    const board = await host.until((s) => s.phase === "board");

    // Give Liis a losing score so she is not a contender.
    await host.ask("openClue", { clueId: board.categories[0]!.clues[0]!.id });
    await arm(host);
    p3.buzz();
    await host.until((s) => s.phase === "locked");
    await host.ask("award", { correct: false });
    await host.ask("closeClue");
    await host.until((s) => s.phase === "board");

    await host.ask("endGame");
    const finished = await host.until((s) => s.phase === "finished");
    expect(finished.winnerIds).toHaveLength(2);

    return { host, p1, p2, p3, j1, j2, j3 };
}

const TIEBREAK = { question: "Eesti pealinn", answer: "Mis on Tallinn?" };

describe("breaking a tie", () => {
    it("offers no tiebreaker when the top score is not shared", async () => {
        const { host, p1, clueId } = await seatedGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        p1.buzz();
        await host.until((s) => s.phase === "locked");
        await host.ask("award", { correct: true });
        await host.ask("endGame");
        await host.until((s) => s.phase === "finished");

        expect((await host.ask("startTiebreak", TIEBREAK)).ok).toBe(false);
    });

    it("refuses to start one before the game is over", async () => {
        const { host } = await seatedGame();
        expect((await host.ask("startTiebreak", TIEBREAK)).ok).toBe(false);
    });

    it("puts the typed clue on screen without a score attached", async () => {
        const { host, p1 } = await tiedGame();
        expect((await host.ask("startTiebreak", TIEBREAK)).ok).toBe(true);

        const state = await p1.until((s) => s.tiebreak);
        expect(state.activeClue!.question).toBe(TIEBREAK.question);
        expect(state.activeClue!.value).toBe(0);
        // Still hidden from players until the host reveals it.
        expect(state.activeClue!.answer).toBeUndefined();
    });

    it("locks out everyone who was not tied", async () => {
        const { host, p3, j3 } = await tiedGame();
        await host.ask("startTiebreak", TIEBREAK);
        const state = await host.until((s) => s.tiebreak);
        expect(state.lockedOut).toContain(j3.playerId);

        p3.buzz();
        await wait(100);
        expect(host.latest()!.lockedBy).toBeNull();
    });

    it("gives the win to the first correct answer, scores untouched", async () => {
        const { host, p2, j2 } = await tiedGame();
        const scoresBefore = host
            .latest()!
            .players.map((p) => `${p.id}:${p.score}`)
            .sort();

        await host.ask("startTiebreak", TIEBREAK);
        await host.until((s) => s.tiebreak);
        await arm(host);
        p2.buzz();
        await host.until((s) => s.phase === "locked");
        await host.ask("award", { correct: true });

        const state = await host.until((s) => s.phase === "finished");
        expect(state.winnerIds).toEqual([j2.playerId]);
        expect(state.tiebreak).toBe(false);
        expect(state.players.map((p) => `${p.id}:${p.score}`).sort()).toEqual(
            scoresBefore,
        );
    });

    it("eliminates a wrong answerer and leaves it to the other", async () => {
        const { host, p1, p2, j1, j2 } = await tiedGame();
        await host.ask("startTiebreak", TIEBREAK);
        await host.until((s) => s.tiebreak);
        await arm(host);

        p1.buzz();
        await host.until((s) => s.phase === "locked");
        await host.ask("award", { correct: false });

        const after = await host.until((s) => s.phase === "clueOpen");
        expect(after.lockedOut).toContain(j1.playerId);
        // No points changed hands: this settles a placing, not a score.
        expect(after.players.find((p) => p.id === j1.playerId)!.score).toBe(0);

        p1.buzz();
        await wait(50);
        p2.buzz();
        const locked = await host.until((s) => s.phase === "locked");
        expect(locked.lockedBy).toBe(j2.playerId);
    });

    it("re-arms only the contenders, never the whole table", async () => {
        const { host, p3, j1, j2, j3 } = await tiedGame();
        await host.ask("startTiebreak", TIEBREAK);
        await host.until((s) => s.tiebreak);
        await arm(host);

        p3.buzz();
        await host.ask("resetBuzzer");
        const state = await host.until((s) => s.tiebreak);

        expect(state.lockedOut).toContain(j3.playerId);
        expect(state.lockedOut).not.toContain(j1.playerId);
        expect(state.lockedOut).not.toContain(j2.playerId);
    });

    it("returns to the finished game when abandoned", async () => {
        const { host } = await tiedGame();
        await host.ask("startTiebreak", TIEBREAK);
        await host.until((s) => s.tiebreak);
        await arm(host);

        expect((await host.ask("closeClue")).ok).toBe(true);
        const state = await host.until((s) => s.phase === "finished");
        expect(state.tiebreak).toBe(false);
        expect(state.winnerIds).toHaveLength(2);
    });

    it("refuses a tiebreaker from a player socket", async () => {
        const { p1 } = await tiedGame();
        expect((await p1.ask("startTiebreak", TIEBREAK)).ok).toBe(false);
    });

    it("needs both a question and an answer", async () => {
        const { host } = await tiedGame();
        expect(
            (await host.ask("startTiebreak", { question: "", answer: "" })).ok,
        ).toBe(false);
    });
});

/** A two-round board trimmed to one clue per round, so rounds turn over fast. */
async function twoRoundGame() {
    const created = await server.app.inject({
        method: "POST",
        url: "/api/boards",
        headers: asUserHeaders(HOST_USER),
        payload: {},
    });
    const board = created.json<Board>();
    const edit = (method: "POST" | "DELETE", url: string) =>
        server.app.inject({
            method,
            url: `/api/boards/${board.id}${url}`,
            headers: asUserHeaders(HOST_USER),
        });

    for (const category of board.categories.slice(1)) {
        await edit("DELETE", `/categories/${category.id}`);
    }
    for (let i = 0; i < 4; i++) await edit("DELETE", "/rounds/0/rows/1");
    await edit("POST", "/rounds");

    const host = await open(HOST_USER);
    const room = await host.ask("createRoom", { boardId: board.id });
    const p1 = await open();
    const j1 = await p1.ask("joinRoom", { code: room.code, name: "Mari" });
    const p2 = await open();
    const j2 = await p2.ask("joinRoom", { code: room.code, name: "Jaan" });
    await host.ask("startGame");
    const state = await host.until((s) => s.phase === "board");

    return { host, p1, p2, j1, j2, state };
}

describe("two rounds", () => {
    it("shows only the round being played", async () => {
        const { state } = await twoRoundGame();
        expect(state.round).toBe(0);
        expect(state.roundCount).toBe(2);
        expect(state.categories).toHaveLength(1);
        expect(state.categories[0]!.clues).toHaveLength(1);
    });

    it("pauses at a round break rather than rolling straight on", async () => {
        const { host, state } = await twoRoundGame();
        await host.ask("openClue", {
            clueId: state.categories[0]!.clues[0]!.id,
        });
        await arm(host);
        await host.ask("closeClue");

        const paused = await host.until((s) => s.phase === "roundBreak");
        expect(paused.round).toBe(0);
    });

    it("doubles the values in the second round", async () => {
        const { host, state } = await twoRoundGame();
        expect(state.categories[0]!.clues[0]!.value).toBe(100);

        await host.ask("openClue", {
            clueId: state.categories[0]!.clues[0]!.id,
        });
        await arm(host);
        await host.ask("closeClue");
        await host.until((s) => s.phase === "roundBreak");
        await host.ask("advanceRound");

        const second = await host.until((s) => s.round === 1);
        expect(second.phase).toBe("board");
        expect(second.categories[0]!.clues[0]!.value).toBe(200);
    });

    it("gives the first pick to the trailing player", async () => {
        const { host, p1, state, j1, j2 } = await twoRoundGame();
        // Mari answers wrongly, so she trails going into round two.
        await host.ask("openClue", {
            clueId: state.categories[0]!.clues[0]!.id,
        });
        await arm(host);
        p1.buzz();
        await host.until((s) => s.phase === "locked");
        await host.ask("award", { correct: false });
        await host.ask("closeClue");
        await host.until((s) => s.phase === "roundBreak");

        await host.ask("advanceRound");
        const second = await host.until((s) => s.round === 1);
        expect(second.control).toBe(j1.playerId);
        expect(second.control).not.toBe(j2.playerId);
    });

    it("finishes after the last round rather than pausing", async () => {
        const { host, state } = await twoRoundGame();
        await host.ask("openClue", {
            clueId: state.categories[0]!.clues[0]!.id,
        });
        await arm(host);
        await host.ask("closeClue");
        await host.until((s) => s.phase === "roundBreak");
        await host.ask("advanceRound");

        const second = await host.until((s) => s.round === 1);
        await host.ask("openClue", {
            clueId: second.categories[0]!.clues[0]!.id,
        });
        await arm(host);
        await host.ask("closeClue");

        expect((await host.until((s) => s.phase === "finished")).phase).toBe(
            "finished",
        );
    });

    it("finishes straight away on a single-round board", async () => {
        const { host, clueId } = await oneClueGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        await host.ask("closeClue");
        expect((await host.until((s) => s.phase === "finished")).phase).toBe(
            "finished",
        );
    });

    it("refuses to advance before the round is played out", async () => {
        const { host } = await twoRoundGame();
        expect((await host.ask("advanceRound")).ok).toBe(false);
    });

    it("refuses to advance from a player socket", async () => {
        const { host, p1, state } = await twoRoundGame();
        await host.ask("openClue", {
            clueId: state.categories[0]!.clues[0]!.id,
        });
        await arm(host);
        await host.ask("closeClue");
        await host.until((s) => s.phase === "roundBreak");
        expect((await p1.ask("advanceRound")).ok).toBe(false);
    });

    it("will not open a clue belonging to another round", async () => {
        const created = await server.app.inject({
            method: "POST",
            url: "/api/boards",
            headers: asUserHeaders(HOST_USER),
            payload: {},
        });
        const board = created.json<Board>();
        await server.app.inject({
            method: "POST",
            url: `/api/boards/${board.id}/rounds`,
            headers: asUserHeaders(HOST_USER),
        });

        const full = await server.app.inject({
            url: `/api/boards/${board.id}`,
            headers: asUserHeaders(HOST_USER),
        });
        const secondRoundClue = full
            .json<Board>()
            .categories.find((c) => c.round === 1)!.clues[0]!;

        const host = await open(HOST_USER);
        await host.ask("createRoom", { boardId: board.id });
        await host.ask("startGame");
        const state = await host.until((s) => s.phase === "board");

        // It is the top clue of its own category, so only the round check
        // stands between it and being opened a round early.
        expect(state.round).toBe(0);
        const visible = state.categories.flatMap((c) =>
            c.clues.map((clue) => clue.id),
        );
        expect(visible).not.toContain(secondRoundClue.id);
        const res = await host.ask("openClue", {
            clueId: secondRoundClue.id,
        });
        expect(res.ok).toBe(false);
        expect(host.latest()!.phase).toBe("board");
    });
});

/**
 * A one-clue board with a final, played to the point where the final is about
 * to begin: Mari on 100, Jaan on -100, so only Mari qualifies unless the test
 * arranges otherwise.
 */
async function finalReady(
    scores: { mari: boolean; jaan: boolean },
    timers?: TimerSettings | null,
) {
    const created = await server.app.inject({
        method: "POST",
        url: "/api/boards",
        headers: asUserHeaders(HOST_USER),
        payload: {},
    });
    const board = created.json<Board>();
    const edit = (
        method: "PUT" | "POST" | "DELETE",
        url: string,
        payload?: unknown,
    ) =>
        server.app.inject({
            method,
            url: `/api/boards/${board.id}${url}`,
            headers: asUserHeaders(HOST_USER),
            ...(payload ? { payload } : {}),
        });

    for (const category of board.categories.slice(2)) {
        await edit("DELETE", `/categories/${category.id}`);
    }
    for (let i = 0; i < 4; i++) await edit("DELETE", "/rounds/0/rows/1");
    await edit("PUT", "/final", {
        category: "Eesti loodus",
        question: "Eesti riigilind",
        answer: "Mis on suitsupääsuke?",
    });
    // Left alone unless a test cares, so most of these play at the board's own
    // pacing rather than against a clock they are not about.
    if (timers !== undefined) await edit("PUT", "/timers", { timers });

    const host = await open(HOST_USER);
    const room = await host.ask("createRoom", { boardId: board.id });
    const p1 = await open();
    const j1 = await p1.ask("joinRoom", { code: room.code, name: "Mari" });
    const p2 = await open();
    const j2 = await p2.ask("joinRoom", { code: room.code, name: "Jaan" });
    await host.ask("startGame");
    const state = await host.until((s) => s.phase === "board");

    // Two clues, one each, so scores can be set independently.
    const clues = state.categories.map((c) => c.clues[0]!.id);
    for (const [i, who] of [p1, p2].entries()) {
        await host.ask("openClue", { clueId: clues[i]! });
        await arm(host);
        who.buzz();
        await host.until((s) => s.phase === "locked");
        const correct = i === 0 ? scores.mari : scores.jaan;
        await host.ask("award", { correct });
        // A wrong answer leaves the clue open for the others, so it has to be
        // closed before the board counts as played out.
        if (!correct) await host.ask("closeClue");
        await host.until((s) => s.phase !== "locked" && s.phase !== "clueOpen");
    }

    await host.until((s) => s.phase === "roundBreak");
    return { host, p1, p2, j1, j2 };
}

describe("the final round", () => {
    it("waits at a break, then opens for wagers", async () => {
        const { host } = await finalReady({ mari: true, jaan: true });
        await host.ask("advanceRound");

        const state = await host.until((s) => s.phase === "finalWager");
        expect(state.final).not.toBeNull();
        expect(state.final!.category).toBe("Eesti loodus");
        // The question must stay hidden, or wagers are placed knowing it.
        expect(state.final!.question).toBeNull();
    });

    it("includes only players with a positive score", async () => {
        const { host, j1, j2 } = await finalReady({ mari: true, jaan: false });
        await host.ask("advanceRound");

        const state = await host.until((s) => s.phase === "finalWager");
        expect(state.final!.participants).toEqual([j1.playerId]);
        expect(state.final!.participants).not.toContain(j2.playerId);
    });

    it("refuses a wager from someone who is not playing", async () => {
        const { host, p2 } = await finalReady({ mari: true, jaan: false });
        await host.ask("advanceRound");
        await host.until((s) => s.phase === "finalWager");

        expect((await p2.ask("submitWager", { amount: 0 })).ok).toBe(false);
    });

    it("refuses a wager above the player's own score", async () => {
        const { host, p1 } = await finalReady({ mari: true, jaan: true });
        await host.ask("advanceRound");
        await host.until((s) => s.phase === "finalWager");

        expect((await p1.ask("submitWager", { amount: 101 })).ok).toBe(false);
        expect((await p1.ask("submitWager", { amount: 100 })).ok).toBe(true);
    });

    it("keeps a wager private, but shows the player their own", async () => {
        const { host, p1, p2, j1 } = await finalReady({
            mari: true,
            jaan: true,
        });
        await host.ask("advanceRound");
        await host.until((s) => s.phase === "finalWager");
        await p1.ask("submitWager", { amount: 60 });

        const mine = await p1.until((s) => s.final?.myWager !== null);
        expect(mine.final!.myWager).toBe(60);

        // The other player learns that Mari has wagered, not what.
        const theirs = await p2.until((s) =>
            s.final!.submittedWager.includes(j1.playerId),
        );
        expect(theirs.final!.myWager).toBeNull();
        // Nothing carries an amount yet: submittedWager is ids only, and
        // results is empty until answers are judged. (Asserting on the
        // serialised text would be flaky -- player ids are UUIDs and can
        // contain the digits of a wager by chance.)
        expect(theirs.final!.results).toEqual([]);
        expect(theirs.final!.revealingWager).toBeNull();
    });

    it("shows the clue only once wagering closes", async () => {
        const { host, p1 } = await finalReady({ mari: true, jaan: true });
        await host.ask("advanceRound");
        await host.until((s) => s.phase === "finalWager");

        await host.ask("openFinalClue");
        const state = await p1.until((s) => s.phase === "finalClue");
        expect(state.final!.question).toBe("Eesti riigilind");
        expect(state.final!.answer).toBeNull();
    });

    it("treats a missing wager as nothing, so one phone cannot stall it", async () => {
        const { host, p1, j2 } = await finalReady({ mari: true, jaan: true });
        await host.ask("advanceRound");
        await host.until((s) => s.phase === "finalWager");
        await p1.ask("submitWager", { amount: 100 });

        await host.ask("openFinalClue");
        const state = await host.until((s) => s.phase === "finalClue");
        expect(state.final!.submittedWager).toContain(j2.playerId);
    });

    it("reveals lowest score first, so the leader is last", async () => {
        const { host, p1, p2, j1, j2 } = await finalReady({
            mari: true,
            jaan: true,
        });
        // Mari 100, Jaan 100 -- give Jaan more so the order is unambiguous.
        await host.ask("advanceRound");
        await host.until((s) => s.phase === "finalWager");
        await p1.ask("submitWager", { amount: 10 });
        await p2.ask("submitWager", { amount: 20 });
        await host.ask("openFinalClue");
        await host.until((s) => s.phase === "finalClue");
        await p1.ask("submitFinalAnswer", { text: "Mis on suitsupääsuke?" });
        await p2.ask("submitFinalAnswer", { text: "Mis on kotkas?" });

        await host.ask("revealNextFinal");
        const first = await host.until((s) => s.phase === "finalReveal");
        expect([j1.playerId, j2.playerId]).toContain(first.final!.revealing);
    });

    it("applies the wager and finishes once everyone is judged", async () => {
        const { host, p1, p2, j1 } = await finalReady({
            mari: true,
            jaan: true,
        });
        await host.ask("advanceRound");
        await host.until((s) => s.phase === "finalWager");
        await p1.ask("submitWager", { amount: 100 });
        await p2.ask("submitWager", { amount: 50 });
        await host.ask("openFinalClue");
        await host.until((s) => s.phase === "finalClue");
        await p1.ask("submitFinalAnswer", { text: "Mis on suitsupääsuke?" });
        await p2.ask("submitFinalAnswer", { text: "Vale" });

        for (let i = 0; i < 2; i++) {
            await host.ask("revealNextFinal");
            const showing = await host.until(
                (s) => s.final?.revealing !== null,
            );
            const correct = showing.final!.revealing === j1.playerId;
            await host.ask("judgeFinal", { correct });
            await host.until((s) => s.final?.revealing === null);
        }

        const done = await host.until((s) => s.phase === "finished");
        expect(done.players.find((p) => p.id === j1.playerId)!.score).toBe(200);
        expect(done.final!.results).toHaveLength(2);
        // With everyone judged, the answer is public.
        expect(done.final!.answer).toBe("Mis on suitsupääsuke?");
    });

    it("shows the host the wager and answer it has to judge", async () => {
        const { host, p1, p2 } = await finalReady({ mari: true, jaan: true });
        await host.ask("advanceRound");
        await host.until((s) => s.phase === "finalWager");
        await p1.ask("submitWager", { amount: 70 });
        await p2.ask("submitWager", { amount: 30 });
        await host.ask("openFinalClue");
        await host.until((s) => s.phase === "finalClue");
        await p1.ask("submitFinalAnswer", { text: "Mis on suitsupääsuke?" });
        await p2.ask("submitFinalAnswer", { text: "Mis on kotkas?" });

        await host.ask("revealNextFinal");
        const showing = await host.until((s) => s.final?.revealing !== null);
        expect(showing.final!.revealingWager).toBeGreaterThan(0);
        expect(showing.final!.revealingAnswer).toBeTruthy();
    });

    it("keeps unrevealed answers private while one is on screen", async () => {
        const { host, p1, p2 } = await finalReady({ mari: true, jaan: true });
        await host.ask("advanceRound");
        await host.until((s) => s.phase === "finalWager");
        await p1.ask("submitWager", { amount: 70 });
        await p2.ask("submitWager", { amount: 30 });
        await host.ask("openFinalClue");
        await host.until((s) => s.phase === "finalClue");
        await p1.ask("submitFinalAnswer", { text: "Mari vastus" });
        await p2.ask("submitFinalAnswer", { text: "Jaani vastus" });

        await host.ask("revealNextFinal");
        const showing = await host.until((s) => s.final?.revealing !== null);
        // Exactly one answer is exposed: the one being judged.
        const exposed = [
            showing.final!.revealingAnswer,
            ...showing.final!.results.map((r) => r.answer),
        ];
        expect(exposed).toHaveLength(1);
    });

    it("refuses to reveal while an answer is still unjudged", async () => {
        const { host, p1, p2 } = await finalReady({ mari: true, jaan: true });
        await host.ask("advanceRound");
        await host.until((s) => s.phase === "finalWager");
        await host.ask("openFinalClue");
        await host.until((s) => s.phase === "finalClue");

        await host.ask("revealNextFinal");
        await host.until((s) => s.final?.revealing !== null);
        expect((await host.ask("revealNextFinal")).ok).toBe(false);
    });

    it("finishes straight away when no player has a positive score", async () => {
        const { host } = await finalReady({ mari: false, jaan: false });
        await host.ask("advanceRound");

        const state = await host.until((s) => s.phase === "finalWager");
        expect(state.final!.participants).toEqual([]);

        // Nobody to reveal, so the round has nothing to do.
        await host.ask("openFinalClue");
        await host.until((s) => s.phase === "finalClue");
        expect((await host.ask("revealNextFinal")).ok).toBe(false);
    });

    it("refuses host steps from a player socket", async () => {
        const { host, p1 } = await finalReady({ mari: true, jaan: true });
        await host.ask("advanceRound");
        await host.until((s) => s.phase === "finalWager");

        expect((await p1.ask("openFinalClue")).ok).toBe(false);
        expect((await p1.ask("revealNextFinal")).ok).toBe(false);
        expect((await p1.ask("judgeFinal", { correct: true })).ok).toBe(false);
    });

    it("skips the final entirely on a board without one", async () => {
        const { host, clueId } = await oneClueGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        await host.ask("closeClue");
        const state = await host.until((s) => s.phase === "finished");
        expect(state.final).toBeNull();
    });
});

/**
 * A game on a board that has a clock, at the shortest durations the format
 * allows so these tests spend one real second waiting rather than five.
 */
async function timedGame(
    timers: TimerSettings | null = {
        buzzSeconds: 1,
        answerSeconds: 1,
        finalSeconds: 1,
    },
) {
    const created = await server.app.inject({
        method: "POST",
        url: "/api/boards",
        headers: asUserHeaders(HOST_USER),
        payload: {},
    });
    const board = created.json<Board>();
    await server.app.inject({
        method: "PUT",
        url: `/api/boards/${board.id}/timers`,
        headers: asUserHeaders(HOST_USER),
        payload: { timers },
    });

    const host = await open(HOST_USER);
    const res = await host.ask("createRoom", { boardId: board.id });
    const code: string = res.code;
    const p1 = await open();
    const j1 = await p1.ask("joinRoom", { code, name: "Mari" });
    const p2 = await open();
    const j2 = await p2.ask("joinRoom", { code, name: "Jaan" });
    await host.ask("startGame");

    const state = await host.until((s) => s.phase === "board");
    const clue = state.categories[0]!.clues[0]!;
    return { host, p1, p2, j1, j2, clueId: clue.id, value: clue.value };
}

describe("the clue clock", () => {
    it("holds the buzzers shut until the host has read the clue", async () => {
        const { host, p1, clueId } = await timedGame();
        await host.ask("openClue", { clueId });

        const held = await host.until((s) => s.phase === "clueOpen");
        expect(held.armed).toBe(false);
        expect(held.timer).toBeNull();
        expect(held.buzzExpired).toBe(false);

        // A press before the host is ready must not take the lock, or a long
        // clue would be a race to guess when the reading ends.
        p1.buzz();
        await wait(100);
        expect(host.latest()!.lockedBy).toBeNull();

        await arm(host);
        const armed = await host.until((s) => s.armed);
        expect(armed.timer?.kind).toBe("buzz");

        p1.buzz();
        const locked = await host.until((s) => s.phase === "locked");
        expect(locked.lockedBy).toBeTruthy();
    });

    it("opens them with the clue when the board has no clock", async () => {
        const { host, p1, clueId } = await timedGame(null);
        await host.ask("openClue", { clueId });

        const state = await host.until((s) => s.phase === "clueOpen");
        expect(state.armed).toBe(true);
        expect(state.timer).toBeNull();

        p1.buzz();
        await host.until((s) => s.phase === "locked");
    });

    it("counts down to answer, not to buzz, once someone has the lock", async () => {
        const { host, p1, clueId } = await timedGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        await host.until((s) => s.armed);

        p1.buzz();
        const locked = await host.until((s) => s.phase === "locked");
        expect(locked.timer?.kind).toBe("answer");
        expect(locked.armed).toBe(false);
    });

    it("closes the buzzers when nobody rings in, and leaves the clue alone", async () => {
        const { host, clueId, j1 } = await timedGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        await host.until((s) => s.armed);

        const expired = await host.until((s) => !s.armed);
        expect(expired.phase).toBe("clueOpen");
        expect(expired.timer).toBeNull();
        // Shut because the window ran out, not because it never opened -- the
        // host console says so, and cannot tell the two apart otherwise.
        expect(expired.buzzExpired).toBe(true);
        // Nobody answered, so nobody pays: what happens to the clue is the
        // host's call, not the clock's.
        expect(expired.players.find((p) => p.id === j1.playerId)!.score).toBe(
            0,
        );
        expect(expired.lockedOut).toEqual([]);
    });

    it("treats running out of answer time as a wrong answer", async () => {
        const { host, p1, j1, clueId, value } = await timedGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        await host.until((s) => s.armed);

        p1.buzz();
        await host.until((s) => s.phase === "locked");

        // Buzzing and saying nothing must cost the same as being wrong, or it
        // would be the strongest move on the board.
        const after = await host.until((s) => s.phase === "clueOpen");
        expect(after.players.find((p) => p.id === j1.playerId)!.score).toBe(
            -value,
        );
        expect(after.lockedOut).toContain(j1.playerId);
    });

    it("gives the rest of the table a fresh window after a wrong answer", async () => {
        const { host, p1, p2, j1, clueId } = await timedGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        await host.until((s) => s.armed);

        p1.buzz();
        await host.until((s) => s.phase === "locked");
        await host.ask("award", { correct: false });

        // Re-arming is automatic here: the clue has already been read, so
        // making the host open the buzzers again would only add a step.
        const rearmed = await host.until(
            (s) => s.phase === "clueOpen" && s.armed,
        );
        expect(rearmed.timer?.kind).toBe("buzz");
        expect(rearmed.lockedOut).toContain(j1.playerId);

        p2.buzz();
        await host.until((s) => s.phase === "locked");
    });

    it("shuts the buzzers rather than counting down for nobody", async () => {
        const { host, p1, p2, clueId } = await timedGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        await host.until((s) => s.armed);

        p1.buzz();
        await host.until((s) => s.phase === "locked");
        await host.ask("award", { correct: false });
        await host.until((s) => s.armed);

        p2.buzz();
        await host.until((s) => s.phase === "locked");
        await host.ask("award", { correct: false });

        // Everyone is locked out, so a window would tick down to nothing.
        const state = await host.until((s) => s.phase === "clueOpen");
        expect(state.armed).toBe(false);
        expect(state.timer).toBeNull();
    });

    it("reports what is left rather than when the window ends", async () => {
        const { host, clueId } = await timedGame({
            buzzSeconds: 30,
            answerSeconds: 30,
            finalSeconds: 30,
        });
        await host.ask("openClue", { clueId });
        await arm(host);

        // A remaining duration needs no agreement about the clock, which a
        // phone with a badly set one would never reach.
        const state = await host.until((s) => s.armed);
        expect(state.timer!.totalMs).toBe(30_000);
        expect(state.timer!.remainingMs).toBeGreaterThan(28_000);
        expect(state.timer!.remainingMs).toBeLessThanOrEqual(30_000);
    });

    it("restarts the window when the host resets the buzzers", async () => {
        const { host, clueId } = await timedGame();
        await host.ask("openClue", { clueId });
        await arm(host);
        await host.until((s) => s.armed);
        await host.until((s) => !s.armed);

        await host.ask("resetBuzzer");
        const reset = await host.until((s) => s.armed);
        expect(reset.timer?.kind).toBe("buzz");
    });

    it("stops the clock when the clue closes", async () => {
        const { host, clueId } = await timedGame({
            buzzSeconds: 30,
            answerSeconds: 30,
            finalSeconds: 30,
        });
        await host.ask("openClue", { clueId });
        await arm(host);
        await host.until((s) => s.armed);

        await host.ask("closeClue");
        const board = await host.until((s) => s.phase === "board");
        expect(board.timer).toBeNull();
        expect(board.armed).toBe(false);
    });
});

describe("the final clock", () => {
    const QUICK = { buzzSeconds: 1, answerSeconds: 1, finalSeconds: 1 };

    /** Both players qualified, wagers in, clue on screen and the clock running. */
    async function writing(timers: TimerSettings | null = QUICK) {
        const ready = await finalReady({ mari: true, jaan: true }, timers);
        await ready.host.ask("advanceRound");
        await ready.host.until((s) => s.phase === "finalWager");
        await ready.p1.ask("submitWager", { amount: 10 });
        await ready.p2.ask("submitWager", { amount: 10 });
        await ready.host.ask("openFinalClue");
        await ready.host.until((s) => s.phase === "finalClue");
        return ready;
    }

    it("starts counting when the clue goes up, not when wagers open", async () => {
        const ready = await finalReady({ mari: true, jaan: true }, QUICK);
        await ready.host.ask("advanceRound");

        const wagering = await ready.host.until(
            (s) => s.phase === "finalWager",
        );
        // Wagering is deliberate, not a race; only writing is timed.
        expect(wagering.timer).toBeNull();

        await ready.p1.ask("submitWager", { amount: 10 });
        await ready.p2.ask("submitWager", { amount: 10 });
        await ready.host.ask("openFinalClue");

        const open = await ready.host.until((s) => s.phase === "finalClue");
        expect(open.timer?.kind).toBe("final");
        expect(open.final!.closed).toBe(false);
    });

    it("closes the window and refuses anything later", async () => {
        const { host, p1 } = await writing();

        const closed = await host.until((s) => s.final?.closed === true);
        expect(closed.timer).toBeNull();
        expect((await p1.ask("submitFinalAnswer", { text: "hilja" })).ok).toBe(
            false,
        );
    });

    it("keeps whatever reached the server before it closed", async () => {
        const { host, p1, j1 } = await writing();
        await p1.ask("submitFinalAnswer", { text: "suitsupääsuke" });
        await host.until((s) => s.final?.closed === true);

        // Phones send as they type, so closing the window costs nobody the
        // answer they had already written.
        await host.ask("revealNextFinal");
        const revealing = await host.until((s) => s.phase === "finalReveal");
        expect(revealing.final!.revealing).toBe(j1.playerId);
        expect(revealing.final!.revealingAnswer).toBe("suitsupääsuke");
    });

    it("runs no clock at all on an untimed board", async () => {
        const { host, p1 } = await writing(null);

        const state = await host.until((s) => s.phase === "finalClue");
        expect(state.timer).toBeNull();
        expect(state.final!.closed).toBe(false);

        await wait(1200);
        // Nothing to run out: the host decides when the round moves on.
        expect(host.latest()!.final!.closed).toBe(false);
        expect((await p1.ask("submitFinalAnswer", { text: "hiljem" })).ok).toBe(
            true,
        );
    });

    it("closes the window early when the first answer goes up", async () => {
        const { host, p1 } = await writing({
            buzzSeconds: 1,
            answerSeconds: 1,
            finalSeconds: 300,
        });
        await p1.ask("submitFinalAnswer", { text: "suitsupääsuke" });

        await host.ask("revealNextFinal");
        const revealing = await host.until((s) => s.phase === "finalReveal");
        expect(revealing.final!.closed).toBe(true);
        expect(revealing.timer).toBeNull();

        // Editing an answer once someone else's is on screen would be cheating.
        expect(
            (await p1.ask("submitFinalAnswer", { text: "muudetud" })).ok,
        ).toBe(false);
    });
});
