import type { ReactNode } from "react";
import type { databaseFailure } from "@/lib/database-errors.mjs";
import RefreshButton from "./refresh-button";
import WakeRetry from "./wake-retry";

type Failure = ReturnType<typeof databaseFailure>;

// A failed read, explained by what it means (lib/database-errors.mjs), never by the driver's message.
// `notReadableHint` (the children) is shown only when the app may not read what it asked for.
export default function DatabaseProblem({ id, failure, what, children }: {
  id: string;
  failure: Failure;
  what: string;
  children: ReactNode;
}) {
  switch (failure.kind) {
    case "waking":
      return <p id={id} role="status" className="muted">Waiting for the database to wake up.</p>;
    case "not-readable":
      return (
        <p id={id} role="alert" className="error">
          {what} could not run: the app&rsquo;s database user may not read it (or it doesn&rsquo;t exist). {children}
        </p>
      );
    case "credentials":
      return (
        <p id={id} role="alert" className="error">
          {what} could not run: the database refused the app&rsquo;s credentials. If they were just reset, the new
          ones arrive within a minute or two; press Refresh then.
        </p>
      );
    default:
      return (
        <p id={id} role="alert" className="error">
          {what} could not run. {failure.message} Press Refresh to try again.
        </p>
      );
  }
}

// One banner per page while the database is stopped or starting: Hardcharger clusters with auto-resume start on
// the first sign-in, which takes from tens of seconds to a couple of minutes.
export function WakingBanner({ path }: { path: string }) {
  return (
    <section className="card waking" aria-labelledby="waking-title">
      <h2 id="waking-title">The database is waking up (or stopped)</h2>
      <p>
        Its Hardcharger cluster isn&rsquo;t answering yet. A stopped cluster with auto-resume starts when the app signs
        in, which can take from tens of seconds to a couple of minutes. This page will retry on its own.
      </p>
      <div className="waking-actions">
        <WakeRetry />
        <RefreshButton path={path} value="all" label="Refresh now" />
      </div>
    </section>
  );
}
