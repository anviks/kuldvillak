<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
    normalizeRoomCode,
    ROOM_CODE_LENGTH,
    type BoardSummary,
} from "@kuldvillak/shared";
import * as api from "../api";
import { createRoom } from "../socket";
import { saveHostToken } from "../identity";

const router = useRouter();
const route = useRoute();
const code = ref("");
const busy = ref(false);
const error = ref<string | null>(null);
const boards = ref<BoardSummary[]>([]);
const sample = ref<BoardSummary | null>(null);
const email = ref<string | null>(null);
const signedOut = ref(false);
const loading = ref(true);

function handle(e: unknown, fallback: string) {
    if (e instanceof api.ApiError && e.isUnauthenticated) {
        signedOut.value = true;
        return;
    }
    error.value = e instanceof api.ApiError ? e.message : fallback;
}

async function load() {
    loading.value = true;
    try {
        const [me, mine, ready] = await Promise.all([
            api.fetchMe(),
            api.listBoards(),
            api.fetchSample(),
        ]);
        email.value = me.email;
        boards.value = mine;
        sample.value = ready;
        signedOut.value = false;
    } catch (e) {
        handle(e, "Tabelite laadimine ebaõnnestus");
    } finally {
        loading.value = false;
    }
}

/**
 * Why a sign-in did not happen. The provider sends the browser back here
 * rather than to a dead end, so the reason has to be readable from the URL.
 */
const authProblem = computed(() => {
    switch (route.query.auth) {
        case "notallowed":
            return "See konto ei ole lubatud. Küsi ligipääsu serveri omanikult.";
        case "cancelled":
            return "Sisselogimine katkestati.";
        case "unconfigured":
            return "Sisselogimine pole serveris seadistatud.";
        case "failed":
            return "Sisselogimine ebaõnnestus. Proovi uuesti.";
        default:
            return null;
    }
});

async function signOut() {
    busy.value = true;
    try {
        await api.logout();
        // Reloading rather than clearing local state: everything on this
        // screen came from the session that has just stopped existing.
        location.assign("/");
    } finally {
        busy.value = false;
    }
}

onMounted(load);

async function newBoard() {
    busy.value = true;
    error.value = null;
    try {
        const board = await api.createBoard();
        router.push(`/boards/${board.id}/edit`);
    } catch (e) {
        handle(e, "Tabeli loomine ebaõnnestus");
    } finally {
        busy.value = false;
    }
}

async function host(boardId: string) {
    busy.value = true;
    error.value = null;
    const res = await createRoom(boardId);
    busy.value = false;
    if (!res.ok) {
        error.value = res.error;
        return;
    }
    saveHostToken(res.code, res.hostToken);
    router.push(`/host/${res.code}`);
}

async function remove(board: BoardSummary) {
    if (!confirm(`Kustutada "${board.title}"? Seda ei saa tagasi võtta.`)) {
        return;
    }
    try {
        await api.deleteBoard(board.id);
        boards.value = boards.value.filter((b) => b.id !== board.id);
    } catch (e) {
        handle(e, "Kustutamine ebaõnnestus");
    }
}

function join() {
    const normalized = normalizeRoomCode(code.value);
    if (normalized.length !== ROOM_CODE_LENGTH) {
        error.value = "Sisesta neljatäheline kood";
        return;
    }
    router.push(`/play/${normalized}`);
}
</script>

