import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
    afterAll,
    beforeAll,
} from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { io as connect } from "socket.io-client";
import type { Board, Me } from "@kuldvillak/shared";
import { buildServer, type BuiltServer } from "./index";
import { openTestDatabase, resetDatabase } from "./test-db";
import type { Database } from "./db";
import { safeRedirect } from "./routes/auth";
import { emailAllowList } from "./allowlist";

const OWNER = "owner@example.com";
const STRANGER = "someone@example.com";

/**
 * A stand-in identity provider: discovery, a JWKS, and a token endpoint that
 * signs whatever the test asks it to.
 *
 * Real keys and real signatures, so the verification being exercised is the
 * verification that runs in production -- a stub that returned a fixed string
 * would prove nothing about it.
 */
class StubProvider {
    server!: Server;
    issuer!: string;
    /** Overwritten per test to sign something the app should refuse. */
    claims: Record<string, unknown> = {};
    signWith: "real" | "impostor" = "real";
    /** What the token endpoint was actually sent, for asserting on PKCE. */
    lastForm: URLSearchParams | null = null;

    private keys!: Awaited<ReturnType<typeof generateKeyPair>>;
    private impostor!: Awaited<ReturnType<typeof generateKeyPair>>;

    async start() {
        this.keys = await generateKeyPair("RS256");
        this.impostor = await generateKeyPair("RS256");
        const jwk = {
            ...(await exportJWK(this.keys.publicKey)),
            kid: "k1",
            alg: "RS256",
            use: "sig",
        };

        this.server = createServer((req, res) => {
            const url = new URL(req.url!, this.issuer);

            if (url.pathname === "/.well-known/openid-configuration") {
                res.setHeader("content-type", "application/json");
                return res.end(
                    JSON.stringify({
                        issuer: this.issuer,
                        authorization_endpoint: `${this.issuer}/authorize`,
                        token_endpoint: `${this.issuer}/token`,
                        jwks_uri: `${this.issuer}/jwks`,
                    }),
                );
            }

            if (url.pathname === "/jwks") {
                res.setHeader("content-type", "application/json");
                return res.end(JSON.stringify({ keys: [jwk] }));
            }

            if (url.pathname === "/token") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", async () => {
                    this.lastForm = new URLSearchParams(body);
                    const key =
                        this.signWith === "real"
                            ? this.keys.privateKey
                            : this.impostor.privateKey;
                    const idToken = await new SignJWT(this.claims)
                        .setProtectedHeader({ alg: "RS256", kid: "k1" })
                        .setIssuedAt()
                        .setExpirationTime("5m")
                        .sign(key);
                    res.setHeader("content-type", "application/json");
                    res.end(JSON.stringify({ id_token: idToken }));
                });
                return;
            }

            res.statusCode = 404;
            res.end();
        });

        await new Promise<void>((resolve) =>
            this.server.listen(0, "127.0.0.1", resolve),
        );
        const { port } = this.server.address() as AddressInfo;
        this.issuer = `http://127.0.0.1:${port}`;
    }

    stop() {
        return new Promise<void>((resolve) => {
            this.server.close(() => resolve());
        });
    }
}

let provider: StubProvider;
let server: BuiltServer;

let database: Database;

beforeAll(async () => {
    database = await openTestDatabase();
});

afterAll(() => database.close());

beforeEach(async () => {
    await resetDatabase(database);
    provider = new StubProvider();
    await provider.start();
    server = await buildServer({
        database,
        oidc: {
            issuer: provider.issuer,
            clientId: "kuldvillak-test",
            clientSecret: "shh",
            redirectUri: "http://localhost:3000/api/auth/callback",
        },
        allowedEmails: [OWNER],
    });
});

afterEach(async () => {
    await server.close();
    await provider.stop();
});

/** Cookies as a browser would send them back. */
function cookiesFrom(
    raw: string | string[] | undefined,
): Record<string, string> {
    const all = Array.isArray(raw) ? raw : raw ? [raw] : [];
    const out: Record<string, string> = {};
    for (const header of all) {
        const [pair] = header.split(";");
        const eq = pair!.indexOf("=");
        out[pair!.slice(0, eq)] = decodeURIComponent(pair!.slice(eq + 1));
    }
    return out;
}

