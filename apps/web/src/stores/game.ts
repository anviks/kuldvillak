import { computed, ref } from "vue";
import { defineStore } from "pinia";
import type { GameState } from "@kuldvillak/shared";
import { socket } from "../socket";

/**
 * Single client-side source of truth, fed entirely by server snapshots.
 * Nothing here mutates game state optimistically -- the server decides, the
 * UI renders whatever last arrived.
 */
export const useGameStore = defineStore("game", () => {
    const state = ref<GameState | null>(null);
    const connected = ref(socket.connected);
    const lastBuzz = ref<{ playerId: string; name: string } | null>(null);
    const error = ref<string | null>(null);

    socket.on("connect", () => {
        connected.value = true;
    });
    socket.on("disconnect", () => {
        connected.value = false;
    });
    socket.on("state", (next) => {
        state.value = next;
    });
    socket.on("locked", (payload) => {
        lastBuzz.value = payload;
    });
    socket.on("errorMessage", (payload) => {
        error.value = payload.message;
    });

    const phase = computed(() => state.value?.phase ?? "lobby");

    /** Scoreboard order, highest first. */
    const players = computed(() =>
        [...(state.value?.players ?? [])].sort((a, b) => b.score - a.score),
    );

    const lockedPlayer = computed(() => {
        const id = state.value?.lockedBy;
        return id
            ? (state.value?.players.find((p) => p.id === id) ?? null)
            : null;
    });

    /** Whose turn it is to pick the next clue, if anyone. */
    const controlPlayer = computed(() => {
        const id = state.value?.control;
        return id
            ? (state.value?.players.find((p) => p.id === id) ?? null)
            : null;
    });

    /**
     * Clears everything from a previous room. Without this, moving to another
     * game renders the old board and players until the first snapshot lands --
     * and keeps rendering them for good if attaching fails.
     */
    /** Final standings, best first. Only meaningful once finished. */
    const standings = computed(() =>
        players.value.map((player) => ({
            player,
            won: state.value?.winnerIds.includes(player.id) ?? false,
        })),
    );

    const finished = computed(() => state.value?.phase === "finished");
    const atRoundBreak = computed(() => state.value?.phase === "roundBreak");
    /** Shown only when a board actually has more than one round. */
    const roundLabel = computed(() =>
        (state.value?.roundCount ?? 1) > 1
            ? `${(state.value?.round ?? 0) + 1}. voor`
            : null,
    );

    /** The window counting down right now, if any. */
    const timer = computed(() => state.value?.timer ?? null);
    /** Whether this game plays against the clock at all. */
    const timed = computed(() => !!state.value?.timers);
    const buzzersOpen = computed(() => state.value?.armed ?? false);
    /**
     * The clue is up but the buzzers are shut -- either the host is still
     * reading it, or the window ran out with nobody pressing.
     */
    const buzzersHeld = computed(
        () => phase.value === "clueOpen" && !buzzersOpen.value,
    );
    const buzzExpired = computed(() => state.value?.buzzExpired ?? false);

    const final = computed(() => state.value?.final ?? null);
    /** True through every stage of the final round. */
    const inFinal = computed(() =>
        ["finalWager", "finalClue", "finalReveal"].includes(
            state.value?.phase ?? "",
        ),
    );
    const nameOf = (playerId: string) =>
        state.value?.players.find((p) => p.id === playerId)?.name ?? "?";

    function reset() {
        state.value = null;
        lastBuzz.value = null;
        error.value = null;
    }

    function setError(message: string | null) {
        error.value = message;
    }

    return {
        state,
        connected,
        lastBuzz,
        error,
        phase,
        players,
        lockedPlayer,
        controlPlayer,
        standings,
        finished,
        atRoundBreak,
        roundLabel,
        final,
        inFinal,
        timer,
        timed,
        buzzersOpen,
        buzzersHeld,
        buzzExpired,
        nameOf,
        reset,
        setError,
    };
});
