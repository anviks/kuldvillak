<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import QrcodeVue from "qrcode.vue";
import { useGameStore } from "../stores/game";
import { socket, watchRoom } from "../socket";
import { invertOnto, settled } from "../composables/flip";
import { useCountdown } from "../composables/countdown";

/** The shared screen: read-only, never sends anything but `watchRoom`. */
const props = defineProps<{ code: string }>();
const game = useGameStore();

const joinUrl = computed(() => `${location.origin}/play/${props.code}`);
const columns = computed(() => game.state?.categories.length ?? 0);
const boardRef = ref<HTMLElement | null>(null);

const { seconds: countdown, fraction, urgent } = useCountdown(() => game.timer);

/**
 * The clue that the overlay belongs to. Needed on the way out as well, by
 * which point the state has already cleared it.
 */
let lastClueId: string | null = null;
watch(
    () => game.state?.activeClue?.id ?? null,
    (id) => {
        if (id) lastClueId = id;
    },
);

const prefersReducedMotion = () =>
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

function tileRect(clueId: string | null): DOMRect | null {
    if (!clueId || !boardRef.value) return null;
    const tile = boardRef.value.querySelector(
        `[data-clue-id="${CSS.escape(clueId)}"]`,
    );
    return tile ? tile.getBoundingClientRect() : null;
}

/**
 * FLIP. The panel is laid out at its final size, then inverted back onto the
 * tile it came from and released, so the card appears to open rather than the
 * screen cutting to a different picture.
 *
 * Only the plain background is transformed. Scaling text distorts it, so the
 * content fades in over the top once the panel is most of the way there.
 */
function flip(el: Element, done: () => void, closing: boolean) {
    const panel = el.querySelector<HTMLElement>("[data-panel]");
    const content = el.querySelector<HTMLElement>("[data-content]");
    const from = tileRect(lastClueId);

    // No tile to grow from (or the viewer asked for less motion): just appear.
    if (!panel || !from || prefersReducedMotion()) return done();

    const to = panel.getBoundingClientRect();
    const onTile: Keyframe = {
        ...invertOnto(from, to),
        borderRadius: "0.5rem",
    };
    const fullSize: Keyframe = { ...settled(), borderRadius: "1.5rem" };

    const panelAnim = panel.animate(
        closing ? [fullSize, onTile] : [onTile, fullSize],
        {
            duration: closing ? 300 : 420,
            easing: closing
                ? "cubic-bezier(0.4, 0, 1, 1)"
                : "cubic-bezier(0.22, 1, 0.36, 1)",
            fill: "both",
        },
    );

    content?.animate(
        closing
            ? [{ opacity: 1 }, { opacity: 0 }]
            : [{ opacity: 0 }, { opacity: 1 }],
        {
            duration: closing ? 140 : 260,
            delay: closing ? 0 : 200,
            easing: "ease-out",
            fill: "both",
        },
    );

    panelAnim.onfinish = () => done();
    panelAnim.oncancel = () => done();
}

const onEnter = (el: Element, done: () => void) => flip(el, done, false);
const onLeave = (el: Element, done: () => void) => flip(el, done, true);

const onConnect = () => watchRoom(props.code);
onMounted(() => socket.on("connect", onConnect));
onBeforeUnmount(() => socket.off("connect", onConnect));

watch(
    () => props.code,
    () => {
        game.reset();
        watchRoom(props.code);
    },
    { immediate: true },
);
</script>

