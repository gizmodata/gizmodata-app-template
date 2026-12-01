import "server-only";
import type { Session } from "next-auth";
import { auth } from "@/auth";
import { ConfigError } from "@/lib/runtime-config.mjs";

export type SessionState = { session: Session | null; configError: string | null };

// auth(), but a missing or broken sign-in file (oidc.json, auth-secret) becomes a message the page can show
// instead of a 500. The message names the file and field, never a value.
export async function currentSession(): Promise<SessionState> {
  try {
    return { session: await auth(), configError: null };
  } catch (error) {
    if (error instanceof ConfigError) return { session: null, configError: error.message };
    const cause = (error as { cause?: unknown })?.cause;
    if (cause instanceof ConfigError) return { session: null, configError: cause.message };
    throw error;
  }
}

export { classifyDatabaseError, databaseFailure, describeDatabaseError } from "@/lib/database-errors.mjs";
