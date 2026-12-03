// Core Web Vitals from signed-in visitors' browsers (app/components/web-vitals.tsx), recorded as Prometheus
// histograms for GizmoData Cloud's Monitoring tab (lib/metrics.mjs). One small JSON object per request:
// { "name": "LCP", "value": 1234.5 } (milliseconds; CLS is a score). Unknown names are refused and values clamped.
import { currentSession } from "@/lib/session";
import { MAX_VITAL_BODY_BYTES, parseVital, recordVital } from "@/lib/metrics.mjs";
import { readLimitedText } from "@/lib/limited-body.mjs";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const { session } = await currentSession();
  if (!session) return new Response(null, { status: 401 });
  const text = await readLimitedText(request, MAX_VITAL_BODY_BYTES);
  if (text === null) return new Response(null, { status: 413 });
  let report: unknown;
  try {
    report = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400 });
  }
  const vital = parseVital(report);
  if (!vital.ok) return new Response(null, { status: 400 });
  recordVital(vital);
  return new Response(null, { status: 204 });
}
