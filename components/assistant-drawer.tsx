"use client";

import { LoaderCircle, MessageCircle, Send, WifiOff } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Dialog } from "./camp-dialog";
import { createCaptureRequestId } from "../lib/capture-outbox";

type AssistantContext = {
  label: string;
  canCreateTasks: boolean;
};

type AssistantTask = {
  title: string;
  notes: string;
};

type AssistantTurn = {
  id: string;
  status: "queued" | "running" | "completed" | "failed";
  reply?: string;
  tasks?: AssistantTask[];
  applied?: boolean;
};

type HistoryEntry = { role: "user" | "assistant"; text: string };

async function readJson<T>(response: Response): Promise<T> {
  const payload = (await response.json().catch(() => null)) as
    { error?: string } | T | null;
  if (!response.ok)
    throw new Error(
      payload && typeof payload === "object" && "error" in payload
        ? String(payload.error ?? "Assistant request failed.")
        : "Assistant request failed.",
    );
  return payload as T;
}

export function AssistantDrawer({ path }: { path: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [context, setContext] = useState<AssistantContext | null>(null);
  const [contextBusy, setContextBusy] = useState(false);
  const [contextError, setContextError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [turn, setTurn] = useState<AssistantTurn | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const generation = useRef(0);
  const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
  const close = useCallback(() => setOpen(false), []);

  const pending = turn?.status === "queued" || turn?.status === "running";
  const turnId = turn?.id;
  const turnStatus = turn?.status;
  const proposedTasks = useMemo(
    () => (turn?.tasks ?? []).filter((task) => task.title.trim()),
    [turn?.tasks],
  );

  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  useEffect(() => {
    generation.current += 1;
    const reset = window.setTimeout(() => {
      setContext(null);
      setHistory([]);
      setTurn(null);
      setMessage("");
      setBusy(false);
      setContextBusy(false);
      setError(null);
      setContextError(null);
    }, 0);
    return () => window.clearTimeout(reset);
  }, [path]);

  useEffect(() => {
    if (!open) return;
    if (!online) return;
    let disposed = false;
    const requestGeneration = generation.current;
    const busyTimer = window.setTimeout(() => setContextBusy(true), 0);
    void fetch(`/api/assistant?path=${encodeURIComponent(path)}`)
      .then((response) => readJson<{ context: AssistantContext }>(response))
      .then((result) => {
        if (!disposed && requestGeneration === generation.current)
          setContext(result.context);
      })
      .catch((caught: unknown) => {
        if (!disposed && requestGeneration === generation.current)
          setContextError(
            caught instanceof Error
              ? caught.message
              : "Page context is unavailable.",
          );
      })
      .finally(() => {
        if (!disposed && requestGeneration === generation.current)
          setContextBusy(false);
      });
    return () => {
      disposed = true;
      window.clearTimeout(busyTimer);
    };
  }, [open, online, path]);

  useEffect(() => {
    if (!open || !turnId || !pending || !online) return;
    let disposed = false;
    const requestGeneration = generation.current;
    const poll = async () => {
      try {
        const response = await fetch(
          `/api/assistant?id=${encodeURIComponent(turnId)}`,
          { cache: "no-store" },
        );
        const result = await readJson<{ turn: AssistantTurn }>(response);
        if (!disposed && requestGeneration === generation.current)
          setTurn(result.turn);
      } catch (caught: unknown) {
        if (!disposed && requestGeneration === generation.current)
          setError(
            caught instanceof Error ? caught.message : "Could not check reply.",
          );
      }
    };
    const timer = window.setInterval(() => void poll(), 700);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [open, online, pending, turnId, turnStatus]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = message.trim();
    if (!text || busy || pending || !online || !context || contextBusy) return;
    setBusy(true);
    setError(null);
    const conversation = [
      ...history,
      ...(turn?.status === "completed" && turn.reply
        ? [{ role: "assistant" as const, text: turn.reply }]
        : []),
    ];
    const priorHistory = conversation
      .slice(-6)
      .map((entry) => ({ ...entry, text: entry.text.slice(0, 800) }));
    const requestGeneration = generation.current;
    try {
      const response = await fetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send",
          requestId: createCaptureRequestId(),
          path,
          message: text,
          history: priorHistory,
        }),
      });
      const result = await readJson<{ turn: AssistantTurn }>(response);
      if (requestGeneration !== generation.current) return;
      setHistory([...conversation, { role: "user", text }]);
      setMessage("");
      setTurn(result.turn);
    } catch (caught: unknown) {
      if (requestGeneration === generation.current)
        setError(
          caught instanceof Error ? caught.message : "Could not send prompt.",
        );
    } finally {
      if (requestGeneration === generation.current) setBusy(false);
    }
  }

  async function applyTasks() {
    if (!turn || !proposedTasks.length || busy || !online) return;
    const requestGeneration = generation.current;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "apply", id: turn.id }),
      });
      const result = await readJson<{ turn: AssistantTurn }>(response);
      if (requestGeneration !== generation.current) return;
      setTurn(result.turn);
      router.refresh();
    } catch (caught: unknown) {
      if (requestGeneration === generation.current)
        setError(
          caught instanceof Error ? caught.message : "Could not create tasks.",
        );
    } finally {
      if (requestGeneration === generation.current) setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="assistant-header-button"
        aria-label="Ask assistant"
        onClick={(event) => {
          setOpener(event.currentTarget);
          setOpen(true);
        }}
      >
        <MessageCircle size={17} aria-hidden="true" />
        <span>Assistant</span>
      </button>
      {open && (
        <Dialog
          title="Assistant"
          onClose={close}
          opener={opener}
          wide
          initialFocus="#assistant-message"
        >
          <div className="assistant-drawer">
            {!online && (
              <p className="assistant-offline" role="status">
                <WifiOff size={16} aria-hidden="true" />
                Assistant is unavailable offline. Your page remains available.
              </p>
            )}
            <details className="assistant-context" open>
              <summary>Page context</summary>
              <p>
                {contextBusy
                  ? "Loading page context…"
                  : (contextError ?? context?.label ?? "Current page")}
              </p>
              <small>
                Your prompt and this page context are sent to OpenCode Go.
              </small>
            </details>
            <div className="assistant-transcript" aria-live="polite">
              {!history.length && !turn?.reply && (
                <p className="assistant-empty">
                  Ask about this page or request a next step.
                </p>
              )}
              {history.map((entry, index) => (
                <div className={`assistant-message ${entry.role}`} key={index}>
                  <span>{entry.role === "user" ? "You" : "Assistant"}</span>
                  <p>{entry.text}</p>
                </div>
              ))}
              {turn?.reply && (
                <div className="assistant-message assistant">
                  <span>Assistant</span>
                  <p>{turn.reply}</p>
                </div>
              )}
              {pending && (
                <p className="assistant-pending" role="status">
                  <LoaderCircle
                    size={16}
                    className="assistant-spinner"
                    aria-hidden="true"
                  />
                  {turn.status === "queued" ? "Queued…" : "Working…"}
                </p>
              )}
            </div>
            {proposedTasks.length > 0 && (
              <section
                className="assistant-proposals"
                aria-labelledby="assistant-proposals-title"
              >
                <h3 id="assistant-proposals-title">Proposed tasks</h3>
                <ul>
                  {proposedTasks.map((task, index) => (
                    <li key={`${task.title}-${index}`}>
                      <strong>{task.title}</strong>
                      {task.notes && <span>{task.notes}</span>}
                    </li>
                  ))}
                </ul>
                {context?.canCreateTasks && !turn?.applied && (
                  <button
                    type="button"
                    className="button button-primary"
                    disabled={busy || !online}
                    onClick={() => void applyTasks()}
                  >
                    Create {proposedTasks.length} task
                    {proposedTasks.length === 1 ? "" : "s"}
                  </button>
                )}
                {turn?.applied && (
                  <p className="form-note" role="status">
                    Tasks created.
                  </p>
                )}
              </section>
            )}
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <form className="assistant-composer" onSubmit={send}>
              <label htmlFor="assistant-message">Ask the assistant</label>
              <textarea
                id="assistant-message"
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                placeholder="What should I do next?"
                rows={3}
                maxLength={1800}
                disabled={!online || busy || pending}
              />
              <button
                type="submit"
                className="button button-primary"
                disabled={
                  !message.trim() ||
                  !online ||
                  busy ||
                  pending ||
                  contextBusy ||
                  !context ||
                  Boolean(contextError)
                }
              >
                <Send size={16} aria-hidden="true" />
                Send
              </button>
            </form>
          </div>
        </Dialog>
      )}
    </>
  );
}
