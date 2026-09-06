import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTapDetector } from "./tap";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function detector() {
    const taps: number[] = [];
    const d = createTapDetector({ onTap: () => taps.push(Date.now()) });
    return {
        d,
        taps,
        at: (id: number, x = 0, y = 0) => ({
            pointerId: id,
            clientX: x,
            clientY: y,
        }),
    };
}

describe("tap detection", () => {
    it("fires on release for a quick tap", () => {
        const { d, taps, at } = detector();
        d.down(at(1, 100, 100));
        expect(taps).toHaveLength(0);
        vi.advanceTimersByTime(40);
        d.up(at(1, 100, 100));
        expect(taps).toHaveLength(1);
    });

    it("fires while still held, so a slammed buzzer is not late", () => {
        const { d, taps, at } = detector();
        d.down(at(1, 100, 100));
        vi.advanceTimersByTime(90);
        // Still pressed, but it has already counted.
        expect(taps).toHaveLength(1);
    });

    it("does not fire twice when a held press is finally released", () => {
        const { d, taps, at } = detector();
        d.down(at(1, 100, 100));
        vi.advanceTimersByTime(200);
        d.up(at(1, 100, 100));
        expect(taps).toHaveLength(1);
    });

    it("never fires for a drag", () => {
        const { d, taps, at } = detector();
        d.down(at(1, 100, 100));
        d.move(at(1, 100, 140));
        vi.advanceTimersByTime(500);
        d.up(at(1, 100, 140));
        expect(taps).toHaveLength(0);
    });

    it("tolerates the wobble of a real finger", () => {
        const { d, taps, at } = detector();
        d.down(at(1, 100, 100));
        d.move(at(1, 104, 103));
        d.up(at(1, 104, 103));
        expect(taps).toHaveLength(1);
    });

    it("abandons the gesture when a second finger lands", () => {
        const { d, taps, at } = detector();
        d.down(at(1, 100, 100));
        d.down(at(2, 200, 200)); // pinch
        vi.advanceTimersByTime(500);
        d.up(at(1, 100, 100));
        d.up(at(2, 200, 200));
        expect(taps).toHaveLength(0);
    });

    it("does not let the first finger of a pinch sneak through on the timer", () => {
        const { d, taps, at } = detector();
        d.down(at(1, 100, 100));
        vi.advanceTimersByTime(50); // second finger lands mid-gesture
        d.down(at(2, 200, 200));
        vi.advanceTimersByTime(500);
        expect(taps).toHaveLength(0);
    });

    it("drops the press when the browser cancels the pointer", () => {
        const { d, taps, at } = detector();
        d.down(at(1, 100, 100));
        d.cancel();
        vi.advanceTimersByTime(500);
        expect(taps).toHaveLength(0);
    });

    it("ignores movement and release from an unrelated pointer", () => {
        const { d, taps, at } = detector();
        d.down(at(1, 100, 100));
        d.move(at(9, 500, 500));
        d.up(at(9, 500, 500));
        expect(taps).toHaveLength(0);
        d.up(at(1, 100, 100));
        expect(taps).toHaveLength(1);
    });

    it("is ready again after a rejected gesture", () => {
        const { d, taps, at } = detector();
        d.down(at(1, 0, 0));
        d.move(at(1, 0, 99));
        d.up(at(1, 0, 99));
        expect(taps).toHaveLength(0);

        d.down(at(2, 0, 0));
        d.up(at(2, 0, 0));
        expect(taps).toHaveLength(1);
    });
});
