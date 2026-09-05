import { describe, expect, it } from "vitest";
import type { RouteLocationNormalized } from "vue-router";
import { canonicalCodeRedirect } from "./router-guards";

/** Minimal stand-in for the parts of a route the guard actually reads. */
function route(
    params: Record<string, string>,
    extra: {
        name?: string;
        query?: Record<string, string>;
        hash?: string;
    } = {},
): RouteLocationNormalized {
    return {
        name: extra.name ?? "host",
        params,
        query: extra.query ?? {},
        hash: extra.hash ?? "",
    } as unknown as RouteLocationNormalized;
}

describe("canonical room codes", () => {
    it("redirects a lowercase code to uppercase", () => {
        const result = canonicalCodeRedirect(route({ code: "tkd2" }));
        expect(result).toMatchObject({ params: { code: "TKD2" } });
    });

    it("redirects a mixed-case code", () => {
        const result = canonicalCodeRedirect(route({ code: "TkD2" }));
        expect(result).toMatchObject({ params: { code: "TKD2" } });
    });

    it("leaves an already canonical code alone", () => {
        expect(canonicalCodeRedirect(route({ code: "TKD2" }))).toBe(true);
    });

    it("does not loop: the redirect target is itself canonical", () => {
        const first = canonicalCodeRedirect(route({ code: "tkd2" }));
        expect(first).not.toBe(true);

        const code = (first as { params: { code: string } }).params.code;
        expect(canonicalCodeRedirect(route({ code }))).toBe(true);
    });

    it("ignores routes with no code at all", () => {
        expect(canonicalCodeRedirect(route({ id: "some-board" }))).toBe(true);
    });

    it("preserves the query and hash across the redirect", () => {
        const result = canonicalCodeRedirect(
            route({ code: "tkd2" }, { query: { k: "secret" }, hash: "#x" }),
        );
        expect(result).toMatchObject({
            query: { k: "secret" },
            hash: "#x",
        });
    });

    it("replaces rather than pushes, so Back does not bounce", () => {
        const result = canonicalCodeRedirect(route({ code: "tkd2" }));
        expect(result).toMatchObject({ replace: true });
    });

    it("leaves a code alone when nothing usable would survive", () => {
        // normalizeRoomCode strips characters outside the code alphabet; if
        // that empties the code, let the server answer rather than redirect
        // somewhere arbitrary.
        expect(canonicalCodeRedirect(route({ code: "!!!!" }))).toBe(true);
    });
});
