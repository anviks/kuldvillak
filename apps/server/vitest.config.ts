import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        /*
         * Starting a database is not free here.
         *
         * Tests run against PGlite -- Postgres compiled to WebAssembly, in
         * process -- which behaves like the deployed database precisely because
         * it is one, and takes a second or two to come up like one. Most files
         * pay that once and empty the tables between tests, but the ones that
         * close a database and open it again cannot, and the default five
         * seconds is not enough for them.
         */
        testTimeout: 30_000,
        hookTimeout: 30_000,
    },
});