const cookieHeader = (jar: Record<string, string>) =>
    Object.entries(jar)
        .filter(([, v]) => v)
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
        .join("; ");

/** Begins a sign-in and reports what the browser would now be holding. */
async function beginLogin(redirect?: string) {
    const res = await server.app.inject({
        url: `/api/auth/login${redirect ? `?redirect=${encodeURIComponent(redirect)}` : ""}`,
    });
    expect(res.statusCode).toBe(302);
    const authorize = new URL(res.headers.location as string);
    const jar = cookiesFrom(res.headers["set-cookie"]);
    return {
        jar,
        state: authorize.searchParams.get("state")!,
        nonce: authorize.searchParams.get("nonce")!,
        authorize,
    };
}

/** Completes it, with whatever claims the test has set on the provider. */
function finishLogin(opts: {
    jar: Record<string, string>;
    state: string;
    code?: string;
}) {
    return server.app.inject({
        url: `/api/auth/callback?code=${opts.code ?? "auth-code"}&state=${encodeURIComponent(opts.state)}`,
        headers: { cookie: cookieHeader(opts.jar) },
    });
}

function validClaims(nonce: string, over: Record<string, unknown> = {}) {
    return {
        iss: provider.issuer,
        aud: "kuldvillak-test",
        email: OWNER,
        email_verified: true,
        nonce,
        ...over,
    };
}

describe("signing in", () => {
    it("sends the browser to the provider with state, nonce and PKCE", async () => {
        const { authorize, jar, state } = await beginLogin();

        expect(authorize.origin).toBe(provider.issuer);
        expect(authorize.searchParams.get("client_id")).toBe("kuldvillak-test");
        expect(authorize.searchParams.get("response_type")).toBe("code");
        expect(authorize.searchParams.get("scope")).toContain("email");
        expect(authorize.searchParams.get("code_challenge_method")).toBe(
            "S256",
        );
        expect(authorize.searchParams.get("code_challenge")).toBeTruthy();
        // The state also goes to the browser, so the callback can prove it is
        // the same browser that started this.
        expect(jar.kv_login).toBe(state);
    });

    it("proves the code is redeemed by whoever asked for it", async () => {
        const { jar, state, nonce, authorize } = await beginLogin();
        provider.claims = validClaims(nonce);
        await finishLogin({ jar, state });

        // The verifier never crossed the browser; only its hash did. A stolen
        // authorization code is therefore not enough on its own.
        const verifier = provider.lastForm!.get("code_verifier")!;
        expect(verifier).toBeTruthy();
        expect(createHash("sha256").update(verifier).digest("base64url")).toBe(
            authorize.searchParams.get("code_challenge"),
        );
    });

    it("issues a session that identifies the author", async () => {
        const { jar, state, nonce } = await beginLogin();
        provider.claims = validClaims(nonce);

        const res = await finishLogin({ jar, state });
        expect(res.statusCode).toBe(302);
        expect(res.headers.location).toBe("/");

        const session = cookiesFrom(res.headers["set-cookie"]);
        expect(session.kv_session).toBeTruthy();

        const me = await server.app.inject({
            url: "/api/me",
            headers: { cookie: cookieHeader(session) },
        });
        expect(me.statusCode).toBe(200);
        expect(me.json<Me>().email).toBe(OWNER);
    });

    it("returns the browser to where it was headed", async () => {
        const { jar, state, nonce } = await beginLogin("/boards/abc/edit");
        provider.claims = validClaims(nonce);

        const res = await finishLogin({ jar, state });
        expect(res.headers.location).toBe("/boards/abc/edit");
    });

    it("lets that session author a board, which is the whole point", async () => {
        const { jar, state, nonce } = await beginLogin();
        provider.claims = validClaims(nonce);
        const session = cookiesFrom(
            (await finishLogin({ jar, state })).headers["set-cookie"],
        );

        const created = await server.app.inject({
            method: "POST",
            url: "/api/boards",
            headers: { cookie: cookieHeader(session) },
            payload: {},
        });
        expect(created.statusCode).toBe(201);

        const listed = await server.app.inject({
            url: "/api/boards",
            headers: { cookie: cookieHeader(session) },
        });
        expect(listed.json<Board[]>()).toHaveLength(1);
    });

    it("signs out, and the session stops working immediately", async () => {
        const { jar, state, nonce } = await beginLogin();
        provider.claims = validClaims(nonce);
        const session = cookiesFrom(
            (await finishLogin({ jar, state })).headers["set-cookie"],
        );

        const out = await server.app.inject({
            method: "POST",
            url: "/api/auth/logout",
            headers: { cookie: cookieHeader(session) },
        });
        expect(out.statusCode).toBe(204);

        // The cookie may still be in the browser; it must no longer mean
        // anything, which is why sessions are checked against the database.
        const after = await server.app.inject({
            url: "/api/me",
            headers: { cookie: cookieHeader(session) },
        });
        expect(after.statusCode).toBe(401);
    });
});

