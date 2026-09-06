import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { is } from "drizzle-orm";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "./index";
import * as schema from "./schema";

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

const indexNames = () =>
    raw<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='index'",
    ).map((r) => r.name);

const migrationCount = () =>
    raw<{ c: number }>("SELECT count(*) c FROM __drizzle_migrations")[0]!.c;

/** Read from the journal so adding a migration does not break these tests. */
const expectedMigrations = () =>
    (
        JSON.parse(
            readFileSync(
                new URL("../../drizzle/meta/_journal.json", import.meta.url),
                "utf8",
            ),
        ) as { entries: unknown[] }
    ).entries.length;

/** Every table schema.ts declares, whatever it happens to be called. */
const declaredTables = (): SQLiteTable[] =>
    (Object.values(schema) as unknown[]).filter((v): v is SQLiteTable =>
        is(v, SQLiteTable),
    );

describe("migrating a database", () => {
    it("builds a fresh one entirely from the migrations", () => {
        createDb(path).sqlite.close();
        expect(tables()).toContain("boards");
        expect(tables()).toContain("rooms");
        expect(migrationCount()).toBe(expectedMigrations());
    });

    it("does not re-run on subsequent opens", () => {
        createDb(path).sqlite.close();
        createDb(path).sqlite.close();
        createDb(path).sqlite.close();
        expect(migrationCount()).toBe(expectedMigrations());
    });

    it("enforces the foreign keys the cascades depend on", () => {
        const { sqlite } = createDb(path);
        expect(sqlite.pragma("foreign_keys", { simple: true })).toBe(1);
        sqlite.close();
    });
});

/**
 * schema.ts drives the ORM's queries, the migrations drive the database. If
 * they disagree the app is querying something that is not there -- which is
 * exactly what happened when boards_owner_idx lived only in hand-written SQL
 * and no database built from the schema alone ever had it.
 */
describe("schema.ts and the migrations agree", () => {
    it("creates every declared table with every declared column", () => {
        createDb(path).sqlite.close();
        const present = tables();

        for (const table of declaredTables()) {
            const declared = getTableConfig(table);
            expect(present, `table ${declared.name}`).toContain(declared.name);

            const actual = columns(declared.name);
            for (const column of declared.columns) {
                expect(actual, `${declared.name}.${column.name}`).toContain(
                    column.name,
                );
            }
        }
    });

    it("creates every declared index", () => {
        createDb(path).sqlite.close();
        const actual = indexNames();

        for (const table of declaredTables()) {
            for (const index of getTableConfig(table).indexes) {
                expect(actual, index.config.name).toContain(index.config.name);
            }
        }
    });
});
