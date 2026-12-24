// The only parts of the SDK the browser uses, named so the bundler drops the rest: a dynamic import of "@sentry/nextjs" itself
// keeps every export (replay included, about 160 KB compressed).
export { captureException, captureRouterTransitionStart, init } from "@sentry/nextjs";
