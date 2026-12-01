import { redirect } from "next/navigation";
import { READ_RESUME_TIMEOUT_S, withConnection, rowsOf } from "@/lib/hardcharger.mjs";
import { NOTE_MAX_LENGTH, notesSql, parseNote, utcTimestamp } from "@/lib/notes-sql.mjs";
import { describePage, formatDuration } from "@/lib/query-stats.mjs";
import { currentSession, databaseFailure, describeDatabaseError } from "@/lib/session";
import ConfigProblem from "../components/config-problem";
import DatabaseProblem, { WakingBanner } from "../components/database-problem";
import RefreshButton, { ForgetRefreshParam } from "../components/refresh-button";

// Notes: proves the app can write to its own schema. The table is created there the first time the page opens.
// Writes are never cached; reads here aren't either, so a new note shows at once.

type Note = { id: string; body: string; author_email: string; author_name: string | null; created_utc: string };

const MESSAGES: Record<string, string> = {
  empty: "Write a note first.",
  long: `A note may be at most ${NOTE_MAX_LENGTH} characters.`,
  failed: "The note could not be saved. Reload and try again.",
};

async function addNote(formData: FormData) {
  "use server";
  const { session } = await currentSession();
  if (!session?.user?.email) redirect("/");
  let body: string;
  try {
    body = parseNote(formData.get("body"));
  } catch {
    const raw = String(formData.get("body") ?? "").trim();
    redirect(`/notes?error=${raw ? "long" : "empty"}`);
  }
  try {
    await withConnection(async (conn, database) => {
      const sql = notesSql(database);
      await conn.execute(sql.create);
      await conn.execute(sql.insert, [body, session.user.email, session.user.name ?? null, utcTimestamp()]);
    });
  } catch (error) {
    console.error(`[notes] insert failed: ${describeDatabaseError(error)}`);
    redirect("/notes?error=failed");
  }
  redirect("/notes");
}

type Timing = { connectMs: number; createMs: number; queryMs: number; totalMs: number };

export default async function NotesPage({ searchParams }: { searchParams: Promise<{ error?: string; refresh?: string | string[] }> }) {
  const { session, configError } = await currentSession();
  if (configError) return <ConfigProblem message={configError} />;
  if (!session?.user) redirect("/");
  const { error, refresh } = await searchParams;
  const message = typeof error === "string" ? MESSAGES[error] : undefined;

  // Not cached, so every visit (and Refresh) reads the table. The times are measured here, around the driver's calls.
  let notes: Note[] = [];
  let table = "";
  let timing: Timing | null = null;
  let loadError: ReturnType<typeof databaseFailure> | null = null;
  const started = performance.now();
  try {
    ({ notes, table, timing } = await withConnection<{ notes: Note[]; table: string; timing: Timing }>(async (conn, database, { connectMs }) => {
      const sql = notesSql(database);
      const createStarted = performance.now();
      await conn.execute(sql.create);
      const queryStarted = performance.now();
      const rows = rowsOf(await conn.query(sql.list)) as Note[];
      const done = performance.now();
      return {
        notes: rows,
        table: `${database.catalog}.${database.schema}.notes`,
        timing: { connectMs, createMs: queryStarted - createStarted, queryMs: done - queryStarted, totalMs: connectMs + (done - createStarted) },
      };
    }, { resumeTimeout: READ_RESUME_TIMEOUT_S }));
  } catch (cause) {
    loadError = databaseFailure(cause);
    console.error(`[notes] load failed: ${loadError.message}`);
  }
  const elapsedMs = performance.now() - started;

  return (
    <>
      {refresh !== undefined ? <ForgetRefreshParam render={Date.now()} /> : null}
      <section className="intro">
        <h1>Notes</h1>
        <p className="muted">
          Stored in {table ? <code>{table}</code> : "the app’s own schema"}, which this app owns: it creates the
          table the first time this page opens.
        </p>
        <div className="page-stats">
          <p id="page-stats" className="muted small" aria-live="polite">
            {describePage([{ failed: loadError !== null, fromCache: false }], elapsedMs)}
          </p>
          <RefreshButton path="/notes" value="all" label="Refresh" describedBy="page-stats" />
        </div>
      </section>
      {loadError?.kind === "waking" ? <WakingBanner path="/notes" /> : null}
      <section className="card">
        <form action={addNote} className="note-form">
          <label htmlFor="body">New note</label>
          <textarea id="body" name="body" rows={3} maxLength={NOTE_MAX_LENGTH} required />
          <div className="form-actions">
            {message ? <p role="alert" className="error">{message}</p> : <span />}
            <button type="submit" className="button">Add note</button>
          </div>
        </form>
      </section>
      <section className="card">
        <h2>Latest notes</h2>
        {loadError ? (
          <DatabaseProblem id="notes-stats" failure={loadError} what="The notes">
            The app&rsquo;s own schema should always be readable: ask an administrator to check the app&rsquo;s roles.
          </DatabaseProblem>
        ) : notes.length === 0 ? (
          <p className="muted">No notes yet.</p>
        ) : (
          <ul className="notes">
            {notes.map(note => (
              <li key={note.id}>
                <p>{note.body}</p>
                <p className="muted small">{note.author_name ?? note.author_email} · {note.created_utc} UTC</p>
              </li>
            ))}
          </ul>
        )}
        {timing ? (
          <p id="notes-stats" className="muted small stats" aria-live="polite">
            {notes.length} {notes.length === 1 ? "note" : "notes"} in {formatDuration(timing.totalMs)} (connect{" "}
            {formatDuration(timing.connectMs)}, create table if missing {formatDuration(timing.createMs)}, query{" "}
            {formatDuration(timing.queryMs)}). Queried now; notes are never cached.
          </p>
        ) : null}
      </section>
    </>
  );
}
