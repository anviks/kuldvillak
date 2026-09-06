import { describe, expect, it } from "vitest";
import { createTapDetector } from "./tap";

function detector() {
    let taps = 0;
    const d = createTapDetector({ onTap: () => taps++ });
    return {
        d,
        count: () => taps,
        at: (id: number, x = 0, y = 0) => ({
            pointerId: id,
            clientX: x,
            clientY: y,
        }),
    };
}

describe("tap detection", () => {
    it("fires on release", () => {
        const { d, count, at } = detector();
        d.down(at(1, 100, 100));
        d.up(at(1, 100, 100));
        expect(count()).toBe(1);
    });

    it("does not fire while the finger is still down", () => {
        const { d, count, at } = detector();
        d.down(at(1, 100, 100));
        // Nothing has been committed to yet -- the press is still
        // reconsiderable, which is the whole point of waiting for release.
        expect(count()).toBe(0);
    });

    it("fires however long the press was held", () => {
        const { d, count, at } = detector();
        d.down(at(1, 100, 100));
        d.move(at(1, 102, 101));
        d.up(at(1, 102, 101));
        expect(count()).toBe(1);
    });

    it("never fires for a drag", () => {
        const { d, count, at } = detector();
        d.down(at(1, 100, 100));
        d.move(at(1, 100, 140));
        d.up(at(1, 100, 140));
        expect(count()).toBe(0);
    });

    it("stays abandoned even if the finger returns before releasing", () => {
        const { d, count, at } = detector();
        d.down(at(1, 100, 100));
        d.move(at(1, 100, 300)); // dragged away: reconsidered
        d.move(at(1, 100, 100)); // and back again
        d.up(at(1, 100, 100));
        expect(count()).toBe(0);
    });

    it("tolerates the wobble of a real finger", () => {
        const { d, count, at } = detector();
        d.down(at(1, 100, 100));
        d.move(at(1, 104, 103));
        d.up(at(1, 104, 103));
        expect(count()).toBe(1);
    });

    it("abandons the gesture when a second finger lands", () => {
        const { d, count, at } = detector();
        d.down(at(1, 100, 100));
        d.down(at(2, 200, 200)); // pinch
        d.up(at(1, 100, 100));
        d.up(at(2, 200, 200));
        expect(count()).toBe(0);
    });

    it("drops the press when the browser cancels the pointer", () => {
        const { d, count, at } = detector();
        d.down(at(1, 100, 100));
        d.cancel();
        d.up(at(1, 100, 100));
        expect(count()).toBe(0);
    });

    it("drops the press when the finger leaves the button", () => {
        const { d, count, at } = detector();
        d.down(at(1, 100, 100));
        d.cancel(); // pointerleave
        d.up(at(1, 100, 100));
        expect(count()).toBe(0);
    });

    it("ignores movement and release from an unrelated pointer", () => {
        const { d, count, at } = detector();
        d.down(at(1, 100, 100));
        d.move(at(9, 500, 500));
        d.up(at(9, 500, 500));
        expect(count()).toBe(0);
        d.up(at(1, 100, 100));
        expect(count()).toBe(1);
    });

    it("is ready again after a rejected gesture", () => {
        const { d, count, at } = detector();
        d.down(at(1, 0, 0));
        d.move(at(1, 0, 99));
        d.up(at(1, 0, 99));
        expect(count()).toBe(0);

        d.down(at(2, 0, 0));
        d.up(at(2, 0, 0));
        expect(count()).toBe(1);
    });

    it("does not fire twice from one press", () => {
        const { d, count, at } = detector();
        d.down(at(1, 0, 0));
        d.up(at(1, 0, 0));
        d.up(at(1, 0, 0));
        expect(count()).toBe(1);
    });
});
