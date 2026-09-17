/**
 * Keeps asynchronous writes for the same key in the order they were asked for.
 *
 * Persisting a room used to be synchronous, so disk order was call order for
 * free. It is not any more, and two writes for one room left to race can finish
 * in either order -- which would leave the stored game older than the one being
 * played, occasionally and unreproducibly.
 *
 * Writes for different keys stay independent: one room's slow disk is not
 * another room's problem.
 */
export interface WriteQueue {
    /** Queues a write behind whatever is already pending for this key. */
    enqueue(key: string, write: () => Promise<void>): void;
    /** Resolves once everything queued so far has finished. */
    drain(): Promise<void>;
    /** How many keys have work outstanding. */
    readonly pending: number;
}

export function createWriteQueue(
    onError: (error: unknown, key: string) => void = () => {},
): WriteQueue {
    const chains = new Map<string, Promise<void>>();

    return {
        enqueue(key, write) {
            const chain = (chains.get(key) ?? Promise.resolve())
                .then(write)
                // Swallowed deliberately, and reported: one failed write must
                // not poison the chain and take every later write with it.
                .catch((error) => onError(error, key));

            chains.set(key, chain);
            chain.finally(() => {
                if (chains.get(key) === chain) chains.delete(key);
            });
        },

        async drain() {
            // Draining one round can queue more, so keep going until nothing is
            // left rather than snapshotting once.
            while (chains.size > 0) {
                await Promise.all([...chains.values()]);
            }
        },

        get pending() {
            return chains.size;
        },
    };
}
