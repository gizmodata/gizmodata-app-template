"use client";

import { useRef } from "react";

type Props = {
  info: {
    title: string;
    version: string;
    environment: string;
    commit: string | null;
    commitUrl: string | null;
    releaseUrl: string | null;
    repositoryUrl: string | null;
    cloudUrl: string | null;
  };
};

// Every link here leaves the app, so each opens in a new tab.
export default function AboutDialog({ info }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);

  return (
    <>
      <button type="button" className="button button-secondary" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
        About
      </button>
      <dialog
        ref={dialog}
        className="about-dialog"
        aria-labelledby="about-title"
        // A click on the backdrop targets the dialog element itself.
        onClick={event => { if (event.target === dialog.current) dialog.current.close(); }}
      >
        <h2 id="about-title">About {info.title}</h2>
        <dl>
          <dt>Version</dt>
          <dd>{info.releaseUrl ? <a href={info.releaseUrl} target="_blank" rel="noopener noreferrer">{info.version}</a> : info.version}</dd>
          <dt>Environment</dt>
          <dd>{info.environment}</dd>
          <dt>Commit</dt>
          <dd>
            {info.commit
              ? info.commitUrl ? <a href={info.commitUrl} target="_blank" rel="noopener noreferrer"><code>{info.commit}</code></a> : <code>{info.commit}</code>
              : "not recorded"}
          </dd>
          <dt>Source</dt>
          <dd>
            {info.repositoryUrl
              ? <a href={info.repositoryUrl} target="_blank" rel="noopener noreferrer">{info.repositoryUrl.replace("https://github.com/", "")}</a>
              : "not recorded"}
          </dd>
        </dl>
        {info.environment === "production" ? null : (
          <p className="muted small">Only production runs published releases. Identify this build by its commit.</p>
        )}
        {info.cloudUrl ? (
          <p>
            <a href={info.cloudUrl} target="_blank" rel="noopener noreferrer">Open in GizmoData Cloud</a>
          </p>
        ) : null}
        <p className="muted small">Created with GizmoData Cloud App Factory.</p>
        <form method="dialog" className="dialog-actions">
          <button type="submit" className="button">Close</button>
        </form>
      </dialog>
    </>
  );
}
