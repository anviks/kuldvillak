export interface Rect {
    left: number;
    top: number;
    width: number;
    height: number;
}

/**
 * The "Invert" step of FLIP: the transform that puts an element laid out at
 * `to` back on top of `from`, so releasing it animates one into the other.
 *
 * Guards against a zero-sized source -- a tile that is display:none or not yet
 * laid out would otherwise produce scale(0) and collapse the panel to nothing.
 */
export function invertOnto(from: Rect, to: Rect): string {
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    const sx = to.width > 0 ? from.width / to.width : 1;
    const sy = to.height > 0 ? from.height / to.height : 1;
    return `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
}
