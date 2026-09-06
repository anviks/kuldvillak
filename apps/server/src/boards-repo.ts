import { randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import {
    DEFAULT_CATEGORY_COUNT,
    DEFAULT_ROW_COUNT,
    DEFAULT_ROW_VALUES,
    DEMO_BOARD_ID,
    type Board,
    type BoardSummary,
} from "@kuldvillak/shared";
import type { Db } from "./db";
import { boards, categories, clues } from "./db/schema";
import { PLACEHOLDER_BOARD } from "./board-fixture";

/** URL-safe and short enough to live in a link. */
function randomId(bytes = 12): string {
    return randomBytes(bytes).toString("base64url");
}

/** Row values follow the classic ladder, then keep climbing for extra rows. */
function valueForRow(position: number): number {
    return DEFAULT_ROW_VALUES[position] ?? (position + 1) * 100;
}

export function createBoard(
    db: Db,
    opts: { ownerId: string; title?: string; id?: string },
): Board {
    const id = opts.id ?? randomId();
    const now = Date.now();

    db.transaction((tx) => {
        tx.insert(boards)
            .values({
                id,
                title: opts.title ?? "Uus tabel",
                ownerId: opts.ownerId,
                createdAt: now,
                updatedAt: now,
            })
            .run();

        for (let c = 0; c < DEFAULT_CATEGORY_COUNT; c++) {
            const categoryId = randomUUID();
            tx.insert(categories)
                .values({ id: categoryId, boardId: id, title: "", position: c })
                .run();

            for (let r = 0; r < DEFAULT_ROW_COUNT; r++) {
                tx.insert(clues)
                    .values({
                        id: randomUUID(),
                        categoryId,
                        position: r,
                        value: valueForRow(r),
                    })
                    .run();
            }
        }
    });

    const board = getBoard(db, id);
    if (!board) throw new Error("board vanished immediately after creation");
    return board;
}

/** Assembles the nested Board shape with two queries rather than N+1. */
export function getBoard(db: Db, boardId: string): Board | null {
    const row = db.select().from(boards).where(eq(boards.id, boardId)).get();
    if (!row) return null;

    const categoryRows = db
        .select()
        .from(categories)
        .where(eq(categories.boardId, boardId))
        .orderBy(categories.position)
        .all();

    const clueRows = categoryRows.length
        ? db
              .select()
              .from(clues)
              .where(
                  inArray(
                      clues.categoryId,
                      categoryRows.map((c) => c.id),
                  ),
              )
              .orderBy(clues.position)
              .all()
        : [];

    const byCategory = Map.groupBy(clueRows, (clue) => clue.categoryId);

    return {
        id: row.id,
        title: row.title,
        categories: categoryRows.map((category) => ({
            id: category.id,
            title: category.title,
            clues: (byCategory.get(category.id) ?? [])
                .sort((a, b) => a.position - b.position)
                .map((clue) => ({
                    id: clue.id,
                    value: clue.value,
                    question: clue.question,
                    answer: clue.answer,
                })),
        })),
    };
}

/**
 * Owner of a board, distinguishing "no such board" (null) from "a board nobody
 * owns" ({ ownerId: null }) -- the latter is the seeded public sample, which
 * anyone signed in may host but nobody may edit.
 */
export function getBoardOwner(
    db: Db,
    boardId: string,
): { ownerId: string | null } | null {
    const row = db
        .select({ ownerId: boards.ownerId })
        .from(boards)
        .where(eq(boards.id, boardId))
        .get();
    return row ? { ownerId: row.ownerId } : null;
}

export function listBoardsByOwner(db: Db, ownerId: string): BoardSummary[] {
    const rows = db
        .select()
        .from(boards)
        .where(eq(boards.ownerId, ownerId))
        .orderBy(desc(boards.updatedAt))
        .all();
    if (!rows.length) return [];

    const counted = Map.groupBy(
        db
            .select({ boardId: categories.boardId })
            .from(categories)
            .where(
                inArray(
                    categories.boardId,
                    rows.map((r) => r.id),
                ),
            )
            .all(),
        (row) => row.boardId,
    );

    return rows.map((row) => ({
        id: row.id,
        title: row.title,
        categoryCount: counted.get(row.id)?.length ?? 0,
        updatedAt: row.updatedAt,
    }));
}

/** Categories and clues go with it, via ON DELETE CASCADE. */
export function deleteBoard(db: Db, boardId: string): boolean {
    return db.delete(boards).where(eq(boards.id, boardId)).run().changes > 0;
}

function touch(db: Db, boardId: string): void {
    db.update(boards)
        .set({ updatedAt: Date.now() })
        .where(eq(boards.id, boardId))
        .run();
}

export function updateBoardTitle(db: Db, boardId: string, title: string): void {
    db.update(boards)
        .set({ title, updatedAt: Date.now() })
        .where(eq(boards.id, boardId))
        .run();
}

/** Row positions currently in use on a board, ascending. */
function rowPositions(db: Db, boardId: string): number[] {
    const categoryIds = db
        .select({ id: categories.id })
        .from(categories)
        .where(eq(categories.boardId, boardId))
        .all()
        .map((c) => c.id);
    if (!categoryIds.length) return [];

    const positions = db
        .select({ position: clues.position })
        .from(clues)
        .where(inArray(clues.categoryId, categoryIds))
        .all()
        .map((c) => c.position);

    return [...new Set(positions)].sort((a, b) => a - b);
}

export function addCategory(db: Db, boardId: string): void {
    db.transaction((tx) => {
        const existing = tx
            .select({ position: categories.position })
            .from(categories)
            .where(eq(categories.boardId, boardId))
            .all();
        const nextPosition = existing.length
            ? Math.max(...existing.map((c) => c.position)) + 1
            : 0;

        const categoryId = randomUUID();
        tx.insert(categories)
            .values({
                id: categoryId,
                boardId,
                title: "",
                position: nextPosition,
            })
            .run();

        // A new column needs a cell for every row the board already has.
        const rows = rowPositions(db, boardId);
        const positions = rows.length
            ? rows
            : Array.from({ length: DEFAULT_ROW_COUNT }, (_, i) => i);
        for (const position of positions) {
            tx.insert(clues)
                .values({
                    id: randomUUID(),
                    categoryId,
                    position,
                    value: valueForRow(position),
                })
                .run();
        }
    });
    touch(db, boardId);
}

export function updateCategoryTitle(
    db: Db,
    boardId: string,
    categoryId: string,
    title: string,
): boolean {
    const result = db
        .update(categories)
        .set({ title })
        .where(
            and(eq(categories.id, categoryId), eq(categories.boardId, boardId)),
        )
        .run();
    if (result.changes === 0) return false;
    touch(db, boardId);
    return true;
}

export function deleteCategory(
    db: Db,
    boardId: string,
    categoryId: string,
): boolean {
    let deleted = false;
    db.transaction((tx) => {
        const result = tx
            .delete(categories)
            .where(
                and(
                    eq(categories.id, categoryId),
                    eq(categories.boardId, boardId),
                ),
            )
            .run();
        if (result.changes === 0) return;
        deleted = true;

        // Close the gap so positions stay contiguous and ordering stays stable.
        const remaining = tx
            .select()
            .from(categories)
            .where(eq(categories.boardId, boardId))
            .orderBy(categories.position)
            .all();
        remaining.forEach((category, index) => {
            if (category.position !== index) {
                tx.update(categories)
                    .set({ position: index })
                    .where(eq(categories.id, category.id))
                    .run();
            }
        });
    });
    if (deleted) touch(db, boardId);
    return deleted;
}

export function addRow(db: Db, boardId: string): void {
    db.transaction((tx) => {
        const categoryIds = tx
            .select({ id: categories.id })
            .from(categories)
            .where(eq(categories.boardId, boardId))
            .all()
            .map((c) => c.id);
        if (!categoryIds.length) return;

        const rows = rowPositions(db, boardId);
        const nextPosition = rows.length ? Math.max(...rows) + 1 : 0;

        for (const categoryId of categoryIds) {
            tx.insert(clues)
                .values({
                    id: randomUUID(),
                    categoryId,
                    position: nextPosition,
                    value: valueForRow(nextPosition),
                })
                .run();
        }
    });
    touch(db, boardId);
}

export function deleteRow(db: Db, boardId: string, position: number): boolean {
    let deleted = false;
    db.transaction((tx) => {
        const categoryIds = tx
            .select({ id: categories.id })
            .from(categories)
            .where(eq(categories.boardId, boardId))
            .all()
            .map((c) => c.id);
        if (!categoryIds.length) return;

        const result = tx
            .delete(clues)
            .where(
                and(
                    inArray(clues.categoryId, categoryIds),
                    eq(clues.position, position),
                ),
            )
            .run();
        if (result.changes === 0) return;
        deleted = true;

        // Renumber the rows below the hole, per category.
        for (const categoryId of categoryIds) {
            const remaining = tx
                .select()
                .from(clues)
                .where(eq(clues.categoryId, categoryId))
                .orderBy(clues.position)
                .all();
            remaining.forEach((clue, index) => {
                if (clue.position !== index) {
                    tx.update(clues)
                        .set({ position: index })
                        .where(eq(clues.id, clue.id))
                        .run();
                }
            });
        }
    });
    if (deleted) touch(db, boardId);
    return deleted;
}

export function updateClue(
    db: Db,
    boardId: string,
    clueId: string,
    patch: { question?: string; answer?: string; value?: number },
): boolean {
    // The clue must belong to this board, or the edit token for one board
    // would let you edit any clue anywhere.
    const owner = db
        .select({ id: clues.id })
        .from(clues)
        .innerJoin(categories, eq(clues.categoryId, categories.id))
        .where(and(eq(clues.id, clueId), eq(categories.boardId, boardId)))
        .get();
    if (!owner) return false;

    db.update(clues).set(patch).where(eq(clues.id, clueId)).run();
    touch(db, boardId);
    return true;
}

export function getBoardSummary(db: Db, boardId: string): BoardSummary | null {
    const row = db.select().from(boards).where(eq(boards.id, boardId)).get();
    if (!row) return null;

    const count = db
        .select({ id: categories.id })
        .from(categories)
        .where(eq(categories.boardId, boardId))
        .all().length;

    return {
        id: row.id,
        title: row.title,
        categoryCount: count,
        updatedAt: row.updatedAt,
    };
}

/**
 * Installs the ready-made board, so the app is playable before anyone has
 * written a question.
 *
 * Replaced wholesale on every start rather than only created when missing:
 * otherwise an improved fixture would never reach a database that already
 * holds an older copy. Safe to do while games are running, because a room
 * snapshots its board when it is created.
 *
 * It stays ownerless, which is what makes it hostable by anyone signed in and
 * editable by nobody -- including by whoever deploys it.
 */
export function reseedSampleBoard(db: Db): string {
    const now = Date.now();

    db.transaction((tx) => {
        // Categories and clues go with it, via ON DELETE CASCADE.
        tx.delete(boards).where(eq(boards.id, DEMO_BOARD_ID)).run();
        tx.insert(boards)
            .values({
                id: DEMO_BOARD_ID,
                title: PLACEHOLDER_BOARD.title,
                ownerId: null,
                createdAt: now,
                updatedAt: now,
            })
            .run();

        PLACEHOLDER_BOARD.categories.forEach((category, c) => {
            const categoryId = randomUUID();
            tx.insert(categories)
                .values({
                    id: categoryId,
                    boardId: DEMO_BOARD_ID,
                    title: category.title,
                    position: c,
                })
                .run();

            category.clues.forEach((clue, r) => {
                tx.insert(clues)
                    .values({
                        id: randomUUID(),
                        categoryId,
                        position: r,
                        value: clue.value,
                        question: clue.question,
                        answer: clue.answer,
                    })
                    .run();
            });
        });
    });

    return DEMO_BOARD_ID;
}
