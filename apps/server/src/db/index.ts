import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as schema from "./schema";

export type Db = ReturnType<typeof createDb>["db"];

const here = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_FOLDER = join(here, "../../drizzle");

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

    const db = drizzle(sqlite, { schema });
    // Every database, new or existing, reaches the current shape the same way:
    // by running the migrations it has not run yet. Nothing here inspects the
    // schema and guesses.
    migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });

    return { db, sqlite };
}
