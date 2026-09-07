import {
    copyFileSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { createDb } from "./db";
import { MIGRATIONS_DIR } from "./paths";

let dir: string;
let dbPath: string;

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kuldvillak-migrations-"));
    dbPath = join(dir, "test.db");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/**
 * A copy of the real migration folder, stopped at a chosen point.
 *
 * Migrating an old database is the only way to exercise what a migration does
 * to data that already exists -- a database built at the current schema has
 * nothing left to migrate, and so proves nothing about the ones in the wild.
 */
function migrationsUpTo(index: number): string {
    const folder = join(dir, `drizzle-${index}`);
    mkdirSync(join(folder, "meta"), { recursive: true });

    for (const file of readdirSync(MIGRATIONS_DIR)) {
        if (file.endsWith(".sql")) {
            copyFileSync(join(MIGRATIONS_DIR, file), join(folder, file));
        }
    }
    const journal = JSON.parse(
        readFileSync(join(MIGRATIONS_DIR, "meta/_journal.json"), "utf8"),
    ) as { entries: { idx: number }[] };
    journal.entries = journal.entries.filter((e) => e.idx <= index);
    writeFileSync(
        join(folder, "meta/_journal.json"),
        JSON.stringify(journal, null, 2),
    );
    return folder;
}

/** A board with a category, a clue and a final -- one of each thing that hangs
 *  off a board and would go with it. */
function seedOldDatabase(folder: string) {
    const sqlite = new Database(dbPath);
    sqlite.pragma("foreign_keys = ON");
    migrate(drizzle(sqlite), { migrationsFolder: folder });

    sqlite
        .prepare(
            "INSERT INTO boards (id, title, owner_id, created_at, updated_at) VALUES (?,?,?,?,?)",
        )
        .run("b1", "Vana tabel", "owner@example.com", 1, 1);
    sqlite
        .prepare(
            "INSERT INTO categories (id, board_id, title, round, position) VALUES (?,?,?,?,?)",
        )
        .run("c1", "b1", "Ajalugu", 0, 0);
    sqlite
        .prepare(
            "INSERT INTO clues (id, category_id, position, value, question, answer) VALUES (?,?,?,?,?,?)",
        )
        .run("q1", "c1", 0, 100, "Eesti pealinn", "Mis on Tallinn?");
    sqlite
        .prepare(
            "INSERT INTO finals (board_id, category, question, answer) VALUES (?,?,?,?)",
        )
        .run("b1", "Loodus", "Eesti riigilind", "Mis on suitsupääsuke?");
    sqlite.close();
}

const counts = (sqlite: Database.Database) => ({
    boards: (
        sqlite.prepare("SELECT count(*) n FROM boards").get() as { n: number }
    ).n,
    categories: (
        sqlite.prepare("SELECT count(*) n FROM categories").get() as {
            n: number;
        }
    ).n,
    clues: (
        sqlite.prepare("SELECT count(*) n FROM clues").get() as { n: number }
    ).n,
    finals: (
        sqlite.prepare("SELECT count(*) n FROM finals").get() as { n: number }
    ).n,
});

describe("migrating a database that already has boards in it", () => {
    it("keeps every category, clue and final", () => {
        // Stop before the first migration that rebuilds the boards table.
        seedOldDatabase(migrationsUpTo(4));

        const { sqlite } = createDb(dbPath);
        try {
            // SQLite cannot alter a column in place, so changing one means
            // building a new table and dropping the old. With foreign keys
            // enforced, that DROP cascades and takes everything hanging off a
            // board with it -- silently, and only for databases that already
            // had content.
            expect(counts(sqlite)).toEqual({
                boards: 1,
                categories: 1,
                clues: 1,
                finals: 1,
            });
        } finally {
            sqlite.close();
        }
    });

    it("leaves the rows attached to the right board", () => {
        seedOldDatabase(migrationsUpTo(4));

        const { sqlite } = createDb(dbPath);
        try {
            const row = sqlite
                .prepare(
                    "SELECT c.title, q.question FROM categories c JOIN clues q ON q.category_id = c.id WHERE c.board_id = ?",
                )
                .get("b1") as { title: string; question: string };
            // Surviving the copy is not the same as surviving it intact.
            expect(row).toEqual({
                title: "Ajalugu",
                question: "Eesti pealinn",
            });
        } finally {
            sqlite.close();
        }
    });

    it("turns foreign keys back on once it has finished", () => {
        seedOldDatabase(migrationsUpTo(4));

        const { sqlite } = createDb(dbPath);
        try {
            // Off during migrations only. The app relies on the cascade for the
            // rest of the connection's life.
            expect(sqlite.pragma("foreign_keys")).toEqual([
                { foreign_keys: 1 },
            ]);

            sqlite.prepare("DELETE FROM boards WHERE id = ?").run("b1");
            expect(counts(sqlite)).toEqual({
                boards: 0,
                categories: 0,
                clues: 0,
                finals: 0,
            });
        } finally {
            sqlite.close();
        }
    });

    it("refuses a rejected foreign key rather than carrying on", () => {
        seedOldDatabase(migrationsUpTo(4));

        // A dangling row is what a migration run with enforcement off can
        // leave behind, so the check afterwards has to actually be looked at.
        const sqlite = new Database(dbPath);
        sqlite.pragma("foreign_keys = OFF");
        sqlite
            .prepare(
                "INSERT INTO categories (id, board_id, title, round, position) VALUES (?,?,?,?,?)",
            )
            .run("orphan", "no-such-board", "", 0, 1);
        sqlite.close();

        expect(() => createDb(dbPath)).toThrow(/dangling row/);
    });
});
