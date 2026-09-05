import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAutosave } from "./useAutosave";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const noop = async () => {};

describe("useAutosave status", () => {
    it("starts idle", () => {
        expect(useAutosave().status.value).toBe("idle");
    });

    it("goes dirty the moment an edit is queued", () => {
        const save = useAutosave();
        save.queue("a", noop);
        expect(save.status.value).toBe("dirty");
    });

    it("reports saved once the queued work lands", async () => {
        const save = useAutosave();
        save.queue("a", noop);
        await vi.advanceTimersByTimeAsync(600);
        expect(save.status.value).toBe("saved");
    });

    it("goes dirty again when editing resumes after a save", async () => {
        const save = useAutosave();
        save.queue("a", noop);
        await vi.advanceTimersByTimeAsync(600);
        expect(save.status.value).toBe("saved");

        // The reported bug: the label kept claiming "Salvestatud" while the
        // document had unsaved changes.
        save.queue("a", noop);
        expect(save.status.value).toBe("dirty");
    });

    it("does not claim saved when an edit arrives mid-flight", async () => {
        const save = useAutosave();
        let release!: () => void;
        const slow = () => new Promise<void>((r) => (release = r));

        save.queue("a", slow);
        await vi.advanceTimersByTimeAsync(600);
        expect(save.status.value).toBe("saving");

        // Typing while the request is still open.
        save.queue("b", noop);
        release();
        await vi.advanceTimersByTimeAsync(0);

        // The first save succeeded, but newer work is outstanding.
        expect(save.status.value).toBe("dirty");
    });

    it("surfaces a failure instead of reporting success", async () => {
        const save = useAutosave();
        save.queue("a", async () => {
            throw new Error("nope");
        });
        await vi.advanceTimersByTimeAsync(600);
        expect(save.status.value).toBe("error");
        expect(save.problem.value).toBe("nope");
    });

    it("markDirty stops the label claiming to be up to date", () => {
        const save = useAutosave();
        save.markDirty();
        expect(save.status.value).toBe("dirty");
        expect(save.hasPending()).toBe(false);
    });
});

describe("useAutosave batching", () => {
    it("saves both fields when two are touched in quick succession", async () => {
        const save = useAutosave();
        const calls: string[] = [];

        save.queue("question", async () => void calls.push("question"));
        await vi.advanceTimersByTimeAsync(100);
        save.queue("answer", async () => void calls.push("answer"));
        await vi.advanceTimersByTimeAsync(600);

        expect(calls).toEqual(["question", "answer"]);
    });

    it("keeps only the latest edit per key", async () => {
        const save = useAutosave();
        const calls: string[] = [];

        save.queue("title", async () => void calls.push("first"));
        save.queue("title", async () => void calls.push("second"));
        await vi.advanceTimersByTimeAsync(600);

        expect(calls).toEqual(["second"]);
    });

    it("flush is a no-op with nothing pending", async () => {
        const save = useAutosave();
        await save.flush();
        expect(save.status.value).toBe("idle");
    });

    it("immediate lets queued edits land first", async () => {
        const save = useAutosave();
        const calls: string[] = [];

        save.queue("clue", async () => void calls.push("queued"));
        await save.immediate(async () => {
            calls.push("structural");
            return "ok";
        });

        expect(calls).toEqual(["queued", "structural"]);
        expect(save.status.value).toBe("saved");
    });

    it("immediate returns null and reports the error on failure", async () => {
        const save = useAutosave();
        const result = await save.immediate(async () => {
            throw new Error("boom");
        });
        expect(result).toBeNull();
        expect(save.status.value).toBe("error");
    });
});
