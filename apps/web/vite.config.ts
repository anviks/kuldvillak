import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
    plugins: [vue(), tailwindcss()],
    resolve: {
        alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    },
    server: {
        // Listen on all interfaces so phones can reach the dev server.
        host: true,
        // Vite blocks requests carrying an unrecognised Host header. Tailscale
        // MagicDNS names end in .ts.net, and serving over one of those is what
        // gives the phone HTTPS -- and therefore a secure context, which the
        // Screen Wake Lock API in PlayView requires.
        allowedHosts: [".ts.net"],
        proxy: {
            "/api": {
                target: "http://localhost:3000",
                changeOrigin: true,
            },
            "/socket.io": {
                target: "http://localhost:3000",
                ws: true,
                changeOrigin: true,
            },
            "/health": { target: "http://localhost:3000", changeOrigin: true },
        },
    },
});
