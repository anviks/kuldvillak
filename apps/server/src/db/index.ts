import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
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
    edit_token TEXT NOT NULL,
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
`;

export function createDb(path: string) {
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

    return { db: drizzle(sqlite, { schema }), sqlite };
}
