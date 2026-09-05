<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useClipboard, useEventListener } from "@vueuse/core";
import { useRoute, useRouter } from "vue-router";
import type { Board, Clue } from "@kuldvillak/shared";
import * as api from "../api";
import { useAutosave } from "../composables/useAutosave";
import {
    rememberBoard,
    storedToken,
    updateStoredTitle,
} from "../stored-boards";
import { createRoom } from "../socket";
import { saveHostToken } from "../identity";

const props = defineProps<{ id: string }>();
const route = useRoute();
const router = useRouter();

const board = ref<Board | null>(null);
const token = ref<string | null>(null);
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
const selected = ref<{ category: number; row: number } | null>(null);
// `copied` flips back on its own after copiedDuring, so no manual timer.
const {
    copy,
    copied,
    isSupported: clipboardSupported,
} = useClipboard({ copiedDuring: 2000 });

const canEdit = computed(() => token.value !== null);
const rowCount = computed(() => board.value?.categories[0]?.clues.length ?? 0);
const selectedClue = computed<Clue | null>(() => {
    if (!board.value || !selected.value) return null;
    return (
        board.value.categories[selected.value.category]?.clues[
            selected.value.row
        ] ?? null
    );
});

const editLink = computed(() =>
    token.value
        ? `${location.origin}/boards/${props.id}/edit?k=${token.value}`
        : "",
);

/**
 * Structural changes replace the local board wholesale, so any queued text
 * edit must land first or it would be discarded by the incoming snapshot.
 */
async function structural(op: () => Promise<Board>) {
    const updated = await immediate(op);
    if (updated) board.value = updated;
}

onMounted(async () => {
    // A ?k= link is how an author moves editing rights to another browser.
    const fromLink = route.query.k;
    token.value =
        (typeof fromLink === "string" ? fromLink : null) ??
        storedToken(props.id);

    try {
        board.value = await api.fetchBoard(props.id);
    } catch (error) {
        problem.value =
            error instanceof api.ApiError && error.status === 404
                ? "Tabelit ei leitud"
                : "Tabeli laadimine ebaõnnestus";
        return;
    }

    if (token.value) {
        rememberBoard({
            id: props.id,
            editToken: token.value,
            title: board.value.title,
        });
    }
});

// A queued edit that has not fired yet would be lost on navigation.
onBeforeUnmount(flush);

// Auto-removed on unmount, so the listener cannot outlive the view.
useEventListener(window, "beforeunload", (event: BeforeUnloadEvent) => {
    if (hasPending()) event.preventDefault();
});

function onTitleInput(value: string) {
    if (!board.value || !token.value) return;
    board.value.title = value;
    updateStoredTitle(props.id, value);
    const trimmed = value.trim();
    if (!trimmed) {
        // The server rejects an empty title, so nothing can be sent yet --
        // but the label must not go on claiming the board is saved.
        markDirty();
        return;
    }
    queue("board:title", () =>
        api.renameBoard(props.id, token.value!, trimmed),
    );
}

function onCategoryInput(categoryId: string, value: string, index: number) {
    if (!board.value || !token.value) return;
    board.value.categories[index]!.title = value;
    queue(`category:${categoryId}`, () =>
        api.renameCategory(props.id, token.value!, categoryId, value),
    );
}

function onClueInput(clue: Clue, field: "question" | "answer", value: string) {
    if (!token.value) return;
    clue[field] = value;
    queue(`clue:${clue.id}:${field}`, () =>
        api.updateClue(props.id, token.value!, clue.id, { [field]: value }),
    );
}

function onValueInput(clue: Clue, raw: string) {
    if (!token.value) return;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0) return;
    clue.value = value;
    queue(`clue:${clue.id}:value`, () =>
        api.updateClue(props.id, token.value!, clue.id, { value }),
    );
}

async function copyEditLink() {
    if (!clipboardSupported.value) {
        problem.value = "Kopeerimine ebaõnnestus — kopeeri link käsitsi";
        return;
    }
    await copy(editLink.value);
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
                    v-if="canEdit"
                    class="tap rounded-xl border border-white/15 px-4 py-3 text-sm text-white/70 hover:bg-white/5"
                    @click="copyEditLink"
                >
                    {{ copied ? "Kopeeritud ✓" : "Kopeeri muutmislink" }}
                </button>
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
                Sul pole selle tabeli muutmisõigust — saad seda ainult vaadata.
                Muutmiseks ava link, mis sisaldab võtit.
            </p>

            <!-- Grid: a narrow gutter for row controls, then one column per category. -->
            <div
                class="grid gap-2 overflow-x-auto"
                :style="{
                    gridTemplateColumns: `2rem repeat(${board.categories.length}, minmax(9rem, 1fr))`,
                }"
            >
                <div></div>
                <div
                    v-for="(category, ci) in board.categories"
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
                        v-if="canEdit && board.categories.length > 1"
                        title="Kustuta kategooria"
                        class="tap rounded px-1 text-white/30 hover:text-red-400"
                        @click="
                            structural(() =>
                                api.deleteCategory(id, token!, category.id),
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
                            structural(() => api.deleteRow(id, token!, row - 1))
                        "
                    >
                        ×
                    </button>
                    <div v-else></div>

                    <button
                        v-for="(category, ci) in board.categories"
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
                    @click="structural(() => api.addCategory(id, token!))"
                >
                    + Kategooria
                </button>
                <button
                    class="tap rounded-lg border border-white/15 px-4 py-2 text-sm text-white/70 hover:bg-white/5"
                    @click="structural(() => api.addRow(id, token!))"
                >
                    + Rida
                </button>
            </div>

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
