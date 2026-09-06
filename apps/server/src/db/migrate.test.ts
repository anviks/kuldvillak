import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEMO_BOARD_ID } from "@kuldvillak/shared";
import { createDb } from "./index";

/**
 * Migration behaviour needs a real file: the point is what happens when a
 * database that already exists is opened again.
 */
let dir: string;
let path: string;

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kuldvillak-migrate-"));
    path = join(dir, "test.db");
});

afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
});

/** Writes a board straight to SQLite, bypassing the ownership rules. */
function seedOrphan(id: string, ownerId: string | null) {
    const { sqlite } = createDb(path);
    sqlite
        .prepare(
            "INSERT OR REPLACE INTO boards (id, title, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(id, "Orphan", ownerId, Date.now(), Date.now());
    sqlite.close();
}

const ownerOf = (id: string): string | null => {
    const { sqlite } = createDb(path);
    const row = sqlite
        .prepare("SELECT owner_id FROM boards WHERE id = ?")
        .get(id) as { owner_id: string | null } | undefined;
    sqlite.close();
    return row?.owner_id ?? null;
};

describe("claiming ownerless boards", () => {
    it("claims them when an initial owner is configured", () => {
        seedOrphan("orphan", null);
        createDb(path, { initialOwnerEmail: "me@example.com" }).sqlite.close();
        expect(ownerOf("orphan")).toBe("me@example.com");
    });

    it("still claims boards orphaned by an earlier run", () => {
        // The bug this guards: claiming used to be gated on the presence of
        // the old edit_token column, making it a one-shot. A database migrated
        // before the variable was set could then never be repaired.
        seedOrphan("orphan", null);
        createDb(path).sqlite.close(); // migrated once, no owner configured
        expect(ownerOf("orphan")).toBeNull();

        createDb(path, { initialOwnerEmail: "me@example.com" }).sqlite.close();
        expect(ownerOf("orphan")).toBe("me@example.com");
    });

    it("never reassigns a board that already has an owner", () => {
        seedOrphan("owned", "first@example.com");
        createDb(path, {
            initialOwnerEmail: "second@example.com",
        }).sqlite.close();
        expect(ownerOf("owned")).toBe("first@example.com");
    });

    it("leaves the sample ownerless, so it stays public", () => {
        seedOrphan(DEMO_BOARD_ID, null);
        createDb(path, { initialOwnerEmail: "me@example.com" }).sqlite.close();
        expect(ownerOf(DEMO_BOARD_ID)).toBeNull();
    });

    it("does nothing at all without an initial owner", () => {
        seedOrphan("orphan", null);
        createDb(path).sqlite.close();
        expect(ownerOf("orphan")).toBeNull();
    });
});
