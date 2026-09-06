/**
 * Just enough cookie handling for one session cookie.
 *
 * Hand-rolled rather than a plugin because the authenticator is given raw
 * headers, not a Fastify request -- that is what lets the same function
 * authenticate HTTP routes and the Socket.IO handshake. A plugin would only
 * cover one of the two.
 */
import type { IncomingHttpHeaders } from "node:http";

export interface CookieOptions {
    maxAgeSeconds?: number;
    /** Omitted in development, where the dev server is plain HTTP. */
    secure?: boolean;
}

export function parseCookies(
    headers: IncomingHttpHeaders,
): Record<string, string> {
    const header = headers.cookie;
    if (!header) return {};

    const out: Record<string, string> = {};
    for (const part of header.split(";")) {
        const eq = part.indexOf("=");
        if (eq < 1) continue;
        const name = part.slice(0, eq).trim();
        // A malformed value must not take the whole header down with it.
        try {
            out[name] = decodeURIComponent(part.slice(eq + 1).trim());
        } catch {
            out[name] = part.slice(eq + 1).trim();
        }
    }
    return out;
}

export function serializeCookie(
    name: string,
    value: string,
    opts: CookieOptions = {},
): string {
    const parts = [
        `${name}=${encodeURIComponent(value)}`,
        "Path=/",
        // Never readable from JavaScript: an XSS bug should not be able to
        // walk off with a session.
        "HttpOnly",
        // Lax still sends the cookie on a top-level navigation, which is what
        // the provider's redirect back to us is, while withholding it from
        // cross-site form posts -- which is the whole of the CSRF defence
        // this app needs, since every mutation is a non-GET request.
        "SameSite=Lax",
    ];
    if (opts.secure) parts.push("Secure");
    if (opts.maxAgeSeconds !== undefined) {
        parts.push(`Max-Age=${opts.maxAgeSeconds}`);
    }
    return parts.join("; ");
}

/** A cookie the browser should drop, expressed the only way HTTP allows. */
export function clearCookie(name: string, opts: CookieOptions = {}): string {
    return serializeCookie(name, "", { ...opts, maxAgeSeconds: 0 });
}
