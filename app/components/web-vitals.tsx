"use client";

import { useReportWebVitals } from "next/web-vitals";

// Sends this browser's Core Web Vitals to the app (app/api/vitals/route.ts), which records them for GizmoData
// Cloud's Monitoring tab. Only the name and value leave the browser: no URL, no page, nothing about the visitor.
// Mounted in the root layout for signed-in visitors only (the endpoint refuses anyone else).
const REPORTED = new Set(["TTFB", "FCP", "LCP", "INP", "CLS"]);

// Defined outside the component, so the hook registers it once (a new function each render would re-register).
function report(metric: { name: string; value: number }) {
  if (!REPORTED.has(metric.name)) return;
  const body = JSON.stringify({ name: metric.name, value: metric.value });
  // sendBeacon survives the page being closed or hidden; it carries the session cookie (same origin).
  if (!navigator.sendBeacon?.("/api/vitals", body)) {
    fetch("/api/vitals", { method: "POST", body, keepalive: true, credentials: "same-origin" }).catch(() => {});
  }
}

export default function WebVitals() {
  useReportWebVitals(report);
  return null;
}
