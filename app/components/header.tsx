import Link from "next/link";
import type { Session } from "next-auth";
import { signOut } from "@/auth";
import { appInfo } from "@/lib/app-info.mjs";
import AboutDialog from "./about-dialog";

// The header on every page. The About entry and the version details are rendered only for a signed-in user.
export default function Header({ session }: { session: Session | null }) {
  const info = appInfo();
  return (
    <header className="header">
      <Link href="/" className="brand">
        <span className="brand-mark" aria-hidden="true" />
        {info.title}
      </Link>
      {session?.user ? (
        <>
          <nav className="nav" aria-label="Main">
            <Link href="/">Home</Link>
            <Link href="/notes">Notes</Link>
          </nav>
          <div className="header-end">
            <span className="muted user" title={session.user.email}>{session.user.name ?? session.user.email}</span>
            <AboutDialog info={info} />
            <form
              action={async () => {
                "use server";
                await signOut({ redirectTo: "/" });
              }}
            >
              <button type="submit" className="button button-secondary">Sign out</button>
            </form>
          </div>
        </>
      ) : null}
    </header>
  );
}
