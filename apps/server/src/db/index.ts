import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import type { Database as DatabaseType } from "better-sqlite3";
import { DEMO_BOARD_ID } from "@kuldvillak/shared";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as schema from "./schema";

export type Db = ReturnType<typeof createDb>["db"];

const here = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_FOLDER = join(here, "../../drizzle");

function tableExists(sqlite: DatabaseType, name: string): boolean {
    return !!sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
        .get(name);
}

function columnNames(sqlite: DatabaseType, table: string): Set<string> {
    const rows = sqlite.prepare(`PRAGMA table_info(${table})`).all() as {
        name: string;
    }[];
    return new Set(rows.map((r) => r.name));
}

/**
 * One-time adapter for databases created before this project had migrations.
 *
 * Their schema was applied by hand, so the generated 0000 migration -- plain
 * CREATE TABLE -- would fail against them. This brings such a database to
 * exactly the shape 0000 describes, then records 0000 as applied so the
 * migrator picks up from 0001 onwards.
 *
 * Runs only when `boards` exists but the migrations table does not, so it is
 * skipped entirely by fresh databases and by any database already tracked.
 * Delete it once no untracked database remains anywhere.
 */
function baselinePreMigrationDatabase(sqlite: DatabaseType): void {
    if (!tableExists(sqlite, "boards")) return; // fresh: let 0000 run
    if (tableExists(sqlite, "__drizzle_migrations")) return; // already tracked

    const columns = columnNames(sqlite, "boards");
    if (!columns.has("owner_id")) {
        sqlite.exec("ALTER TABLE boards ADD COLUMN owner_id TEXT");
    }
    if (columns.has("edit_token")) {
        // Unlisted edit links are gone; ownership replaced them entirely.
        // Left in place it would block every insert, being NOT NULL.
        sqlite.exec("ALTER TABLE boards DROP COLUMN edit_token");
    }
    sqlite.exec(
        "CREATE INDEX IF NOT EXISTS boards_owner_idx ON boards (owner_id)",
    );
    sqlite.exec(`CREATE TABLE IF NOT EXISTS rooms (
        code TEXT PRIMARY KEY,
        state TEXT NOT NULL,
        updated_at INTEGER NOT NULL
    )`);

    const journal = JSON.parse(
        readFileSync(join(MIGRATIONS_FOLDER, "meta/_journal.json"), "utf8"),
    ) as { entries: { tag: string; when: number }[] };
    const initial = journal.entries[0];
    if (!initial) return;

    // Same shape and hashing the migrator itself uses, so it agrees this one
    // has already run.
    const sqlText = readFileSync(
        join(MIGRATIONS_FOLDER, `${initial.tag}.sql`),
        "utf8",
    );
    sqlite.exec(`CREATE TABLE IF NOT EXISTS __drizzle_migrations (
        id SERIAL PRIMARY KEY,
        hash text NOT NULL,
        created_at numeric
    )`);
    sqlite
        .prepare(
            'INSERT INTO __drizzle_migrations ("hash", "created_at") VALUES(?, ?)',
        )
        .run(createHash("sha256").update(sqlText).digest("hex"), initial.when);
}

/**
 * Hands ownerless boards to a configured address. Deliberately NOT a
 * migration: it is driven by configuration rather than by schema version, and
 * it is meant to be repeatable. Tying it to a one-time step is exactly how a
 * database migrated before the variable was set became unrepairable.
 */
function claimOrphanedBoards(sqlite: DatabaseType, ownerEmail: string): void {
    sqlite
        .prepare(
            "UPDATE boards SET owner_id = ? WHERE owner_id IS NULL AND id != ?",
        )
        .run(ownerEmail, DEMO_BOARD_ID);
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

    const db = drizzle(sqlite, { schema });

    baselinePreMigrationDatabase(sqlite);
    migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });

    if (opts.initialOwnerEmail) {
        claimOrphanedBoards(sqlite, opts.initialOwnerEmail);
    }

    return { db, sqlite };
}
