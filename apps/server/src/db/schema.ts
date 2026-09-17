import {
    pgTable,
    text,
    integer,
    bigint,
    boolean,
    jsonb,
    index,
} from "drizzle-orm/pg-core";

/**
 * Epoch milliseconds. Postgres `integer` is 32-bit and a millisecond timestamp
 * is already past two billion, so these have to be bigint -- stored as a JS
 * number, which is exact well beyond any date this app will see.
 */
const epochMs = (name: string) => bigint(name, { mode: "number" });

/**
 * Boards are relational rather than a JSON blob so the editor can update a
 * single clue without rewriting the document, and so clues stay queryable
 * across boards later.
 */
export const boards = pgTable(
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
         * Whether this board plays against the clock, and for how long.
         * Columns rather than a side table because every read of a board
         * already fetches this row.
         *
         * Deliberately without defaults. Every insert has to say what the
         * pacing is, so a new write path cannot quietly inherit numbers from
         * the schema -- which is how the shared DEFAULT_TIMERS and these
         * columns came to disagree in the first place. The values a board
         * starts with are DEFAULT_TIMERS, in one place.
         */
        timed: boolean("timed").notNull(),
        buzzSeconds: integer("buzz_seconds").notNull(),
        answerSeconds: integer("answer_seconds").notNull(),
        finalSeconds: integer("final_seconds").notNull(),
        createdAt: epochMs("created_at").notNull(),
        updatedAt: epochMs("updated_at").notNull(),
    },
    // Every board list is a lookup by owner.
    (t) => [index("boards_owner_idx").on(t.ownerId)],
);

export const categories = pgTable(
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

export const clues = pgTable(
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

/** Whatever rooms-store decides a saved room looks like. */
type PersistedRoomState = Record<string, unknown>;

/**
 * Live games, so a deploy or a reboot does not cost everyone their scores.
 * Stored as one JSON blob per room: it is written on every state change and
 * only ever read back whole, so there is nothing to gain from columns.
 */
export const rooms = pgTable("rooms", {
    code: text("code").primaryKey(),
    /** jsonb rather than text: the column can then be queried if it ever needs
     *  to be, and the database validates what goes in. */
    state: jsonb("state").notNull().$type<PersistedRoomState>(),
    updatedAt: epochMs("updated_at").notNull(),
});

/**
 * Signed-in authors. A row is a live browser session, not a user account --
 * there are no accounts, because who may sign in is decided by the allowlist
 * at the moment of login rather than by anything stored here.
 *
 * The id is a SHA-256 of the token the browser holds, never the token itself,
 * so a copy of this database does not hand anyone a working session.
 */
export const sessions = pgTable(
    "sessions",
    {
        id: text("id").primaryKey(),
        email: text("email").notNull(),
        createdAt: epochMs("created_at").notNull(),
        expiresAt: epochMs("expires_at").notNull(),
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
export const authFlows = pgTable("auth_flows", {
    state: text("state").primaryKey(),
    nonce: text("nonce").notNull(),
    codeVerifier: text("code_verifier").notNull(),
    /** Where to send the browser once it works. */
    redirectTo: text("redirect_to").notNull().default("/"),
    expiresAt: epochMs("expires_at").notNull(),
});

/**
 * The final clue, at most one per board. A row here is what makes a board have
 * a final round at all -- absence is how the round stays optional.
 */
export const finals = pgTable("finals", {
    boardId: text("board_id")
        .primaryKey()
        .references(() => boards.id, { onDelete: "cascade" }),
    category: text("category").notNull().default(""),
    question: text("question").notNull().default(""),
    answer: text("answer").notNull().default(""),
});
