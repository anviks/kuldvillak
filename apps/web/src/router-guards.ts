import { normalizeRoomCode } from "@kuldvillak/shared";
import type { RouteLocationNormalized, RouteLocationRaw } from "vue-router";

/**
 * Room codes are canonically uppercase. A hand-typed /host/tkd2 would
 * otherwise be taken literally, and the code is used verbatim as a
 * localStorage key -- so the lowercase URL would look for a host token or a
 * player identity that was never written under that name, silently losing the
 * seat rather than merely looking wrong.
 *
 * Redirecting rather than normalising on read also fixes the address bar, so
 * there is one canonical URL to share.
 *
 * Lives apart from router.ts so it can be tested without a DOM: creating the
 * router requires window.
 */
export function canonicalCodeRedirect(
    to: RouteLocationNormalized,
): true | RouteLocationRaw {
    const raw = to.params.code;
    if (typeof raw !== "string" || !raw) return true;

    const normalized = normalizeRoomCode(raw);
    // Already canonical, or nothing usable survived -- let the server answer.
    if (!normalized || normalized === raw) return true;

    return {
        name: to.name ?? undefined,
        params: { ...to.params, code: normalized },
        query: to.query,
        hash: to.hash,
        replace: true,
    };
}
