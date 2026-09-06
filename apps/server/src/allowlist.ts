import { readFileSync, statSync } from "node:fs";

/**
 * Who may sign in.
 *
 * Admin-provisioned, with no registration path anywhere in the app: this list
 * is the whole access model. Adding somebody is a line; removing them is
 * deleting one.
 *
 * Consulted on every request rather than only at sign-in, so removing a line
 * takes effect immediately instead of whenever a thirty-day cookie happens to
 * expire. That is the difference between an allowlist and a gate that once
 * let somebody through.
 */
export interface AllowList {
    allows(email: string): boolean;
    /** Zero means nobody can sign in, which is worth refusing to start over. */
    readonly size: number;
    /** For error messages: where an operator should go to change this. */
    readonly source: string;
}

/** Newlines or commas, `#` comments, and any amount of stray whitespace. */
function parse(text: string): Set<string> {
    return new Set(
        text
            .split(/[\n,]/)
            .map((line) => line.split("#")[0]!.trim().toLowerCase())
            .filter(Boolean),
    );
}

/** A fixed list, as it arrives in an environment variable. */
export function emailAllowList(raw: string | undefined): AllowList {
    const allowed = parse(raw ?? "");
    return {
        size: allowed.size,
        source: "AUTH_ALLOWED_EMAILS",
        allows: (email) => allowed.has(email.trim().toLowerCase()),
    };
}

/**
 * A list backed by a text file, re-read whenever the file changes.
 *
 * Adding a friend is then one line and a save -- no restart, which matters
 * because restarting drops every live socket in the middle of whatever game
 * is being played.
 */
export function fileAllowList(path: string): AllowList {
    let cached = new Set<string>();
    /** Identifies the version of the file that `cached` was read from. */
    let stamp: string | null = null;

    function current(): Set<string> {
        let signature: string;
        try {
            const stat = statSync(path);
            // Size as well as mtime: a same-millisecond edit that changes the
            // length would otherwise go unnoticed.
            signature = `${stat.mtimeMs}:${stat.size}`;
        } catch {
            // Gone. Keep the last list that was read rather than locking
            // everyone out -- anyone able to delete this file could equally
            // have emptied it, so failing closed protects nobody and strands
            // the owner outside their own boards.
            return cached;
        }

        if (signature === stamp) return cached;
        try {
            cached = parse(readFileSync(path, "utf8"));
            stamp = signature;
        } catch {
            // Caught mid-write. The next request reads it again.
        }
        return cached;
    }

    return {
        get size() {
            return current().size;
        },
        source: path,
        allows: (email) => current().has(email.trim().toLowerCase()),
    };
}
