import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EDIT_TOKEN_HEADER, type Board } from "@kuldvillak/shared";
import { buildServer, type BuiltServer } from "./index";

let server: BuiltServer;

beforeEach(async () => {
    server = await buildServer({ databasePath: ":memory:" });
});

afterEach(async () => {
    await server.close();
});

/** Creates a board and returns it with the token needed to edit it. */
async function newBoard(): Promise<{ board: Board; editToken: string }> {
    const res = await server.app.inject({
        method: "POST",
        url: "/api/boards",
        payload: {},
    });
    expect(res.statusCode).toBe(201);
    return res.json();
}

const auth = (editToken: string) => ({ [EDIT_TOKEN_HEADER]: editToken });

describe("board creation", () => {
    it("starts a new board at 5x5 with the classic value ladder", async () => {
        const { board, editToken } = await newBoard();

        expect(editToken).toBeTruthy();
        expect(board.categories).toHaveLength(5);
        for (const category of board.categories) {
            expect(category.clues.map((c) => c.value)).toEqual([
                100, 200, 300, 400, 500,
            ]);
        }
    });

    it("gives every board a distinct id and edit token", async () => {
        const a = await newBoard();
        const b = await newBoard();
        expect(a.board.id).not.toBe(b.board.id);
        expect(a.editToken).not.toBe(b.editToken);
    });

    it("404s for an unknown board", async () => {
        const res = await server.app.inject({ url: "/api/boards/nope" });
        expect(res.statusCode).toBe(404);
    });
});

describe("edit authorisation", () => {
    it("refuses writes without the edit token", async () => {
        const { board } = await newBoard();
        const res = await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${board.id}`,
            payload: { title: "Kaaperdatud" },
        });
        expect(res.statusCode).toBe(403);
    });

    it("refuses writes with the wrong edit token", async () => {
        const { board } = await newBoard();
        const other = await newBoard();
        const res = await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${board.id}`,
            headers: auth(other.editToken),
            payload: { title: "Kaaperdatud" },
        });
        expect(res.statusCode).toBe(403);
    });

    it("accepts writes with the right edit token", async () => {
        const { board, editToken } = await newBoard();
        const res = await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${board.id}`,
            headers: auth(editToken),
            payload: { title: "Sõprade mäng" },
        });
        expect(res.statusCode).toBe(200);
        expect(res.json<Board>().title).toBe("Sõprade mäng");
    });

    it("will not let one board's token edit another board's clue", async () => {
        const victim = await newBoard();
        const attacker = await newBoard();
        const clueId = victim.board.categories[0]!.clues[0]!.id;

        // Correct token, but addressed through the attacker's own board.
        const res = await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${attacker.board.id}/clues/${clueId}`,
            headers: auth(attacker.editToken),
            payload: { question: "leaked" },
        });
        expect(res.statusCode).toBe(404);

        const after = await server.app.inject({
            url: `/api/boards/${victim.board.id}`,
        });
        expect(after.json<Board>().categories[0]!.clues[0]!.question).toBe("");
    });
});

