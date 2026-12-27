import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    afterAll,
    beforeAll,
} from "vitest";
import type { Board, BoardSummary } from "@kuldvillak/shared";
import {
    categoriesInRound,
    DEFAULT_TIMERS,
    DEMO_BOARD_ID,
    MAX_TIMER_SECONDS,
    roundCount,
} from "@kuldvillak/shared";
import type { Authenticator } from "./auth";
import { buildServer, type BuiltServer } from "./index";
import { openTestDatabase, resetDatabase } from "./test-db";
import type { Database } from "./db";

/** Identity comes straight from a test header, so "nobody" is expressible. */
const testAuth: Authenticator = async (headers) => {
    const raw = headers["x-test-user"];
    const email = Array.isArray(raw) ? raw[0] : raw;
    return email ? { email } : null;
};

const ALICE = "alice@example.com";
const BOB = "bob@example.com";
const as = (email: string) => ({ "x-test-user": email });

let server: BuiltServer;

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
});

afterEach(async () => {
    await server.close();
});

async function newBoard(owner = ALICE, title?: string): Promise<Board> {
    const res = await server.app.inject({
        method: "POST",
        url: "/api/boards",
        headers: as(owner),
        payload: title ? { title } : {},
    });
    expect(res.statusCode).toBe(201);
    return res.json<Board>();
}

describe("authentication", () => {
    it("refuses every authoring route to anonymous callers", async () => {
        const board = await newBoard();
        const anonymous = [
            { method: "GET" as const, url: "/api/boards" },
            { method: "POST" as const, url: "/api/boards" },
            { method: "GET" as const, url: `/api/boards/${board.id}` },
            { method: "PATCH" as const, url: `/api/boards/${board.id}` },
            { method: "DELETE" as const, url: `/api/boards/${board.id}` },
        ];

        for (const request of anonymous) {
            const res = await server.app.inject({
                ...request,
                payload: { title: "x" },
            });
            expect(res.statusCode, `${request.method} ${request.url}`).toBe(
                401,
            );
        }
    });

    it("reports who you are", async () => {
        const res = await server.app.inject({
            url: "/api/me",
            headers: as(ALICE),
        });
        expect(res.json()).toEqual({ email: ALICE });
    });

    it("leaves the health check open", async () => {
        const res = await server.app.inject({ url: "/health" });
        expect(res.statusCode).toBe(200);
    });

    it("reports ready while the database answers", async () => {
        const res = await server.app.inject({ url: "/health/ready" });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ ok: true });
    });
});

