"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { FormEvent } from "react";

type Mode = "sign-in" | "sign-up";

const LABELS: Record<Mode, { title: string; submit: string; other: string }> = {
  "sign-in": {
    title: "Sign in",
    submit: "Sign in",
    other: "Create an account instead",
  },
  "sign-up": {
    title: "Create an account",
    submit: "Create account",
    other: "Sign in instead",
  },
};

export default function SignInPage() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("sign-in");
  const [error, setError] = useState("");
  const [isSending, setIsSending] = useState(false);
  const labels = LABELS[mode];

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { name, email, password } = Object.fromEntries(
      new FormData(event.currentTarget)
    );
    const body =
      mode === "sign-up" ? { name, email, password } : { email, password };
    setIsSending(true);
    setError("");
    try {
      // Better Auth sets the session as an HttpOnly cookie on this response.
      const response = await fetch(`/api/auth/${mode}/email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (response.ok) {
        // A client-side navigation, not a page load: Chrome drops a request that finishes while
        // the page unloads, so the DevTools extension would never be given this sign-in call.
        router.replace("/");
        router.refresh();
        return;
      }
      const json = await response.json().catch(() => null);
      setError(json?.message ?? `Request failed (${response.status})`);
    } catch {
      setError("Could not reach the server.");
    }
    setIsSending(false);
  };

  return (
    <main className="narrow">
      <h1>{labels.title}</h1>
      <p className="lede">Assets and Rooms, the demo site for QADaddy.</p>
      <p
        className={error ? "message error" : "message"}
        role="status"
        aria-live="polite"
      >
        {error}
      </p>
      <form onSubmit={handleSubmit}>
        {mode === "sign-up" && (
          <label>
            Name{" "}
            <input name="name" required maxLength={100} autoComplete="name" />
          </label>
        )}
        <label>
          Email{" "}
          <input
            name="email"
            type="email"
            required
            autoComplete="email"
            defaultValue={mode === "sign-in" ? "demo@example.com" : ""}
            key={mode}
          />
        </label>
        <label>
          Password{" "}
          <input
            name="password"
            type="password"
            required
            minLength={8}
            autoComplete={
              mode === "sign-in" ? "current-password" : "new-password"
            }
          />
        </label>
        <button type="submit" disabled={isSending}>
          {labels.submit}
        </button>
      </form>
      <p>
        <button
          type="button"
          className="link"
          onClick={() => {
            setMode(mode === "sign-in" ? "sign-up" : "sign-in");
            setError("");
          }}
        >
          {labels.other}
        </button>
      </p>
      <p className="detail">
        Demo user: demo@example.com, password demo-password. Local test
        credentials.
      </p>
    </main>
  );
}
