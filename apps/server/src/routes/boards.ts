import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
    CreateBoardInput,
    EDIT_TOKEN_HEADER,
    UpdateBoardInput,
    UpdateCategoryInput,
    UpdateClueInput,
} from "@kuldvillak/shared";
import type { Db } from "../db";
import * as repo from "../boards-repo";

/** Constant-time compare so a wrong token leaks nothing through timing. */
function tokensMatch(provided: string, expected: string): boolean {
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
}

export function registerBoardRoutes(app: FastifyInstance, db: Db): void {
    /**
     * Resolves write access. Returns the board id on success, or sends the
     * response and returns null -- callers must return immediately when null.
     */
    function requireEditor(
        request: FastifyRequest,
        reply: FastifyReply,
        boardId: string,
    ): string | null {
        const expected = repo.getEditToken(db, boardId);
        if (!expected) {
            reply.code(404).send({ error: "Tabelit ei leitud" });
            return null;
        }

        const header = request.headers[EDIT_TOKEN_HEADER];
        const provided = Array.isArray(header) ? header[0] : header;
        if (!provided || !tokensMatch(provided, expected)) {
            reply.code(403).send({ error: "Puudub muutmisõigus" });
            return null;
        }
        return boardId;
    }

    /** Every mutation answers with the whole board, mirroring how game state
     * is broadcast: one shape to render, no client-side patching. */
    function sendBoard(reply: FastifyReply, boardId: string) {
        const board = repo.getBoard(db, boardId);
        if (!board) return reply.code(404).send({ error: "Tabelit ei leitud" });
        return reply.send(board);
    }

    app.post("/api/boards", async (request, reply) => {
        const parsed = CreateBoardInput.safeParse(request.body ?? {});
        if (!parsed.success) {
            return reply.code(400).send({ error: "Vigane pealkiri" });
        }
        const { board, editToken } = repo.createBoard(db, parsed.data);
        return reply.code(201).send({ board, editToken });
    });

    app.get<{ Params: { boardId: string } }>(
        "/api/boards/:boardId",
        async (request, reply) => {
            // Read access is granted by knowing the unguessable id. The host
            // needs answers, and players never fetch boards directly.
            const board = repo.getBoard(db, request.params.boardId);
            if (!board) {
                return reply.code(404).send({ error: "Tabelit ei leitud" });
            }
            return reply.send(board);
        },
    );

    app.patch<{ Params: { boardId: string } }>(
        "/api/boards/:boardId",
        async (request, reply) => {
            const boardId = requireEditor(
                request,
                reply,
                request.params.boardId,
            );
            if (!boardId) return;

            const parsed = UpdateBoardInput.safeParse(request.body);
            if (!parsed.success) {
                return reply.code(400).send({ error: "Vigane pealkiri" });
            }
            repo.updateBoardTitle(db, boardId, parsed.data.title);
            return sendBoard(reply, boardId);
        },
    );

    app.post<{ Params: { boardId: string } }>(
        "/api/boards/:boardId/categories",
        async (request, reply) => {
            const boardId = requireEditor(
                request,
                reply,
                request.params.boardId,
            );
            if (!boardId) return;
            repo.addCategory(db, boardId);
            return sendBoard(reply, boardId);
        },
    );

    app.patch<{ Params: { boardId: string; categoryId: string } }>(
        "/api/boards/:boardId/categories/:categoryId",
        async (request, reply) => {
            const boardId = requireEditor(
                request,
                reply,
                request.params.boardId,
            );
            if (!boardId) return;

            const parsed = UpdateCategoryInput.safeParse(request.body);
            if (!parsed.success) {
                return reply.code(400).send({ error: "Vigane pealkiri" });
            }
            const ok = repo.updateCategoryTitle(
                db,
                boardId,
                request.params.categoryId,
                parsed.data.title,
            );
            if (!ok) {
                return reply.code(404).send({ error: "Kategooriat ei leitud" });
            }
            return sendBoard(reply, boardId);
        },
    );

    app.delete<{ Params: { boardId: string; categoryId: string } }>(
        "/api/boards/:boardId/categories/:categoryId",
        async (request, reply) => {
            const boardId = requireEditor(
                request,
                reply,
                request.params.boardId,
            );
            if (!boardId) return;

            const ok = repo.deleteCategory(
                db,
                boardId,
                request.params.categoryId,
            );
            if (!ok) {
                return reply.code(404).send({ error: "Kategooriat ei leitud" });
            }
            return sendBoard(reply, boardId);
        },
    );

    app.post<{ Params: { boardId: string } }>(
        "/api/boards/:boardId/rows",
        async (request, reply) => {
            const boardId = requireEditor(
                request,
                reply,
                request.params.boardId,
            );
            if (!boardId) return;
            repo.addRow(db, boardId);
            return sendBoard(reply, boardId);
        },
    );

    app.delete<{ Params: { boardId: string; position: string } }>(
        "/api/boards/:boardId/rows/:position",
        async (request, reply) => {
            const boardId = requireEditor(
                request,
                reply,
                request.params.boardId,
            );
            if (!boardId) return;

            const position = Number(request.params.position);
            if (!Number.isInteger(position) || position < 0) {
                return reply.code(400).send({ error: "Vigane rida" });
            }
            if (!repo.deleteRow(db, boardId, position)) {
                return reply.code(404).send({ error: "Rida ei leitud" });
            }
            return sendBoard(reply, boardId);
        },
    );

    app.patch<{ Params: { boardId: string; clueId: string } }>(
        "/api/boards/:boardId/clues/:clueId",
        async (request, reply) => {
            const boardId = requireEditor(
                request,
                reply,
                request.params.boardId,
            );
            if (!boardId) return;

            const parsed = UpdateClueInput.safeParse(request.body);
            if (!parsed.success) {
                return reply.code(400).send({ error: "Vigane küsimus" });
            }
            const ok = repo.updateClue(
                db,
                boardId,
                request.params.clueId,
                parsed.data,
            );
            if (!ok) {
                return reply.code(404).send({ error: "Küsimust ei leitud" });
            }
            return sendBoard(reply, boardId);
        },
    );
}
