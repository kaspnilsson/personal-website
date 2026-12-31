"use client";

import { FormEvent, KeyboardEvent, memo, useEffect, useState } from "react";

import { clock, load, save, type Draft, type Message, type Note, type Tag } from "@/lib/listen/state";

const submitOnShortcut = (event: KeyboardEvent<HTMLTextAreaElement>) => {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) event.currentTarget.form?.requestSubmit();
};
const who = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

type FormProps = {
  draft: Draft | null;
  now: { t: number; bar: number };
  version: string;
  onChange: (change: { text?: string; tag?: Tag }) => void;
  onUseCurrentTime: () => void;
  onSave: () => void;
};

export function NoteForm({ draft, now, version, onChange, onUseCurrentTime, onSave }: FormProps) {
  const [hint, setHint] = useState(false);
  const at = draft ?? now, empty = !draft || (!draft.text.trim() && !draft.tag);

  function submit(event: FormEvent) {
    event.preventDefault();
    setHint(empty);
    if (!empty) onSave();
  }

  return (
    <form className="listen-form" onSubmit={submit}>
      <div className="listen-form-head">
        <h2 id="listen-note-heading">
          Note at {clock(at.t)}, bar {at.bar}
          {draft && draft.version !== version && <small> on {draft.versionLabel}</small>}
        </h2>
        {draft && (
          <button type="button" className="quiet-link listen-link" onClick={onUseCurrentTime}>
            Use current time
          </button>
        )}
      </div>
      <textarea
        className="field-input listen-input"
        aria-labelledby="listen-note-heading"
        rows={3}
        maxLength={5000}
        value={draft?.text ?? ""}
        onChange={(event) => { setHint(false); onChange({ text: event.target.value }); }}
        onKeyDown={submitOnShortcut}
      />
      <div className="listen-form-actions">
        {(["Good", "Bad"] as const).map((tag) => (
          <button
            key={tag}
            type="button"
            className="listen-button"
            aria-pressed={draft?.tag === tag}
            onClick={() => { setHint(false); onChange({ tag: draft?.tag === tag ? "" : tag }); }}
          >
            {tag}
          </button>
        ))}
        <button type="submit" className="listen-button listen-button--solid">Save note</button>
      </div>
      {hint && <p className="listen-quiet" role="status">Write something, or pick Good or Bad.</p>}
    </form>
  );
}

function DeliveryLine({ item, onRetry, onDiscard }: { item: Note | Message; onRetry: (id: string) => void; onDiscard: (id: string) => void }) {
  if (item.delivery === "waiting") return <p className="listen-quiet">Not sent yet. It will send by itself.</p>;
  if (item.delivery !== "failed") return null;
  return (
    <div className="listen-failed">
      <p>Not sent. {item.error}</p>
      <button type="button" className="quiet-link listen-link" onClick={() => onRetry(item.id)}>Try again</button>
      <button type="button" className="quiet-link listen-link" onClick={() => onDiscard(item.id)}>Discard</button>
    </div>
  );
}

export type NoteActions = {
  play: (note: Note) => void;
  reply: (note: Note, text: string) => void;
  setStatus: (note: Note, status: "open" | "done") => Promise<string>;
  remove: (note: Note) => Promise<string>;
  retry: (id: string) => void;
  discard: (id: string) => void;
};

// Memoised so playback and polling never re-render a reply being written.
export const NoteItem = memo(function NoteItem({ note, current, actions }: { note: Note; current: boolean; actions: NoteActions }) {
  const draftKey = `reply:${note.id}`;
  const [reply, setReply] = useState(() => load<string>(window.localStorage, draftKey) ?? "");
  const [replying, setReplying] = useState(reply !== "");
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const stored = !note.delivery || note.delivery === "sent";

  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setConfirming(false), 4000);
    return () => clearTimeout(timer);
  }, [confirming]);

  function write(text: string) {
    setReply(text);
    save(window.localStorage, draftKey, text || null);
  }
  function send(event: FormEvent) {
    event.preventDefault();
    if (!reply.trim()) return;
    actions.reply(note, reply.trim());
    write("");
    setReplying(false);
  }
  async function run(action: Promise<string>) {
    setBusy(true);
    setError(await action);
    setBusy(false);
  }

  return (
    <li className={`listen-note${note.status === "done" ? " is-done" : ""}`} data-note={note.id}>
      <button type="button" className="listen-note-time" onClick={() => actions.play(note)} aria-label={`Play from just before ${clock(note.t)}, bar ${note.bar}`}>
        <strong>{clock(note.t)}</strong>
        <span>Bar {note.bar}</span>
        {note.tag && <span className="listen-tag">{note.tag}</span>}
        {!current && <span className="listen-tag">{note.versionLabel}</span>}
        {note.status === "done" && <span className="listen-tag">Done</span>}
      </button>
      {note.text && <p className="listen-text">{note.text}</p>}
      <p className="listen-quiet">{who(note.by)}, {when(note.at)}</p>
      <DeliveryLine item={note} onRetry={actions.retry} onDiscard={actions.discard} />
      {note.thread.length > 0 && (
        <ul className="listen-thread">
          {note.thread.map((message) => (
            <li key={message.id}>
              <p className="listen-quiet"><strong>{who(message.by)}</strong>, {when(message.at)}</p>
              <p className="listen-text">{message.text}</p>
              <DeliveryLine item={message} onRetry={actions.retry} onDiscard={actions.discard} />
            </li>
          ))}
        </ul>
      )}
      {replying && (
        <form className="listen-reply" onSubmit={send}>
          <textarea
            className="field-input listen-input"
            aria-label={`Reply to the note at ${clock(note.t)}`}
            rows={2}
            maxLength={5000}
            value={reply}
            autoFocus={reply === ""}
            onChange={(event) => write(event.target.value)}
            onKeyDown={submitOnShortcut}
          />
          <button type="submit" className="listen-button listen-button--solid" aria-disabled={!reply.trim()}>Send reply</button>
        </form>
      )}
      <div className="listen-note-actions">
        <button type="button" className="quiet-link listen-link" aria-expanded={replying} onClick={() => setReplying(!replying)}>
          {replying ? "Close reply" : "Reply"}
        </button>
        {stored && (
          <>
            <button type="button" className="quiet-link listen-link" disabled={busy} onClick={() => run(actions.setStatus(note, note.status === "done" ? "open" : "done"))}>
              {note.status === "done" ? "Reopen" : "Mark done"}
            </button>
            <button
              type="button"
              className="quiet-link listen-link"
              disabled={busy}
              onClick={() => { if (confirming) run(actions.remove(note)); setConfirming(!confirming); }}
            >
              {confirming ? "Tap again to delete" : "Delete"}
            </button>
          </>
        )}
      </div>
      {error && <p className="signup-status signup-status--error" role="alert">{error}</p>}
    </li>
  );
});
