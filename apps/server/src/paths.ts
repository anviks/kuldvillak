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
 */
const BUNDLED = process.env.KULDVILLAK_BUNDLED === "1";

const here = dirname(fileURLToPath(import.meta.url));
/** apps/server when running from source; the build directory otherwise. */
const root = BUNDLED ? here : join(here, "..");

export const MIGRATIONS_DIR = join(root, "drizzle");
export const WEB_DIST = BUNDLED
    ? join(root, "public")
    : join(root, "../web/dist");
export const DEFAULT_DB_PATH = join(root, "data/kuldvillak.db");