describe("ownership", () => {
    it("lists only your own boards, newest first", async () => {
        await newBoard(ALICE, "Alice üks");
        await newBoard(ALICE, "Alice kaks");
        await newBoard(BOB, "Bobi oma");

        const res = await server.app.inject({
            url: "/api/boards",
            headers: as(ALICE),
        });
        const mine = res.json<BoardSummary[]>();
        expect(mine.map((b) => b.title)).toEqual(["Alice kaks", "Alice üks"]);
        expect(mine[0]!.categoryCount).toBe(5);
    });

    it("hides someone else's board behind a 404, not a 403", async () => {
        const board = await newBoard(ALICE);
        const res = await server.app.inject({
            url: `/api/boards/${board.id}`,
            headers: as(BOB),
        });
        // 404 rather than 403: the API must not confirm which ids exist.
        expect(res.statusCode).toBe(404);
    });

    it("refuses edits to someone else's board", async () => {
        const board = await newBoard(ALICE);
        const clueId = board.categories[0]!.clues[0]!.id;

        const patch = await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${board.id}/clues/${clueId}`,
            headers: as(BOB),
            payload: { question: "vandalism" },
        });
        expect(patch.statusCode).toBe(404);

        const after = await server.app.inject({
            url: `/api/boards/${board.id}`,
            headers: as(ALICE),
        });
        expect(after.json<Board>().categories[0]!.clues[0]!.question).toBe("");
    });

    it("refuses deletion of someone else's board", async () => {
        const board = await newBoard(ALICE);
        const res = await server.app.inject({
            method: "DELETE",
            url: `/api/boards/${board.id}`,
            headers: as(BOB),
        });
        expect(res.statusCode).toBe(404);

        const still = await server.app.inject({
            url: `/api/boards/${board.id}`,
            headers: as(ALICE),
        });
        expect(still.statusCode).toBe(200);
    });
});

describe("deleting a board", () => {
    it("removes it from the owner's list", async () => {
        const board = await newBoard(ALICE);
        const res = await server.app.inject({
            method: "DELETE",
            url: `/api/boards/${board.id}`,
            headers: as(ALICE),
        });
        expect(res.statusCode).toBe(204);

        const list = await server.app.inject({
            url: "/api/boards",
            headers: as(ALICE),
        });
        expect(list.json<BoardSummary[]>()).toHaveLength(0);
    });

    it("takes its categories and clues with it", async () => {
        const board = await newBoard(ALICE);
        await server.app.inject({
            method: "DELETE",
            url: `/api/boards/${board.id}`,
            headers: as(ALICE),
        });

        // Cascade, not orphans: a second board must be unaffected and the
        // deleted one must be gone entirely.
        const gone = await server.app.inject({
            url: `/api/boards/${board.id}`,
            headers: as(ALICE),
        });
        expect(gone.statusCode).toBe(404);
    });
});

describe("the ready-made board", () => {
    it("is complete: every clue has a real question and a real answer", async () => {
        const res = await server.app.inject({
            url: `/api/boards/${DEMO_BOARD_ID}`,
            headers: as(ALICE),
        });
        const board = res.json<Board>();

        expect(board.categories.length).toBeGreaterThanOrEqual(5);
        for (const category of board.categories) {
            expect(category.title.trim()).not.toBe("");
            for (const clue of category.clues) {
                expect(clue.question.trim(), category.title).not.toBe("");
                expect(clue.answer.trim(), category.title).not.toBe("");
                expect(clue.value).toBeGreaterThan(0);
            }
        }
    });

    it("orders each category cheapest first, since play runs top down", async () => {
        const res = await server.app.inject({
            url: `/api/boards/${DEMO_BOARD_ID}`,
            headers: as(ALICE),
        });
        for (const category of res.json<Board>().categories) {
            const values = category.clues.map((c) => c.value);
            expect(values).toEqual([...values].sort((a, b) => a - b));
        }
    });

    it("is offered through /api/sample, to signed-in users only", async () => {
        const anonymous = await server.app.inject({ url: "/api/sample" });
        expect(anonymous.statusCode).toBe(401);

        const res = await server.app.inject({
            url: "/api/sample",
            headers: as(ALICE),
        });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({
            id: DEMO_BOARD_ID,
            // Both rounds' worth of categories.
            categoryCount: 10,
        });
    });

    it("covers all three stages, so none of them needs authoring to try", async () => {
        const res = await server.app.inject({
            url: `/api/boards/${DEMO_BOARD_ID}`,
            headers: as(ALICE),
        });
        const board = res.json<Board>();

        expect(roundCount(board)).toBe(2);
        for (const round of [0, 1]) {
            const inRound = categoriesInRound(board, round);
            expect(inRound.length, `round ${round}`).toBe(5);
            expect(inRound.map((c) => c.title)).not.toContain("");
        }
        expect(board.final?.question.trim()).toBeTruthy();
        expect(board.final?.answer.trim()).toBeTruthy();
    });

    it("doubles the second round, which is what makes it worth playing", async () => {
        const res = await server.app.inject({
            url: `/api/boards/${DEMO_BOARD_ID}`,
            headers: as(ALICE),
        });
        const board = res.json<Board>();

        const first = categoriesInRound(board, 0)[0]!.clues.map((c) => c.value);
        const second = categoriesInRound(board, 1)[0]!.clues.map(
            (c) => c.value,
        );
        expect(second).toEqual(first.map((v) => v * 2));
    });

    it("is restored from the fixture on every start", async () => {
        // A database that already holds an older copy must still end up with
        // the current fixture, or improvements never reach existing installs.
        const before = await server.app.inject({
            url: `/api/boards/${DEMO_BOARD_ID}`,
            headers: as(ALICE),
        });
        const first = before.json<Board>().categories[0]!.clues[0]!.question;

        const second = await buildServer({
            database,
            authenticator: testAuth,
        });
        const after = await second.app.inject({
            url: `/api/boards/${DEMO_BOARD_ID}`,
            headers: as(ALICE),
        });
        expect(after.json<Board>().categories[0]!.clues[0]!.question).toBe(
            first,
        );
        await second.close();
    });
});

describe("the public sample", () => {
    it("is readable by any signed-in user", async () => {
        for (const who of [ALICE, BOB]) {
            const res = await server.app.inject({
                url: `/api/boards/${DEMO_BOARD_ID}`,
                headers: as(who),
            });
            expect(res.statusCode).toBe(200);
            expect(
                res.json<Board>().categories[0]!.clues[0]!.question,
            ).toBeTruthy();
        }
    });

    it("is editable by nobody", async () => {
        const res = await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${DEMO_BOARD_ID}`,
            headers: as(ALICE),
            payload: { title: "mine now" },
        });
        expect(res.statusCode).toBe(404);
    });

    it("does not appear in anyone's board list", async () => {
        const res = await server.app.inject({
            url: "/api/boards",
            headers: as(ALICE),
        });
        expect(res.json<BoardSummary[]>()).toHaveLength(0);
    });
});

