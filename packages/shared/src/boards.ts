/**
 * Board authoring contract. Boards are edited over plain HTTP rather than the
 * socket: editing is not a realtime, multi-party activity, and a REST shape
 * keeps it out of the game state machine entirely.
 *
 * There are no accounts. A board's id is unguessable and grants read access;
 * a separate secret edit token, carried in the X-Edit-Token header, grants
 * write access. That is the whole authorisation model.
 */
import { z } from "zod";
import type { Board } from "./game";

export const EDIT_TOKEN_HEADER = "x-edit-token";

/** New boards start at the classic shape; both dimensions stay editable. */
export const DEFAULT_CATEGORY_COUNT = 5;
export const DEFAULT_ROW_COUNT = 5;
export const DEFAULT_ROW_VALUES = [100, 200, 300, 400, 500];

export const MAX_BOARD_TITLE_LENGTH = 80;
export const MAX_CATEGORY_TITLE_LENGTH = 40;
export const MAX_CLUE_TEXT_LENGTH = 500;

/** The id of the board seeded on first run, so a fresh clone is playable. */
export const DEMO_BOARD_ID = "demo";

export const CreateBoardInput = z.object({
    title: z.string().trim().min(1).max(MAX_BOARD_TITLE_LENGTH).optional(),
});
export type CreateBoardInput = z.infer<typeof CreateBoardInput>;

export const UpdateBoardInput = z.object({
    title: z.string().trim().min(1).max(MAX_BOARD_TITLE_LENGTH),
});
export type UpdateBoardInput = z.infer<typeof UpdateBoardInput>;

export const UpdateCategoryInput = z.object({
    title: z.string().trim().max(MAX_CATEGORY_TITLE_LENGTH),
});
export type UpdateCategoryInput = z.infer<typeof UpdateCategoryInput>;

/**
 * Every field optional: the editor autosaves whichever field the user last
 * touched rather than rewriting the whole clue.
 */
export const UpdateClueInput = z
    .object({
        question: z.string().max(MAX_CLUE_TEXT_LENGTH),
        answer: z.string().max(MAX_CLUE_TEXT_LENGTH),
        value: z.number().int().min(0).max(1_000_000),
    })
    .partial()
    .refine((v) => Object.keys(v).length > 0, {
        message: "No fields to update",
    });
export type UpdateClueInput = z.infer<typeof UpdateClueInput>;

export interface CreatedBoard {
    board: Board;
    /** Returned exactly once, at creation; the client must persist it. */
    editToken: string;
}

/** What the client keeps in localStorage so authors can find boards again. */
export interface StoredBoard {
    id: string;
    editToken: string;
    title: string;
}
