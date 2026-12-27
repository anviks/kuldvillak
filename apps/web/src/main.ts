import { createApp } from "vue";
import { createPinia } from "pinia";
import * as Sentry from "@sentry/vue";
import App from "./App.vue";
import { router } from "./router";
import "./style.css";

const app = createApp(App);
Sentry.init({
    app,
    // Public by design. Hardcoded because the Docker build never sees .env.
    dsn: "https://d2d8be31e521fccf7c109eeabf5d72a7@o4512673959706624.ingest.de.sentry.io/4512674007154768",
    enabled: import.meta.env.PROD,
});
app.use(createPinia()).use(router).mount("#app");
