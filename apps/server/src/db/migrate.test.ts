import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { is, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDb, type Db } from "./index";
import { boards, categories, clues } from "./schema";
import * as schema from "./schema";

/** On disk, so the same database can be closed and opened again. */
let dir: string;
let url: string;

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kuldvillak-migrate-"));
    url = `pglite://${join(dir, "pg")}`;
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function withDb<T>(fn: (db: Db) => Promise<T>): Promise<T> {
    const { db, close } = await createDb(url);
    try {
        return await fn(db);
    } finally {
        await close();
    }
}

const rows = async <T>(db: Db, query: ReturnType<typeof sql>): Promise<T[]> =>
    ((await db.execute(query)) as unknown as { rows: T[] }).rows;

const tables = (db: Db) =>
    rows<{ table_name: string }>(
        db,
        sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    ).then((r) => r.map((x) => x.table_name));

const columns = (db: Db, table: string) =>
    rows<{ column_name: string }>(
        db,
        sql`SELECT column_name FROM information_schema.columns WHERE table_name = ${table}`,
    ).then((r) => r.map((x) => x.column_name));

const indexes = (db: Db) =>
    rows<{ indexname: string }>(
        db,
        sql`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`,
    ).then((r) => r.map((x) => x.indexname));

const applied = (db: Db) =>
    rows<{ c: number }>(
        db,
        sql`SELECT count(*)::int AS c FROM drizzle.__drizzle_migrations`,
    ).then((r) => Number(r[0]!.c));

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
const declaredTables = (): PgTable[] =>
    (Object.values(schema) as unknown[]).filter((v): v is PgTable =>
        is(v, PgTable),
    );

describe("migrating a database", () => {
    it("builds a fresh one entirely from the migrations", async () => {
        await withDb(async (db) => {
            const present = await tables(db);
            expect(present).toContain("boards");
            expect(present).toContain("rooms");
            expect(await applied(db)).toBe(expectedMigrations());
        });
    });

    it("does not re-run on subsequent opens", async () => {
        await withDb(async () => {});
        await withDb(async () => {});
        await withDb(async (db) => {
            expect(await applied(db)).toBe(expectedMigrations());
        });
    });

    it("cascades a deleted board to everything hanging off it", async () => {
        await withDb(async (db) => {
            await db.insert(boards).values({
                id: "b",
                title: "t",
                ownerId: null,
                timed: true,
                buzzSeconds: 5,
                answerSeconds: 5,
                finalSeconds: 30,
                createdAt: Date.now(),
                updatedAt: Date.now(),
            });
            await db
                .insert(categories)
                .values({ id: "c", boardId: "b", title: "x", position: 0 });
            await db
                .insert(clues)
                .values({ id: "q", categoryId: "c", position: 0, value: 100 });

            await db.delete(boards);

            // Foreign keys are always enforced here, so this is the behaviour
            // the cascades were written for rather than a pragma being set.
            expect(await db.select().from(categories)).toHaveLength(0);
            expect(await db.select().from(clues)).toHaveLength(0);
        });
    });
});

/**
 * schema.ts drives the ORM's queries, the migrations drive the database. If
 * they disagree the app is querying something that is not there -- which is
 * exactly what happened when boards_owner_idx lived only in hand-written SQL
 * and no database built from the schema alone ever had it.
 */
describe("schema.ts and the migrations agree", () => {
    it("creates every declared table with every declared column", async () => {
        await withDb(async (db) => {
            const present = await tables(db);
            for (const table of declaredTables()) {
                const declared = getTableConfig(table);
                expect(present, `table ${declared.name}`).toContain(
                    declared.name,
                );
                const actual = await columns(db, declared.name);
                for (const column of declared.columns) {
                    expect(actual, `${declared.name}.${column.name}`).toContain(
                        column.name,
                    );
                }
            }
        });
    });

    it("creates every declared index", async () => {
        await withDb(async (db) => {
            const actual = await indexes(db);
            for (const table of declaredTables()) {
                for (const index of getTableConfig(table).indexes) {
                    expect(actual, index.config.name).toContain(
                        index.config.name,
                    );
                }
            }
        });
    });
});
