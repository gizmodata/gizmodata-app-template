import { redirect } from "next/navigation";
import { withConnection, rowsOf } from "@/lib/hardcharger.mjs";
import { NOTE_MAX_LENGTH, notesSql, parseNote, utcTimestamp } from "@/lib/notes-sql.mjs";
import { currentSession, describeDatabaseError } from "@/lib/session";
import ConfigProblem from "../components/config-problem";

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

export default async function NotesPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { session, configError } = await currentSession();
  if (configError) return <ConfigProblem message={configError} />;
  if (!session?.user) redirect("/");
  const { error } = await searchParams;
  const message = typeof error === "string" ? MESSAGES[error] : undefined;

  let notes: Note[] = [];
  let table = "";
  let loadError: string | null = null;
  try {
    ({ notes, table } = await withConnection(async (conn, database) => {
      const sql = notesSql(database);
      await conn.execute(sql.create);
      return { notes: rowsOf(await conn.query(sql.list)) as Note[], table: `${database.catalog}.${database.schema}.notes` };
    }));
  } catch (cause) {
    loadError = describeDatabaseError(cause);
    console.error(`[notes] load failed: ${loadError}`);
  }

  return (
    <>
      <section className="intro">
        <h1>Notes</h1>
        <p className="muted">
          Stored in {table ? <code>{table}</code> : "the app’s own schema"}, which this app owns: it creates the
          table the first time this page opens.
        </p>
      </section>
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
          <p role="alert" className="error">The notes could not be read. {loadError}</p>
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
      </section>
    </>
  );
}