<template>
    <main
        class="mx-auto flex min-h-screen max-w-lg flex-col justify-center gap-8 px-6 py-10"
    >
        <header class="text-center">
            <h1 class="text-5xl font-black tracking-tight text-villak-gold">
                Kuldvillak
            </h1>
            <p class="mt-2 text-white/60">Telefonid on nupud.</p>
        </header>

        <!-- Joining never needs an account, so this section comes first and
             stays usable whatever the sign-in state is. -->
        <section class="space-y-3">
            <label
                class="block text-sm font-medium tracking-widest text-white/50 uppercase"
                for="code"
            >
                Liitu mänguga
            </label>
            <div class="flex gap-2">
                <input
                    id="code"
                    v-model="code"
                    autocapitalize="characters"
                    autocomplete="off"
                    maxlength="4"
                    placeholder="KOOD"
                    class="w-full rounded-xl border border-white/15 bg-white/5 px-4 py-4 text-center text-2xl font-bold tracking-[0.4em] uppercase placeholder:tracking-normal placeholder:text-white/25 focus:border-villak-gold focus:outline-none"
                    @keyup.enter="join"
                />
                <button
                    class="tap rounded-xl bg-villak-gold px-6 font-bold text-villak-ink transition active:scale-95"
                    @click="join"
                >
                    Mine
                </button>
            </div>
        </section>

        <section class="space-y-3 border-t border-white/10 pt-6">
            <div class="flex items-baseline justify-between">
                <h2
                    class="text-sm font-medium tracking-widest text-white/50 uppercase"
                >
                    Minu tabelid
                </h2>
                <button
                    v-if="!signedOut"
                    class="tap text-sm font-semibold text-villak-gold disabled:opacity-40"
                    :disabled="busy"
                    @click="newBoard"
                >
                    + Uus tabel
                </button>
            </div>

            <div
                v-if="signedOut"
                class="space-y-3 rounded-xl bg-white/5 px-4 py-6 text-center"
            >
                <p class="text-white/60">
                    Tabelite loomiseks ja mängu juhtimiseks logi sisse.
                </p>
                <!-- A link, not a fetch: the flow leaves for the identity
                     provider and returns as a redirect. -->
                <a
                    :href="api.signInUrl('/')"
                    class="tap inline-block rounded-xl bg-villak-gold px-6 py-3 font-bold text-villak-ink"
                >
                    Logi sisse
                </a>
            </div>

            <p
                v-else-if="loading"
                class="rounded-xl bg-white/5 px-4 py-6 text-center text-white/40"
            >
                Laadin…
            </p>

            <p
                v-else-if="!boards.length"
                class="rounded-xl bg-white/5 px-4 py-6 text-center text-white/40"
            >
                Sul pole veel tabeleid. Loo esimene.
            </p>

            <ul v-else class="space-y-2">
                <li
                    v-for="board in boards"
                    :key="board.id"
                    class="flex items-center gap-2 rounded-xl bg-white/5 px-4 py-3"
                >
                    <RouterLink
                        :to="`/boards/${board.id}/edit`"
                        class="min-w-0 flex-1 truncate font-semibold hover:text-villak-gold"
                    >
                        {{ board.title }}
                    </RouterLink>
                    <button
                        class="tap rounded-lg bg-villak-gold px-3 py-1.5 text-sm font-bold text-villak-ink disabled:opacity-40"
                        :disabled="busy"
                        @click="host(board.id)"
                    >
                        Alusta
                    </button>
                    <button
                        title="Kustuta tabel"
                        class="tap px-1 text-white/25 hover:text-red-400"
                        @click="remove(board)"
                    >
                        ×
                    </button>
                </li>
            </ul>

            <!-- Always offered, so the app is playable before anyone has
                 written a question. It belongs to nobody, so it appears in no
                 list and has to be surfaced deliberately. -->
            <div
                v-if="sample"
                class="flex items-center gap-2 rounded-xl border border-villak-gold/25 bg-villak-gold/5 px-4 py-3"
            >
                <div class="min-w-0 flex-1">
                    <p class="truncate font-semibold">{{ sample.title }}</p>
                    <p class="text-xs text-white/40">
                        Valmis mäng — {{ sample.categoryCount }} kategooriat
                    </p>
                </div>
                <button
                    class="tap rounded-lg bg-villak-gold px-3 py-1.5 text-sm font-bold text-villak-ink disabled:opacity-40"
                    :disabled="busy"
                    @click="host(sample.id)"
                >
                    Alusta
                </button>
            </div>

            <p
                v-if="email"
                class="flex items-center justify-end gap-3 text-xs text-white/30"
            >
                <span class="truncate">{{ email }}</span>
                <button
                    class="tap font-semibold text-white/50 underline hover:text-white"
                    :disabled="busy"
                    @click="signOut"
                >
                    Logi välja
                </button>
            </p>
        </section>

        <p
            v-if="authProblem"
            class="rounded-xl bg-red-500/15 px-4 py-3 text-center text-sm text-red-300"
        >
            {{ authProblem }}
        </p>
        <p v-if="error" class="text-center text-sm text-red-400">{{ error }}</p>

        <footer class="text-center text-xs text-white/25">
            <a href="/privacy.html" class="hover:text-white/50">Privaatsus</a>
            <span class="px-2">·</span>
            <a href="/terms.html" class="hover:text-white/50">Tingimused</a>
        </footer>
    </main>
</template>