describe("a session on the socket", () => {
    it("authorises hosting, which never goes through an HTTP route", async () => {
        const { jar, state, nonce } = await beginLogin();
        provider.claims = validClaims(nonce);
        const session = cookiesFrom(
            (await finishLogin({ jar, state })).headers["set-cookie"],
        );

        const created = await server.app.inject({
            method: "POST",
            url: "/api/boards",
            headers: { cookie: cookieHeader(session) },
            payload: {},
        });
        const boardId = created.json<Board>().id;

        // Hosting is authorised on the Socket.IO handshake, so the cookie has
        // to be read there as well -- that is the whole reason the
        // authenticator takes raw headers rather than a Fastify request.
        await server.app.listen({ port: 0, host: "127.0.0.1" });
        const { port } = server.app.server.address() as AddressInfo;

        const socket = connect(`http://127.0.0.1:${port}`, {
            transports: ["websocket"],
            forceNew: true,
            extraHeaders: { cookie: cookieHeader(session) },
        });
        try {
            const res = await new Promise<{ ok: boolean }>((resolve) => {
                socket.on("connect", () =>
                    socket.emit("createRoom", { boardId }, resolve),
                );
            });
            expect(res.ok).toBe(true);
        } finally {
            socket.disconnect();
        }
    });

    it("refuses hosting to a connection carrying no session", async () => {
        await server.app.listen({ port: 0, host: "127.0.0.1" });
        const { port } = server.app.server.address() as AddressInfo;

        const socket = connect(`http://127.0.0.1:${port}`, {
            transports: ["websocket"],
            forceNew: true,
        });
        try {
            const res = await new Promise<{ ok: boolean }>((resolve) => {
                socket.on("connect", () =>
                    socket.emit("createRoom", { boardId: "demo" }, resolve),
                );
            });
            // Players connect exactly like this, so the connection itself must
            // succeed; only hosting is refused.
            expect(res.ok).toBe(false);
        } finally {
            socket.disconnect();
        }
    });
});

