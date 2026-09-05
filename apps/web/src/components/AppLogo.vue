<script setup lang="ts">
/**
 * The mark is a board tile: a blue square with a gold letter, matching the
 * clue tiles it sits above. No image asset, so it stays crisp at any size and
 * costs no extra request.
 */
</script>

<template>
    <RouterLink
        to="/"
        class="tap group inline-flex items-center gap-2"
        aria-label="Kuldvillak — avaleht"
    >
        <span
            class="flex size-8 items-center justify-center rounded-lg bg-villak-tile text-lg leading-none font-black text-villak-gold transition group-hover:bg-villak-tile-hover"
            aria-hidden="true"
            >K</span
        >
        <span
            class="text-lg font-black tracking-tight text-villak-gold transition group-hover:text-white"
        >
            Kuldvillak
        </span>
    </RouterLink>
</template>
