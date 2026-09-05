<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, watch } from "vue";
import QrcodeVue from "qrcode.vue";
import { useGameStore } from "../stores/game";
import { socket, watchRoom } from "../socket";

/** The shared screen: read-only, never sends anything but `watchRoom`. */
const props = defineProps<{ code: string }>();
const game = useGameStore();

const joinUrl = computed(() => `${location.origin}/play/${props.code}`);
const columns = computed(() => game.state?.categories.length ?? 0);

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
                <p class="text-xl uppercase tracking-widest text-white/50">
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

            <!-- Clue on screen -->
            <section
                v-else-if="game.state.activeClue"
                class="flex flex-1 flex-col items-center justify-center text-center"
            >
                <p class="text-2xl uppercase tracking-widest text-white/40">
                    {{ game.state.activeClue.categoryTitle }} —
                    {{ game.state.activeClue.value }}
                </p>
                <p class="mt-10 max-w-5xl text-6xl leading-tight font-bold">
                    {{ game.state.activeClue.question }}
                </p>
                <p
                    v-if="game.state.activeClue.answer"
                    class="mt-10 max-w-5xl border-t border-white/15 pt-8 text-5xl leading-tight font-bold text-villak-gold"
                >
                    {{ game.state.activeClue.answer }}
                </p>
                <p
                    v-if="game.lockedPlayer"
                    class="mt-14 rounded-2xl bg-villak-gold px-12 py-6 text-5xl font-black text-villak-ink"
                >
                    {{ game.lockedPlayer.name }}
                </p>
            </section>

            <!-- Board -->
            <section v-else class="flex flex-1 flex-col">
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
                            class="flex items-center justify-center rounded-lg text-5xl font-black"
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
            </section>

            <!-- Scores -->
            <footer
                v-if="game.phase !== 'lobby'"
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
