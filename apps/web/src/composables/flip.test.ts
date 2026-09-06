import { describe, expect, it } from "vitest";
import { invertOnto, type Rect } from "./flip";

const rect = (
    left: number,
    top: number,
    width: number,
    height: number,
): Rect => ({
    left,
    top,
    width,
    height,
});

describe("invertOnto", () => {
    it("maps a full-size panel back onto the tile it came from", () => {
        const tile = rect(100, 50, 200, 100);
        const panel = rect(0, 0, 800, 400);
        expect(invertOnto(tile, panel)).toBe(
            "translate(100px, 50px) scale(0.25, 0.25)",
        );
    });

    it("offsets relative to the panel, not the viewport", () => {
        const tile = rect(300, 200, 100, 100);
        const panel = rect(50, 100, 500, 500);
        // 300-50 and 200-100: a panel that is itself inset must not double-count.
        expect(invertOnto(tile, panel)).toBe(
            "translate(250px, 100px) scale(0.2, 0.2)",
        );
    });

    it("is identity when the two already coincide", () => {
        const same = rect(10, 20, 30, 40);
        expect(invertOnto(same, same)).toBe("translate(0px, 0px) scale(1, 1)");
    });

    it("scales each axis independently", () => {
        const tile = rect(0, 0, 100, 50);
        const panel = rect(0, 0, 400, 100);
        expect(invertOnto(tile, panel)).toBe(
            "translate(0px, 0px) scale(0.25, 0.5)",
        );
    });

    it("never collapses the panel when the target has no size", () => {
        // A tile that has not been laid out would otherwise give scale(0),
        // making the clue invisible rather than merely unanimated.
        expect(invertOnto(rect(0, 0, 10, 10), rect(0, 0, 0, 0))).toBe(
            "translate(0px, 0px) scale(1, 1)",
        );
    });
});
