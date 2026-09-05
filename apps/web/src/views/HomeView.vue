<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import {
    normalizeRoomCode,
    ROOM_CODE_LENGTH,
    type StoredBoard,
} from "@kuldvillak/shared";
import * as api from "../api";
import { forgetBoard, listStoredBoards, rememberBoard } from "../stored-boards";
import { createRoom } from "../socket";
import { saveHostToken } from "../identity";

const router = useRouter();
const code = ref("");
const busy = ref(false);
const error = ref<string | null>(null);
const boards = ref<StoredBoard[]>([]);

onMounted(() => {
    boards.value = listStoredBoards();
});

async function newBoard() {
    busy.value = true;
    error.value = null;
    try {
        const { board, editToken } = await api.createBoard();
        rememberBoard({ id: board.id, editToken, title: board.title });
        router.push(`/boards/${board.id}/edit`);
    } catch (e) {
        // Carry the server's reason through: a bare failure message hides
        // whether this was a 404, a 403 or the API being unreachable.
        error.value =
            e instanceof api.ApiError
                ? `Tabeli loomine ebaõnnestus (${e.status}): ${e.message}`
                : "Tabeli loomine ebaõnnestus — server ei vasta";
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

function remove(boardId: string) {
    // Only forgets it locally; the board itself stays on the server, still
    // reachable by anyone holding its link.
    forgetBoard(boardId);
    boards.value = listStoredBoards();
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

        <section class="space-y-3">
            <div class="flex items-baseline justify-between">
                <h2
                    class="text-sm font-medium tracking-widest text-white/50 uppercase"
                >
                    Minu tabelid
                </h2>
                <button
                    class="tap text-sm font-semibold text-villak-gold disabled:opacity-40"
                    :disabled="busy"
                    @click="newBoard"
                >
                    + Uus tabel
                </button>
            </div>

            <p
                v-if="!boards.length"
                class="rounded-xl bg-white/5 px-4 py-6 text-center text-white/40"
            >
                Sul pole veel tabeleid. Loo uus või ava saadud muutmislink.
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
                        title="Eemalda nimekirjast"
                        class="tap px-1 text-white/25 hover:text-red-400"
                        @click="remove(board.id)"
                    >
                        ×
                    </button>
                </li>
            </ul>
        </section>

        <section class="space-y-3 border-t border-white/10 pt-6">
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

        <p v-if="error" class="text-center text-sm text-red-400">{{ error }}</p>
    </main>
</template>
