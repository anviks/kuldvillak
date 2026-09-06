/** The parts of a PointerEvent this needs; keeps it testable without a DOM. */
export interface TapPointer {
    pointerId: number;
    clientX: number;
    clientY: number;
}

export interface TapDetectorOptions {
    /** Movement beyond this, in px, means a drag rather than a tap. */
    moveTolerance?: number;
    /**
     * A press still held and still still after this fires anyway. Buzzing is
     * usually a slam-and-hold: waiting for release would register it seconds
     * late, when the player finally lets go to answer.
     */
    holdFireDelay?: number;
    onTap: () => void;
}

/**
 * Decides whether a touch is a deliberate tap.
 *
 * Firing on contact is wrong because contact carries no information yet: the
 * same first frame begins a tap, a scroll drag and a pinch. Firing only on
 * release is also wrong, because a held buzzer would not register until the
 * player let go. So a press fires at whichever comes first -- release, or a
 * short hold -- and is abandoned if it becomes a drag or gains a second finger.
 */
export function createTapDetector(opts: TapDetectorOptions) {
    const moveTolerance = opts.moveTolerance ?? 12;
    const holdFireDelay = opts.holdFireDelay ?? 90;

    let activeId: number | null = null;
    let startX = 0;
    let startY = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** Guards against a hold and its release both firing. */
    let fired = false;

    function reset() {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        activeId = null;
        fired = false;
    }

    function fire() {
        if (fired) return;
        fired = true;
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        opts.onTap();
    }

    return {
        down(pointer: TapPointer) {
            // A second finger means a pinch, not a buzz. Abandon the gesture
            // rather than letting the first finger stand for it.
            if (activeId !== null) {
                reset();
                return;
            }
            activeId = pointer.pointerId;
            startX = pointer.clientX;
            startY = pointer.clientY;
            fired = false;
            timer = setTimeout(fire, holdFireDelay);
        },

        move(pointer: TapPointer) {
            if (pointer.pointerId !== activeId || fired) return;
            const dx = pointer.clientX - startX;
            const dy = pointer.clientY - startY;
            if (Math.hypot(dx, dy) > moveTolerance) reset();
        },

        up(pointer: TapPointer) {
            if (pointer.pointerId !== activeId) return;
            fire();
            reset();
        },

        cancel() {
            reset();
        },
    };
}