describe("refusing to sign in", () => {
    /** Every refusal should land back on the home screen with no session. */
    async function expectRefused(
        res: Awaited<ReturnType<typeof finishLogin>>,
        why: string,
    ) {
        expect(res.statusCode).toBe(302);
        expect(res.headers.location).toBe(`/?auth=${why}`);
        expect(cookiesFrom(res.headers["set-cookie"]).kv_session).toBeFalsy();
    }

    it("refuses an email that is not on the allowlist", async () => {
        const { jar, state, nonce } = await beginLogin();
        provider.claims = validClaims(nonce, { email: STRANGER });

        // Verified as who they say they are is not the same as allowed in.
        await expectRefused(await finishLogin({ jar, state }), "notallowed");
    });

    it("refuses an email the provider has not verified", async () => {
        const { jar, state, nonce } = await beginLogin();
        provider.claims = validClaims(nonce, { email_verified: false });

        // Otherwise a provider that lets anyone claim any address would let
        // them claim one on the allowlist.
        await expectRefused(await finishLogin({ jar, state }), "failed");
    });

    it("refuses a token signed by someone else", async () => {
        const { jar, state, nonce } = await beginLogin();
        provider.claims = validClaims(nonce);
        provider.signWith = "impostor";

        await expectRefused(await finishLogin({ jar, state }), "failed");
    });

    it("refuses a token issued for a different audience", async () => {
        const { jar, state, nonce } = await beginLogin();
        provider.claims = validClaims(nonce, { aud: "some-other-app" });

        // A token minted for another client of the same provider is not a
        // sign-in here.
        await expectRefused(await finishLogin({ jar, state }), "failed");
    });

    it("refuses a token that belongs to a different sign-in", async () => {
        const { jar, state } = await beginLogin();
        provider.claims = validClaims("a-nonce-from-somewhere-else");

        await expectRefused(await finishLogin({ jar, state }), "failed");
    });

    it("refuses a callback the browser never started", async () => {
        const { state, nonce } = await beginLogin();
        provider.claims = validClaims(nonce);

        // No kv_login cookie: this browser did not begin this sign-in, which
        // is what stops a link logging you in as somebody else.
        await expectRefused(await finishLogin({ jar: {}, state }), "failed");
    });

    it("refuses a state that does not match the cookie", async () => {
        const { state, nonce } = await beginLogin();
        provider.claims = validClaims(nonce);

        await expectRefused(
            await finishLogin({ jar: { kv_login: "different" }, state }),
            "failed",
        );
    });

    it("refuses to replay a callback that already worked", async () => {
        const { jar, state, nonce } = await beginLogin();
        provider.claims = validClaims(nonce);

        expect((await finishLogin({ jar, state })).headers.location).toBe("/");
        // The flow was destroyed when it was used, so the URL in a browser's
        // history is worth nothing.
        await expectRefused(await finishLogin({ jar, state }), "failed");
    });

    it("refuses when the provider itself says no", async () => {
        const { jar } = await beginLogin();
        const res = await server.app.inject({
            url: "/api/auth/callback?error=access_denied",
            headers: { cookie: cookieHeader(jar) },
        });
        await expectRefused(res, "cancelled");
    });
});

describe("removing somebody, end to end", () => {
    afterEach(() => vi.unstubAllEnvs());

    it("revokes a live session without restarting the server", async () => {
        const dir = mkdtempSync(join(tmpdir(), "kuldvillak-allow-"));
        const listFile = join(dir, "emails");
        writeFileSync(listFile, `${OWNER}\n`);
        vi.stubEnv("AUTH_ALLOWED_EMAILS_FILE", listFile);

        const built = await buildServer({
            database,
            oidc: {
                issuer: provider.issuer,
                clientId: "kuldvillak-test",
                clientSecret: "shh",
                redirectUri: "http://localhost:3000/api/auth/callback",
            },
        });

        // Sign in while they are still on the list.
        const login = await built.app.inject({ url: "/api/auth/login" });
        const jar = cookiesFrom(login.headers["set-cookie"]);
        const authorize = new URL(login.headers.location as string);
        const state = authorize.searchParams.get("state")!;
        provider.claims = validClaims(authorize.searchParams.get("nonce")!);

        const done = await built.app.inject({
            url: `/api/auth/callback?code=c&state=${encodeURIComponent(state)}`,
            headers: { cookie: cookieHeader(jar) },
        });
        const session = cookiesFrom(done.headers["set-cookie"]);
        const asThem = { cookie: cookieHeader(session) };

        const before = await built.app.inject({
            url: "/api/me",
            headers: asThem,
        });
        expect(before.statusCode).toBe(200);

        // Now take them off the list. One line, one save, no restart.
        writeFileSync(listFile, "someone-else@example.com\n");
        const later = new Date(Date.now() + 2000);
        utimesSync(listFile, later, later);

        const after = await built.app.inject({
            url: "/api/me",
            headers: asThem,
        });
        expect(after.statusCode).toBe(401);

        await built.close();
        rmSync(dir, { recursive: true, force: true });
    });
});

