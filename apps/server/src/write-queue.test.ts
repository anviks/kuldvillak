import { describe, expect, it, vi } from "vitest";
import { createWriteQueue } from "./write-queue";

/** A write that finishes when the test says so. */
function deferred() {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => (release = resolve));
    return { promise, release };
}

describe("the write queue", () => {
    it("finishes writes for one key in the order they were asked for", async () => {
        const queue = createWriteQueue();
        const done: string[] = [];

        const slow = deferred();
        queue.enqueue("room", async () => {
            await slow.promise;
            done.push("first");
        });
        queue.enqueue("room", async () => {
            done.push("second");
        });

        // The second write must not overtake the first while it waits.
        await vi.waitFor(() => expect(queue.pending).toBe(1));
        expect(done).toEqual([]);

        slow.release();
        await queue.drain();
        expect(done).toEqual(["first", "second"]);
    });

    it("does not make one key wait for another", async () => {
        const queue = createWriteQueue();
        const done: string[] = [];

        const stuck = deferred();
        queue.enqueue("a", async () => {
            await stuck.promise;
            done.push("a");
        });
        queue.enqueue("b", async () => {
            done.push("b");
        });

        // One room's slow disk is not another room's problem.
        await vi.waitFor(() => expect(done).toEqual(["b"]));
        stuck.release();
        await queue.drain();
        expect(done).toEqual(["b", "a"]);
    });

    it("carries on after a write fails, and says so", async () => {
        const errors: unknown[] = [];
        const queue = createWriteQueue((error) => errors.push(error));
        const done: string[] = [];

        queue.enqueue("room", async () => {
            throw new Error("disk full");
        });
        queue.enqueue("room", async () => {
            done.push("after");
        });

        await queue.drain();
        // A failed write must not poison the chain and take every later one.
        expect(done).toEqual(["after"]);
        expect((errors[0] as Error).message).toBe("disk full");
    });

    it("drains work that was queued while draining", async () => {
        const queue = createWriteQueue();
        const done: string[] = [];

        queue.enqueue("room", async () => {
            done.push("first");
            queue.enqueue("room", async () => {
                done.push("second");
            });
        });

        await queue.drain();
        expect(done).toEqual(["first", "second"]);
        expect(queue.pending).toBe(0);
    });

    it("is empty once everything has finished", async () => {
        const queue = createWriteQueue();
        queue.enqueue("a", async () => {});
        queue.enqueue("b", async () => {});
        await queue.drain();
        expect(queue.pending).toBe(0);
    });
});
