<script setup lang="ts">
import { ref } from "vue";
import { useRouter } from "vue-router";
import { normalizeRoomCode, ROOM_CODE_LENGTH } from "@kuldvillak/shared";
import { createRoom } from "../socket";
import { saveHostToken } from "../identity";

const router = useRouter();
const code = ref("");
const busy = ref(false);
const error = ref<string | null>(null);

async function host() {
    busy.value = true;
    error.value = null;
    const res = await createRoom();
    busy.value = false;
    if (!res.ok) {
        error.value = res.error;
        return;
    }
    saveHostToken(res.code, res.hostToken);
    router.push(`/host/${res.code}`);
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
        class="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-10 px-6"
    >
        <header class="text-center">
            <h1 class="text-5xl font-black tracking-tight text-villak-gold">
                Kuldvillak
            </h1>
            <p class="mt-2 text-white/60">Telefonid on nupud.</p>
        </header>

        <section class="space-y-3">
            <button
                class="tap w-full rounded-2xl bg-villak-tile px-6 py-5 text-xl font-bold shadow-lg transition active:scale-[0.98] hover:bg-villak-tile-hover disabled:opacity-50"
                :disabled="busy"
                @click="host"
            >
                {{ busy ? "Loon mängu…" : "Alusta uut mängu" }}
            </button>
        </section>

        <section class="space-y-3">
            <label class="block text-sm font-medium text-white/60" for="code">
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
            <p v-if="error" class="text-sm text-red-400">{{ error }}</p>
        </section>
    </main>
</template>
