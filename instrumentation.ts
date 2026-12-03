// Runs once when the server starts (register) and for every error thrown while serving a request (onRequestError).
// See lib/metrics.mjs and README "Metrics".
import type { Instrumentation } from "next";

export async function register() {
  // The metrics listener needs Node's http server: only in the Node.js runtime, never the Edge one.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startMetricsServer } = await import("./lib/metrics.mjs");
    startMetricsServer();
  }
}

// Counts the error by route pattern (/notes/[id], never a URL). Next.js still logs the error as it always does.
export const onRequestError: Instrumentation.onRequestError = async (_error, _request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { recordServerError } = await import("./lib/metrics.mjs");
  recordServerError(context);
};
