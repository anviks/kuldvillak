import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";

/**
 * Boards are relational rather than a JSON blob so the editor can update a
 * single clue without rewriting the document, and so clues stay queryable
 * across boards later.
 */
export const boards = sqliteTable(
    "boards",
    {
        id: text("id").primaryKey(),
        title: text("title").notNull(),
        /**
         * Verified email of the owner. Null means a public sample (the seeded
         * demo board): any signed-in user may host it, nobody may edit it.
         */
        ownerId: text("owner_id"),
        /**
         * Whether this board plays against the clock. Columns rather than a
         * side table because every read of a board already fetches this row,
         * and the defaults mean an existing board simply becomes timed.
         */
        timed: integer("timed", { mode: "boolean" }).notNull().default(true),
        /**
         * These defaults are what boards created before timers existed were
         * given. New boards do not use them -- createBoard writes DEFAULT_TIMERS
         * explicitly -- so changing a number here changes nothing except the
         * schema, and costs a full table rebuild to do it. Change
         * DEFAULT_TIMERS instead.
         */
        buzzSeconds: integer("buzz_seconds").notNull().default(10),
        answerSeconds: integer("answer_seconds").notNull().default(10),
        finalSeconds: integer("final_seconds").notNull().default(60),
        createdAt: integer("created_at").notNull(),
        updatedAt: integer("updated_at").notNull(),
    },
    // Every board list is a lookup by owner.
    (t) => [index("boards_owner_idx").on(t.ownerId)],
);

export const categories = sqliteTable(
    "categories",
    {
        id: text("id").primaryKey(),
        boardId: text("board_id")
            .notNull()
            .references(() => boards.id, { onDelete: "cascade" }),
        title: text("title").notNull().default(""),
        /**
         * Which round this category belongs to: 0 is the first, 1 the second.
         * Positions and values are per round, so a board is a list of rounds
         * flattened into one table.
         */
        round: integer("round").notNull().default(0),
        /** Column order, left to right, within its round. */
        position: integer("position").notNull(),
    },
    (t) => [index("categories_board_idx").on(t.boardId, t.round, t.position)],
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

/**
 * Live games, so a deploy or a reboot does not cost everyone their scores.
 * Stored as one JSON blob per room: it is written on every state change and
 * only ever read back whole, so there is nothing to gain from columns.
 */
export const rooms = sqliteTable("rooms", {
    code: text("code").primaryKey(),
    state: text("state").notNull(),
    updatedAt: integer("updated_at").notNull(),
});

/**
 * Signed-in authors. A row is a live browser session, not a user account --
 * there are no accounts, because who may sign in is decided by the allowlist
 * at the moment of login rather than by anything stored here.
 *
 * The id is a SHA-256 of the token the browser holds, never the token itself,
 * so a copy of this database does not hand anyone a working session.
 */
export const sessions = sqliteTable(
    "sessions",
    {
        id: text("id").primaryKey(),
        email: text("email").notNull(),
        createdAt: integer("created_at").notNull(),
        expiresAt: integer("expires_at").notNull(),
    },
    (t) => [index("sessions_expires_idx").on(t.expiresAt)],
);

/**
 * One in-flight sign-in. Holds the things that must survive the round trip to
 * the identity provider and be checked when it sends the browser back: the
 * nonce that ties the returned token to this attempt, and the PKCE verifier
 * that proves the code is being redeemed by whoever asked for it.
 *
 * Rows are short-lived and deleted the moment they are used, so a callback
 * cannot be replayed.
 */
export const authFlows = sqliteTable("auth_flows", {
    state: text("state").primaryKey(),
    nonce: text("nonce").notNull(),
    codeVerifier: text("code_verifier").notNull(),
    /** Where to send the browser once it works. */
    redirectTo: text("redirect_to").notNull().default("/"),
    expiresAt: integer("expires_at").notNull(),
});

/**
 * The final clue, at most one per board. A row here is what makes a board have
 * a final round at all -- absence is how the round stays optional.
 */
export const finals = sqliteTable("finals", {
    boardId: text("board_id")
        .primaryKey()
        .references(() => boards.id, { onDelete: "cascade" }),
    category: text("category").notNull().default(""),
    question: text("question").notNull().default(""),
    answer: text("answer").notNull().default(""),
});
