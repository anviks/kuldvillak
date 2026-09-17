import type { IncomingHttpHeaders } from "node:http";
import type { AllowList } from "./allowlist";
import { parseCookies } from "./cookies";
import type { Db } from "./db";
import { deleteSessionsFor, findSession, SESSION_COOKIE } from "./sessions";

export interface Identity {
    /** Verified email from the identity provider; used as the owner id. */
    email: string;
}

/**
 * Resolves who is making a request, from its headers alone.
 *
 * Headers rather than a Fastify request, so the same function authenticates
 * both HTTP routes and the Socket.IO handshake.
 */
export type Authenticator = (
    headers: IncomingHttpHeaders,
) => Promise<Identity | null>;

/**
 * A signed-in author, identified by a session cookie this app issued itself.
 *
 * Nothing has to gate the origin for this to be safe: the cookie is only ever
 * handed out at the end of a verified sign-in, and is checked against the
 * database on every request.
 *
 * The allowlist is checked here too, not only when signing in. Checking it
 * once and then issuing a thirty-day cookie would mean removing somebody took
 * up to thirty days to actually remove them -- which is not an allowlist, it
 * is a gate that once let them through.
 */
export function sessionAuth(db: Db, allowList: AllowList): Authenticator {
    return async (headers) => {
        const token = parseCookies(headers)[SESSION_COOKIE];
        if (!token) return null;

        const email = await findSession(db, token);
        if (!email) return null;

        if (!allowList.allows(email)) {
            // Every session they hold, not just the one that made this
            // request: being removed should not leave a second browser
            // working until somebody happens to use it.
            await deleteSessionsFor(db, email);
            return null;
        }
        return { email };
    };
}

/**
 * Local development only: treats everyone as the same signed-in user, with an
 * optional x-dev-user header to act as somebody else.
 *
 * buildServer refuses to use this when NODE_ENV is production, so a missing
 * sign-in configuration fails loudly instead of silently unlocking the app.
 */
export function devAuth(defaultEmail = "dev@localhost"): Authenticator {
    return async (headers) => {
        const raw = headers["x-dev-user"];
        const header = Array.isArray(raw) ? raw[0] : raw;
        return { email: header || defaultEmail };
    };
}
