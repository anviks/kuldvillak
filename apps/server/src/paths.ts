import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Where the runtime finds the things it did not compile: the migrations, the
 * built web app, and the database.
 *
 * These live in two different layouts. Running from source they are spread
 * across the workspace beside the code; in a build they are gathered next to
 * the bundle, so a deployment is one directory that can be copied somewhere
 * with no workspace around it. The build replaces the flag below with a
 * literal, so neither layout has to be guessed at runtime.
 *
 * The database is no longer among them: it is a server reached over a URL.
 */
const BUNDLED = process.env.KULDVILLAK_BUNDLED === "1";

const here = dirname(fileURLToPath(import.meta.url));
/** apps/server when running from source; the build directory otherwise. */
const root = BUNDLED ? here : join(here, "..");

export const MIGRATIONS_DIR = join(root, "drizzle");
export const WEB_DIST = BUNDLED
    ? join(root, "public")
    : join(root, "../web/dist");
/**
 * Where to look when DATABASE_URL is not set. Only development reaches this:
 * the container always has one. PGlite on disk, so `pnpm dev` needs no
 * Postgres running and boards survive a restart.
 */
export const DEFAULT_DATABASE_URL = `pglite://${join(root, ".data", "dev")}`;
