export interface Rect {
    left: number;
    top: number;
    width: number;
    height: number;
}

/**
 * FLIP inverts by translating and scaling from the element's top-left corner.
 * CSS defaults transform-origin to the centre, which silently lands the
 * animation somewhere unrelated to the source -- so the origin travels with
 * the keyframe rather than being left to a stylesheet to remember.
 */
export const FLIP_ORIGIN = "0 0";

/**
 * The "Invert" step: the transform that puts an element laid out at `to` back
 * on top of `from`, so releasing it animates one into the other.
 *
 * Guards against a zero-sized target -- a panel not yet laid out would
 * otherwise give scale(0) and collapse the element to nothing.
 */
export function invertOnto(from: Rect, to: Rect): Keyframe {
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    const sx = to.width > 0 ? from.width / to.width : 1;
    const sy = to.height > 0 ? from.height / to.height : 1;
    return {
        transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`,
        transformOrigin: FLIP_ORIGIN,
    };
}

/** The settled end of the same animation; same origin, no transform. */
export function settled(): Keyframe {
    return { transform: "none", transformOrigin: FLIP_ORIGIN };
}
