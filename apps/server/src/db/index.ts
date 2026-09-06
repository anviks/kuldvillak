import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import type { Database as DatabaseType } from "better-sqlite3";
import { DEMO_BOARD_ID } from "@kuldvillak/shared";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema";

export type Db = ReturnType<typeof createDb>["db"];

/** DDL is applied directly rather than through migration files: the schema is
 * still young, and CREATE TABLE IF NOT EXISTS keeps a fresh clone and an
 * existing database on the same path. Swap to drizzle-kit migrations once the
 * shape settles and data needs preserving across changes. */
const DDL = `
CREATE TABLE IF NOT EXISTS boards (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    owner_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    title TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS categories_board_idx ON categories (board_id, position);
CREATE TABLE IF NOT EXISTS clues (
    id TEXT PRIMARY KEY,
    category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    value INTEGER NOT NULL,
    question TEXT NOT NULL DEFAULT '',
    answer TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS clues_category_idx ON clues (category_id, position);
CREATE TABLE IF NOT EXISTS rooms (
    code TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
`;

/**
 * Brings an existing database up to the current shape. CREATE TABLE IF NOT
 * EXISTS does nothing to a table that already exists, so a column added after
 * the fact needs handling explicitly.
 *
 * Boards authored before ownership existed are handed to INITIAL_OWNER_EMAIL
 * if it is set; otherwise they are left ownerless, which makes them public
 * samples rather than orphans -- hostable by anyone signed in, editable by
 * nobody. No board is ever deleted by a migration.
 */
function migrate(sqlite: DatabaseType, initialOwnerEmail?: string): void {
    const columns = sqlite.prepare("PRAGMA table_info(boards)").all() as {
        name: string;
    }[];
    const names = new Set(columns.map((c) => c.name));

    if (!names.has("owner_id")) {
        sqlite.exec("ALTER TABLE boards ADD COLUMN owner_id TEXT");
    }

    if (names.has("edit_token")) {
        // Unlisted edit links are gone; ownership replaced them entirely.
        sqlite.exec("ALTER TABLE boards DROP COLUMN edit_token");
    }

    // Claiming is deliberately NOT tied to the presence of the old column.
    // Gating it that way made it a one-shot: a database migrated before the
    // variable was set could never be repaired, because the trigger had
    // already been consumed. Idempotent, so setting the variable later still
    // recovers orphaned boards.
    if (initialOwnerEmail) {
        sqlite
            .prepare(
                "UPDATE boards SET owner_id = ? WHERE owner_id IS NULL AND id != ?",
            )
            .run(initialOwnerEmail, DEMO_BOARD_ID);
    }

    // Indexed here rather than in the DDL: on an existing database the column
    // only exists once the ALTER above has run.
    sqlite.exec(
        "CREATE INDEX IF NOT EXISTS boards_owner_idx ON boards (owner_id)",
    );
}

export function createDb(
    path: string,
    opts: { initialOwnerEmail?: string } = {},
) {
    if (path !== ":memory:") {
        const dir = dirname(path);
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    }

    const sqlite = new Database(path);
    // SQLite enforces foreign keys only when asked, and the cascade deletes
    // that keep categories and clues tidy depend on it.
    sqlite.pragma("foreign_keys = ON");
    // WAL survives an unclean shutdown far better and allows concurrent reads.
    if (path !== ":memory:") sqlite.pragma("journal_mode = WAL");
    sqlite.exec(DDL);
    migrate(sqlite, opts.initialOwnerEmail);

    return { db: drizzle(sqlite, { schema }), sqlite };
}
