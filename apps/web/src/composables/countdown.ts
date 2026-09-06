import {
    computed,
    onScopeDispose,
    ref,
    toValue,
    type MaybeRefOrGetter,
} from "vue";
import { watch } from "vue";
import type { TimerState } from "@kuldvillak/shared";

/** How often the displayed number is recomputed. */
const TICK_MS = 100;

/**
 * Renders a server-owned window locally.
 *
 * The server alone decides when a window actually closes; this only fills the
 * gap between snapshots so the number on screen moves. It therefore counts
 * down from whatever the last snapshot said was left, and every snapshot
 * resets it -- meaning a client whose own clock is wrong, or whose tab was
 * throttled, is corrected rather than allowed to drift.
 */
export function useCountdown(
    source: MaybeRefOrGetter<TimerState | null | undefined>,
) {
    const remainingMs = ref(0);
    /** What the last snapshot said, and when it was received. */
    let base = 0;
    let receivedAt = 0;
    let ticker: ReturnType<typeof setInterval> | null = null;

    function stop() {
        if (ticker !== null) clearInterval(ticker);
        ticker = null;
    }

    function tick() {
        remainingMs.value = Math.max(0, base - (Date.now() - receivedAt));
        // Nothing to animate once it is spent; the server has the expiry.
        if (remainingMs.value === 0) stop();
    }

    watch(
        () => toValue(source),
        (timer) => {
            stop();
            if (!timer) {
                remainingMs.value = 0;
                return;
            }
            base = timer.remainingMs;
            receivedAt = Date.now();
            remainingMs.value = base;
            ticker = setInterval(tick, TICK_MS);
        },
        { immediate: true, deep: true },
    );

    onScopeDispose(stop);

    /** Whole seconds, rounded up: a display showing 0 for a full second reads
     *  as broken, so the last second is shown as 1 until it is actually gone. */
    const seconds = computed(() => Math.ceil(remainingMs.value / 1000));
    const fraction = computed(() => {
        const total = toValue(source)?.totalMs ?? 0;
        return total > 0 ? Math.min(1, remainingMs.value / total) : 0;
    });
    /** Running low, for anything that wants to go red about it. */
    const urgent = computed(() => fraction.value > 0 && fraction.value <= 0.34);

    return { remainingMs, seconds, fraction, urgent };
}
