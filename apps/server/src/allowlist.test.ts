import {
    mkdtempSync,
    renameSync,
    rmSync,
    unlinkSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emailAllowList, fileAllowList } from "./allowlist";

let dir: string;
let path: string;

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kuldvillak-allow-"));
    path = join(dir, "emails");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/**
 * Rewrites the file as an unambiguously newer version.
 *
 * The mtime is pushed forward explicitly rather than left to the clock: two
 * writes in the same millisecond are entirely possible on a fast machine, and
 * a test that depends on them landing in different ones is a test that fails
 * on somebody else's laptop.
 */
function write(contents: string) {
    writeFileSync(path, contents);
    const later = new Date(Date.now() + 2000);
    utimesSync(path, later, later);
}

describe("an allowlist in a file", () => {
    it("reads one address per line", () => {
        writeFileSync(path, "alice@example.com\nbob@example.com\n");
        const list = fileAllowList(path);

        expect(list.allows("alice@example.com")).toBe(true);
        expect(list.allows("bob@example.com")).toBe(true);
        expect(list.allows("stranger@example.com")).toBe(false);
        expect(list.size).toBe(2);
    });

    it("ignores blank lines, comments and stray whitespace", () => {
        writeFileSync(
            path,
            "\n# the people who host\n  alice@example.com  # me\n\nbob@example.com\n",
        );
        const list = fileAllowList(path);
        expect(list.size).toBe(2);
        expect(list.allows("alice@example.com")).toBe(true);
    });

    it("ignores case, which a hand-edited file will not get right", () => {
        writeFileSync(path, "Alice@Example.COM\n");
        expect(fileAllowList(path).allows("alice@example.com")).toBe(true);
    });

    it("picks up an edit with no restart", () => {
        writeFileSync(path, "alice@example.com\n");
        const list = fileAllowList(path);
        expect(list.allows("bob@example.com")).toBe(false);

        // The entire point: adding a friend is a line and a save.
        write("alice@example.com\nbob@example.com\n");
        expect(list.allows("bob@example.com")).toBe(true);
    });

    it("picks up a removal with no restart", () => {
        writeFileSync(path, "alice@example.com\nbob@example.com\n");
        const list = fileAllowList(path);
        expect(list.allows("bob@example.com")).toBe(true);

        write("alice@example.com\n");
        expect(list.allows("bob@example.com")).toBe(false);
    });

    it("survives an editor replacing the file rather than writing into it", () => {
        writeFileSync(path, "alice@example.com\n");
        const list = fileAllowList(path);
        expect(list.size).toBe(1);

        // How most editors actually save: write a temporary file and rename
        // over the target, so the inode changes under us.
        const temp = `${path}.tmp`;
        writeFileSync(temp, "alice@example.com\nbob@example.com\n");
        renameSync(temp, path);

        expect(list.allows("bob@example.com")).toBe(true);
    });

    it("is empty when the file is missing, so the server refuses to start", () => {
        expect(fileAllowList(join(dir, "nope")).size).toBe(0);
    });

    it("keeps the last list it read if the file disappears", () => {
        writeFileSync(path, "alice@example.com\n");
        const list = fileAllowList(path);
        expect(list.allows("alice@example.com")).toBe(true);

        unlinkSync(path);
        // Failing closed here protects nobody -- anyone able to delete this
        // file could have emptied it instead -- and would strand the owner
        // outside their own boards.
        expect(list.allows("alice@example.com")).toBe(true);
    });

    it("says where it came from, so an error can point at it", () => {
        expect(fileAllowList(path).source).toBe(path);
    });
});

describe("an allowlist in an environment variable", () => {
    it("takes a comma-separated list", () => {
        const list = emailAllowList(" Alice@example.com , bob@example.com ");
        expect(list.allows("alice@example.com")).toBe(true);
        expect(list.allows("bob@example.com")).toBe(true);
        expect(list.size).toBe(2);
    });

    it("lets nobody in when it is empty or unset", () => {
        expect(emailAllowList("").size).toBe(0);
        expect(emailAllowList(undefined).allows("anyone@example.com")).toBe(
            false,
        );
    });
});
