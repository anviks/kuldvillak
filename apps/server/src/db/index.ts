import { mkdir } from "node:fs/promises";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import { MIGRATIONS_DIR } from "../paths";
import * as schema from "./schema";

/**
 * Whichever driver is in use. Queries are written against the schema, not the
 * driver, so everything above this file is the same either way.
 */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface Database {
    db: Db;
    close: () => Promise<void>;
}

/** How long to keep trying before giving up on a database that is not there. */
const CONNECT_TIMEOUT_MS = 30_000;
const RETRY_DELAY_MS = 500;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Waits for Postgres to start accepting connections.
 *
 * A container orchestrator starts this app and its database together, and
 * "started" is not "ready" -- Postgres runs recovery before it listens. Without
 * this the app crashes on boot, gets restarted, and usually succeeds the second
 * time, which looks like a flapping service rather than a race.
 */
async function waitForPostgres(pool: Pool): Promise<void> {
    const deadline = Date.now() + CONNECT_TIMEOUT_MS;
    for (;;) {
        try {
            const client = await pool.connect();
            client.release();
            return;
        } catch (error) {
            if (Date.now() >= deadline) throw error;
            await sleep(RETRY_DELAY_MS);
        }
    }
}

/**
 * `memory://` and `pglite://<dir>` run PGlite -- genuinely Postgres, compiled
 * to WebAssembly and running in-process. Tests then get a real database each,
 * behaving the way the deployed one does, without needing a container.
 *
 * `memory://` is gone when the process is; `pglite://<dir>` survives being
 * reopened, which is what lets the migration tests check that migrations run
 * once rather than on every boot.
 */
export async function createDb(url: string): Promise<Database> {
    if (url.startsWith("memory:") || url.startsWith("pglite:")) {
        // Imported here rather than at the top of the file, and this is not a
        // style choice. PGlite is a test dependency; a static import puts it in
        // the production bundle's dependency graph, where it is not installed
        // -- and the artifact then fails to start with a missing module that
        // has nothing to do with what it was asked to do.
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const { migrate } = await import("drizzle-orm/pglite/migrator");

        const dir = url.startsWith("pglite:")
            ? url.slice("pglite://".length)
            : undefined;
        // PGlite creates the directory itself but not its parents.
        if (dir) await mkdir(dir, { recursive: true });
        const client = new PGlite(dir);
        const db = drizzle(client, { schema });
        await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
        return { db: db as unknown as Db, close: () => client.close() };
    }

    const pool = new Pool({ connectionString: url });
    await waitForPostgres(pool);

    const db = drizzlePg(pool, { schema });
    // Every database, new or existing, reaches the current shape the same way:
    // by running the migrations it has not run yet. Nothing here inspects the
    // schema and guesses.
    await migratePg(db, { migrationsFolder: MIGRATIONS_DIR });

    return { db: db as unknown as Db, close: () => pool.end() };
}
