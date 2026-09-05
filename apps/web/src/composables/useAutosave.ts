import { ref } from "vue";

export type SaveStatus = "idle" | "dirty" | "saving" | "saved" | "error";

/**
 * Debounced autosave with an honest status.
 *
 * Two things it exists to get right:
 *
 * 1. Operations are keyed, so touching two fields in quick succession saves
 *    both. A single shared timer would let the second edit cancel the first.
 * 2. The status never claims "saved" while unsaved work exists -- including
 *    work queued while a save was already in flight, which is easy to miss
 *    because the save itself succeeded.
 */
export function useAutosave(delay = 600) {
    const status = ref<SaveStatus>("idle");
    const problem = ref<string | null>(null);
    const pending = new Map<string, () => Promise<unknown>>();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const hasPending = () => pending.size > 0;

    const describe = (error: unknown, fallback: string) =>
        error instanceof Error ? error.message : fallback;

    /** Settle on "saved" only when nothing arrived while we were busy. */
    function settle() {
        status.value = pending.size ? "dirty" : "saved";
        problem.value = null;
    }

    /**
     * Marks the document changed without scheduling anything -- for edits that
     * are not yet valid to send, so the label stops claiming to be up to date.
     */
    function markDirty() {
        status.value = "dirty";
    }

    function queue(key: string, op: () => Promise<unknown>) {
        pending.set(key, op);
        status.value = "dirty";
        if (timer) clearTimeout(timer);
        timer = setTimeout(flush, delay);
    }

    async function flush(): Promise<void> {
        if (timer) {
            clearTimeout(timer);
            timer = undefined;
        }
        if (!pending.size) return;

        const ops = [...pending.values()];
        pending.clear();
        status.value = "saving";
        try {
            // Sequential: each response describes the whole document, so
            // overlapping writes would race to describe the same thing.
            for (const op of ops) await op();
            settle();
        } catch (error) {
            status.value = "error";
            problem.value = describe(error, "Salvestamine ebaõnnestus");
        }
    }

    /**
     * Runs something immediately, after letting queued edits land first --
     * structural changes replace the whole document and would otherwise
     * discard a pending edit.
     */
    async function immediate<T>(
        op: () => Promise<T>,
        fallback = "Muutmine ebaõnnestus",
    ): Promise<T | null> {
        await flush();
        status.value = "saving";
        try {
            const result = await op();
            settle();
            return result;
        } catch (error) {
            status.value = "error";
            problem.value = describe(error, fallback);
            return null;
        }
    }

    return { status, problem, queue, flush, immediate, markDirty, hasPending };
}
