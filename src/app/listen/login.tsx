"use client";

import { FormEvent, useState } from "react";

// The passphrase is only ever checked on the server.
export function Login({ heading = false, onDone }: { heading?: boolean; onDone?: () => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const passphrase = new FormData(event.currentTarget).get("passphrase");
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/listen/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passphrase }),
      });
      if (response.ok) {
        if (onDone) onDone();
        else window.location.reload();
        return;
      }
      setError((await response.json().catch(() => null))?.error ?? "Sign-in failed. Try again.");
    } catch {
      setError("No connection. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="listen-gate-form" onSubmit={submit}>
      {heading ? <h1>Listen</h1> : <p>You were signed out. Sign in to keep sending notes.</p>}
      <input type="text" name="username" autoComplete="username" defaultValue="kasper" hidden readOnly />
      <label className="site-label" htmlFor="listen-passphrase">
        Passphrase
      </label>
      <input
        id="listen-passphrase"
        className="field-input listen-input"
        type="password"
        name="passphrase"
        autoComplete="current-password"
        maxLength={128}
        required
        aria-describedby={error ? "listen-login-error" : undefined}
      />
      <button type="submit" className="listen-button listen-button--solid" aria-disabled={busy}>
        {busy ? "Signing in" : "Sign in"}
      </button>
      {error && (
        <p id="listen-login-error" className="signup-status signup-status--error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
