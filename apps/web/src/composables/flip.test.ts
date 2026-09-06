import { describe, expect, it } from "vitest";
import { FLIP_ORIGIN, invertOnto, settled, type Rect } from "./flip";

const rect = (
    left: number,
    top: number,
    width: number,
    height: number,
): Rect => ({ left, top, width, height });

describe("invertOnto", () => {
    it("maps a full-size panel back onto the tile it came from", () => {
        expect(
            invertOnto(rect(100, 50, 200, 100), rect(0, 0, 800, 400)),
        ).toMatchObject({
            transform: "translate(100px, 50px) scale(0.25, 0.25)",
        });
    });

    it("offsets relative to the panel, not the viewport", () => {
        // 300-50 and 200-100: a panel that is itself inset must not double-count.
        expect(
            invertOnto(rect(300, 200, 100, 100), rect(50, 100, 500, 500)),
        ).toMatchObject({
            transform: "translate(250px, 100px) scale(0.2, 0.2)",
        });
    });

    it("is identity when the two already coincide", () => {
        const same = rect(10, 20, 30, 40);
        expect(invertOnto(same, same)).toMatchObject({
            transform: "translate(0px, 0px) scale(1, 1)",
        });
    });

    it("scales each axis independently", () => {
        expect(
            invertOnto(rect(0, 0, 100, 50), rect(0, 0, 400, 100)),
        ).toMatchObject({ transform: "translate(0px, 0px) scale(0.25, 0.5)" });
    });

    it("never collapses the element when the target has no size", () => {
        expect(invertOnto(rect(0, 0, 10, 10), rect(0, 0, 0, 0))).toMatchObject({
            transform: "translate(0px, 0px) scale(1, 1)",
        });
    });

    it("carries the top-left origin the maths depends on", () => {
        // The bug this guards: CSS defaults transform-origin to 50% 50%, which
        // scales about the centre and starts the animation nowhere near the
        // source. Both ends must pin it, or the element jumps mid-flight.
        expect(
            invertOnto(rect(1, 2, 3, 4), rect(0, 0, 9, 9)).transformOrigin,
        ).toBe(FLIP_ORIGIN);
        expect(settled().transformOrigin).toBe(FLIP_ORIGIN);
    });
});
