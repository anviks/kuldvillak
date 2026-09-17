/**
 * Builds a deployable server.
 *
 * Production used to run the TypeScript source through tsx, which meant the
 * dev toolchain and the dev node_modules had to be present on the server, and
 * that whatever the host's Node happened to be decided what actually ran. This
 * produces an artifact instead: one directory holding everything the server
 * needs, which can be copied somewhere with no workspace and no checkout
 * around it.
 *
 * Only our own code is bundled. Dependencies stay external and are installed
 * at the destination from the pinned manifest written below, which keeps the
 * bundle to what we wrote and leaves the dependency tree inspectable.
 */
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, "dist");
const WEB_DIST = join(here, "../web/dist");

const pkg = JSON.parse(await readFile(join(here, "package.json"), "utf8"));

/** Workspace packages are ours, so they are compiled in rather than installed. */
const runtimeDeps = Object.keys(pkg.dependencies).filter(
    (name) => !name.startsWith("@kuldvillak/"),
);

/**
 * The exact versions that were installed when this was built, not the ranges
 * that were asked for. The lockfile does not travel with the artifact, so
 * without pinning, a deploy could resolve something that was never tested.
 */
async function installedVersion(name) {
    const manifest = JSON.parse(
        await readFile(
            join(here, "node_modules", name, "package.json"),
            "utf8",
        ),
    );
    return manifest.version;
}

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });

await build({
    entryPoints: [join(here, "src/index.ts")],
    outfile: join(OUT, "index.js"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    sourcemap: true,
    // Subpaths too: drizzle-orm is imported as drizzle-orm/node-postgres.
    external: [
        ...runtimeDeps.flatMap((name) => [name, `${name}/*`]),
        // Test-only, reached through a dynamic import that production never
        // takes. External so esbuild leaves the import alone rather than
        // pulling a WebAssembly Postgres into the server bundle.
        "@electric-sql/pglite",
    ],
    // Resolved rather than guessed at runtime; see src/paths.ts.
    define: { "process.env.KULDVILLAK_BUNDLED": '"1"' },
});

// Everything the server reads from disk travels with it.
await cp(join(here, "drizzle"), join(OUT, "drizzle"), { recursive: true });
await cp(WEB_DIST, join(OUT, "public"), { recursive: true });

const dependencies = {};
for (const name of runtimeDeps.sort()) {
    dependencies[name] = await installedVersion(name);
}
await writeFile(
    join(OUT, "package.json"),
    JSON.stringify(
        { name: "kuldvillak", private: true, type: "module", dependencies },
        null,
        4,
    ) + "\n",
);

console.log(`built ${OUT}`);
