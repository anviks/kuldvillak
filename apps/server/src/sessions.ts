import { createHash, randomBytes } from "node:crypto";
import { eq, lt } from "drizzle-orm";
import type { Db } from "./db";
import { authFlows, sessions } from "./db/schema";

/** Long enough that hosting a weekly game night does not mean signing in weekly. */
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
/** A sign-in that takes longer than this was abandoned. */
const FLOW_TTL_SECONDS = 10 * 60;

export const SESSION_COOKIE = "kv_session";
export const LOGIN_STATE_COOKIE = "kv_login";

/** 256 bits from the CSPRNG; unguessable is the entire security property. */
export function randomToken(): string {
    return randomBytes(32).toString("base64url");
}

/**
 * What gets stored for a token.
 *
 * Sessions are looked up by exact value, so an unsalted hash is enough: there
 * is nothing to guess, and no cheaper attack than reversing SHA-256 of 256
 * random bits. The point is only that the table cannot be read and used.
 */
function fingerprint(token: string): string {
    return createHash("sha256").update(token).digest("hex");
}

/** Returns the token to hand the browser; only its fingerprint is stored. */
export async function createSession(db: Db, email: string): Promise<string> {
    const token = randomToken();
    const now = Date.now();
    db.insert(sessions)
        .values({
            id: fingerprint(token),
            email,
            createdAt: now,
            expiresAt: now + SESSION_TTL_SECONDS * 1000,
        })
        .run();
    return token;
}

/** The email behind a token, or null if it is unknown or expired. */
export async function findSession(
    db: Db,
    token: string,
): Promise<string | null> {
    const row = db
        .select()
        .from(sessions)
        .where(eq(sessions.id, fingerprint(token)))
        .get();
    if (!row) return null;

    if (row.expiresAt <= Date.now()) {
        // Expired rows are dropped on sight rather than waiting for a sweep,
        // so an expired session cannot be resurrected by a clock change.
        db.delete(sessions).where(eq(sessions.id, row.id)).run();
        return null;
    }
    return row.email;
}

export async function deleteSession(db: Db, token: string): Promise<void> {
    db.delete(sessions)
        .where(eq(sessions.id, fingerprint(token)))
        .run();
}

/** Signs out everywhere. */
export async function deleteSessionsFor(db: Db, email: string): Promise<void> {
    db.delete(sessions).where(eq(sessions.email, email)).run();
}

export interface AuthFlow {
    state: string;
    nonce: string;
    codeVerifier: string;
    redirectTo: string;
}

export async function createAuthFlow(
    db: Db,
    redirectTo: string,
): Promise<AuthFlow> {
    const flow: AuthFlow = {
        state: randomToken(),
        nonce: randomToken(),
        codeVerifier: randomToken(),
        redirectTo,
    };
    db.insert(authFlows)
        .values({ ...flow, expiresAt: Date.now() + FLOW_TTL_SECONDS * 1000 })
        .run();
    return flow;
}

/**
 * Reads a flow and destroys it in the same breath, so a callback URL is good
 * exactly once. Returns null if it is unknown, already used, or stale.
 */
export async function consumeAuthFlow(
    db: Db,
    state: string,
): Promise<AuthFlow | null> {
    const row = db
        .select()
        .from(authFlows)
        .where(eq(authFlows.state, state))
        .get();
    if (!row) return null;
    db.delete(authFlows).where(eq(authFlows.state, state)).run();
    if (row.expiresAt <= Date.now()) return null;
    return {
        state: row.state,
        nonce: row.nonce,
        codeVerifier: row.codeVerifier,
        redirectTo: row.redirectTo,
    };
}

/** Housekeeping for rows nobody will ever come back for. */
export async function sweepExpired(db: Db): Promise<void> {
    const now = Date.now();
    db.delete(sessions).where(lt(sessions.expiresAt, now)).run();
    db.delete(authFlows).where(lt(authFlows.expiresAt, now)).run();
}
