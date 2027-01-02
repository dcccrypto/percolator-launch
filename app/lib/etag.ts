/**
 * A validator for an answer that a page's headers have the browser fetch ahead: WebKit keeps an answer in its store only when it has one, and the <head> script then takes it from there
 * instead of asking again (lib/engine/snapshot.ts). The same body, the same word.
 */
import { createHash } from "node:crypto";

export const etagOf = (body: unknown): string => `"${createHash("sha1").update(JSON.stringify(body)).digest("base64url")}"`;
