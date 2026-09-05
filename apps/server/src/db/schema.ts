import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";

/**
 * Boards are relational rather than a JSON blob so the editor can update a
 * single clue without rewriting the document, and so clues stay queryable
 * across boards later.
 */
export const boards = sqliteTable("boards", {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    /** Secret granting write access. The board id alone grants read access. */
    editToken: text("edit_token").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
});

export const categories = sqliteTable(
    "categories",
    {
        id: text("id").primaryKey(),
        boardId: text("board_id")
            .notNull()
            .references(() => boards.id, { onDelete: "cascade" }),
        title: text("title").notNull().default(""),
        /** Column order, left to right. */
        position: integer("position").notNull(),
    },
    (t) => [index("categories_board_idx").on(t.boardId, t.position)],
);

export const clues = sqliteTable(
    "clues",
    {
        id: text("id").primaryKey(),
        categoryId: text("category_id")
            .notNull()
            .references(() => categories.id, { onDelete: "cascade" }),
        /** Row order, top to bottom. Shared across every category on a board. */
        position: integer("position").notNull(),
        value: integer("value").notNull(),
        question: text("question").notNull().default(""),
        answer: text("answer").notNull().default(""),
    },
    (t) => [index("clues_category_idx").on(t.categoryId, t.position)],
);
