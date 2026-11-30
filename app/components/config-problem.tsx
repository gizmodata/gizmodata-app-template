export default function ConfigProblem({ message }: { message: string }) {
  return (
    <section className="card" role="alert">
      <h1>This app is not configured yet</h1>
      <p>{message}</p>
      <p className="muted">
        GizmoData Cloud mounts these files when it deploys the app. Running it yourself? See &ldquo;Run it
        locally&rdquo; in the repository&rsquo;s README.
      </p>
    </section>
  );
}
