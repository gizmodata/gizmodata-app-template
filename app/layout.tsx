import "./globals.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import Header from "./components/header";
import WebVitals from "./components/web-vitals";
import { APP_TITLE } from "@/lib/app-info.mjs";
import { currentSession } from "@/lib/session";

// Every page reads the session and the mounted configuration at request time.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: APP_TITLE,
  description: "Created with GizmoData Cloud App Factory",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const { session } = await currentSession();
  return (
    <html lang="en">
      <body>
        {session ? <WebVitals /> : null}
        <Header session={session} />
        <main className="main">{children}</main>
      </body>
    </html>
  );
}
