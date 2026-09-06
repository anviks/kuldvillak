<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useEventListener } from "@vueuse/core";
import { useRouter } from "vue-router";
import {
    categoriesInRound,
    DEFAULT_TIMERS,
    DEMO_BOARD_ID,
    MAX_ROUNDS,
    MAX_TIMER_SECONDS,
    MIN_TIMER_SECONDS,
    roundCount,
    type Board,
    type Clue,
    type TimerSettings,
} from "@kuldvillak/shared";
import * as api from "../api";
import { useAutosave } from "../composables/useAutosave";
import { createRoom } from "../socket";
import { saveHostToken } from "../identity";

const props = defineProps<{ id: string }>();
const router = useRouter();

const board = ref<Board | null>(null);
const {
    status: saveStatus,
    problem: saveProblem,
    queue,
    flush,
    immediate,
    markDirty,
    hasPending,
} = useAutosave();
/** Load and host failures; save failures live on the autosave state. */
const problem = ref<string | null>(null);
const signedOut = ref(false);
const selected = ref<{ category: number; row: number } | null>(null);
/** Which round is being edited; the board holds one or two. */
const round = ref(0);

const rounds = computed(() => (board.value ? roundCount(board.value) : 1));
/** Only the round on screen, so every index below is round-local. */
const shown = computed(() =>
    board.value ? categoriesInRound(board.value, round.value) : [],
);

/** Editing a round that has just been deleted would index into nothing. */
function clampRound() {
    if (round.value >= rounds.value) round.value = rounds.value - 1;
    selected.value = null;
}

/**
 * The seeded sample is ownerless: anyone signed in can open it, nobody can
 * edit it. Saying so up front beats letting every autosave fail with a 404.
 */
const canEdit = computed(() => props.id !== DEMO_BOARD_ID);
const rowCount = computed(() => shown.value[0]?.clues.length ?? 0);
const selectedClue = computed<Clue | null>(() => {
    if (!board.value || !selected.value) return null;
    return (
        shown.value[selected.value.category]?.clues[selected.value.row] ?? null
    );
});

/**
 * Structural changes replace the local board wholesale, so any queued text
 * edit must land first or it would be discarded by the incoming snapshot.
 */
async function structural(op: () => Promise<Board>) {
    const updated = await immediate(op);
    if (updated) board.value = updated;
}

onMounted(async () => {
    try {
        board.value = await api.fetchBoard(props.id);
    } catch (error) {
        // A session that expired mid-edit should offer the way back in, not
        // just say what went wrong.
        signedOut.value =
            error instanceof api.ApiError && error.isUnauthenticated;
        problem.value = signedOut.value
            ? "Sessioon aegunud."
            : "Tabelit ei leitud";
    }
});

// A queued edit that has not fired yet would be lost on navigation.
onBeforeUnmount(flush);

// Auto-removed on unmount, so the listener cannot outlive the view.
useEventListener(window, "beforeunload", (event: BeforeUnloadEvent) => {
    if (hasPending()) event.preventDefault();
});

function onTitleInput(value: string) {
    if (!board.value || !canEdit.value) return;
    board.value.title = value;
    const trimmed = value.trim();
    if (!trimmed) {
        // The server rejects an empty title, so nothing can be sent yet --
        // but the label must not go on claiming the board is saved.
        markDirty();
        return;
    }
    queue("board:title", () => api.renameBoard(props.id, trimmed));
}

function onCategoryInput(categoryId: string, value: string, index: number) {
    if (!board.value || !canEdit.value) return;
    shown.value[index]!.title = value;
    queue(`category:${categoryId}`, () =>
        api.renameCategory(props.id, categoryId, value),
    );
}

function onClueInput(clue: Clue, field: "question" | "answer", value: string) {
    if (!canEdit.value) return;
    clue[field] = value;
    queue(`clue:${clue.id}:${field}`, () =>
        api.updateClue(props.id, clue.id, { [field]: value }),
    );
}

/**
 * The final is written straight through rather than autosaved per keystroke:
 * it is one small form, and a half-written final clue is worse than none.
 */
