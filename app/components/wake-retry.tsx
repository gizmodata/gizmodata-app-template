"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { MAX_WAKE_RETRIES, wakeRetryDelaySeconds } from "@/lib/query-stats.mjs";

// Shown while the database is waking up (or stopped): re-renders the page after a growing wait (5 s, 10 s, ... 30 s),
// at most MAX_WAKE_RETRIES times, then leaves it to the Refresh button. A retry asks the server again; it is not a
// forced refresh, and every visitor's retries share one query per key in the pod (lib/cache.mjs). The component
// stays mounted, and keeps its count, for as long as the page still shows the database as waking.
export default function WakeRetry() {
  const router = useRouter();
  const [attempt, setAttempt] = useState(1);
  const [secondsLeft, setSecondsLeft] = useState(() => wakeRetryDelaySeconds(1));
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (secondsLeft === null || pending) return;
    if (secondsLeft > 0) {
      const timer = setTimeout(() => setSecondsLeft(secondsLeft - 1), 1000);
      return () => clearTimeout(timer);
    }
    // Time's up: re-render the page; once that has finished and the database is still waking, count the next wait.
    startTransition(() => router.refresh());
    const next = attempt + 1;
    setAttempt(next);
    setSecondsLeft(wakeRetryDelaySeconds(next));
  }, [secondsLeft, pending, attempt, router]);

  if (secondsLeft === null) {
    return (
      <p role="status">
        The database still isn&rsquo;t answering after {MAX_WAKE_RETRIES} tries. Press Refresh to try again, or check
        that its cluster is running in GizmoData Cloud.
      </p>
    );
  }
  return (
    <p role="status" className="muted small">
      {pending ? "Trying again…" : <>Trying again in <span aria-hidden="true">{secondsLeft} s</span><span className="visually-hidden">a few seconds</span> (try {attempt} of {MAX_WAKE_RETRIES}).</>}
    </p>
  );
}
