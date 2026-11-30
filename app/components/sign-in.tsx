import { signIn } from "@/auth";

export default function SignIn({ title }: { title: string }) {
  return (
    <section className="card sign-in">
      <h1>{title}</h1>
      <p className="muted">Sign in with your GizmoData Cloud account to continue.</p>
      <form
        action={async () => {
          "use server";
          await signIn("gizmodata", { redirectTo: "/" });
        }}
      >
        <button type="submit" className="button">Sign in with GizmoData Cloud</button>
      </form>
    </section>
  );
}
