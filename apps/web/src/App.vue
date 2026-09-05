<script setup lang="ts">
import { useGameStore } from "./stores/game";

const game = useGameStore();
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

        <RouterView />
    </div>
</template>
