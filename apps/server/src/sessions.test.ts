import { beforeEach, describe, expect, it, afterAll, beforeAll } from "vitest";
import type { Database, Db } from "./db";
import { openTestDatabase, resetDatabase } from "./test-db";
import { sessions } from "./db/schema";
import { sessionAuth } from "./auth";
import { emailAllowList } from "./allowlist";
import { parseCookies, serializeCookie, clearCookie } from "./cookies";
import {
    consumeAuthFlow,
    createAuthFlow,
    createSession,
    deleteSession,
    deleteSessionsFor,
    findSession,
    SESSION_COOKIE,
    sweepExpired,
} from "./sessions";
import { eq } from "drizzle-orm";

let database: Database;
let db: Db;

beforeAll(async () => {
    database = await openTestDatabase();
    db = database.db;
});

afterAll(() => database.close());

beforeEach(() => resetDatabase(database));

const ALICE = "alice@example.com";

describe("sessions", () => {
    it("hands out a token that resolves to the signed-in email", async () => {
        const token = await createSession(db, ALICE);
        expect(await findSession(db, token)).toBe(ALICE);
    });

    it("gives every session a different token", async () => {
        const seen = new Set(
            await Promise.all(
                Array.from({ length: 20 }, () => createSession(db, ALICE)),
            ),
        );
        expect(seen.size).toBe(20);
    });

    it("never stores the token itself", async () => {
        const token = await createSession(db, ALICE);
        const rows = await db.select().from(sessions);

        // A copy of the database must not hand anyone a working session, so
        // what is stored is a fingerprint the token cannot be recovered from.
        expect(rows).toHaveLength(1);
        expect(rows[0]!.id).not.toBe(token);
        expect(JSON.stringify(rows)).not.toContain(token);
    });

    it("rejects a token it never issued", async () => {
        await createSession(db, ALICE);
        expect(await findSession(db, "not-a-real-token")).toBeNull();
    });

    it("rejects an expired session and drops the row", async () => {
        const token = await createSession(db, ALICE);
        await db
            .update(sessions)
            .set({ expiresAt: Date.now() - 1 })
            .where(eq(sessions.email, ALICE));

        expect(await findSession(db, token)).toBeNull();
        // Dropped on sight, so a clock change cannot resurrect it.
        expect(await db.select().from(sessions)).toHaveLength(0);
    });

    it("forgets a session on sign-out", async () => {
        const token = await createSession(db, ALICE);
        await deleteSession(db, token);
        expect(await findSession(db, token)).toBeNull();
    });

    it("signs out everywhere when asked", async () => {
        const phone = await createSession(db, ALICE);
        const laptop = await createSession(db, ALICE);
        const other = await createSession(db, "bob@example.com");

        await deleteSessionsFor(db, ALICE);
        expect(await findSession(db, phone)).toBeNull();
        expect(await findSession(db, laptop)).toBeNull();
        expect(await findSession(db, other)).toBe("bob@example.com");
    });

    it("sweeps away what nobody will come back for", async () => {
        const live = await createSession(db, ALICE);
        const dead = await createSession(db, "bob@example.com");
        await db
            .update(sessions)
            .set({ expiresAt: Date.now() - 1 })
            .where(eq(sessions.email, "bob@example.com"));

        await sweepExpired(db);
        expect(await db.select().from(sessions)).toHaveLength(1);
        expect(await findSession(db, live)).toBe(ALICE);
        expect(await findSession(db, dead)).toBeNull();
    });
});

describe("a sign-in attempt", () => {
    it("can be read back while it is in flight", async () => {
        const flow = await createAuthFlow(db, "/boards/x/edit");
        const found = await consumeAuthFlow(db, flow.state);
        expect(found).toMatchObject({
            nonce: flow.nonce,
            codeVerifier: flow.codeVerifier,
            redirectTo: "/boards/x/edit",
        });
    });

    it("works exactly once, so a callback cannot be replayed", async () => {
        const flow = await createAuthFlow(db, "/");
        expect(await consumeAuthFlow(db, flow.state)).not.toBeNull();
        expect(await consumeAuthFlow(db, flow.state)).toBeNull();
    });

    it("is unknown if it was never started", async () => {
        expect(await consumeAuthFlow(db, "made-up-state")).toBeNull();
    });

    it("gives each attempt its own nonce and verifier", async () => {
        const a = await createAuthFlow(db, "/");
        const b = await createAuthFlow(db, "/");
        expect(a.state).not.toBe(b.state);
        expect(a.nonce).not.toBe(b.nonce);
        expect(a.codeVerifier).not.toBe(b.codeVerifier);
    });
});

