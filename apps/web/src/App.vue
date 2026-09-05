<script setup lang="ts">
import { computed } from "vue";
import { useRoute } from "vue-router";
import AppLogo from "./components/AppLogo.vue";
import { useGameStore } from "./stores/game";

const game = useGameStore();
const route = useRoute();

/*
 * Deliberately absent from three routes:
 *   play   - the buzzer must own the whole screen, and a stray tap on a link
 *            would drop the player out of the game mid-clue
 *   screen - the projector is a display, not something anyone navigates
 *   home   - it already carries the wordmark as its heading
 */
const showLogo = computed(
    () => !["home", "play", "screen"].includes(String(route.name)),
);
</script>

<template>
    <div class="min-h-full">
        <!-- Reconnection is routine on phones, so surface it rather than freezing silently. -->
        <Transition
            enter-active-class="transition duration-200"
            leave-active-class="transition duration-200"
            enter-from-class="-translate-y-full"
            leave-to-class="-translate-y-full"
        >
            <div
                v-if="!game.connected"
                class="fixed inset-x-0 top-0 z-50 bg-amber-500 px-4 py-2 text-center text-sm font-semibold text-black"
            >
                Ühendus katkes — taasühendan…
            </div>
        </Transition>

        <header v-if="showLogo" class="px-4 pt-4">
            <AppLogo />
        </header>

        <RouterView />
    </div>
</template>
