import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, ref } from "vue";
import type { TimerState } from "@kuldvillak/shared";
import { useCountdown } from "./countdown";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const window_ = (remainingMs: number, totalMs = 5000): TimerState => ({
    kind: "buzz",
    remainingMs,
    totalMs,
});

/** The composable registers a scope disposer, so it needs a scope to run in. */
function inScope<T>(fn: () => T): T {
    return effectScope().run(fn)!;
}

describe("useCountdown", () => {
    it("starts at what the snapshot said was left", () => {
        const { remainingMs, seconds } = inScope(() =>
            useCountdown(ref(window_(5000))),
        );
        expect(remainingMs.value).toBe(5000);
        expect(seconds.value).toBe(5);
    });

    it("ticks down between snapshots", async () => {
        const { remainingMs } = inScope(() => useCountdown(ref(window_(5000))));
        await vi.advanceTimersByTimeAsync(2000);
        expect(remainingMs.value).toBe(3000);
    });

    it("never goes below zero, however long nothing arrives", async () => {
        const { remainingMs, seconds } = inScope(() =>
            useCountdown(ref(window_(1000))),
        );
        await vi.advanceTimersByTimeAsync(9000);
        expect(remainingMs.value).toBe(0);
        expect(seconds.value).toBe(0);
    });

    it("resyncs to the server rather than drifting", async () => {
        const source = ref<TimerState | null>(window_(5000));
        const { remainingMs } = inScope(() => useCountdown(source));
        await vi.advanceTimersByTimeAsync(2000);

        // The server is the authority: whatever it last said replaces whatever
        // the local tick had counted its way to.
        source.value = window_(4200);
        await vi.advanceTimersByTimeAsync(0);
        expect(remainingMs.value).toBe(4200);
    });

    it("clears when the window ends", async () => {
        const source = ref<TimerState | null>(window_(5000));
        const { remainingMs, fraction } = inScope(() => useCountdown(source));
        source.value = null;
        await vi.advanceTimersByTimeAsync(0);
        expect(remainingMs.value).toBe(0);
        expect(fraction.value).toBe(0);
    });

    it("reports a fraction of the whole window, for drawing a bar", async () => {
        const { fraction } = inScope(() =>
            useCountdown(ref(window_(5000, 5000))),
        );
        expect(fraction.value).toBe(1);
        await vi.advanceTimersByTimeAsync(2500);
        expect(fraction.value).toBe(0.5);
    });

    it("rounds the displayed second up, so zero means spent", async () => {
        const { seconds } = inScope(() => useCountdown(ref(window_(5000))));
        await vi.advanceTimersByTimeAsync(4500);
        // Half a second left still reads as "1", not "0".
        expect(seconds.value).toBe(1);
        await vi.advanceTimersByTimeAsync(500);
        expect(seconds.value).toBe(0);
    });

    it("goes urgent only near the end", async () => {
        const { urgent } = inScope(() => useCountdown(ref(window_(5000))));
        expect(urgent.value).toBe(false);
        await vi.advanceTimersByTimeAsync(3500);
        expect(urgent.value).toBe(true);
        await vi.advanceTimersByTimeAsync(1500);
        // Spent is not urgent; there is nothing left to hurry for.
        expect(urgent.value).toBe(false);
    });
});