describe("the cookie authenticator", () => {
    /** Everyone in these tests is allowed; revocation has its own block. */
    const anyone = emailAllowList(`${ALICE},bob@example.com`);

    it("resolves the session in the cookie header", async () => {
        const token = await createSession(db, ALICE);
        const auth = sessionAuth(db, anyone);
        const identity = await auth({
            cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
        });
        expect(identity).toEqual({ email: ALICE });
    });

    it("is nobody without a cookie, which is how players connect", async () => {
        expect(await sessionAuth(db, anyone)({})).toBeNull();
    });

    it("is nobody when the cookie is not a session we issued", async () => {
        const auth = sessionAuth(db, anyone);
        expect(await auth({ cookie: `${SESSION_COOKIE}=forged` })).toBeNull();
    });

    it("ignores other cookies sharing the header", async () => {
        const token = await createSession(db, ALICE);
        const auth = sessionAuth(db, anyone);
        const identity = await auth({
            cookie: `theme=dark; ${SESSION_COOKIE}=${token}; other=1`,
        });
        expect(identity).toEqual({ email: ALICE });
    });
});

describe("removing somebody from the allowlist", () => {
    const stillAllowed = emailAllowList("bob@example.com");

    it("stops their session working on the very next request", async () => {
        const token = await createSession(db, ALICE);
        // Checked once at sign-in, this would keep working until the cookie
        // expired -- up to thirty days after they were removed.
        expect(
            await sessionAuth(
                db,
                stillAllowed,
            )({
                cookie: `${SESSION_COOKIE}=${token}`,
            }),
        ).toBeNull();
    });

    it("takes every session they hold, not just the one that asked", async () => {
        const laptop = await createSession(db, ALICE);
        const phone = await createSession(db, ALICE);

        await sessionAuth(
            db,
            stillAllowed,
        )({
            cookie: `${SESSION_COOKIE}=${laptop}`,
        });

        // Otherwise a second browser keeps working until somebody uses it.
        expect(await findSession(db, phone)).toBeNull();
        expect(await findSession(db, laptop)).toBeNull();
    });

    it("leaves everyone else alone", async () => {
        const mine = await createSession(db, ALICE);
        const theirs = await createSession(db, "bob@example.com");

        await sessionAuth(
            db,
            stillAllowed,
        )({
            cookie: `${SESSION_COOKIE}=${mine}`,
        });
        expect(await findSession(db, theirs)).toBe("bob@example.com");
    });
});

describe("cookie encoding", () => {
    it("round-trips a value through a header", async () => {
        const header = serializeCookie("a", "b+c/d=");
        const value = header.slice(0, header.indexOf(";"));
        expect(parseCookies({ cookie: value })).toEqual({ a: "b+c/d=" });
    });

    it("keeps a session out of reach of scripts and cross-site posts", async () => {
        const header = serializeCookie("s", "t", { secure: true });
        expect(header).toContain("HttpOnly");
        expect(header).toContain("SameSite=Lax");
        expect(header).toContain("Secure");
        expect(header).toContain("Path=/");
    });

    it("leaves Secure off where there is no HTTPS to require", async () => {
        expect(serializeCookie("s", "t")).not.toContain("Secure");
    });

    it("expires a cookie by telling the browser to drop it", async () => {
        expect(clearCookie("s")).toContain("Max-Age=0");
    });

    it("survives a malformed header rather than throwing", async () => {
        expect(parseCookies({ cookie: "=nonsense; ok=1; broken" })).toEqual({
            ok: "1",
        });
    });

    it("has no cookies to report when the header is absent", async () => {
        expect(parseCookies({})).toEqual({});
    });
});
