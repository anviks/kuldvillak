/**
 * Board authoring contract. Boards are edited over plain HTTP rather than the
 * socket: editing is not a realtime, multi-party activity, and a REST shape
 * keeps it out of the game state machine entirely.
 *
 * Authoring requires a signed-in user, and a board belongs to whoever created
 * it. Only the owner may read, edit, host or delete it. Players never sign in:
 * joining a game is a room code and a name, and always will be.
 */
import { z } from "zod";
import type { Board } from "./game";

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

/** A board in the owner's list; enough to render a row without the clues. */
export interface BoardSummary {
    id: string;
    title: string;
    categoryCount: number;
    updatedAt: number;
}

/** Who the server believes you are. */
export interface Me {
    email: string;
}

export const StartTiebreakInput = z.object({
    question: z.string().trim().min(1).max(MAX_CLUE_TEXT_LENGTH),
    answer: z.string().trim().min(1).max(MAX_CLUE_TEXT_LENGTH),
});
export type StartTiebreakInput = z.infer<typeof StartTiebreakInput>;
