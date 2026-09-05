import { createRouter, createWebHistory } from "vue-router";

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
            path: "/board/:code",
            name: "board",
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
