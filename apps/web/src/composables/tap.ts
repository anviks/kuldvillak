/** The parts of a PointerEvent this needs; keeps it testable without a DOM. */
export interface TapPointer {
    pointerId: number;
    clientX: number;
    clientY: number;
}

export interface TapDetectorOptions {
    /** Movement beyond this, in px, means a drag rather than a tap. */
    moveTolerance?: number;
    onTap: () => void;
}

/**
 * Decides whether a touch is a deliberate tap, and fires on release.
 *
 * Contact alone carries no information: the same first frame begins a tap, a
 * scroll drag and a pinch. Waiting for release is also what every native button
 * does, and it is what makes a press reconsiderable -- slide off, or drag away,
 * and nothing happens.
 *
 * No timers and no duration limit: releasing on the button is the commitment,
 * however long it took to get there.
 */
export function createTapDetector(opts: TapDetectorOptions) {
    const moveTolerance = opts.moveTolerance ?? 12;

    let activeId: number | null = null;
    let startX = 0;
    let startY = 0;

    function abandon() {
        activeId = null;
    }

    return {
        down(pointer: TapPointer) {
            // A second finger means a pinch, not a buzz. Abandon the gesture
            // rather than letting the first finger stand for it.
            if (activeId !== null) {
                abandon();
                return;
            }
            activeId = pointer.pointerId;
            startX = pointer.clientX;
            startY = pointer.clientY;
        },

        move(pointer: TapPointer) {
            if (pointer.pointerId !== activeId) return;
            const dx = pointer.clientX - startX;
            const dy = pointer.clientY - startY;
            if (Math.hypot(dx, dy) > moveTolerance) abandon();
        },

        up(pointer: TapPointer) {
            if (pointer.pointerId !== activeId) return;
            abandon();
            opts.onTap();
        },

        cancel() {
            abandon();
        },
    };
}
