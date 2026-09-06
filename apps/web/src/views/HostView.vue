<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import QrcodeVue from "qrcode.vue";
import { useGameStore } from "../stores/game";
import type { PublicClue } from "@kuldvillak/shared";
import { loadHostToken } from "../identity";
import {
    advanceRound,
    armBuzzers,
    award,
    judgeFinal,
    openFinalClue,
    revealNextFinal,
    closeClue,
    endGame,
    hostRejoin,
    openClue,
    resetBuzzer,
    revealAnswer,
    startGame,
    startTiebreak,
} from "../socket";
import { socket } from "../socket";
import { useCountdown } from "../composables/countdown";

const props = defineProps<{ code: string }>();
const game = useGameStore();
const problem = ref<string | null>(null);
const tiebreakQuestion = ref("");
const tiebreakAnswer = ref("");

async function beginTiebreak() {
    await run(() =>
        startTiebreak(tiebreakQuestion.value, tiebreakAnswer.value),
    );
    tiebreakQuestion.value = "";
    tiebreakAnswer.value = "";
}

const { seconds: countdown, urgent } = useCountdown(() => game.timer);

const joinUrl = computed(() => `${location.origin}/play/${props.code}`);
const boardUrl = computed(() => `${location.origin}/screen/${props.code}`);
const columns = computed(() => game.state?.categories.length ?? 0);

/**
 * Re-authenticates on every connect, not just on mount: the host screen has to
 * survive a laptop sleeping or the tunnel blipping mid-game.
 */
async function attach() {
    const token = loadHostToken(props.code);
    if (!token) {
        problem.value = "Selle mängu juhi võti puudub selles brauseris.";
        return;
    }
    const res = await hostRejoin(props.code, token);
    problem.value = res.ok ? null : res.error;
}

onMounted(() => socket.on("connect", attach));
// Without removing it, every room visited this session re-attaches on the next
// reconnect -- which is exactly how a socket ends up hosting two rooms.
onBeforeUnmount(() => socket.off("connect", attach));

// vue-router reuses the component when only the param changes, so onMounted
// does not run again; watch the code instead.
watch(
    () => props.code,
    () => {
        game.reset();
        attach();
    },
    { immediate: true },
);

/**
 * Three states, not two: played, playable, and locked behind a clue further
 * up the same category. Locked tiles stay visible so the board still reads as
 * a board, but cannot be clicked -- opening the wrong clue spoils it, and that
 * cannot be undone.
 */
function tileClass(clue?: PublicClue): string {
    if (!clue || clue.used) return "cursor-default bg-white/5 text-white/15";
    if (!clue.openable)
        return "cursor-not-allowed bg-villak-tile/25 text-villak-gold/30";
    return "bg-villak-tile text-villak-gold hover:bg-villak-tile-hover active:scale-95";
}

async function run(action: () => Promise<{ ok: boolean; error?: string }>) {
    const res = await action();
    if (!res.ok) problem.value = res.error ?? "Tegevus ebaõnnestus";
    else problem.value = null;
}
</script>