<template>
    <main class="flex min-h-screen flex-col p-6">
        <div v-if="!game.state" class="m-auto text-2xl text-white/40">
            Ühendan…
        </div>

        <template v-else>
            <!-- Waiting room: the code and QR need to be readable from across a room. -->
            <section v-if="game.phase === 'lobby'" class="m-auto text-center">
                <p class="text-xl tracking-widest text-white/50 uppercase">
                    Liitu koodiga
                </p>
                <p
                    class="my-6 text-[12rem] leading-none font-black tracking-[0.1em] text-villak-gold"
                >
                    {{ code }}
                </p>
                <div class="mx-auto w-fit rounded-2xl bg-white p-4">
                    <QrcodeVue :value="joinUrl" :size="200" level="M" />
                </div>
                <ul class="mt-10 flex flex-wrap justify-center gap-4">
                    <li
                        v-for="player in game.players"
                        :key="player.id"
                        class="rounded-xl bg-white/10 px-6 py-3 text-2xl font-bold"
                    >
                        {{ player.name }}
                    </li>
                </ul>
            </section>

            <!-- The final round, as the room sees it. -->
            <section
                v-else-if="game.inFinal"
                class="m-auto w-full max-w-5xl text-center"
            >
                <p class="text-2xl tracking-widest text-white/40 uppercase">
                    Finaal — {{ game.final?.category }}
                </p>

                <p
                    v-if="game.final?.question"
                    class="mt-10 text-6xl leading-tight font-bold"
                >
                    {{ game.final.question }}
                </p>
                <p
                    v-if="game.timer?.kind === 'final'"
                    class="mt-8 font-mono text-8xl font-black tabular-nums"
                    :class="urgent ? 'text-red-400' : 'text-white/50'"
                >
                    {{ countdown }}
                </p>
                <p v-else class="mt-16 text-4xl text-white/50">
                    Panuseid tehakse…
                </p>

                <!-- Waiting on people is the tension; show who is still out. -->
                <ul
                    v-if="!game.final?.revealing && !game.final?.results.length"
                    class="mt-14 flex flex-wrap justify-center gap-4"
                >
                    <li
                        v-for="id in game.final?.participants ?? []"
                        :key="id"
                        class="rounded-xl px-6 py-3 text-2xl font-bold"
                        :class="
                            (
                                game.state.phase === 'finalWager'
                                    ? game.final?.submittedWager.includes(id)
                                    : game.final?.submittedAnswer.includes(id)
                            )
                                ? 'bg-villak-gold text-villak-ink'
                                : 'bg-white/10 text-white/50'
                        "
                    >
                        {{ game.nameOf(id) }}
                    </li>
                </ul>

                <div
                    v-if="game.final?.revealing"
                    class="mt-14 rounded-3xl bg-villak-gold px-12 py-8 text-villak-ink"
                >
                    <p class="text-4xl font-black">
                        {{ game.nameOf(game.final.revealing) }}
                    </p>
                    <p class="mt-4 text-5xl font-bold">
                        {{ game.final.revealingAnswer || "—" }}
                    </p>
                    <p class="mt-4 text-3xl font-black">
                        {{ game.final.revealingWager }}
                    </p>
                </div>

                <ul v-if="game.final?.results.length" class="mt-10 space-y-3">
                    <li
                        v-for="result in game.final.results"
                        :key="result.playerId"
                        class="flex items-center gap-6 rounded-2xl bg-villak-deep px-8 py-4 text-3xl"
                    >
                        <span class="flex-1 text-left font-bold">
                            {{ game.nameOf(result.playerId) }}
                        </span>
                        <span class="text-white/60">{{ result.answer }}</span>
                        <span
                            class="font-black"
                            :class="
                                result.correct
                                    ? 'text-emerald-400'
                                    : 'text-red-400'
                            "
                        >
                            {{ result.correct ? "+" : "−" }}{{ result.wager }}
                        </span>
                    </li>
                </ul>
            </section>

            <!-- A pause between rounds, so the room can read the scores. -->
            <section
                v-else-if="game.atRoundBreak"
                class="m-auto w-full max-w-3xl text-center"
            >
                <p class="text-5xl font-black text-villak-gold">
                    {{ game.roundLabel }} läbi
                </p>
                <ol class="mt-12 space-y-3">
                    <li
                        v-for="(row, i) in game.standings"
                        :key="row.player.id"
                        class="flex items-center gap-6 rounded-2xl bg-villak-deep px-8 py-5"
                    >
                        <span class="w-10 text-3xl font-black opacity-50">
                            {{ i + 1 }}
                        </span>
                        <span class="flex-1 text-left text-4xl font-bold">
                            {{ row.player.name }}
                        </span>
                        <span class="text-4xl font-black">
                            {{ row.player.score }}
                        </span>
                    </li>
                </ol>
            </section>

            <!-- Where the game actually ends, for everyone at once. -->
            <section
                v-else-if="game.finished"
                class="m-auto w-full max-w-3xl text-center"
            >
                <p class="text-5xl font-black text-villak-gold">Mäng läbi</p>
                <ol class="mt-12 space-y-3">
                    <li
                        v-for="(row, i) in game.standings"
                        :key="row.player.id"
                        class="flex items-center gap-6 rounded-2xl px-8 py-5"
                        :class="
                            row.won
                                ? 'bg-villak-gold text-villak-ink'
                                : 'bg-villak-deep'
                        "
                    >
                        <span class="w-10 text-3xl font-black opacity-50">
                            {{ i + 1 }}
                        </span>
                        <span class="flex-1 text-left text-4xl font-bold">
                            {{ row.player.name }}
                        </span>
                        <span class="text-4xl font-black">
                            {{ row.player.score }}
                        </span>
                    </li>
                </ol>
                <p
                    v-if="game.state.winnerIds.length > 1"
                    class="mt-10 text-2xl text-white/60"
                >
                    Viik — esikohta jagatakse
                </p>
            </section>

            <!--
                The board stays mounted while a clue is open: the overlay grows
                out of one of its tiles, so the tile has to still be there to
                measure.
            -->
            <section v-else class="relative flex flex-1 flex-col">
                <p
                    v-if="game.controlPlayer"
                    class="mb-4 text-center text-3xl font-bold"
                >
                    <span class="text-villak-gold">{{
                        game.controlPlayer.name
                    }}</span>
                    valib
                </p>

                <div
                    ref="boardRef"
                    class="grid flex-1 gap-2"
                    :style="{
                        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                    }"
                >
                    <div
                        v-for="category in game.state.categories"
                        :key="category.id"
                        class="flex items-center justify-center rounded-lg bg-villak-deep p-3 text-center text-xl font-bold uppercase"
                    >
                        {{ category.title }}
                    </div>
                    <template
                        v-for="row in game.state.categories[0]?.clues.length ??
                        0"
                        :key="row"
                    >
                        <div
                            v-for="category in game.state.categories"
                            :key="category.id + row"
                            :data-clue-id="category.clues[row - 1]?.id"
                            class="flex items-center justify-center rounded-lg text-5xl font-black transition-colors duration-300"
                            :class="
                                category.clues[row - 1]?.used
                                    ? 'bg-white/5'
                                    : 'bg-villak-tile text-villak-gold'
                            "
                        >
                            {{
                                category.clues[row - 1]?.used
                                    ? ""
                                    : category.clues[row - 1]?.value
                            }}
                        </div>
                    </template>
                </div>

                <Transition :css="false" @enter="onEnter" @leave="onLeave">
                    <div
                        v-if="game.state.activeClue"
                        class="absolute inset-0 z-10"
                    >
                        <div
                            data-panel
                            class="absolute inset-0 rounded-3xl bg-villak-tile shadow-2xl"
                        ></div>
                        <div
                            data-content
                            class="relative flex h-full flex-col items-center justify-center p-10 text-center"
                        >
                            <p
                                class="text-2xl tracking-widest text-white/50 uppercase"
                            >
                                {{ game.state.activeClue.categoryTitle }} —
                                {{ game.state.activeClue.value }}
                            </p>
                            <p
                                class="mt-10 max-w-5xl text-6xl leading-tight font-bold"
                            >
                                {{ game.state.activeClue.question }}
                            </p>
                            <p
                                v-if="game.state.activeClue.answer"
                                class="mt-10 max-w-5xl border-t border-white/20 pt-8 text-5xl leading-tight font-bold text-villak-gold"
                            >
                                {{ game.state.activeClue.answer }}
                            </p>
                            <p
                                v-if="game.lockedPlayer"
                                class="mt-14 rounded-2xl bg-villak-gold px-12 py-6 text-5xl font-black text-villak-ink"
                            >
                                {{ game.lockedPlayer.name }}
                            </p>

                            <!-- Readable from the back of the room: the number
                                 for anyone watching it, the bar for everyone
                                 catching it out of the corner of an eye. -->
                            <p
                                v-if="game.timer"
                                class="mt-10 font-mono text-8xl font-black tabular-nums"
                                :class="
                                    urgent ? 'text-red-400' : 'text-white/50'
                                "
                            >
                                {{ countdown }}
                            </p>
                        </div>

                        <div
                            v-if="game.timer"
                            class="absolute inset-x-0 bottom-0 h-3 overflow-hidden rounded-b-3xl bg-black/30"
                        >
                            <div
                                class="h-full transition-[width] duration-100 ease-linear"
                                :class="
                                    urgent ? 'bg-red-500' : 'bg-villak-gold'
                                "
                                :style="{ width: `${fraction * 100}%` }"
                            ></div>
                        </div>
                    </div>
                </Transition>
            </section>

            <!-- Scores stay visible through a clue: the overlay covers only
                 the board area, not the whole screen. -->
            <footer
                v-if="game.phase !== 'lobby' && !game.finished"
                class="mt-6 flex justify-center gap-6"
            >
                <div
                    v-for="player in game.players"
                    :key="player.id"
                    class="min-w-40 rounded-xl bg-villak-deep px-6 py-4 text-center"
                    :class="{
                        'ring-4 ring-villak-gold':
                            player.id === game.state.lockedBy,
                        'ring-2 ring-villak-gold/50':
                            player.id !== game.state.lockedBy &&
                            player.id === game.state.control,
                    }"
                >
                    <p class="text-xl font-semibold">{{ player.name }}</p>
                    <p
                        class="text-4xl font-black"
                        :class="
                            player.score < 0
                                ? 'text-red-400'
                                : 'text-villak-gold'
                        "
                    >
                        {{ player.score }}
                    </p>
                </div>
            </footer>
        </template>
    </main>
</template>