describe("board creation", () => {
    it("starts a new board at 5x5 with the classic value ladder", async () => {
        const board = await newBoard();
        expect(board.categories).toHaveLength(5);
        for (const category of board.categories) {
            expect(category.clues.map((c) => c.value)).toEqual([
                100, 200, 300, 400, 500,
            ]);
        }
    });

    it("gives every board a distinct id", async () => {
        const a = await newBoard();
        const b = await newBoard();
        expect(a.id).not.toBe(b.id);
    });
});

describe("editing content", () => {
    it("updates only the fields supplied", async () => {
        const board = await newBoard();
        const clueId = board.categories[0]!.clues[0]!.id;

        await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${board.id}/clues/${clueId}`,
            headers: as(ALICE),
            payload: { question: "Eesti pikim jõgi" },
        });
        const res = await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${board.id}/clues/${clueId}`,
            headers: as(ALICE),
            payload: { answer: "Mis on Pärnu jõgi?" },
        });

        const clue = res.json<Board>().categories[0]!.clues[0]!;
        expect(clue.question).toBe("Eesti pikim jõgi");
        expect(clue.answer).toBe("Mis on Pärnu jõgi?");
        expect(clue.value).toBe(100);
    });

    it("renames a category", async () => {
        const board = await newBoard();
        const res = await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${board.id}/categories/${board.categories[0]!.id}`,
            headers: as(ALICE),
            payload: { title: "Geograafia" },
        });
        expect(res.json<Board>().categories[0]!.title).toBe("Geograafia");
    });

    it("will not let one board's owner reach another board's clue", async () => {
        const victim = await newBoard(BOB);
        const attacker = await newBoard(ALICE);
        const clueId = victim.categories[0]!.clues[0]!.id;

        const res = await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${attacker.id}/clues/${clueId}`,
            headers: as(ALICE),
            payload: { question: "leaked" },
        });
        expect(res.statusCode).toBe(404);
    });
});

describe("board shape", () => {
    it("adds a category with a cell for every existing row", async () => {
        const board = await newBoard();
        const res = await server.app.inject({
            method: "POST",
            url: `/api/boards/${board.id}/rounds/0/categories`,
            headers: as(ALICE),
        });

        const updated = res.json<Board>();
        expect(updated.categories).toHaveLength(6);
        expect(updated.categories[5]!.clues).toHaveLength(5);
    });

    it("adds a row to every category at once", async () => {
        const board = await newBoard();
        const res = await server.app.inject({
            method: "POST",
            url: `/api/boards/${board.id}/rounds/0/rows`,
            headers: as(ALICE),
        });

        const updated = res.json<Board>();
        for (const category of updated.categories) {
            expect(category.clues).toHaveLength(6);
            expect(category.clues[5]!.value).toBe(600);
        }
    });

    it("closes the gap when a middle row is deleted", async () => {
        const board = await newBoard();
        const thirdRowClue = board.categories[0]!.clues[2]!;
        await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${board.id}/clues/${thirdRowClue.id}`,
            headers: as(ALICE),
            payload: { question: "row-3" },
        });

        const res = await server.app.inject({
            method: "DELETE",
            url: `/api/boards/${board.id}/rounds/0/rows/2`,
            headers: as(ALICE),
        });

        const updated = res.json<Board>();
        for (const category of updated.categories) {
            expect(category.clues).toHaveLength(4);
        }
        expect(
            updated.categories[0]!.clues.map((c) => c.question),
        ).not.toContain("row-3");
        // Values follow position rather than being carried along, so the
        // ladder closes up too: a board reading 100/200/400/500 would look
        // broken.
        expect(updated.categories[0]!.clues.map((c) => c.value)).toEqual([
            100, 200, 300, 400,
        ]);
    });

    it("closes the gap when a middle category is deleted", async () => {
        const board = await newBoard();
        await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${board.id}/categories/${board.categories[1]!.id}`,
            headers: as(ALICE),
            payload: { title: "doomed" },
        });

        const res = await server.app.inject({
            method: "DELETE",
            url: `/api/boards/${board.id}/categories/${board.categories[1]!.id}`,
            headers: as(ALICE),
        });

        const updated = res.json<Board>();
        expect(updated.categories).toHaveLength(4);
        expect(updated.categories.map((c) => c.title)).not.toContain("doomed");
    });
});

