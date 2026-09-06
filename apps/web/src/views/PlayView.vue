<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useDebounceFn, useWakeLock } from "@vueuse/core";
import { MAX_NAME_LENGTH } from "@kuldvillak/shared";
import { useGameStore } from "../stores/game";
import { clearIdentity, loadIdentity, saveIdentity } from "../identity";
import {
    buzz,
    joinRoom,
    rejoin,
    socket,
    submitFinalAnswer,
    submitWager,
} from "../socket";
import { createTapDetector } from "../composables/tap";
import { useCountdown } from "../composables/countdown";

const props = defineProps<{ code: string }>();
const game = useGameStore();

const playerId = ref<string | null>(null);
const name = ref("");
const joining = ref(false);
const problem = ref<string | null>(null);

// Keeps the screen awake between clues; needs HTTPS, which the tunnel provides.
const { isSupported: wakeLockSupported, request: requestWakeLock } =
    useWakeLock();

const me = computed(
    () => game.state?.players.find((p) => p.id === playerId.value) ?? null,
);
const lockedOut = computed(
    () => !!playerId.value && !!game.state?.lockedOut.includes(playerId.value),
);
const iHaveTheBuzzer = computed(
    () => !!playerId.value && game.state?.lockedBy === playerId.value,
);
/**
 * Pressable only while the server says the buzzers are open. On a timed board
 * that is not the whole time the clue is up: the host opens them once the clue
 * has been read, and the window then closes on its own.
 */
const armed = computed(
    () => game.phase === "clueOpen" && game.buzzersOpen && !lockedOut.value,
);

const {
    remainingMs,
    seconds: countdown,
    fraction,
    urgent,
} = useCountdown(() => game.timer);
/** The clue is up, the buzzers are not open yet, and nothing has gone wrong. */
const waitingToBuzz = computed(() => game.buzzersHeld && !lockedOut.value);

/** Reattaches to the stored seat; called on mount and on every reconnect. */
async function attach() {
    const identity = loadIdentity(props.code);
    if (!identity) return;
    const res = await rejoin(props.code, identity.playerId, identity.token);
    if (res.ok) {
        playerId.value = identity.playerId;
        name.value = identity.name;
    } else {
        // Seat expired or the server restarted: fall back to the name form.
        clearIdentity(props.code);
        playerId.value = null;
        problem.value = res.error;
    }
}

const onConnect = () => {
    if (playerId.value) attach();
};
onMounted(() => socket.on("connect", onConnect));
onBeforeUnmount(() => socket.off("connect", onConnect));

watch(
    () => props.code,
    () => {
        game.reset();
        // A different room means a different seat; fall back to the name form
        // unless this browser already holds an identity for it.
        playerId.value = null;
        attach();
    },
    { immediate: true },
);

async function join() {
    const trimmed = name.value.trim();
    if (!trimmed) return;
    joining.value = true;
    problem.value = null;

    const res = await joinRoom(props.code, trimmed);
    joining.value = false;
    if (!res.ok) {
        problem.value = res.error;
        return;
    }

    playerId.value = res.playerId;
    saveIdentity(props.code, {
        playerId: res.playerId,
        token: res.token,
        name: trimmed,
    });
    // Requested inside a user gesture, which is where browsers allow it.
    if (wakeLockSupported.value) requestWakeLock("screen").catch(() => {});
}

/**
 * Fires on release, like any native button: contact alone says nothing, and
 * waiting to lift means a press can still be reconsidered by sliding away.
 */
const tap = createTapDetector({
    onTap: () => {
        if (!armed.value) return;
        buzz();
        navigator.vibrate?.(60);
    },
});
onBeforeUnmount(tap.cancel);

/*
 * The final round replaces the buzzer with a form: a wager first, knowing only
 * the category, then a written answer.
 */
const playsFinal = computed(
    () =>
        !!playerId.value && !!game.final?.participants.includes(playerId.value),
);
const wagerInput = ref("");
const answerInput = ref("");
const finalProblem = ref<string | null>(null);

async function sendWager() {
    const amount = Number(wagerInput.value);
    if (!Number.isInteger(amount) || amount < 0) return;
    const res = await submitWager(amount);
    finalProblem.value = res.ok ? null : res.error;
}

async function sendAnswer() {
    if (game.final?.closed) return;
    const res = await submitFinalAnswer(answerInput.value);
    finalProblem.value = res.ok ? null : res.error;
}

