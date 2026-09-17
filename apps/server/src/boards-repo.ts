import { randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import {
    DEFAULT_CATEGORY_COUNT,
    DEFAULT_ROW_COUNT,
    DEFAULT_TIMERS,
    DEMO_BOARD_ID,
    MAX_ROUNDS,
    roundCount,
    valueForRow,
    type Board,
    type BoardSummary,
    type FinalClue,
    type TimerSettings,
} from "@kuldvillak/shared";
import type { Db } from "./db";
import { boards, categories, clues, finals } from "./db/schema";
import { PLACEHOLDER_BOARD } from "./board-fixture";

/** URL-safe and short enough to live in a link. */
function randomId(bytes = 12): string {
    return randomBytes(bytes).toString("base64url");
}

export async function createBoard(
    db: Db,
    opts: { ownerId: string; title?: string; id?: string },
): Promise<Board> {
    const id = opts.id ?? randomId();
    const now = Date.now();

    db.transaction((tx) => {
        tx.insert(boards)
            .values({
                id,
                title: opts.title ?? "Uus tabel",
                ownerId: opts.ownerId,
                // Written rather than left to the column defaults, so the
                // pacing a new board starts with is decided in one place and
                // changing it does not mean migrating the schema.
                timed: true,
                ...DEFAULT_TIMERS,
                createdAt: now,
                updatedAt: now,
            })
            .run();

        for (let c = 0; c < DEFAULT_CATEGORY_COUNT; c++) {
            const categoryId = randomUUID();
            tx.insert(categories)
                .values({
                    id: categoryId,
                    boardId: id,
                    title: "",
                    round: 0,
                    position: c,
                })
                .run();

            for (let r = 0; r < DEFAULT_ROW_COUNT; r++) {
                tx.insert(clues)
                    .values({
                        id: randomUUID(),
                        categoryId,
                        position: r,
                        value: valueForRow(r, 0),
                    })
                    .run();
            }
        }
    });

    const board = await getBoard(db, id);
    if (!board) throw new Error("board vanished immediately after creation");
    return board;
}

/** Assembles the nested Board shape with two queries rather than N+1. */
export async function getBoard(db: Db, boardId: string): Promise<Board | null> {
    const row = db.select().from(boards).where(eq(boards.id, boardId)).get();
    if (!row) return null;

    const categoryRows = db
        .select()
        .from(categories)
        .where(eq(categories.boardId, boardId))
        .orderBy(categories.round, categories.position)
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

    const final = db
        .select()
        .from(finals)
        .where(eq(finals.boardId, boardId))
        .get();

    return {
        id: row.id,
        title: row.title,
        // A board that is not timed has no durations to speak of, so the whole
        // object is absent rather than present-but-ignored.
        timers: row.timed
            ? {
                  buzzSeconds: row.buzzSeconds,
                  answerSeconds: row.answerSeconds,
                  finalSeconds: row.finalSeconds,
              }
            : null,
        final: final
            ? {
                  category: final.category,
                  question: final.question,
                  answer: final.answer,
              }
            : null,
        categories: categoryRows.map((category) => ({
            id: category.id,
            title: category.title,
            round: category.round,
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
export async function getBoardOwner(
    db: Db,
    boardId: string,
): Promise<{ ownerId: string | null } | null> {
    const row = db
        .select({ ownerId: boards.ownerId })
        .from(boards)
        .where(eq(boards.id, boardId))
        .get();
    return row ? { ownerId: row.ownerId } : null;
}

export async function listBoardsByOwner(
    db: Db,
    ownerId: string,
): Promise<BoardSummary[]> {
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

/** Writing a final clue is what gives a board its final round. */
export async function setFinal(
    db: Db,
    boardId: string,
    final: FinalClue,
): Promise<void> {
    db.insert(finals)
        .values({ boardId, ...final })
        .onConflictDoUpdate({ target: finals.boardId, set: final })
        .run();
    touch(db, boardId);
}

/** Null switches the board to untimed; anything else replaces the durations. */
export async function setTimers(
    db: Db,
    boardId: string,
    timers: TimerSettings | null,
): Promise<void> {
    db.update(boards)
        .set({
            timed: timers !== null,
            // Durations are kept when the clock is switched off, so turning it
            // back on returns the board to what its author last chose.
            ...(timers ?? {}),
            updatedAt: Date.now(),
        })
        .where(eq(boards.id, boardId))
        .run();
}

export async function clearFinal(db: Db, boardId: string): Promise<void> {
    db.delete(finals).where(eq(finals.boardId, boardId)).run();
    touch(db, boardId);
}

/** Categories and clues go with it, via ON DELETE CASCADE. */
export async function deleteBoard(db: Db, boardId: string): Promise<boolean> {
    return db.delete(boards).where(eq(boards.id, boardId)).run().changes > 0;
}

function touch(db: Db, boardId: string): void {
    db.update(boards)
        .set({ updatedAt: Date.now() })
        .where(eq(boards.id, boardId))
        .run();
}

export async function updateBoardTitle(
    db: Db,
    boardId: string,
    title: string,
): Promise<void> {
    db.update(boards)
        .set({ title, updatedAt: Date.now() })
        .where(eq(boards.id, boardId))
        .run();
}

function categoryIdsIn(db: Db, boardId: string, round: number): string[] {
    return db
        .select({ id: categories.id })
        .from(categories)
        .where(
            and(eq(categories.boardId, boardId), eq(categories.round, round)),
        )
        .all()
        .map((c) => c.id);
}

/** Row positions currently in use in one round, ascending. */
function rowPositions(db: Db, boardId: string, round: number): number[] {
    const categoryIds = categoryIdsIn(db, boardId, round);
    if (!categoryIds.length) return [];

    const positions = db
        .select({ position: clues.position })
        .from(clues)
        .where(inArray(clues.categoryId, categoryIds))
        .all()
        .map((c) => c.position);

    return [...new Set(positions)].sort((a, b) => a - b);
}

export async function addCategory(
    db: Db,
    boardId: string,
    round: number,
): Promise<void> {
    db.transaction((tx) => {
        const existing = tx
            .select({ position: categories.position })
            .from(categories)
            .where(
                and(
                    eq(categories.boardId, boardId),
                    eq(categories.round, round),
                ),
            )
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
                round,
                position: nextPosition,
            })
            .run();

        // A new column needs a cell for every row this round already has.
        const rows = rowPositions(db, boardId, round);
        const positions = rows.length
            ? rows
            : Array.from({ length: DEFAULT_ROW_COUNT }, (_, i) => i);
        for (const position of positions) {
            tx.insert(clues)
                .values({
                    id: randomUUID(),
                    categoryId,
                    position,
                    value: valueForRow(position, round),
                })
                .run();
        }
    });
    touch(db, boardId);
}

export async function updateCategoryTitle(
    db: Db,
    boardId: string,
    categoryId: string,
    title: string,
): Promise<boolean> {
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

export async function deleteCategory(
    db: Db,
    boardId: string,
    categoryId: string,
): Promise<boolean> {
    let deleted = false;
    db.transaction((tx) => {
        const target = tx
            .select({ round: categories.round })
            .from(categories)
            .where(
                and(
                    eq(categories.id, categoryId),
                    eq(categories.boardId, boardId),
                ),
            )
            .get();
        if (!target) return;

        tx.delete(categories)
            .where(
                and(
                    eq(categories.id, categoryId),
                    eq(categories.boardId, boardId),
                ),
            )
            .run();
        deleted = true;

        // Close the gap so positions stay contiguous within the round.
        const remaining = tx
            .select()
            .from(categories)
            .where(
                and(
                    eq(categories.boardId, boardId),
                    eq(categories.round, target.round),
                ),
            )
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

export async function addRow(
    db: Db,
    boardId: string,
    round: number,
): Promise<void> {
    db.transaction((tx) => {
        const categoryIds = categoryIdsIn(db, boardId, round);
        if (!categoryIds.length) return;

        const rows = rowPositions(db, boardId, round);
        const nextPosition = rows.length ? Math.max(...rows) + 1 : 0;

        for (const categoryId of categoryIds) {
            tx.insert(clues)
                .values({
                    id: randomUUID(),
                    categoryId,
                    position: nextPosition,
                    value: valueForRow(nextPosition, round),
                })
                .run();
        }
    });
    touch(db, boardId);
}

export async function deleteRow(
    db: Db,
    boardId: string,
    round: number,
    position: number,
): Promise<boolean> {
    let deleted = false;
    db.transaction((tx) => {
        const categoryIds = categoryIdsIn(db, boardId, round);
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

        // Renumber the rows below the hole, per category, and restore the
        // ladder so values still match their new positions.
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
                        .set({
                            position: index,
                            value: valueForRow(index, round),
                        })
                        .where(eq(clues.id, clue.id))
                        .run();
                }
            });
        }
    });
    if (deleted) touch(db, boardId);
    return deleted;
}

/**
 * Adds the next round, mirroring the first round's shape. Values double,
 * which is the comeback the format is built around.
 */
export async function addRound(
    db: Db,
    boardId: string,
): Promise<number | null> {
    const board = await getBoard(db, boardId);
    if (!board) return null;

    const round = roundCount(board);
    if (round >= MAX_ROUNDS) return null;

    const template = board.categories.filter((c) => c.round === 0);
    const categoryCount = template.length || DEFAULT_CATEGORY_COUNT;
    const rowCount = template[0]?.clues.length || DEFAULT_ROW_COUNT;

    db.transaction((tx) => {
        for (let c = 0; c < categoryCount; c++) {
            const categoryId = randomUUID();
            tx.insert(categories)
                .values({
                    id: categoryId,
                    boardId,
                    title: "",
                    round,
                    position: c,
                })
                .run();
            for (let r = 0; r < rowCount; r++) {
                tx.insert(clues)
                    .values({
                        id: randomUUID(),
                        categoryId,
                        position: r,
                        value: valueForRow(r, round),
                    })
                    .run();
            }
        }
    });
    touch(db, boardId);
    return round;
}

/** Only the last round can go, so the remaining rounds stay contiguous. */
export async function removeLastRound(
    db: Db,
    boardId: string,
): Promise<boolean> {
    const board = await getBoard(db, boardId);
    if (!board) return false;

    const last = roundCount(board) - 1;
    if (last < 1) return false; // the first round is not optional

    db.delete(categories)
        .where(and(eq(categories.boardId, boardId), eq(categories.round, last)))
        .run();
    touch(db, boardId);
    return true;
}

export async function updateClue(
    db: Db,
    boardId: string,
    clueId: string,
    patch: { question?: string; answer?: string; value?: number },
): Promise<boolean> {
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

export async function getBoardSummary(
    db: Db,
    boardId: string,
): Promise<BoardSummary | null> {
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
export async function reseedSampleBoard(db: Db): Promise<string> {
    const now = Date.now();

    db.transaction((tx) => {
        // Categories, clues and the final go with it, via ON DELETE CASCADE.
        tx.delete(boards).where(eq(boards.id, DEMO_BOARD_ID)).run();
        tx.insert(boards)
            .values({
                id: DEMO_BOARD_ID,
                title: PLACEHOLDER_BOARD.title,
                ownerId: null,
                timed: PLACEHOLDER_BOARD.timers !== null,
                // Written even when the fixture ships untimed: the durations
                // outlive the clock being off, so that switching it on returns
                // the board to something meaningful rather than to whatever
                // the schema happened to say.
                ...(PLACEHOLDER_BOARD.timers ?? DEFAULT_TIMERS),
                createdAt: now,
                updatedAt: now,
            })
            .run();

        // Position is per round, so each round is numbered from its own zero
        // rather than continuing the count from the round before it.
        const positions = new Map<number, number>();
        PLACEHOLDER_BOARD.categories.forEach((category) => {
            const position = positions.get(category.round) ?? 0;
            positions.set(category.round, position + 1);

            const categoryId = randomUUID();
            tx.insert(categories)
                .values({
                    id: categoryId,
                    boardId: DEMO_BOARD_ID,
                    title: category.title,
                    round: category.round,
                    position,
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

        if (PLACEHOLDER_BOARD.final) {
            tx.insert(finals)
                .values({
                    boardId: DEMO_BOARD_ID,
                    ...PLACEHOLDER_BOARD.final,
                })
                .run();
        }
    });

    return DEMO_BOARD_ID;
}
