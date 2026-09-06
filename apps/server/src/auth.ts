import type { IncomingHttpHeaders } from "node:http";
import { parseCookies } from "./cookies";
import type { Db } from "./db";
import { findSession, SESSION_COOKIE } from "./sessions";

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
 */
export function sessionAuth(db: Db): Authenticator {
    return async (headers) => {
        const token = parseCookies(headers)[SESSION_COOKIE];
        if (!token) return null;
        const email = findSession(db, token);
        return email ? { email } : null;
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
