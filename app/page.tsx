import { Suspense } from "react";
import { APP_TITLE } from "@/lib/app-info.mjs";
import { cached } from "@/lib/cache.mjs";
import { timedQueryRows } from "@/lib/hardcharger.mjs";
import { describePage, describeResult, MIN_REFRESH_INTERVAL_MS, refreshRequest, type QueryTiming } from "@/lib/query-stats.mjs";
import { readDatabaseConfig } from "@/lib/runtime-config.mjs";
import { sampleQueries } from "@/lib/sample-queries.mjs";
import { currentSession, databaseFailure, describeDatabaseError } from "@/lib/session";
import ConfigProblem from "./components/config-problem";
import DatabaseProblem, { WakingBanner } from "./components/database-problem";
import RefreshButton, { ForgetRefreshParam } from "./components/refresh-button";
import SignIn from "./components/sign-in";

// The TPC-H sample never changes, so a result stays fresh for five minutes and is then served stale for up to an
// hour while one background query refreshes it (lib/cache.mjs). A Refresh button queries again at once, at most
// once every MIN_REFRESH_INTERVAL_MS per query in this pod.
const SAMPLE_TTL_MS = 5 * 60 * 1000;
const SAMPLE_STALE_MS = 60 * 60 * 1000;

type Row = Record<string, string | number | null>;
type Loaded = { rows: Row[]; timing: QueryTiming };
type Result =
  | { ok: true; rows: Row[]; timing: QueryTiming; fromCache: boolean; refreshThrottled: boolean }
  | { ok: false; failure: ReturnType<typeof databaseFailure> };

export default async function Home({ searchParams }: { searchParams: Promise<{ refresh?: string | string[] }> }) {
  // Authenticate before reading any configuration or opening a connection.
  const { session, configError } = await currentSession();
  if (configError) return <ConfigProblem message={configError} />;
  if (!session?.user) return <SignIn title={APP_TITLE} />;

  let database;
  try {
    database = readDatabaseConfig();
  } catch (error) {
    return <ConfigProblem message={describeDatabaseError(error)} />;
  }
  const queries = sampleQueries(database);
  const refresh = refreshRequest((await searchParams).refresh, queries.map(query => query.id));
  const requestedAt = Date.now();
  const started = performance.now();
  // Start every query now, but don't wait for them: the page's frame goes to the browser at once and each card
  // streams in when its query answers (React Suspense). A stopped cluster never holds the first paint.
  const pending: Promise<Result>[] = queries.map(async ({ id, sql }): Promise<Result> => {
    try {
      // The key holds everything that changes the answer: the query and where it reads from.
      const loaded = await cached<Loaded>({
        key: `sample:${id}:${database.catalog}.${database.sampleSchema}`,
        ttlMs: SAMPLE_TTL_MS,
        staleMs: SAMPLE_STALE_MS,
        force: refresh.has(id),
        minForceIntervalMs: MIN_REFRESH_INTERVAL_MS,
        load: async () => {
          const { rows, timing } = await timedQueryRows(sql);
          return { rows: rows as Row[], timing };
        },
      });
      const fromCache = loaded.timing.queriedAt < requestedAt;
      return { ok: true, ...loaded, fromCache, refreshThrottled: fromCache && refresh.has(id) };
    } catch (error) {
      // Driver errors may hold SQL or connection details: log and show only the code.
      const failure = databaseFailure(error);
      console.error(`[home] ${id} failed: ${failure.message}`);
      return { ok: false, failure };
    }
  });
  const all = Promise.all(pending).then(results => ({ results, elapsedMs: performance.now() - started }));

  return (
    <>
      {refresh.size > 0 ? <ForgetRefreshParam render={requestedAt} /> : null}
      <section className="intro">
        <h1>Welcome, {session.user.name ?? session.user.email}</h1>
        <p className="muted">
          This app reads the TPC-H sample in <code>{database.catalog}.{database.sampleSchema}</code> on its
          Hardcharger cluster, signed in as <code>{database.username}</code>. Its own tables go in{" "}
          <code>{database.catalog}.{database.schema}</code>: see <a href="/notes">Notes</a>.
        </p>
        <div className="page-stats">
          <p id="page-stats" className="muted small" aria-live="polite">
            <Suspense fallback={<>Running {queries.length} queries…</>}>
              <PageStats all={all} />
            </Suspense>
          </p>
          <RefreshButton path="/" value="all" label="Refresh all" describedBy="page-stats" />
        </div>
      </section>
      <Suspense fallback={null}>
        <WakingIfAny all={all} path="/" />
      </Suspense>
      {queries.map((query, index) => {
        const statsId = `stats-${query.id}`;
        return (
          <section key={query.id} className="card" aria-labelledby={`title-${query.id}`}>
            <div className="card-header">
              <h2 id={`title-${query.id}`}>{query.title}</h2>
              <RefreshButton path="/" value={query.id} label="Refresh" describedBy={statsId} />
            </div>
            <p className="muted">{query.description}</p>
            <Suspense fallback={<CardLoading id={statsId} />}>
              <CardResult id={statsId} result={pending[index]} requestedAt={requestedAt} database={database} />
            </Suspense>
            <details>
              <summary>SQL</summary>
              <pre><code>{query.sql}</code></pre>
            </details>
          </section>
        );
      })}
    </>
  );
}

type Database = ReturnType<typeof readDatabaseConfig>;

async function PageStats({ all }: { all: Promise<{ results: Result[]; elapsedMs: number }> }) {
  const { results, elapsedMs } = await all;
  return <>{describePage(results.map(result => ({ failed: !result.ok, fromCache: result.ok && result.fromCache })), elapsedMs)}</>;
}

async function WakingIfAny({ all, path }: { all: Promise<{ results: Result[] }>; path: string }) {
  const { results } = await all;
  return results.some(result => !result.ok && result.failure.kind === "waking") ? <WakingBanner path={path} /> : null;
}

// Shown while a card's query runs. Without JavaScript the streamed result can't replace it, so say so.
function CardLoading({ id }: { id: string }) {
  return (
    <div className="card-loading" role="status">
      <p id={id} className="muted">Loading…</p>
      <noscript><p className="muted small">Results stream in with JavaScript. Turn it on to see them.</p></noscript>
    </div>
  );
}

async function CardResult({ id, result: pending, requestedAt, database }: {
  id: string;
  result: Promise<Result>;
  requestedAt: number;
  database: Database;
}) {
  const result = await pending;
  if (!result.ok) {
    return (
      <DatabaseProblem id={id} failure={result.failure} what="The query">
        Check that the app&rsquo;s roles can read <code>{database.catalog}.{database.sampleSchema}</code>{" "}
        (README &ldquo;Data&rdquo;), then press Refresh.
      </DatabaseProblem>
    );
  }
  return (
    <>
      <ResultTable rows={result.rows} />
      <p id={id} className="muted small stats" aria-live="polite">
        {describeResult({ timing: result.timing, fromCache: result.fromCache, now: requestedAt, refreshThrottled: result.refreshThrottled })}
      </p>
    </>
  );
}

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

function ResultTable({ rows }: { rows: Row[] }) {
  if (rows.length === 0) return <p>No rows.</p>;
  const columns = Object.keys(rows[0]);
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>{columns.map(column => <th key={column} className={column === "revenue" || column === "orders" ? "num" : undefined}>{column}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {columns.map(column => (
                <td key={column} className={column === "revenue" || column === "orders" ? "num" : undefined}>
                  {column === "revenue" ? money.format(Number(row[column])) : column === "orders" ? BigInt(String(row[column])).toLocaleString("en-US") : String(row[column] ?? "")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
