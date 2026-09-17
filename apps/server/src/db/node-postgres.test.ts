/**
 * The driver production actually uses.
 *
 * Every other test runs against PGlite in-process, which is real Postgres but
 * not the real connection path: no pool, no sockets, no `pg`. This one puts a
 * PGlite behind a socket speaking the Postgres wire protocol and points
 * node-postgres at it, so the code that runs on the server -- the pool, the
 * boot retry, the migrator -- is exercised rather than assumed.
 */
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Database } from "./index";
import {
    addRound,
    addRow,
    createBoard,
    getBoard,
    reseedSampleBoard,
} from "../boards-repo";

const PORT = 55_433;

let pg: PGlite;
let socket: PGLiteSocketServer;
let database: Database;

beforeAll(async () => {
    pg = new PGlite();
    await pg.waitReady;
    socket = new PGLiteSocketServer({ db: pg, port: PORT, host: "127.0.0.1" });
    await socket.start();
    database = await createDb(`postgres://postgres@127.0.0.1:${PORT}/postgres`);
});

afterAll(async () => {
    await database.close();
    await socket.stop();
    await pg.close();
});

describe("over a real Postgres connection", () => {
    it("runs the migrations and seeds the sample board", async () => {
        const id = await reseedSampleBoard(database.db);
        const board = await getBoard(database.db, id);

        expect(board).not.toBeNull();
        expect(board!.categories.length).toBeGreaterThan(0);
        expect(board!.final).not.toBeNull();
    });

    it("commits a transaction that reads its own uncommitted rows", async () => {
        const board = await createBoard(database.db, {
            ownerId: "owner@example.com",
        });
        const before = (await getBoard(database.db, board.id))!.categories[0]!
            .clues.length;

        // addRow reads the board's shape inside the transaction that is
        // changing it. Getting that wrong reads stale rows on a pool and
        // deadlocks on a single connection, and only a real driver shows which.
        await addRow(database.db, board.id, 0);

        const after = (await getBoard(database.db, board.id))!.categories[0]!
            .clues.length;
        expect(after).toBe(before + 1);
    });

    it("adds a second round through the same path", async () => {
        const board = await createBoard(database.db, {
            ownerId: "owner@example.com",
        });
        await addRound(database.db, board.id);

        const rounds = new Set(
            (await getBoard(database.db, board.id))!.categories.map(
                (c) => c.round,
            ),
        );
        expect(rounds).toEqual(new Set([0, 1]));
    });
});
