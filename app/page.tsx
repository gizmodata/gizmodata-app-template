import { APP_TITLE } from "@/lib/app-info.mjs";
import { cached } from "@/lib/cache.mjs";
import { queryRows } from "@/lib/hardcharger.mjs";
import { readDatabaseConfig } from "@/lib/runtime-config.mjs";
import { sampleQueries } from "@/lib/sample-queries.mjs";
import { currentSession, describeDatabaseError } from "@/lib/session";
import ConfigProblem from "./components/config-problem";
import SignIn from "./components/sign-in";

// The TPC-H sample never changes, so a result stays fresh for five minutes and is then served stale for up to an
// hour while one background query refreshes it (lib/cache.mjs).
const SAMPLE_TTL_MS = 5 * 60 * 1000;
const SAMPLE_STALE_MS = 60 * 60 * 1000;

type Row = Record<string, string | number | null>;
type Result = { rows: Row[]; queriedAt: number } | { error: string };

export default async function Home() {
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
  const requestedAt = Date.now();
  const results: Result[] = await Promise.all(queries.map(async ({ id, sql }): Promise<Result> => {
    try {
      // The key holds everything that changes the answer: the query and where it reads from.
      return await cached({
        key: `sample:${id}:${database.catalog}.${database.sampleSchema}`,
        ttlMs: SAMPLE_TTL_MS,
        staleMs: SAMPLE_STALE_MS,
        load: async () => ({ rows: (await queryRows(sql)) as Row[], queriedAt: Date.now() }),
      });
    } catch (error) {
      // Driver errors may hold SQL or connection details: log and show only the code.
      console.error(`[home] ${id} failed: ${describeDatabaseError(error)}`);
      return { error: describeDatabaseError(error) };
    }
  }));

  return (
    <>
      <section className="intro">
        <h1>Welcome, {session.user.name ?? session.user.email}</h1>
        <p className="muted">
          This app reads the TPC-H sample in <code>{database.catalog}.{database.sampleSchema}</code> on its
          Hardcharger cluster, signed in as <code>{database.username}</code>. Its own tables go in{" "}
          <code>{database.catalog}.{database.schema}</code>: see <a href="/notes">Notes</a>.
        </p>
      </section>
      {queries.map((query, index) => {
        const result = results[index];
        return (
          <section key={query.id} className="card">
            <h2>{query.title}</h2>
            <p className="muted">{query.description}</p>
            {"error" in result ? (
              <p role="alert" className="error">
                The query could not run. {result.error} Check that the app&rsquo;s roles can read{" "}
                <code>{database.sampleSchema}</code>, then reload.
              </p>
            ) : (
              <>
                <ResultTable rows={result.rows} />
                <p className="muted small">
                  {result.queriedAt < requestedAt
                    ? `Served from this pod's cache (queried ${Math.round((requestedAt - result.queriedAt) / 1000)} s ago).`
                    : "Queried just now."}
                </p>
              </>
            )}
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
