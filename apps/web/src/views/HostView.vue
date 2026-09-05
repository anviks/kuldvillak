<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import QrcodeVue from "qrcode.vue";
import { useGameStore } from "../stores/game";
import { loadHostToken } from "../identity";
import {
    award,
    closeClue,
    hostRejoin,
    openClue,
    resetBuzzer,
    setControl,
    startGame,
} from "../socket";
import { socket } from "../socket";

const props = defineProps<{ code: string }>();
const game = useGameStore();
const problem = ref<string | null>(null);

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

onMounted(() => {
    attach();
    socket.on("connect", attach);
});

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

            <!-- Board -->
            <section v-else-if="game.phase === 'board'" class="space-y-2">
                <p
                    v-if="!game.state.control && game.players.length"
                    class="rounded-lg bg-white/5 px-4 py-3 text-white/60"
                >
                    Kes alustab? Vali allolevast nimekirjast mängija.
                </p>
                <p v-else-if="game.controlPlayer" class="text-white/60">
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
                            :class="
                                category.clues[row - 1]?.used
                                    ? 'cursor-default bg-white/5 text-white/15'
                                    : 'bg-villak-tile text-villak-gold hover:bg-villak-tile-hover active:scale-95'
                            "
                            :disabled="category.clues[row - 1]?.used"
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
                <p v-else class="text-lg text-white/50">
                    Nupud on aktiivsed — ootan vastajat…
                </p>

                <div class="flex gap-3">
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
            <section class="mt-8 border-t border-white/10 pt-5">
                <p class="mb-2 text-xs tracking-widest text-white/30 uppercase">
                    Klõpsa mängijal, et anda talle valimisõigus
                </p>
                <ul class="flex flex-wrap gap-3">
                    <li
                        v-for="player in game.players"
                        :key="player.id"
                        role="button"
                        tabindex="0"
                        class="tap flex cursor-pointer items-center gap-3 rounded-xl bg-white/5 px-4 py-3 transition hover:bg-white/10"
                        :class="{
                            'opacity-40': !player.connected,
                            'ring-2 ring-villak-gold':
                                player.id === game.state.control,
                        }"
                        @click="run(() => setControl(player.id))"
                        @keyup.enter="run(() => setControl(player.id))"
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
        </template>
    </main>
</template>
