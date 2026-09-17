import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
    DEMO_BOARD_ID,
    CreateBoardInput,
    UpdateBoardInput,
    UpdateCategoryInput,
    UpdateClueInput,
    UpdateFinalInput,
    UpdateTimersInput,
} from "@kuldvillak/shared";
import type { Authenticator, Identity } from "../auth";
import type { Db } from "../db";
import * as repo from "../boards-repo";

export function registerBoardRoutes(
    app: FastifyInstance,
    db: Db,
    auth: Authenticator,
): void {
    /** Resolves the signed-in user, or answers 401 and returns null. */
    async function requireUser(
        request: FastifyRequest,
        reply: FastifyReply,
    ): Promise<Identity | null> {
        const identity = await auth(request.headers);
        if (!identity) {
            reply.code(401).send({ error: "Logi sisse" });
            return null;
        }
        return identity;
    }

    /**
     * Write access: signed in, and the owner of this board.
     *
     * A board owned by somebody else answers 404 rather than 403, so the API
     * does not confirm which board ids exist to people who cannot see them.
     */
    async function requireOwner(
        request: FastifyRequest,
        reply: FastifyReply,
        boardId: string,
    ): Promise<string | null> {
        const identity = await requireUser(request, reply);
        if (!identity) return null;

        const owner = await repo.getBoardOwner(db, boardId);
        if (!owner || owner.ownerId !== identity.email) {
            reply.code(404).send({ error: "Tabelit ei leitud" });
            return null;
        }
        return boardId;
    }

    /** Every mutation answers with the whole board, mirroring how game state
     * is broadcast: one shape to render, no client-side patching. */
    async function sendBoard(reply: FastifyReply, boardId: string) {
        const board = await repo.getBoard(db, boardId);
        if (!board) return reply.code(404).send({ error: "Tabelit ei leitud" });
        return reply.send(board);
    }

    app.get("/api/me", async (request, reply) => {
        const identity = await auth(request.headers);
        if (!identity) return reply.code(401).send({ error: "Logi sisse" });
        return reply.send({ email: identity.email });
    });

    /**
     * The ready-made board. Separate from /api/boards because it belongs to
     * nobody and so appears in no one's list, but every signed-in user can
     * play it.
     */
    app.get("/api/sample", async (request, reply) => {
        const identity = await requireUser(request, reply);
        if (!identity) return;

        const summary = await repo.getBoardSummary(db, DEMO_BOARD_ID);
        if (!summary) {
            return reply.code(404).send({ error: "Näidistabelit ei leitud" });
        }
        return reply.send(summary);
    });

    app.get("/api/boards", async (request, reply) => {
        const identity = await requireUser(request, reply);
        if (!identity) return;
        return reply.send(await repo.listBoardsByOwner(db, identity.email));
    });

    app.post("/api/boards", async (request, reply) => {
        const identity = await requireUser(request, reply);
        if (!identity) return;

        const parsed = CreateBoardInput.safeParse(request.body ?? {});
        if (!parsed.success) {
            return reply.code(400).send({ error: "Vigane pealkiri" });
        }
        const board = await repo.createBoard(db, {
            ownerId: identity.email,
            title: parsed.data.title,
        });
        return reply.code(201).send(board);
    });

    app.get<{ Params: { boardId: string } }>(
        "/api/boards/:boardId",
        async (request, reply) => {
            const identity = await requireUser(request, reply);
            if (!identity) return;

            const owner = await repo.getBoardOwner(db, request.params.boardId);
            // Readable by its owner, or by anyone if it is *the* sample.
            // Deliberately not "any ownerless board": a board orphaned by a
            // bad migration must not silently become world-readable.
            const visible =
                owner &&
                (owner.ownerId === identity.email ||
                    request.params.boardId === DEMO_BOARD_ID);
            if (!visible) {
                return reply.code(404).send({ error: "Tabelit ei leitud" });
            }
            return await sendBoard(reply, request.params.boardId);
        },
    );

    app.delete<{ Params: { boardId: string } }>(
        "/api/boards/:boardId",
        async (request, reply) => {
            const boardId = await requireOwner(
                request,
                reply,
                request.params.boardId,
            );
            if (!boardId) return;

            await repo.deleteBoard(db, boardId);
            return reply.code(204).send();
        },
    );

    app.patch<{ Params: { boardId: string } }>(
        "/api/boards/:boardId",
        async (request, reply) => {
            const boardId = await requireOwner(
                request,
                reply,
                request.params.boardId,
            );
            if (!boardId) return;

            const parsed = UpdateBoardInput.safeParse(request.body);
            if (!parsed.success) {
                return reply.code(400).send({ error: "Vigane pealkiri" });
            }
            await repo.updateBoardTitle(db, boardId, parsed.data.title);
            return await sendBoard(reply, boardId);
        },
    );

    app.post<{ Params: { boardId: string; round: string } }>(
        "/api/boards/:boardId/rounds/:round/categories",
        async (request, reply) => {
            const boardId = await requireOwner(
                request,
                reply,
                request.params.boardId,
            );
            if (!boardId) return;

            const round = Number(request.params.round);
            if (!Number.isInteger(round) || round < 0) {
                return reply.code(400).send({ error: "Vigane voor" });
            }
            await repo.addCategory(db, boardId, round);
            return await sendBoard(reply, boardId);
        },
    );

    app.patch<{ Params: { boardId: string; categoryId: string } }>(
        "/api/boards/:boardId/categories/:categoryId",
        async (request, reply) => {
            const boardId = await requireOwner(
                request,
                reply,
                request.params.boardId,
            );
            if (!boardId) return;

            const parsed = UpdateCategoryInput.safeParse(request.body);
            if (!parsed.success) {
                return reply.code(400).send({ error: "Vigane pealkiri" });
            }
            const ok = await repo.updateCategoryTitle(
                db,
                boardId,
                request.params.categoryId,
                parsed.data.title,
            );
            if (!ok) {
                return reply.code(404).send({ error: "Kategooriat ei leitud" });
            }
            return await sendBoard(reply, boardId);
        },
    );

    app.delete<{ Params: { boardId: string; categoryId: string } }>(
        "/api/boards/:boardId/categories/:categoryId",
        async (request, reply) => {
            const boardId = await requireOwner(
                request,
                reply,
                request.params.boardId,
            );
            if (!boardId) return;

            const ok = await repo.deleteCategory(
                db,
                boardId,
                request.params.categoryId,
            );
            if (!ok) {
                return reply.code(404).send({ error: "Kategooriat ei leitud" });
            }
            return await sendBoard(reply, boardId);
        },
    );

    app.post<{ Params: { boardId: string; round: string } }>(
        "/api/boards/:boardId/rounds/:round/rows",
        async (request, reply) => {
            const boardId = await requireOwner(
                request,
                reply,
                request.params.boardId,
            );
            if (!boardId) return;

            const round = Number(request.params.round);
            if (!Number.isInteger(round) || round < 0) {
                return reply.code(400).send({ error: "Vigane voor" });
            }
            await repo.addRow(db, boardId, round);
            return await sendBoard(reply, boardId);
        },
    );

    app.delete<{
        Params: { boardId: string; round: string; position: string };
    }>(
        "/api/boards/:boardId/rounds/:round/rows/:position",
        async (request, reply) => {
            const boardId = await requireOwner(
                request,
                reply,
                request.params.boardId,
            );
            if (!boardId) return;

            const round = Number(request.params.round);
            const position = Number(request.params.position);
            if (!Number.isInteger(round) || round < 0) {
                return reply.code(400).send({ error: "Vigane voor" });
            }
            if (!Number.isInteger(position) || position < 0) {
                return reply.code(400).send({ error: "Vigane rida" });
            }
            if (!(await repo.deleteRow(db, boardId, round, position))) {
                return reply.code(404).send({ error: "Rida ei leitud" });
            }
            return await sendBoard(reply, boardId);
        },
    );

    app.post<{ Params: { boardId: string } }>(
        "/api/boards/:boardId/rounds",
        async (request, reply) => {
            const boardId = await requireOwner(
                request,
                reply,
                request.params.boardId,
            );
            if (!boardId) return;

            if ((await repo.addRound(db, boardId)) === null) {
                return reply.code(400).send({ error: "Rohkem voore ei saa" });
            }
            return await sendBoard(reply, boardId);
        },
    );

    app.delete<{ Params: { boardId: string } }>(
        "/api/boards/:boardId/rounds",
        async (request, reply) => {
            const boardId = await requireOwner(
                request,
                reply,
                request.params.boardId,
            );
            if (!boardId) return;

            // Only the last round goes, so rounds stay contiguous and the
            // first one is never removable.
            if (!(await repo.removeLastRound(db, boardId))) {
                return reply
                    .code(400)
                    .send({ error: "Voort ei saa eemaldada" });
            }
            return await sendBoard(reply, boardId);
        },
    );

    app.put<{ Params: { boardId: string } }>(
        "/api/boards/:boardId/final",
        async (request, reply) => {
            const boardId = await requireOwner(
                request,
                reply,
                request.params.boardId,
            );
            if (!boardId) return;

            const parsed = UpdateFinalInput.safeParse(request.body);
            if (!parsed.success) {
                return reply.code(400).send({ error: "Vigane finaal" });
            }
            await repo.setFinal(db, boardId, parsed.data);
            return await sendBoard(reply, boardId);
        },
    );

    app.delete<{ Params: { boardId: string } }>(
        "/api/boards/:boardId/final",
        async (request, reply) => {
            const boardId = await requireOwner(
                request,
                reply,
                request.params.boardId,
            );
            if (!boardId) return;

            await repo.clearFinal(db, boardId);
            return await sendBoard(reply, boardId);
        },
    );

    app.put<{ Params: { boardId: string } }>(
        "/api/boards/:boardId/timers",
        async (request, reply) => {
            const boardId = await requireOwner(
                request,
                reply,
                request.params.boardId,
            );
            if (!boardId) return;

            const parsed = UpdateTimersInput.safeParse(request.body);
            if (!parsed.success) {
                return reply.code(400).send({ error: "Vigane ajapiirang" });
            }
            await repo.setTimers(db, boardId, parsed.data.timers);
            return await sendBoard(reply, boardId);
        },
    );

    app.patch<{ Params: { boardId: string; clueId: string } }>(
        "/api/boards/:boardId/clues/:clueId",
        async (request, reply) => {
            const boardId = await requireOwner(
                request,
                reply,
                request.params.boardId,
            );
            if (!boardId) return;

            const parsed = UpdateClueInput.safeParse(request.body);
            if (!parsed.success) {
                return reply.code(400).send({ error: "Vigane küsimus" });
            }
            const ok = await repo.updateClue(
                db,
                boardId,
                request.params.clueId,
                parsed.data,
            );
            if (!ok) {
                return reply.code(404).send({ error: "Küsimust ei leitud" });
            }
            return await sendBoard(reply, boardId);
        },
    );
}