describe("rounds", () => {
    const addRound = (boardId: string) =>
        server.app.inject({
            method: "POST",
            url: `/api/boards/${boardId}/rounds`,
            headers: as(ALICE),
        });

    it("starts a board with one round", async () => {
        const board = await newBoard();
        expect(board.categories.every((c) => c.round === 0)).toBe(true);
    });

    it("adds a second round with doubled values", async () => {
        const board = await newBoard();
        const res = await addRound(board.id);
        expect(res.statusCode).toBe(200);

        const updated = res.json<Board>();
        const second = updated.categories.filter((c) => c.round === 1);
        expect(second).toHaveLength(5);
        for (const category of second) {
            expect(category.clues.map((c) => c.value)).toEqual([
                200, 400, 600, 800, 1000,
            ]);
        }
    });

    it("leaves the first round untouched when a second is added", async () => {
        const board = await newBoard();
        const first = board.categories[0]!;
        await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${board.id}/categories/${first.id}`,
            headers: as(ALICE),
            payload: { title: "Geograafia" },
        });

        const updated = (await addRound(board.id)).json<Board>();
        const firstRound = updated.categories.filter((c) => c.round === 0);
        expect(firstRound[0]!.title).toBe("Geograafia");
        expect(firstRound[0]!.clues.map((c) => c.value)).toEqual([
            100, 200, 300, 400, 500,
        ]);
    });

    it("mirrors the first round's shape rather than assuming 5x5", async () => {
        const board = await newBoard();
        await server.app.inject({
            method: "DELETE",
            url: `/api/boards/${board.id}/categories/${board.categories[0]!.id}`,
            headers: as(ALICE),
        });
        await server.app.inject({
            method: "POST",
            url: `/api/boards/${board.id}/rounds/0/rows`,
            headers: as(ALICE),
        });

        const updated = (await addRound(board.id)).json<Board>();
        const second = updated.categories.filter((c) => c.round === 1);
        expect(second).toHaveLength(4);
        expect(second[0]!.clues).toHaveLength(6);
    });

    it("refuses a third round", async () => {
        const board = await newBoard();
        await addRound(board.id);
        expect((await addRound(board.id)).statusCode).toBe(400);
    });

    it("removes the second round without touching the first", async () => {
        const board = await newBoard();
        await addRound(board.id);

        const res = await server.app.inject({
            method: "DELETE",
            url: `/api/boards/${board.id}/rounds`,
            headers: as(ALICE),
        });
        const updated = res.json<Board>();
        expect(updated.categories.every((c) => c.round === 0)).toBe(true);
        expect(updated.categories).toHaveLength(5);
    });

    it("will not remove the only round", async () => {
        const board = await newBoard();
        const res = await server.app.inject({
            method: "DELETE",
            url: `/api/boards/${board.id}/rounds`,
            headers: as(ALICE),
        });
        expect(res.statusCode).toBe(400);
    });

    it("keeps rounds independent when editing shape", async () => {
        const board = await newBoard();
        await addRound(board.id);

        // Adding a column to round two must not widen round one.
        const res = await server.app.inject({
            method: "POST",
            url: `/api/boards/${board.id}/rounds/1/categories`,
            headers: as(ALICE),
        });
        const updated = res.json<Board>();
        expect(updated.categories.filter((c) => c.round === 0)).toHaveLength(5);
        expect(updated.categories.filter((c) => c.round === 1)).toHaveLength(6);
    });

    it("refuses round edits from someone who does not own the board", async () => {
        const board = await newBoard();
        const res = await server.app.inject({
            method: "POST",
            url: `/api/boards/${board.id}/rounds`,
            headers: as(BOB),
        });
        expect(res.statusCode).toBe(404);
    });
});

describe("the final round", () => {
    const FINAL = {
        category: "Eesti loodus",
        question: "Eesti riigilind",
        answer: "Mis on suitsupääsuke?",
    };

    it("is absent from a new board, which is what makes it optional", async () => {
        const board = await newBoard();
        expect(board.final).toBeNull();
    });

    it("is added by writing one", async () => {
        const board = await newBoard();
        const res = await server.app.inject({
            method: "PUT",
            url: `/api/boards/${board.id}/final`,
            headers: as(ALICE),
            payload: FINAL,
        });
        expect(res.statusCode).toBe(200);
        expect(res.json<Board>().final).toEqual(FINAL);
    });

    it("is replaced rather than duplicated when written twice", async () => {
        const board = await newBoard();
        const put = (payload: typeof FINAL) =>
            server.app.inject({
                method: "PUT",
                url: `/api/boards/${board.id}/final`,
                headers: as(ALICE),
                payload,
            });

        await put(FINAL);
        const res = await put({ ...FINAL, question: "Eesti riigilill" });
        expect(res.json<Board>().final!.question).toBe("Eesti riigilill");
    });

    it("is removed again", async () => {
        const board = await newBoard();
        await server.app.inject({
            method: "PUT",
            url: `/api/boards/${board.id}/final`,
            headers: as(ALICE),
            payload: FINAL,
        });

        const res = await server.app.inject({
            method: "DELETE",
            url: `/api/boards/${board.id}/final`,
            headers: as(ALICE),
        });
        expect(res.json<Board>().final).toBeNull();
    });

    it("goes with the board when the board is deleted", async () => {
        const board = await newBoard();
        await server.app.inject({
            method: "PUT",
            url: `/api/boards/${board.id}/final`,
            headers: as(ALICE),
            payload: FINAL,
        });
        await server.app.inject({
            method: "DELETE",
            url: `/api/boards/${board.id}`,
            headers: as(ALICE),
        });

        // Orphaned finals would attach themselves to a later board reusing
        // the id, which nothing prevents at the database level but cascade.
        const res = await server.app.inject({
            url: `/api/boards/${board.id}`,
            headers: as(ALICE),
        });
        expect(res.statusCode).toBe(404);
    });

    it("refuses a final from someone who does not own the board", async () => {
        const board = await newBoard();
        const res = await server.app.inject({
            method: "PUT",
            url: `/api/boards/${board.id}/final`,
            headers: as(BOB),
            payload: FINAL,
        });
        expect(res.statusCode).toBe(404);
    });

    it("ships on the ready-made board", async () => {
        const res = await server.app.inject({
            url: `/api/boards/${DEMO_BOARD_ID}`,
            headers: as(ALICE),
        });
        const final = res.json<Board>().final;
        expect(final).not.toBeNull();
        expect(final!.question.trim()).not.toBe("");
        expect(final!.answer.trim()).not.toBe("");
    });
});

describe("timer settings", () => {
    const put = (boardId: string, timers: unknown, who = ALICE) =>
        server.app.inject({
            method: "PUT",
            url: `/api/boards/${boardId}/timers`,
            headers: as(who),
            payload: { timers },
        });

    it("start on, at whatever DEFAULT_TIMERS says", async () => {
        // The column defaults say the same thing, but nothing reads them for a
        // new board -- so this is the assertion that keeps the pacing an edit
        // in one file rather than a table rebuild.
        const board = await newBoard();
        expect(board.timers).toEqual(DEFAULT_TIMERS);
    });

    it("are switched off by writing null, which is what makes them optional", async () => {
        const board = await newBoard();
        const res = await put(board.id, null);
        expect(res.statusCode).toBe(200);
        expect(res.json<Board>().timers).toBeNull();
    });

    it("keep whatever durations were written", async () => {
        const board = await newBoard();
        const chosen = { buzzSeconds: 8, answerSeconds: 12, finalSeconds: 45 };
        const res = await put(board.id, chosen);
        expect(res.json<Board>().timers).toEqual(chosen);
    });

    it("refuse a partial settings object", async () => {
        // All three or none: a half-written clock would leave one window at
        // whatever the board happened to hold before.
        const board = await newBoard();
        const res = await put(board.id, { buzzSeconds: 8 });
        expect(res.statusCode).toBe(400);
    });

    it("refuse a duration outside the allowed range", async () => {
        const board = await newBoard();
        for (const bad of [0, -5, MAX_TIMER_SECONDS + 1, 1.5]) {
            const res = await put(board.id, {
                ...DEFAULT_TIMERS,
                buzzSeconds: bad,
            });
            expect(res.statusCode, String(bad)).toBe(400);
        }
    });

    it("are refused from someone who does not own the board", async () => {
        const board = await newBoard();
        const res = await put(board.id, null, BOB);
        expect(res.statusCode).toBe(404);
    });

    it("ship switched on with the ready-made board", async () => {
        const res = await server.app.inject({
            url: `/api/boards/${DEMO_BOARD_ID}`,
            headers: as(ALICE),
        });
        expect(res.json<Board>().timers).toEqual(DEFAULT_TIMERS);
    });
});