describe("editing content", () => {
    it("updates only the fields supplied", async () => {
        const { board, editToken } = await newBoard();
        const clueId = board.categories[0]!.clues[0]!.id;

        await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${board.id}/clues/${clueId}`,
            headers: auth(editToken),
            payload: { question: "Eesti pikim jõgi" },
        });
        const res = await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${board.id}/clues/${clueId}`,
            headers: auth(editToken),
            payload: { answer: "Mis on Pärnu jõgi?" },
        });

        const clue = res.json<Board>().categories[0]!.clues[0]!;
        expect(clue.question).toBe("Eesti pikim jõgi");
        expect(clue.answer).toBe("Mis on Pärnu jõgi?");
        expect(clue.value).toBe(100);
    });

    it("renames a category", async () => {
        const { board, editToken } = await newBoard();
        const res = await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${board.id}/categories/${board.categories[0]!.id}`,
            headers: auth(editToken),
            payload: { title: "Geograafia" },
        });
        expect(res.json<Board>().categories[0]!.title).toBe("Geograafia");
    });
});

describe("board shape", () => {
    it("adds a category with a cell for every existing row", async () => {
        const { board, editToken } = await newBoard();
        const res = await server.app.inject({
            method: "POST",
            url: `/api/boards/${board.id}/categories`,
            headers: auth(editToken),
        });

        const updated = res.json<Board>();
        expect(updated.categories).toHaveLength(6);
        expect(updated.categories[5]!.clues).toHaveLength(5);
    });

    it("adds a row to every category at once", async () => {
        const { board, editToken } = await newBoard();
        const res = await server.app.inject({
            method: "POST",
            url: `/api/boards/${board.id}/rows`,
            headers: auth(editToken),
        });

        const updated = res.json<Board>();
        for (const category of updated.categories) {
            expect(category.clues).toHaveLength(6);
            expect(category.clues[5]!.value).toBe(600);
        }
    });

    it("closes the gap when a middle row is deleted", async () => {
        const { board, editToken } = await newBoard();

        // Mark the third row so it can be identified after renumbering.
        const thirdRowClue = board.categories[0]!.clues[2]!;
        await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${board.id}/clues/${thirdRowClue.id}`,
            headers: auth(editToken),
            payload: { question: "row-3" },
        });

        const res = await server.app.inject({
            method: "DELETE",
            url: `/api/boards/${board.id}/rows/2`,
            headers: auth(editToken),
        });

        const updated = res.json<Board>();
        for (const category of updated.categories) {
            expect(category.clues).toHaveLength(4);
        }
        // The marked row is gone, and no hole was left behind.
        const questions = updated.categories[0]!.clues.map((c) => c.question);
        expect(questions).not.toContain("row-3");
        expect(updated.categories[0]!.clues.map((c) => c.value)).toEqual([
            100, 200, 400, 500,
        ]);
    });

    it("closes the gap when a middle category is deleted", async () => {
        const { board, editToken } = await newBoard();
        await server.app.inject({
            method: "PATCH",
            url: `/api/boards/${board.id}/categories/${board.categories[1]!.id}`,
            headers: auth(editToken),
            payload: { title: "doomed" },
        });

        const res = await server.app.inject({
            method: "DELETE",
            url: `/api/boards/${board.id}/categories/${board.categories[1]!.id}`,
            headers: auth(editToken),
        });

        const updated = res.json<Board>();
        expect(updated.categories).toHaveLength(4);
        expect(updated.categories.map((c) => c.title)).not.toContain("doomed");
    });

    it("cascades clue deletion when a category goes", async () => {
        const { board, editToken } = await newBoard();
        const doomed = board.categories[0]!;

        await server.app.inject({
            method: "DELETE",
            url: `/api/boards/${board.id}/categories/${doomed.id}`,
            headers: auth(editToken),
        });

        // Its clues must not survive as orphans, or a later board would
        // inherit them through a reused position.
        const res = await server.app.inject({ url: `/api/boards/${board.id}` });
        const remaining = res
            .json<Board>()
            .categories.flatMap((c) => c.clues.map((clue) => clue.id));
        for (const clue of doomed.clues) {
            expect(remaining).not.toContain(clue.id);
        }
    });
});

describe("playing a stored board", () => {
    it("seeds a demo board that is playable out of the box", async () => {
        const res = await server.app.inject({
            url: `/api/boards/${server.demoBoardId}`,
        });
        expect(res.statusCode).toBe(200);

        const board = res.json<Board>();
        expect(board.categories.length).toBeGreaterThan(0);
        expect(board.categories[0]!.clues[0]!.question).toBeTruthy();
        expect(board.categories[0]!.clues[0]!.answer).toBeTruthy();
    });
});