describe("refusing to start", () => {
    /** Each case builds its own server, so the shared one is not involved. */
    const boot = () => buildServer({ database });

    afterEach(() => vi.unstubAllEnvs());

    it("will not run in production without a provider", async () => {
        vi.stubEnv("NODE_ENV", "production");
        for (const name of [
            "OIDC_ISSUER",
            "OIDC_CLIENT_ID",
            "OIDC_CLIENT_SECRET",
            "PUBLIC_URL",
        ]) {
            vi.stubEnv(name, "");
        }

        // The alternative is the development authenticator, which treats every
        // visitor as signed in. Declining to start is the only safe response.
        await expect(boot()).rejects.toThrow(/Refusing to start/);
    });

    it("will not run with a provider but an empty allowlist", async () => {
        vi.stubEnv("NODE_ENV", "production");
        vi.stubEnv("OIDC_ISSUER", "https://accounts.google.com");
        vi.stubEnv("OIDC_CLIENT_ID", "id");
        vi.stubEnv("OIDC_CLIENT_SECRET", "secret");
        vi.stubEnv("PUBLIC_URL", "https://kuldvillak.example.com");
        vi.stubEnv("AUTH_ALLOWED_EMAILS", "");

        // Nobody could sign in, including the owner, and the failure would
        // only show up the next time they tried to host.
        await expect(boot()).rejects.toThrow(/AUTH_ALLOWED_EMAILS/);
    });

    it("starts in production once it is configured", async () => {
        vi.stubEnv("NODE_ENV", "production");
        vi.stubEnv("OIDC_ISSUER", "https://accounts.google.com");
        vi.stubEnv("OIDC_CLIENT_ID", "id");
        vi.stubEnv("OIDC_CLIENT_SECRET", "secret");
        vi.stubEnv("PUBLIC_URL", "https://kuldvillak.example.com");
        vi.stubEnv("AUTH_ALLOWED_EMAILS", "you@example.com");

        const built = await boot();
        // Nothing is fetched from the provider until somebody signs in, so
        // booting must not depend on it being reachable.
        await built.close();
    });

    it("builds the redirect URI from the public URL", async () => {
        vi.stubEnv("NODE_ENV", "production");
        vi.stubEnv("OIDC_ISSUER", provider.issuer);
        vi.stubEnv("OIDC_CLIENT_ID", "kuldvillak-test");
        vi.stubEnv("OIDC_CLIENT_SECRET", "shh");
        vi.stubEnv("PUBLIC_URL", "https://kuldvillak.example.com");
        vi.stubEnv("AUTH_ALLOWED_EMAILS", OWNER);

        const built = await boot();
        const res = await built.app.inject({ url: "/api/auth/login" });
        const authorize = new URL(res.headers.location as string);
        // Must match what is registered with the provider, exactly.
        expect(authorize.searchParams.get("redirect_uri")).toBe(
            "https://kuldvillak.example.com/api/auth/callback",
        );
        await built.close();
    });
});

describe("the post-sign-in destination", () => {
    it("keeps paths inside the app", () => {
        expect(safeRedirect("/boards/x/edit")).toBe("/boards/x/edit");
        expect(safeRedirect("/")).toBe("/");
    });

    it("refuses anything that could leave it", () => {
        // A link that visibly points at your own domain and lands elsewhere is
        // exactly what makes an open redirect worth phishing with.
        for (const hostile of [
            "//evil.example",
            "https://evil.example",
            "/\\evil.example",
            "\\\\evil.example",
            "javascript:alert(1)",
            "",
            undefined,
            42,
        ]) {
            expect(safeRedirect(hostile), String(hostile)).toBe("/");
        }
    });
});

describe("the allowlist", () => {
    it("ignores case and spacing, which a config file will not get right", () => {
        const list = emailAllowList(" Owner@Example.com , other@example.com ");
        expect(list.allows("owner@example.com")).toBe(true);
        expect(list.allows("OWNER@EXAMPLE.COM")).toBe(true);
        expect(list.allows("other@example.com")).toBe(true);
        expect(list.size).toBe(2);
    });

    it("lets nobody in when it is empty", () => {
        expect(emailAllowList(undefined).allows("anyone@example.com")).toBe(
            false,
        );
        expect(emailAllowList("").size).toBe(0);
    });
});
