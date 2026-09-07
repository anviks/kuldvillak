import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { MIGRATIONS_DIR } from "../paths";
import * as schema from "./schema";

export type Db = ReturnType<typeof createDb>["db"];

export function createDb(path: string) {
    if (path !== ":memory:") {
        const dir = dirname(path);
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    }

    const sqlite = new Database(path);
    // WAL survives an unclean shutdown far better and allows concurrent reads.
    if (path !== ":memory:") sqlite.pragma("journal_mode = WAL");

    const db = drizzle(sqlite, { schema });

    /*
     * Migrations run with foreign keys OFF, and this is not a detail.
     *
     * SQLite cannot alter a column in place, so drizzle changes one by building
     * a new table, copying the rows, dropping the old one and renaming. With
     * foreign keys enforced, that DROP performs an implicit DELETE FROM, which
     * cascades -- and every category, clue and final belonging to a board is
     * deleted along with the table being replaced.
     *
     * The generated SQL does carry `PRAGMA foreign_keys=OFF`, but the migrator
     * runs inside a transaction, and that pragma is a no-op inside one. So it
     * has to be set here, where there is no transaction to ignore it.
     *
     * This is not hypothetical: it emptied 45 categories and 230 clues out of a
     * real database, and the only reason it was survivable is that the data was
     * disposable at the time.
     */
    sqlite.pragma("foreign_keys = OFF");
    // Every database, new or existing, reaches the current shape the same way:
    // by running the migrations it has not run yet. Nothing here inspects the
    // schema and guesses.
    migrate(db, { migrationsFolder: MIGRATIONS_DIR });

    // Anything a migration broke while enforcement was off surfaces now, rather
    // than as a puzzling absence weeks later.
    const violations = sqlite.pragma("foreign_key_check") as unknown[];
    if (violations.length > 0) {
        throw new Error(
            `Refusing to start: migrations left ${violations.length} dangling row(s). ` +
                JSON.stringify(violations.slice(0, 5)),
        );
    }

    // On for the life of the connection: the cascade deletes that keep
    // categories and clues tidy depend on it.
    sqlite.pragma("foreign_keys = ON");

    return { db, sqlite };
}