function onFinalInput(
    field: "category" | "question" | "answer",
    value: string,
) {
    if (!board.value?.final || !canEdit.value) return;
    board.value.final[field] = value;
    const final = { ...board.value.final };
    queue("final", () => api.setFinal(props.id, final));
}

/**
 * The clock is a property of the board, like the second round and the final:
 * a pub quiz and a family game want different pacing, and one of them wants
 * none at all.
 */
/**
 * What to restore when the clock is switched back on. Without it, toggling it
 * off and on again silently resets an author's chosen durations to the
 * defaults, since "off" is represented by having no durations at all.
 */
const lastTimers = ref<TimerSettings>({ ...DEFAULT_TIMERS });
watch(
    () => board.value?.timers,
    (timers) => {
        if (timers) lastTimers.value = { ...timers };
    },
    { deep: true },
);

function onTimersInput(field: keyof TimerSettings, raw: string) {
    if (!board.value?.timers || !canEdit.value) return;
    const value = Number(raw);
    if (
        !Number.isInteger(value) ||
        value < MIN_TIMER_SECONDS ||
        value > MAX_TIMER_SECONDS
    ) {
        // Mid-edit an input is briefly empty or out of range; keep what the
        // user typed on screen but do not save nonsense.
        markDirty();
        return;
    }
    board.value.timers[field] = value;
    const timers = { ...board.value.timers };
    queue("timers", () => api.setTimers(props.id, timers));
}

function onValueInput(clue: Clue, raw: string) {
    if (!canEdit.value) return;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0) return;
    clue.value = value;
    queue(`clue:${clue.id}:value`, () =>
        api.updateClue(props.id, clue.id, { value }),
    );
}

async function host() {
    await flush();
    const res = await createRoom(props.id);
    if (!res.ok) {
        problem.value = res.error;
        return;
    }
    saveHostToken(res.code, res.hostToken);
    router.push(`/host/${res.code}`);
}
</script>

