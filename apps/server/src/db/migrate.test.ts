import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEMO_BOARD_ID } from "@kuldvillak/shared";
import { createDb } from "./index";

let dir: string;
let path: string;

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kuldvillak-migrate-"));
    path = join(dir, "test.db");
});

afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
});

function raw<T = unknown>(sql: string, ...params: unknown[]): T[] {
    const sqlite = new Database(path, { readonly: true });
    const rows = sqlite.prepare(sql).all(...params) as T[];
    sqlite.close();
    return rows;
}

const tables = () =>
    raw<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
    ).map((r) => r.name);

const columns = (table: string) =>
    raw<{ name: string }>(`PRAGMA table_info(${table})`).map((r) => r.name);

const migrationCount = () =>
    raw<{ c: number }>("SELECT count(*) c FROM __drizzle_migrations")[0]!.c;

/**
 * A database in the shape this project used before it had migrations: no
 * owner_id, an edit_token that is NOT NULL, no rooms table, no owner index.
 */
function seedPreMigrationDatabase() {
    const sqlite = new Database(path);
    sqlite.exec(`
        CREATE TABLE boards (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            edit_token TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE TABLE categories (
            id TEXT PRIMARY KEY,
            board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
            title TEXT NOT NULL DEFAULT '',
            position INTEGER NOT NULL
        );
        CREATE TABLE clues (
            id TEXT PRIMARY KEY,
            category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
            position INTEGER NOT NULL,
            value INTEGER NOT NULL,
            question TEXT NOT NULL DEFAULT '',
            answer TEXT NOT NULL DEFAULT ''
        );
    `);
    sqlite
        .prepare(
            "INSERT INTO boards (id,title,edit_token,created_at,updated_at) VALUES (?,?,?,?,?)",
        )
        .run("legacy", "Vana tabel", "secret-token", 1, 1);
    sqlite.close();
}

describe("a fresh database", () => {
    it("is built entirely by the migration", () => {
        createDb(path).sqlite.close();
        expect(tables()).toContain("boards");
        expect(tables()).toContain("rooms");
        expect(columns("boards")).toContain("owner_id");
        expect(migrationCount()).toBe(1);
    });

    it("gets the owner index the board list depends on", () => {
        createDb(path).sqlite.close();
        const indexes = raw<{ name: string }>(
            "SELECT name FROM sqlite_master WHERE type='index'",
        ).map((r) => r.name);
        expect(indexes).toContain("boards_owner_idx");
    });
});

describe("a database predating migrations", () => {
    it("is adapted and recorded rather than rebuilt", () => {
        seedPreMigrationDatabase();
        createDb(path).sqlite.close();

        // The initial migration is plain CREATE TABLE; running it here would
        // fail. It must be recorded as already applied instead.
        expect(migrationCount()).toBe(1);
        expect(columns("boards")).toContain("owner_id");
        expect(columns("boards")).not.toContain("edit_token");
        expect(tables()).toContain("rooms");
    });

    it("keeps the boards that were already there", () => {
        seedPreMigrationDatabase();
        createDb(path).sqlite.close();
        const boards = raw<{ id: string; title: string }>(
            "SELECT id, title FROM boards WHERE id = 'legacy'",
        );
        expect(boards[0]!.title).toBe("Vana tabel");
    });

    it("can accept new boards once edit_token is gone", () => {
        // edit_token was NOT NULL with no default: left in place it would
        // block every insert the app makes.
        seedPreMigrationDatabase();
        const { sqlite } = createDb(path);
        expect(() =>
            sqlite
                .prepare(
                    "INSERT INTO boards (id,title,owner_id,created_at,updated_at) VALUES (?,?,?,?,?)",
                )
                .run("new", "Uus", "me@example.com", 2, 2),
        ).not.toThrow();
        sqlite.close();
    });

    it("does not run again on the next boot", () => {
        seedPreMigrationDatabase();
        createDb(path).sqlite.close();
        createDb(path).sqlite.close();
        createDb(path).sqlite.close();
        expect(migrationCount()).toBe(1);
    });
});

describe("claiming ownerless boards", () => {
    const ownerOf = (id: string) =>
        raw<{ owner_id: string | null }>(
            "SELECT owner_id FROM boards WHERE id = ?",
            id,
        )[0]?.owner_id ?? null;

    function seedOrphan(id: string, ownerId: string | null) {
        const { sqlite } = createDb(path);
        sqlite
            .prepare(
                "INSERT OR REPLACE INTO boards (id,title,owner_id,created_at,updated_at) VALUES (?,?,?,?,?)",
            )
            .run(id, "Orphan", ownerId, Date.now(), Date.now());
        sqlite.close();
    }

    it("claims them when an initial owner is configured", () => {
        seedOrphan("orphan", null);
        createDb(path, { initialOwnerEmail: "me@example.com" }).sqlite.close();
        expect(ownerOf("orphan")).toBe("me@example.com");
    });

    it("still claims boards orphaned by an earlier run", () => {
        // Not a migration, so it is not consumed by having run once: a
        // database opened before the variable was set can still be repaired.
        seedOrphan("orphan", null);
        createDb(path).sqlite.close();
        expect(ownerOf("orphan")).toBeNull();

        createDb(path, { initialOwnerEmail: "me@example.com" }).sqlite.close();
        expect(ownerOf("orphan")).toBe("me@example.com");
    });

    it("never reassigns a board that already has an owner", () => {
        seedOrphan("owned", "first@example.com");
        createDb(path, {
            initialOwnerEmail: "second@example.com",
        }).sqlite.close();
        expect(ownerOf("owned")).toBe("first@example.com");
    });

    it("leaves the sample ownerless, so it stays public", () => {
        seedOrphan(DEMO_BOARD_ID, null);
        createDb(path, { initialOwnerEmail: "me@example.com" }).sqlite.close();
        expect(ownerOf(DEMO_BOARD_ID)).toBeNull();
    });

    it("does nothing at all without an initial owner", () => {
        seedOrphan("orphan", null);
        createDb(path).sqlite.close();
        expect(ownerOf("orphan")).toBeNull();
    });
});
