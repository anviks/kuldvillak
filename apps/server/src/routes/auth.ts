import type { FastifyInstance } from "fastify";
import { clearCookie, parseCookies, serializeCookie } from "../cookies";
import type { Db } from "../db";
import type { OidcClient } from "../oidc";
import {
    consumeAuthFlow,
    createAuthFlow,
    createSession,
    deleteSession,
    LOGIN_STATE_COOKIE,
    SESSION_COOKIE,
    SESSION_TTL_SECONDS,
} from "../sessions";

/** A sign-in that has not finished in this long is not going to. */
const LOGIN_COOKIE_TTL_SECONDS = 10 * 60;

/**
 * Where to send the browser after signing in.
 *
 * Only paths within this app, never a URL. Reflecting whatever arrives here
 * would turn the sign-in into an open redirect -- a link that visibly points
 * at your own domain and lands somewhere else. The leading-slash pair matters
 * as much as the first: `//evil.example` is a URL, not a path.
 */
export function safeRedirect(raw: unknown): string {
    if (typeof raw !== "string") return "/";
    if (!raw.startsWith("/") || raw.startsWith("//")) return "/";
    // Backslashes are treated as slashes by some browsers when parsing a URL.
    if (raw.includes("\\")) return "/";
    return raw;
}

export function registerAuthRoutes(
    app: FastifyInstance,
    db: Db,
    opts: {
        /** Null when the app is running without a configured provider. */
        client: OidcClient | null;
        isAllowed: (email: string) => boolean;
        secureCookies: boolean;
    },
): void {
    const cookieOpts = { secure: opts.secureCookies };

    app.get<{ Querystring: { redirect?: string } }>(
        "/api/auth/login",
        async (request, reply) => {
            if (!opts.client) {
                return reply
                    .code(503)
                    .send({ error: "Sisselogimine pole seadistatud" });
            }

            const flow = await createAuthFlow(
                db,
                safeRedirect(request.query.redirect),
            );
            // The state also goes to the browser, so the callback can prove it
            // is the same browser that started this sign-in.
            reply.header(
                "set-cookie",
                serializeCookie(LOGIN_STATE_COOKIE, flow.state, {
                    ...cookieOpts,
                    maxAgeSeconds: LOGIN_COOKIE_TTL_SECONDS,
                }),
            );
            return reply.redirect(await opts.client.authorizationUrl(flow));
        },
    );

    app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
        "/api/auth/callback",
        async (request, reply) => {
            /** Failures land back on the home screen, which can explain them. */
            const bounce = (why: string) => {
                reply.header(
                    "set-cookie",
                    clearCookie(LOGIN_STATE_COOKIE, cookieOpts),
                );
                return reply.redirect(`/?auth=${why}`);
            };

            if (!opts.client) return bounce("unconfigured");
            // The provider itself refused, e.g. the user pressed cancel.
            if (request.query.error) return bounce("cancelled");

            const { code, state } = request.query;
            const cookieState = parseCookies(request.headers)[
                LOGIN_STATE_COOKIE
            ];
            if (!code || !state || !cookieState || state !== cookieState) {
                return bounce("failed");
            }

            // Consuming destroys the row, so this callback cannot be replayed
            // even if the URL is captured from a browser's history.
            const flow = await consumeAuthFlow(db, state);
            if (!flow) return bounce("failed");

            let email: string;
            try {
                email = await opts.client.verify({
                    code,
                    codeVerifier: flow.codeVerifier,
                    nonce: flow.nonce,
                });
            } catch (error) {
                request.log.warn({ err: error }, "sign-in verification failed");
                return bounce("failed");
            }

            // Verified as who they say they are, which is not the same as
            // being allowed in.
            if (!opts.isAllowed(email)) {
                request.log.warn(
                    { email },
                    "sign-in refused: not on allowlist",
                );
                return bounce("notallowed");
            }

            const token = await createSession(db, email);
            reply.header("set-cookie", [
                serializeCookie(SESSION_COOKIE, token, {
                    ...cookieOpts,
                    maxAgeSeconds: SESSION_TTL_SECONDS,
                }),
                clearCookie(LOGIN_STATE_COOKIE, cookieOpts),
            ]);
            return reply.redirect(flow.redirectTo);
        },
    );

    app.post("/api/auth/logout", async (request, reply) => {
        const token = parseCookies(request.headers)[SESSION_COOKIE];
        if (token) await deleteSession(db, token);
        reply.header("set-cookie", clearCookie(SESSION_COOKIE, cookieOpts));
        return reply.code(204).send();
    });
}