<template>
    <main class="mx-auto max-w-6xl px-4 py-6">
        <header class="mb-6 flex flex-wrap items-center justify-between gap-4">
            <div>
                <p class="text-xs uppercase tracking-widest text-white/40">
                    Mängu kood
                </p>
                <p
                    class="text-4xl font-black tracking-[0.2em] text-villak-gold"
                >
                    {{ code }}
                </p>
                <p
                    v-if="game.roundLabel"
                    class="text-xs tracking-widest text-white/40 uppercase"
                >
                    {{ game.roundLabel }}
                </p>
            </div>
            <div class="flex items-center gap-4">
                <a
                    :href="boardUrl"
                    target="_blank"
                    class="rounded-lg border border-white/15 px-3 py-2 text-sm text-white/70 hover:bg-white/5"
                >
                    Ava tabloo ↗
                </a>
                <div class="rounded-lg bg-white p-2">
                    <QrcodeVue :value="joinUrl" :size="88" level="M" />
                </div>
            </div>
        </header>

        <p
            v-if="problem"
            class="mb-4 rounded-lg bg-red-500/15 px-4 py-3 text-red-300"
        >
            {{ problem }}
        </p>

        <div v-if="!game.state" class="py-20 text-center text-white/40">
            Ühendan…
        </div>

        <template v-else>
            <!-- Lobby -->
            <section v-if="game.phase === 'lobby'" class="space-y-6">
                <p class="text-white/60">
                    Mängijad liituvad aadressil
                    <span class="font-mono text-white">{{ joinUrl }}</span>
                </p>
                <button
                    class="tap rounded-xl bg-villak-gold px-8 py-4 text-lg font-bold text-villak-ink disabled:opacity-40"
                    :disabled="game.players.length === 0"
                    @click="run(startGame)"
                >
                    Alusta mängu ({{ game.players.length }} mängijat)
                </button>
            </section>

            <!-- The final round, stepped along by the host. -->
            <section v-else-if="game.inFinal" class="space-y-4">
                <div class="rounded-2xl bg-villak-deep p-6">
                    <p class="text-sm tracking-widest text-white/40 uppercase">
                        Finaal — {{ game.final?.category }}
                    </p>
                    <p
                        v-if="game.final?.question"
                        class="mt-3 text-2xl font-bold"
                    >
                        {{ game.final.question }}
                    </p>
                    <p
                        v-if="game.final?.answer"
                        class="mt-4 rounded-lg bg-villak-gold/15 px-4 py-3 text-xl text-villak-gold"
                    >
                        {{ game.final.answer }}
                    </p>
                </div>

                <ul class="space-y-2">
                    <li
                        v-for="id in game.final?.participants ?? []"
                        :key="id"
                        class="flex items-center gap-3 rounded-xl bg-white/5 px-4 py-3"
                    >
                        <span class="flex-1 font-semibold">
                            {{ game.nameOf(id) }}
                        </span>
                        <span class="text-sm text-white/40">
                            {{
                                game.final?.submittedAnswer.includes(id)
                                    ? "vastanud"
                                    : game.final?.submittedWager.includes(id)
                                      ? "panustanud"
                                      : "ootab"
                            }}
                        </span>
                    </li>
                </ul>

                <button
                    v-if="game.state.phase === 'finalWager'"
                    class="tap rounded-xl bg-villak-gold px-6 py-3 font-bold text-villak-ink"
                    @click="run(openFinalClue)"
                >
                    Ava küsimus
                </button>

                <div
                    v-else-if="game.state.phase === 'finalClue'"
                    class="flex flex-wrap items-center gap-4"
                >
                    <button
                        class="tap rounded-xl bg-villak-gold px-6 py-3 font-bold text-villak-ink"
                        @click="run(revealNextFinal)"
                    >
                        Näita järgmist vastust
                    </button>
                    <p
                        v-if="game.timer?.kind === 'final'"
                        class="font-mono text-3xl font-black tabular-nums"
                        :class="urgent ? 'text-red-400' : 'text-villak-gold'"
                    >
                        {{ countdown }}
                    </p>
                    <p v-else-if="game.final?.closed" class="text-white/50">
                        Aeg läbi — vastused on lukus.
                    </p>
                </div>

                <div
                    v-else-if="game.final?.revealing"
                    class="space-y-3 rounded-2xl bg-villak-gold px-6 py-5 text-villak-ink"
                >
                    <p class="text-2xl font-black">
                        {{ game.nameOf(game.final.revealing) }} — panus
                        {{ game.final.revealingWager }}
                    </p>
                    <p class="text-xl">
                        {{ game.final.revealingAnswer || "(vastus puudub)" }}
                    </p>
                    <div class="flex gap-3">
                        <button
                            class="tap rounded-xl bg-emerald-600 px-6 py-3 font-bold text-white"
                            @click="run(() => judgeFinal(true))"
                        >
                            Õige
                        </button>
                        <button
                            class="tap rounded-xl bg-red-600 px-6 py-3 font-bold text-white"
                            @click="run(() => judgeFinal(false))"
                        >
                            Vale
                        </button>
                    </div>
                </div>
            </section>

            <!-- Between rounds: scores, then the host moves it on. -->
            <section
                v-else-if="game.atRoundBreak"
                class="space-y-4 rounded-2xl bg-villak-deep p-6"
            >
                <p class="text-2xl font-black text-villak-gold">
                    {{ game.roundLabel }} läbi
                </p>
                <ol class="space-y-2">
                    <li
                        v-for="(row, i) in game.standings"
                        :key="row.player.id"
                        class="flex items-center gap-4 rounded-xl bg-white/5 px-4 py-3"
                    >
                        <span class="w-6 font-black opacity-50">{{
                            i + 1
                        }}</span>
                        <span class="flex-1 font-semibold">
                            {{ row.player.name }}
                        </span>
                        <span class="font-mono font-black">
                            {{ row.player.score }}
                        </span>
                    </li>
                </ol>
                <button
                    class="tap rounded-xl bg-villak-gold px-6 py-3 font-bold text-villak-ink"
                    @click="run(advanceRound)"
                >
                    {{
                        game.state.round + 1 < game.state.roundCount
                            ? `Alusta ${game.state.round + 2}. vooru`
                            : "Alusta finaali"
                    }}
                </button>
            </section>

            <!-- Finished -->
            <section v-else-if="game.finished" class="space-y-4">
                <p class="text-3xl font-black text-villak-gold">Mäng läbi</p>
                <ol class="space-y-2">
                    <li
                        v-for="(row, i) in game.standings"
                        :key="row.player.id"
                        class="flex items-center gap-4 rounded-xl px-4 py-3"
                        :class="
                            row.won
                                ? 'bg-villak-gold text-villak-ink'
                                : 'bg-white/5'
                        "
                    >
                        <span class="w-6 font-black opacity-50">{{
                            i + 1
                        }}</span>
                        <span class="flex-1 font-semibold">
                            {{ row.player.name }}
                        </span>
                        <span class="font-mono font-black">
                            {{ row.player.score }}
                        </span>
                    </li>
                </ol>

                <!-- Offered only on a shared top score; typed here rather than
                     authored, since most games never reach it. -->
                <div
                    v-if="game.state.winnerIds.length > 1"
                    class="space-y-3 rounded-2xl bg-villak-deep p-5"
                >
                    <p class="font-bold text-villak-gold">
                        Viik — lisaküsimus otsustab
                    </p>
                    <input
                        v-model="tiebreakQuestion"
                        placeholder="Küsimus"
                        class="w-full rounded-lg bg-white/5 px-3 py-2 placeholder:text-white/25 focus:ring-2 focus:ring-villak-gold focus:outline-none"
                    />
                    <input
                        v-model="tiebreakAnswer"
                        placeholder="Vastus"
                        class="w-full rounded-lg bg-white/5 px-3 py-2 placeholder:text-white/25 focus:ring-2 focus:ring-villak-gold focus:outline-none"
                        @keyup.enter="beginTiebreak"
                    />
                    <button
                        class="tap rounded-xl bg-villak-gold px-5 py-3 font-bold text-villak-ink disabled:opacity-40"
                        :disabled="
                            !tiebreakQuestion.trim() || !tiebreakAnswer.trim()
                        "
                        @click="beginTiebreak"
                    >
                        Alusta lisaküsimust
                    </button>
                </div>
            </section>

            <!-- Board -->
            <section v-else-if="game.phase === 'board'" class="space-y-2">
                <p v-if="game.controlPlayer" class="text-white/60">
                    <span class="font-bold text-villak-gold">{{
                        game.controlPlayer.name
                    }}</span>
                    valib järgmise küsimuse
                </p>
                <div
                    class="grid gap-2"
                    :style="{
                        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                    }"
                >
                    <div
                        v-for="category in game.state.categories"
                        :key="category.id"
                        class="rounded-lg bg-villak-deep px-2 py-4 text-center text-sm font-bold uppercase tracking-wide"
                    >
                        {{ category.title }}
                    </div>

                    <template
                        v-for="row in game.state.categories[0]?.clues.length ??
                        0"
                        :key="row"
                    >
                        <button
                            v-for="category in game.state.categories"
                            :key="category.id + row"
                            class="tap aspect-[3/2] rounded-lg text-2xl font-black transition"
                            :class="tileClass(category.clues[row - 1])"
                            :disabled="!category.clues[row - 1]?.openable"
                            @click="
                                run(() => openClue(category.clues[row - 1]!.id))
                            "
                        >
                            {{
                                category.clues[row - 1]?.used
                                    ? ""
                                    : category.clues[row - 1]?.value
                            }}
                        </button>
                    </template>
                </div>
            </section>

            <!-- Open clue -->
            <section v-else class="space-y-5">
                <div class="rounded-2xl bg-villak-deep p-8">
                    <p class="text-sm uppercase tracking-widest text-white/40">
                        {{ game.state.activeClue?.categoryTitle }} —
                        {{ game.state.activeClue?.value }}
                    </p>
                    <p class="mt-3 text-3xl font-bold">
                        {{ game.state.activeClue?.question }}
                    </p>
                    <p
                        class="mt-6 rounded-lg bg-villak-gold/15 px-4 py-3 text-xl text-villak-gold"
                    >
                        {{ game.state.activeClue?.answer }}
                    </p>
                </div>

                <div
                    v-if="game.phase === 'locked'"
                    class="flex flex-wrap items-center gap-4 rounded-2xl bg-villak-gold px-6 py-5 text-villak-ink"
                >
                    <p class="text-2xl font-black">
                        {{ game.lockedPlayer?.name }} vastab
                    </p>
                    <p
                        v-if="game.timer?.kind === 'answer'"
                        class="font-mono text-3xl font-black tabular-nums"
                        :class="urgent ? 'text-red-700' : 'text-villak-ink/70'"
                    >
                        {{ countdown }}
                    </p>
                    <div class="ml-auto flex gap-3">
                        <button
                            class="tap rounded-xl bg-emerald-600 px-6 py-3 font-bold text-white active:scale-95"
                            @click="run(() => award(true))"
                        >
                            Õige
                        </button>
                        <button
                            class="tap rounded-xl bg-red-600 px-6 py-3 font-bold text-white active:scale-95"
                            @click="run(() => award(false))"
                        >
                            Vale
                        </button>
                    </div>
                </div>
                <!--
                    On a timed board the buzzers wait for the host: the clue is
                    read aloud first, and only then is there a race. Untimed,
                    they are already open and there is nothing to press here.
                -->
                <div
                    v-else-if="game.buzzersHeld && game.timed"
                    class="space-y-2"
                >
                    <p v-if="game.buzzExpired" class="text-lg text-amber-300">
                        Keegi ei vajutanud õigeks ajaks.
                    </p>
                    <button
                        class="tap rounded-xl bg-villak-gold px-8 py-4 text-lg font-bold text-villak-ink"
                        @click="run(armBuzzers)"
                    >
                        {{
                            game.buzzExpired
                                ? "Ava nupud uuesti"
                                : "Nupud vabaks"
                        }}
                    </button>
                    <p v-if="!game.buzzExpired" class="text-sm text-white/40">
                        Loe küsimus ette ja ava siis nupud — kell hakkab käima
                        alles siis.
                    </p>
                </div>
                <div v-else class="flex items-center gap-4">
                    <p class="text-lg text-white/50">
                        Nupud on aktiivsed — ootan vastajat…
                    </p>
                    <p
                        v-if="game.timer?.kind === 'buzz'"
                        class="font-mono text-3xl font-black tabular-nums"
                        :class="urgent ? 'text-red-400' : 'text-villak-gold'"
                    >
                        {{ countdown }}
                    </p>
                </div>

                <div class="flex flex-wrap gap-3">
                    <button
                        class="tap rounded-xl border border-villak-gold/40 px-5 py-3 text-villak-gold hover:bg-villak-gold/10 disabled:opacity-40"
                        :disabled="game.state.answerRevealed"
                        @click="run(revealAnswer)"
                    >
                        {{
                            game.state.answerRevealed
                                ? "Vastus on ekraanil ✓"
                                : "Näita vastust ekraanil"
                        }}
                    </button>
                    <button
                        class="tap rounded-xl border border-white/15 px-5 py-3 text-white/70 hover:bg-white/5"
                        @click="run(resetBuzzer)"
                    >
                        Lähtesta nupud
                    </button>
                    <button
                        class="tap rounded-xl border border-white/15 px-5 py-3 text-white/70 hover:bg-white/5"
                        @click="run(closeClue)"
                    >
                        Sulge küsimus
                    </button>
                </div>
            </section>

            <!-- Scoreboard -->
            <section
                v-if="!game.finished"
                class="mt-8 border-t border-white/10 pt-5"
            >
                <ul class="flex flex-wrap gap-3">
                    <li
                        v-for="player in game.players"
                        :key="player.id"
                        class="flex items-center gap-3 rounded-xl bg-white/5 px-4 py-3"
                        :class="{
                            'opacity-40': !player.connected,
                            'ring-2 ring-villak-gold':
                                player.id === game.state.control,
                        }"
                    >
                        <span
                            class="size-2 rounded-full"
                            :class="
                                player.connected
                                    ? 'bg-emerald-400'
                                    : 'bg-white/30'
                            "
                        />
                        <span class="font-semibold">{{ player.name }}</span>
                        <span
                            class="font-mono font-bold"
                            :class="
                                player.score < 0
                                    ? 'text-red-400'
                                    : 'text-villak-gold'
                            "
                        >
                            {{ player.score }}
                        </span>
                        <span
                            v-if="player.id === game.state.control"
                            class="text-xs tracking-wide text-villak-gold uppercase"
                        >
                            valib
                        </span>
                        <span
                            v-if="game.state?.lockedOut.includes(player.id)"
                            class="text-xs text-red-400 uppercase"
                        >
                            blokeeritud
                        </span>
                    </li>
                </ul>
            </section>
            <div
                v-if="game.phase !== 'lobby' && !game.finished"
                class="mt-8 border-t border-white/10 pt-5"
            >
                <button
                    class="tap rounded-xl border border-white/15 px-5 py-3 text-sm text-white/50 hover:bg-white/5 hover:text-white"
                    @click="run(endGame)"
                >
                    Lõpeta mäng
                </button>
            </div>
        </template>
    </main>
</template>
