/**
 * A database for tests, shared across the tests in one file.
 *
 * PGlite is a real Postgres, and starting one costs seconds. Doing that per
 * test put the suite well past vitest's timeout; doing it once per file and
 * emptying the tables between tests costs milliseconds and keeps every test
 * starting from nothing, which is the property that actually mattered.
 */
import { sql } from "drizzle-orm";
import { createDb, type Database } from "./db";

export async function openTestDatabase(): Promise<Database> {
    return createDb("memory://");
}

/** Every table the schema declares, emptied. */
export async function resetDatabase(database: Database): Promise<void> {
    await database.db.execute(
        sql`TRUNCATE TABLE boards, categories, clues, finals, rooms, sessions, auth_flows RESTART IDENTITY CASCADE`,
    );
}
