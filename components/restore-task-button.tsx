"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function RestoreTaskButton({
  id,
  version,
}: {
  id: string;
  version: number;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function restore() {
    setPending(true);
    setError("");
    try {
      const response = await fetch(`/api/tasks/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "restore", version }),
      });
      if (!response.ok) {
        const result = (await response.json()) as { error?: string };
        if (response.status === 409) router.refresh();
        setError(result.error ?? "Could not restore the task. Try again.");
        return;
      }
      router.refresh();
    } catch {
      setError("Could not restore the task. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="workspace-panel" aria-label="Archived task">
      <p>This task is archived.</p>
      <button
        className="secondary-button"
        type="button"
        disabled={pending}
        onClick={restore}
      >
        {pending ? "Restoring…" : "Restore task"}
      </button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