<template>
    <main class="mx-auto max-w-7xl px-4 py-6">
        <p
            v-if="problem || saveProblem"
            class="mb-4 rounded-lg bg-red-500/15 px-4 py-3 text-red-300"
        >
            {{ problem || saveProblem }}
            <a
                v-if="signedOut"
                :href="api.signInUrl()"
                class="font-bold text-villak-gold underline"
            >
                Logi uuesti sisse
            </a>
        </p>

        <div v-if="!board" class="py-20 text-center text-white/40">Laadin…</div>

        <template v-else>
            <header class="mb-6 flex flex-wrap items-center gap-4">
                <input
                    :value="board.title"
                    :disabled="!canEdit"
                    maxlength="80"
                    class="min-w-0 flex-1 rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-2xl font-black text-villak-gold focus:border-villak-gold focus:outline-none disabled:opacity-60"
                    @input="
                        onTitleInput(($event.target as HTMLInputElement).value)
                    "
                />

                <span
                    class="text-sm whitespace-nowrap"
                    :class="{
                        'text-white/40': saveStatus === 'idle',
                        'text-amber-300': saveStatus === 'dirty',
                        'text-white/70': saveStatus === 'saving',
                        'text-emerald-400': saveStatus === 'saved',
                        'text-red-400': saveStatus === 'error',
                    }"
                >
                    <template v-if="saveStatus === 'dirty'"
                        >Salvestamata muudatused</template
                    >
                    <template v-else-if="saveStatus === 'saving'"
                        >Salvestan…</template
                    >
                    <template v-else-if="saveStatus === 'saved'"
                        >Salvestatud ✓</template
                    >
                    <template v-else-if="saveStatus === 'error'"
                        >Salvestamine ebaõnnestus ⚠</template
                    >
                </span>

                <button
                    class="tap rounded-xl bg-villak-gold px-5 py-3 font-bold text-villak-ink"
                    @click="host"
                >
                    Alusta mängu
                </button>
            </header>

            <p
                v-if="!canEdit"
                class="mb-4 rounded-lg bg-amber-500/15 px-4 py-3 text-amber-200"
            >
                See on näidistabel — seda saab mängida, aga mitte muuta. Tee
                endale uus tabel, et küsimusi kirjutada.
            </p>

            <!-- Rounds. The second is optional, so a board can be a single
                 round and play exactly as it always did. -->
            <div class="mb-4 flex flex-wrap items-center gap-2">
                <button
                    v-for="r in rounds"
                    :key="r"
                    class="tap rounded-lg px-4 py-2 text-sm font-bold transition"
                    :class="
                        round === r - 1
                            ? 'bg-villak-gold text-villak-ink'
                            : 'bg-white/5 text-white/60 hover:bg-white/10'
                    "
                    @click="
                        round = r - 1;
                        selected = null;
                    "
                >
                    {{ r }}. voor
                </button>

                <button
                    v-if="canEdit && rounds < MAX_ROUNDS"
                    class="tap rounded-lg border border-white/15 px-4 py-2 text-sm text-white/60 hover:bg-white/5"
                    @click="structural(() => api.addRound(id))"
                >
                    + {{ rounds + 1 }}. voor
                </button>
                <button
                    v-else-if="canEdit && rounds > 1"
                    class="tap rounded-lg border border-white/15 px-4 py-2 text-sm text-white/40 hover:text-red-400"
                    @click="
                        structural(() => api.removeLastRound(id)).then(
                            clampRound,
                        )
                    "
                >
                    Eemalda {{ rounds }}. voor
                </button>

                <span
                    v-if="round > 0"
                    class="ml-auto text-xs tracking-widest text-white/30 uppercase"
                >
                    Väärtused on kahekordsed
                </span>
            </div>

            <!-- Grid: a narrow gutter for row controls, then one column per category. -->
            <div
                class="grid gap-2 overflow-x-auto"
                :style="{
                    gridTemplateColumns: `2rem repeat(${shown.length}, minmax(9rem, 1fr))`,
                }"
            >
                <div></div>
                <div
                    v-for="(category, ci) in shown"
                    :key="category.id"
                    class="flex items-center gap-1"
                >
                    <input
                        :value="category.title"
                        :disabled="!canEdit"
                        maxlength="40"
                        placeholder="Kategooria"
                        class="min-w-0 flex-1 rounded-lg bg-villak-deep px-2 py-3 text-center text-sm font-bold uppercase placeholder:text-white/25 focus:outline-none focus:ring-2 focus:ring-villak-gold disabled:opacity-60"
                        @input="
                            onCategoryInput(
                                category.id,
                                ($event.target as HTMLInputElement).value,
                                ci,
                            )
                        "
                    />
                    <button
                        v-if="canEdit && shown.length > 1"
                        title="Kustuta kategooria"
                        class="tap rounded px-1 text-white/30 hover:text-red-400"
                        @click="
                            structural(() =>
                                api.deleteCategory(id, category.id),
                            )
                        "
                    >
                        ×
                    </button>
                </div>

                <template v-for="row in rowCount" :key="row">
                    <button
                        v-if="canEdit && rowCount > 1"
                        title="Kustuta rida"
                        class="tap rounded text-white/25 hover:text-red-400"
                        @click="
                            structural(() => api.deleteRow(id, round, row - 1))
                        "
                    >
                        ×
                    </button>
                    <div v-else></div>

                    <button
                        v-for="(category, ci) in shown"
                        :key="category.id + row"
                        class="tap aspect-[3/2] rounded-lg p-2 text-left transition"
                        :class="
                            selected?.category === ci &&
                            selected?.row === row - 1
                                ? 'bg-villak-tile-hover ring-2 ring-villak-gold'
                                : 'bg-villak-tile hover:bg-villak-tile-hover'
                        "
                        @click="selected = { category: ci, row: row - 1 }"
                    >
                        <span class="block text-lg font-black text-villak-gold">
                            {{ category.clues[row - 1]?.value }}
                        </span>
                        <span
                            class="mt-1 line-clamp-2 block text-xs leading-snug"
                            :class="
                                category.clues[row - 1]?.question
                                    ? 'text-white/80'
                                    : 'text-white/30 italic'
                            "
                        >
                            {{ category.clues[row - 1]?.question || "tühi" }}
                        </span>
                    </button>
                </template>
            </div>

            <div v-if="canEdit" class="mt-3 flex gap-3">
                <button
                    class="tap rounded-lg border border-white/15 px-4 py-2 text-sm text-white/70 hover:bg-white/5"
                    @click="structural(() => api.addCategory(id, round))"
                >
                    + Kategooria
                </button>
                <button
                    class="tap rounded-lg border border-white/15 px-4 py-2 text-sm text-white/70 hover:bg-white/5"
                    @click="structural(() => api.addRow(id, round))"
                >
                    + Rida
                </button>
            </div>

            <!-- The clock: optional, and off is a complete answer. -->
            <section class="mt-8 border-t border-white/10 pt-6">
                <div class="flex items-center justify-between">
                    <h2
                        class="text-sm font-medium tracking-widest text-white/50 uppercase"
                    >
                        Ajapiirang
                    </h2>
                    <button
                        v-if="canEdit"
                        class="tap text-sm font-semibold text-villak-gold"
                        @click="
                            structural(() =>
                                api.setTimers(
                                    id,
                                    board!.timers ? null : lastTimers,
                                ),
                            )
                        "
                    >
                        {{
                            board.timers
                                ? "Lülita ajapiirang välja"
                                : "+ Lisa ajapiirang"
                        }}
                    </button>
                </div>

                <p v-if="!board.timers" class="mt-3 text-sm text-white/40">
                    Ajapiiranguta juhib tempot mängujuht: nupud avatakse ja
                    küsimus suletakse käsitsi.
                </p>

                <div
                    v-else
                    class="mt-3 grid gap-4 rounded-2xl bg-villak-deep p-5 sm:grid-cols-3"
                >
                    <label
                        v-for="field in [
                            {
                                key: 'buzzSeconds' as const,
                                label: 'Nupuaeg',
                                hint: 'Aega vajutada, kui juht nupud avab',
                            },
                            {
                                key: 'answerSeconds' as const,
                                label: 'Vastamisaeg',
                                hint: 'Aega vastata pärast vajutust',
                            },
                            {
                                key: 'finalSeconds' as const,
                                label: 'Finaali aeg',
                                hint: 'Aega finaalvastus kirjutada',
                            },
                        ]"
                        :key="field.key"
                        class="block"
                    >
                        <span class="text-sm text-white/70">
                            {{ field.label }}
                        </span>
                        <span class="mt-1 flex items-center gap-2">
                            <input
                                :value="board.timers[field.key]"
                                :disabled="!canEdit"
                                type="number"
                                :min="MIN_TIMER_SECONDS"
                                :max="MAX_TIMER_SECONDS"
                                class="w-24 rounded-lg bg-white/5 px-3 py-2 focus:ring-2 focus:ring-villak-gold focus:outline-none disabled:opacity-60"
                                @input="
                                    onTimersInput(
                                        field.key,
                                        ($event.target as HTMLInputElement)
                                            .value,
                                    )
                                "
                            />
                            <span class="text-sm text-white/40">s</span>
                        </span>
                        <span class="mt-1 block text-xs text-white/35">
                            {{ field.hint }}
                        </span>
                    </label>
                </div>
            </section>

            <!-- The final round: optional, so its absence is the default. -->
            <section class="mt-8 border-t border-white/10 pt-6">
                <div class="flex items-center justify-between">
                    <h2
                        class="text-sm font-medium tracking-widest text-white/50 uppercase"
                    >
                        Finaal
                    </h2>
                    <button
                        v-if="canEdit"
                        class="tap text-sm font-semibold text-villak-gold"
                        @click="
                            board.final
                                ? structural(() => api.clearFinal(id))
                                : structural(() =>
                                      api.setFinal(id, {
                                          category: '',
                                          question: '',
                                          answer: '',
                                      }),
                                  )
                        "
                    >
                        {{ board.final ? "Eemalda finaal" : "+ Lisa finaal" }}
                    </button>
                </div>

                <p v-if="!board.final" class="mt-3 text-sm text-white/40">
                    Finaalita mäng lõpeb viimase küsimusega.
                </p>

                <div
                    v-else
                    class="mt-3 space-y-3 rounded-2xl bg-villak-deep p-5"
                >
                    <input
                        :value="board.final.category"
                        :disabled="!canEdit"
                        placeholder="Kategooria"
                        maxlength="40"
                        class="w-full rounded-lg bg-white/5 px-3 py-2 placeholder:text-white/25 focus:ring-2 focus:ring-villak-gold focus:outline-none disabled:opacity-60"
                        @input="
                            onFinalInput(
                                'category',
                                ($event.target as HTMLInputElement).value,
                            )
                        "
                    />
                    <textarea
                        :value="board.final.question"
                        :disabled="!canEdit"
                        rows="2"
                        placeholder="Küsimus"
                        class="w-full rounded-lg bg-white/5 px-3 py-2 placeholder:text-white/25 focus:ring-2 focus:ring-villak-gold focus:outline-none disabled:opacity-60"
                        @input="
                            onFinalInput(
                                'question',
                                ($event.target as HTMLTextAreaElement).value,
                            )
                        "
                    ></textarea>
                    <textarea
                        :value="board.final.answer"
                        :disabled="!canEdit"
                        rows="2"
                        placeholder="Vastus"
                        class="w-full rounded-lg bg-white/5 px-3 py-2 placeholder:text-white/25 focus:ring-2 focus:ring-villak-gold focus:outline-none disabled:opacity-60"
                        @input="
                            onFinalInput(
                                'answer',
                                ($event.target as HTMLTextAreaElement).value,
                            )
                        "
                    ></textarea>
                </div>
            </section>

            <!-- Editing one clue at a time keeps the cells readable; inline
                 textareas in a 5x5 grid are unusable on anything but a desktop. -->
            <section
                v-if="selectedClue"
                class="mt-6 space-y-3 rounded-2xl bg-villak-deep p-5"
            >
                <div class="flex items-center gap-3">
                    <label class="text-sm text-white/50" for="clue-value"
                        >Väärtus</label
                    >
                    <input
                        id="clue-value"
                        type="number"
                        min="0"
                        step="100"
                        :value="selectedClue.value"
                        :disabled="!canEdit"
                        class="w-28 rounded-lg bg-white/5 px-3 py-2 font-mono focus:outline-none focus:ring-2 focus:ring-villak-gold disabled:opacity-60"
                        @input="
                            onValueInput(
                                selectedClue,
                                ($event.target as HTMLInputElement).value,
                            )
                        "
                    />
                    <button
                        class="tap ml-auto text-sm text-white/40 hover:text-white"
                        @click="selected = null"
                    >
                        Sulge
                    </button>
                </div>

                <div>
                    <label class="mb-1 block text-sm text-white/50" for="q"
                        >Küsimus</label
                    >
                    <textarea
                        id="q"
                        rows="3"
                        :value="selectedClue.question"
                        :disabled="!canEdit"
                        class="w-full rounded-lg bg-white/5 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-villak-gold disabled:opacity-60"
                        @input="
                            onClueInput(
                                selectedClue,
                                'question',
                                ($event.target as HTMLTextAreaElement).value,
                            )
                        "
                    ></textarea>
                </div>

                <div>
                    <label class="mb-1 block text-sm text-white/50" for="a"
                        >Vastus</label
                    >
                    <textarea
                        id="a"
                        rows="2"
                        :value="selectedClue.answer"
                        :disabled="!canEdit"
                        placeholder="Mis on …?"
                        class="w-full rounded-lg bg-white/5 px-3 py-2 placeholder:text-white/25 focus:outline-none focus:ring-2 focus:ring-villak-gold disabled:opacity-60"
                        @input="
                            onClueInput(
                                selectedClue,
                                'answer',
                                ($event.target as HTMLTextAreaElement).value,
                            )
                        "
                    ></textarea>
                </div>
            </section>
        </template>
    </main>
</template>
