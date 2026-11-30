// Readiness and liveness for the platform's probes. Never touches the database or the mounted files, so a
// database outage or a credential reset never restarts the app.
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ status: "ok" });
}
