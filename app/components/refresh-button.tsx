"use client";

import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";

// Runs a page's queries again, past the cache: a GET form to `?refresh=<value>`, so it works without JavaScript
// too. With JavaScript the page re-renders in place (the results and their figures update, announced by their
// aria-live regions) and the button says "Refreshing…" meanwhile. The server decides what a refresh may do
// (lib/cache.mjs: at most one forced query per key every few seconds, shared with any query already running).
export default function RefreshButton({ path, value, label, describedBy }: {
  path: string;
  value: string;
  label: string;
  describedBy?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <form
      action={path}
      method="get"
      className="refresh-form"
      onSubmit={event => {
        event.preventDefault();
        startTransition(() => router.push(`${path}?refresh=${encodeURIComponent(value)}`, { scroll: false }));
      }}
    >
      <input type="hidden" name="refresh" value={value} />
      <button type="submit" className="button button-secondary button-small" disabled={pending} aria-busy={pending} aria-describedby={describedBy}>
        {pending ? "Refreshing…" : label}
      </button>
    </form>
  );
}

// After a refresh, take `refresh` out of the address so reloading or bookmarking the page doesn't ask for another
// one. Next.js keeps its router in step with history.replaceState. `render` changes with every server render, so
// a second refresh on the same page runs this again.
export function ForgetRefreshParam({ render }: { render: number }) {
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("refresh")) return;
    url.searchParams.delete("refresh");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, [render]);
  return null;
}
