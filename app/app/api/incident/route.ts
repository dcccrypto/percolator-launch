/**
 * GET /api/incident (v22dev item 15): the runtime incident banner and opens-pause, switchable WITHOUT a redeploy.
 *
 * The server env INCIDENT_CONFIG_URL (https only) points at a small JSON document the operators can edit anywhere
 * (a gist, a bucket object, a raw file in an ops repo):
 *   { "active": true, "message": "Price feed delayed; new positions paused.", "pauseOpens": true }
 * Editing that JSON flips the banner (and the opens/deposits pause; exits are never paused) on the next browser poll
 * (components/layout/MaintenanceBanner.tsx, every 60 s; this response is CDN-cached for 30 s). Unset env, a bad URL, an
 * unreachable source or malformed JSON all read as "no runtime incident"; the build-time NEXT_PUBLIC_MAINTENANCE* config
 * still applies. Nothing secret is served: the parsed fields only, never the URL.
 */
import { incidentSourceUrl, readIncident } from "@/lib/incident-source";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const incident = await readIncident(incidentSourceUrl(process.env));
  return Response.json(incident, {
    status: 200,
    headers: {
      "Cache-Control": "public, max-age=0, s-maxage=30, stale-while-revalidate=30",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
