/** Browser half of error reporting: the names the app already calls. All of it is in lib/obs/report/client.ts. Inert unless NEXT_PUBLIC_LEAN_ERROR_FALLBACK=1 at build time. */
export { noteError as reportClientError, installReporter as installClientErrorReporter, notePress } from "./report/client";
