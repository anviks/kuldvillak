import { createRouter, createWebHistory } from "vue-router";
import { canonicalCodeRedirect } from "./router-guards";

export const router = createRouter({
    history: createWebHistory(),
    routes: [
        {
            path: "/",
            name: "home",
            component: () => import("./views/HomeView.vue"),
        },
        {
            path: "/host/:code",
            name: "host",
            component: () => import("./views/HostView.vue"),
            props: true,
        },
        {
            path: "/boards/:id/edit",
            name: "board-editor",
            component: () => import("./views/BoardEditorView.vue"),
            props: true,
        },
        {
            path: "/screen/:code",
            name: "screen",
            component: () => import("./views/BoardView.vue"),
            props: true,
        },
        {
            path: "/play/:code",
            name: "play",
            component: () => import("./views/PlayView.vue"),
            props: true,
        },
    ],
});

router.beforeEach(canonicalCodeRedirect);
