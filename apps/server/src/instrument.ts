import * as Sentry from "@sentry/node";

// Without SENTRY_DSN nothing is sent, which keeps dev and tests quiet.
Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV,
    // Sentry's default only logs an unhandled rejection; strict keeps Node's exit.
    integrations: [Sentry.onUnhandledRejectionIntegration({ mode: "strict" })],
});
