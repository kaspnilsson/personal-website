// Browser-side state for /listen that does not touch React or the DOM.

export type Version = {
  id: string; tune: string; label: string; bpm: number; bars: number; seconds: number;
  info: string; by: string; at: string; audio: string | null; peaks: string | null;
};
export type Tune = { id: string; num: number; name: string; versions: Version[]; currentVersion: string; openNotes: number };
export type Tag = "" | "Good" | "Bad";
export type Delivery = "waiting" | "sent" | "failed";
export type Message = { id: string; by: string; text: string; at: string; delivery?: Delivery; error?: string };
export type Note = {
  id: string; tune: string; version: string; versionLabel: string; t: number; bar: number; tag: Tag; text: string;
  by: string; at: string; status: "open" | "done"; updatedAt: string; thread: Message[]; delivery?: Delivery; error?: string;
};
export type Snapshot = { etag: string; tunes: Tune[]; notes: Note[] };
export type Draft = { t: number; bar: number; version: string; versionLabel: string; text: string; tag: Tag };

type Queued = { id: string; at: string; text: string; state: Delivery; error?: string; sentAt?: number };
export type QueuedNote = Queued & { kind: "note" } & Omit<Draft, "text"> & { tune: string };
export type QueuedReply = Queued & { kind: "reply"; note: string };
export type OutboxItem = QueuedNote | QueuedReply;

const OWNER = "kasper";
// How long a sent item stays on screen if the server's list has not caught up.
const SENT_GRACE_MS = 120_000;

export const barAt = (t: number, bpm: number) => 1 + Math.floor((t * bpm) / 240 + 0.001);
export const barSeconds = (bpm: number) => 240 / bpm;
export function clock(t: number) {
  const seconds = Math.max(0, Math.floor(t));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
export const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

// Bar numbers under the waveform: the smallest step that leaves room for each label.
export function barMarks(bars: number, width: number, gap = 48) {
  const step = [1, 2, 4, 8, 16, 32, 64, 128, 256].find((size) => (width * size) / bars >= gap) ?? 512;
  const marks = [];
  for (let bar = 1; bar <= bars; bar += step) marks.push(bar);
  // Drop a last label that would run off the right edge.
  if (marks.length > 1 && (width * (bars - marks[marks.length - 1])) / bars < 24) marks.pop();
  return marks;
}

const byTime = (a: Note, b: Note) => a.t - b.t || a.at.localeCompare(b.at) || a.id.localeCompare(b.id);

// What the server knows, plus anything written here that it does not have yet.
export function withOutbox(notes: Note[], outbox: OutboxItem[]): Note[] {
  if (!outbox.length) return notes;
  const all = new Map(notes.map((note) => [note.id, note]));
  for (const item of outbox) {
    if (item.kind !== "note" || all.has(item.id)) continue;
    const { id, tune, version, versionLabel, t, bar, tag, text, at, state, error } = item;
    all.set(id, { id, tune, version, versionLabel, t, bar, tag, text, at, updatedAt: at, by: OWNER, status: "open", thread: [], delivery: state, error });
  }
  for (const item of outbox) {
    const note = item.kind === "reply" ? all.get(item.note) : undefined;
    if (!note || note.thread.some((message) => message.id === item.id)) continue;
    const message = { id: item.id, by: OWNER, text: item.text, at: item.at, delivery: item.state, error: item.error };
    all.set(note.id, { ...note, status: "open", thread: [...note.thread, message] });
  }
  return [...all.values()].sort(byTime);
}

// Sent items the server's list now contains, or has had ample time to.
export function delivered(outbox: OutboxItem[], notes: Note[], now: number) {
  return outbox.filter((item) => {
    if (item.state !== "sent") return false;
    const note = notes.find((entry) => entry.id === (item.kind === "note" ? item.id : item.note));
    const listed = item.kind === "note" ? !!note : !!note?.thread.some((message) => message.id === item.id);
    return listed || now - (item.sentAt ?? 0) > SENT_GRACE_MS;
  });
}

// The next item to send. Order matters: a reply can only follow its own note.
export function nextToSend(outbox: OutboxItem[], skipped: Set<string>) {
  return outbox.find((item) => {
    if (item.state !== "waiting" || skipped.has(item.id)) return false;
    return item.kind === "note" || !outbox.some((entry) => entry.kind === "note" && entry.id === item.note && entry.state !== "sent");
  });
}

export function mergeNote(notes: Note[], note: Note) {
  return [...notes.filter((entry) => entry.id !== note.id), note].sort(byTime);
}

export function nextWithoutNotes(tunes: Tune[], notes: Note[], currentId: string) {
  const start = tunes.findIndex((tune) => tune.id === currentId);
  return [...tunes.slice(start + 1), ...tunes.slice(0, Math.max(start, 0))]
    .find((tune) => !notes.some((note) => note.tune === tune.id && note.version === tune.currentVersion));
}

// ---- things that must survive a reload ----
const PREFIX = "listen:v1:";
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;
export function load<T>(store: Store | null, key: string): T | null {
  try { return JSON.parse(store?.getItem(PREFIX + key) ?? "null"); } catch { return null; }
}
// False when the browser refused, so the caller can say so.
export function save(store: Store | null, key: string, value: unknown) {
  try {
    if (value === null) store?.removeItem(PREFIX + key);
    else store?.setItem(PREFIX + key, JSON.stringify(value));
    return !!store;
  } catch { return false; }
}
// One key per queued item, so two open tabs cannot erase each other's.
export function loadOutbox(store: Store | null): OutboxItem[] {
  const items: OutboxItem[] = [];
  try {
    for (let index = 0; store && index < store.length; index++) {
      const key = store.key(index);
      if (!key?.startsWith(`${PREFIX}outbox:`)) continue;
      const item = load<OutboxItem>(store, key.slice(PREFIX.length));
      if (item) items.push(item);
    }
  } catch { /* storage is blocked; nothing was saved there either */ }
  return items.sort((a, b) => a.at.localeCompare(b.at));
}