/**
 * The answer is sent as it is typed, not only when a button is pressed.
 *
 * The clock closes the window on the server, so anything still sitting in this
 * input when it does would simply be lost -- and someone who typed a correct
 * answer without thinking to press a button has answered correctly.
 */
const streamAnswer = useDebounceFn(sendAnswer, 300);
watch(answerInput, () => {
    if (game.state?.phase === "finalClue") streamAnswer();
});

// One deliberate send shortly before time runs out, so the last few hundred
// milliseconds of typing beat the debounce rather than missing the window.
watch(remainingMs, (now, before) => {
    if (game.state?.phase !== "finalClue") return;
    if (before > 1200 && now <= 1200) sendAnswer();
});

/** True once the server holds exactly what is on screen. */
const answerSaved = computed(
    () => (game.final?.myAnswer ?? "") === answerInput.value.trim(),
);
</script>

<template>
    <main
        class="flex flex-col"
        :class="playerId ? 'h-dvh overflow-hidden' : 'min-h-dvh'"
    >
        <!-- Name entry -->
        <section v-if="!playerId" class="m-auto w-full max-w-sm space-y-5 px-6">
            <header class="text-center">
                <p class="text-sm uppercase tracking-widest text-white/40">
                    Mäng
                </p>
                <p
                    class="text-4xl font-black tracking-[0.2em] text-villak-gold"
                >
                    {{ code }}
                </p>
            </header>
            <input
                v-model="name"
                :maxlength="MAX_NAME_LENGTH"
                placeholder="Sinu nimi"
                autocomplete="given-name"
                class="w-full rounded-xl border border-white/15 bg-white/5 px-4 py-4 text-center text-2xl font-bold focus:border-villak-gold focus:outline-none"
                @keyup.enter="join"
            />
            <button
                class="tap w-full rounded-xl bg-villak-gold px-6 py-4 text-xl font-bold text-villak-ink disabled:opacity-40"
                :disabled="joining || !name.trim()"
                @click="join"
            >
                {{ joining ? "Liitun…" : "Liitu" }}
            </button>
            <p v-if="problem" class="text-center text-sm text-red-400">
                {{ problem }}
            </p>
        </section>

        <!-- Buzzer -->
        <template v-else>
            <header class="flex items-center justify-between px-5 py-4">
                <span class="text-lg font-bold">{{ me?.name }}</span>
                <span
                    class="font-mono text-2xl font-black"
                    :class="
                        (me?.score ?? 0) < 0
                            ? 'text-red-400'
                            : 'text-villak-gold'
                    "
                >
                    {{ me?.score ?? 0 }}
                </span>
            </header>

            <!-- The final round: a form, not a buzzer. -->
            <section
                v-if="game.inFinal"
                class="flex flex-1 flex-col justify-center gap-4 p-5"
            >
                <p
                    v-if="!playsFinal"
                    class="text-center text-2xl font-bold text-white/50"
                >
                    Sa ei osale finaalis — sinu punktid jäävad samaks
                </p>

                <template v-else-if="game.state?.phase === 'finalWager'">
                    <p class="text-sm tracking-widest text-white/50 uppercase">
                        {{ game.final?.category }}
                    </p>
                    <p class="text-lg text-white/70">
                        Kui palju paned mängu? Kuni {{ me?.score ?? 0 }}.
                    </p>
                    <input
                        v-model="wagerInput"
                        type="number"
                        inputmode="numeric"
                        min="0"
                        :max="me?.score ?? 0"
                        class="w-full rounded-2xl bg-white/10 px-5 py-5 text-center text-4xl font-black focus:outline-none"
                    />
                    <button
                        class="tap rounded-2xl bg-villak-gold px-6 py-5 text-2xl font-black text-villak-ink"
                        @click="sendWager"
                    >
                        {{
                            game.final?.myWager !== null
                                ? `Panus: ${game.final?.myWager} — muuda`
                                : "Kinnita panus"
                        }}
                    </button>
                </template>

                <template v-else-if="game.state?.phase === 'finalClue'">
                    <div class="flex items-baseline gap-3">
                        <p class="flex-1 text-xl font-bold">
                            {{ game.final?.question }}
                        </p>
                        <p
                            v-if="game.timer?.kind === 'final'"
                            class="font-mono text-4xl font-black tabular-nums"
                            :class="
                                urgent ? 'text-red-400' : 'text-villak-gold'
                            "
                        >
                            {{ countdown }}
                        </p>
                    </div>
                    <input
                        v-model="answerInput"
                        :disabled="game.final?.closed"
                        placeholder="Sinu vastus"
                        class="w-full rounded-2xl bg-white/10 px-5 py-5 text-center text-2xl font-bold placeholder:text-white/25 focus:outline-none disabled:opacity-50"
                        @keyup.enter="sendAnswer"
                    />
                    <button
                        v-if="!game.final?.closed"
                        class="tap rounded-2xl bg-villak-gold px-6 py-5 text-2xl font-black text-villak-ink"
                        @click="sendAnswer"
                    >
                        {{
                            answerSaved
                                ? "Vastus salvestatud ✓"
                                : "Saada vastus"
                        }}
                    </button>
                    <p v-else class="text-center text-2xl font-black">
                        Aeg läbi
                    </p>
                </template>

                <p v-else class="text-center text-3xl font-black">
                    Vastuseid näidatakse…
                </p>

                <p v-if="finalProblem" class="text-center text-sm text-red-400">
                    {{ finalProblem }}
                </p>
            </section>

            <!--
                Not a plain click: click fires after the whole gesture, and on
                touch it arrives late enough to lose a race decided by arrival
                order at the server. See createTapDetector.
            -->
            <button
                v-if="!game.inFinal"
                class="buzz m-5 flex flex-1 flex-col items-center justify-center rounded-[2.5rem] text-center transition-transform duration-75"
                :class="{
                    'bg-villak-gold text-villak-ink active:scale-[0.97]': armed,
                    'bg-emerald-500 text-white': iHaveTheBuzzer,
                    'bg-red-900/40 text-red-300': lockedOut && !iHaveTheBuzzer,
                    'bg-white/5 text-white/30':
                        !armed && !iHaveTheBuzzer && !lockedOut,
                }"
                @pointerdown.prevent="tap.down"
                @pointermove="tap.move"
                @pointerup="tap.up"
                @pointercancel="tap.cancel"
                @pointerleave="tap.cancel"
            >
                <span class="text-5xl font-black uppercase tracking-tight">
                    <template v-if="game.finished">Mäng läbi</template>
                    <template v-else-if="game.atRoundBreak">Vaheaeg</template>
                    <template v-else-if="iHaveTheBuzzer">Sina vastad!</template>
                    <template v-else-if="lockedOut">Blokeeritud</template>
                    <template v-else-if="armed">Vajuta!</template>
                    <template v-else-if="waitingToBuzz">Valmis…</template>
                    <template v-else-if="game.phase === 'locked'">
                        {{ game.lockedPlayer?.name }}
                    </template>
                    <template v-else>Oota…</template>
                </span>
                <span v-if="game.finished" class="mt-3 text-lg font-medium">
                    {{
                        playerId && game.state?.winnerIds.includes(playerId)
                            ? "Sina võitsid!"
                            : `Sinu tulemus: ${me?.score ?? 0}`
                    }}
                </span>
                <span
                    v-else-if="game.atRoundBreak"
                    class="mt-3 text-lg font-medium"
                >
                    {{ game.roundLabel }} läbi — sinu tulemus:
                    {{ me?.score ?? 0 }}
                </span>
                <span
                    v-else-if="game.phase === 'lobby'"
                    class="mt-3 text-lg font-medium"
                >
                    Ootame mängu algust
                </span>

                <!-- The clock, big enough to read without looking away from
                     the room. Only shown when it is this player's to watch. -->
                <span
                    v-if="
                        game.timer &&
                        (armed ||
                            (iHaveTheBuzzer && game.timer.kind === 'answer'))
                    "
                    class="mt-4 font-mono text-6xl font-black tabular-nums"
                    :class="urgent ? 'text-red-600' : 'opacity-60'"
                >
                    {{ countdown }}
                </span>
            </button>

            <!-- A bar under the button: a shrinking length is readable at a
                 glance in a way a number is not. -->
            <div
                v-if="playerId && game.timer"
                class="mx-5 mb-5 h-2 overflow-hidden rounded-full bg-white/10"
            >
                <div
                    class="h-full rounded-full transition-[width] duration-100 ease-linear"
                    :class="urgent ? 'bg-red-500' : 'bg-villak-gold'"
                    :style="{ width: `${fraction * 100}%` }"
                ></div>
            </div>
        </template>
    </main>
</template>
