import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { stringify } from "yaml";
import { readFrontmatter } from "./frontmatter.js";
import type { FileSystem } from "./fs.js";
import { fragmentHasBoundary } from "./markdown.js";

export const nowPath = "docs/NOW.md";
export const journalPath = ".agentctl/runtime/history/events.jsonl";
export const storyPattern = /^STORY-\d{4,}$/;
export const activityPattern = /^ACT-\d{6,}$/;
export const activityKinds = ["brainstorming", "research", "planning", "implementation", "review", "other"] as const;
export type ActivityKind = typeof activityKinds[number];

export type Handoff = { title: string; kind: ActivityKind; body: string };
export type Verification = {
  selection: string;
  passed: boolean;
  checks: { name: string; passed: boolean; exitCode: number | null; timedOut: boolean; durationMs: number }[];
  revision: string | null;
  dirty: boolean | null;
};
export const eventTypes = [
  "handoff.saved", "handoff.closed", "task.claimed", "task.implemented", "task.completion-failed",
  "task.deferred", "task.resumed", "task.blocked", "task.unblocked", "task.note-added", "task.note-removed",
  "record.created", "verification.completed", "verification.gate-added",
] as const;
export type EventType = typeof eventTypes[number];
export type EventInput = {
  type: EventType;
  activity?: string;
  story?: string;
  record?: string;
  note?: string;
  gate?: string;
  code?: string;
  handoff?: Handoff;
  verification?: Verification;
};
export type ActivityEvent = EventInput & { sequence: number; at: string };

export type Activity = {
  id: string;
  kind: ActivityKind;
  title: string;
  story: string | null;
  status: string;
  updated_at: string | null;
  handoff_at: string | null;
  handoff_sequence: number | null;
  stale: boolean;
  blockers: string[];
  verification_sequence: number | null;
  verification_passed: boolean | null;
  body: string;
};
export type Snapshot = {
  schema_version: 1;
  last_event: number;
  updated_at: string | null;
  activities: Activity[];
};

function mapping(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function timestamp(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

export function validateHandoff(value: unknown): asserts value is Handoff {
  if (!mapping(value) || Object.keys(value).some(key => !["title", "kind", "body"].includes(key))
      || !matches(value.title, /^[^\x00-\x1f\x7f]{1,200}$/) || !value.title.trim()
      || !activityKinds.includes(value.kind as ActivityKind)
      || typeof value.body !== "string" || !value.body.trim() || value.body.length > 8000
      || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value.body)
      || !fragmentHasBoundary(value.body)) {
    throw new Error("Handoff requires a single-line title (1–200 characters), valid activity kind and readable Markdown body (1–8000 characters, closed Markdown blocks).");
  }
}

function validateEvent(value: unknown, sequence: number): asserts value is ActivityEvent {
  if (!mapping(value) || Object.keys(value).some(key => ![
    "sequence", "at", "type", "activity", "story", "record", "note", "gate", "code", "handoff", "verification",
  ].includes(key)) || value.sequence !== sequence || !timestamp(value.at)
    || !eventTypes.includes(value.type as EventType)
    || (value.activity !== undefined && !matches(value.activity, /^(?:ACT-\d{6,}|STORY-\d{4,})$/))
    || (value.story !== undefined && !matches(value.story, storyPattern))
    || (value.record !== undefined && !matches(value.record, /^(?:STORY|PRD|ADR|NOTE|RESEARCH|BRAINSTORM)-\d{4,}$/))
    || (value.note !== undefined && !matches(value.note, /^N\d{3,}$/))
    || (value.gate !== undefined && !matches(value.gate, /^[a-z][a-z0-9-]*$/))
    || (value.code !== undefined && !matches(value.code, /^[A-Z_]+$/))) {
    throw new Error(`Invalid activity journal event ${sequence}.`);
  }
  if (value.type === "handoff.saved") {
    if (!value.activity) throw new Error("Handoff event is missing its activity ID.");
    validateHandoff(value.handoff);
    if (value.story !== undefined ? value.story !== value.activity || value.handoff.kind !== "implementation"
      : !matches(value.activity, activityPattern)) throw new Error("Handoff event has an inconsistent story or activity ID.");
  } else if (value.handoff !== undefined) throw new Error("Unexpected handoff content in activity journal.");
  if (value.type === "handoff.closed" && !matches(value.activity, activityPattern)) throw new Error("Invalid closed activity.");
  if (String(value.type).startsWith("task.") && !value.story) throw new Error("Task event is missing its story ID.");
  if (value.type === "record.created" && !value.record) throw new Error("Record event is missing its record ID.");
  if (value.type === "verification.completed" && !value.verification) throw new Error("Missing verification receipt.");
  if (value.verification !== undefined) validateVerification(value.verification);
}

function validateVerification(value: unknown): asserts value is Verification {
  if (!mapping(value) || Object.keys(value).some(key => !["selection", "passed", "checks", "revision", "dirty"].includes(key))
    || typeof value.selection !== "string" || typeof value.passed !== "boolean"
    || (value.revision !== null && !matches(value.revision, /^[a-f0-9]{40,64}$/))
    || (value.dirty !== null && typeof value.dirty !== "boolean")
    || !Array.isArray(value.checks) || !value.checks.length || value.checks.some(check =>
      !mapping(check) || Object.keys(check).some(key => !["name", "passed", "exitCode", "timedOut", "durationMs"].includes(key))
      || !matches(check.name, /^[a-z][a-z0-9-]*$/) || typeof check.passed !== "boolean"
      || (check.exitCode !== null && !Number.isInteger(check.exitCode)) || typeof check.timedOut !== "boolean"
      || typeof check.durationMs !== "number" || !Number.isFinite(check.durationMs) || check.durationMs < 0)
    || value.passed !== value.checks.every(check => check.passed)) {
    throw new Error("Invalid historical verification receipt.");
  }
}

function regularPath(fs: FileSystem, root: string, relative: string): string {
  let path = root;
  const parts = relative.split("/");
  for (const [index, part] of parts.entries()) {
    path = join(path, part);
    if (!fs.existsSync(path)) continue;
    const stat = fs.lstatSync(path);
    if (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()) {
      throw new Error(`Expected a regular continuity path: ${relative}`);
    }
  }
  return path;
}

/** Each replacement has its own temporary name so an interrupted write cannot block recovery. */
export function replaceContinuityFile(fs: FileSystem, file: string, content: string): void {
  const temp = `${file}.${randomUUID()}.agentctl.tmp`;
  fs.mkdirSync(dirname(file), { recursive: true });
  fs.writeFileSync(temp, content, { encoding: "utf8", flag: "wx" });
  try {
    fs.renameSync(temp, file);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

export function readJournal(fs: FileSystem, root: string): ActivityEvent[] {
  const file = regularPath(fs, root, journalPath);
  if (!fs.existsSync(file)) return [];
  const raw = fs.readFileSync(file, "utf8");
  if (!raw) return [];
  if (!raw.endsWith("\n")) throw new Error("Activity journal is incomplete. Restore it before continuing.");
  return raw.slice(0, -1).split("\n").map((line, index) => {
    let event: unknown;
    try { event = JSON.parse(line); } catch { throw new Error(`Invalid activity journal JSON at line ${index + 1}.`); }
    validateEvent(event, index + 1);
    return event;
  });
}

/** Caller holds the record lock. Commit the event before rendering NOW.md. */
export function appendEvent(fs: FileSystem, root: string, events: ActivityEvent[], input: EventInput): ActivityEvent {
  const event = { ...input, at: new Date().toISOString(), sequence: events.length + 1 };
  validateEvent(event, events.length + 1);
  const file = regularPath(fs, root, journalPath);
  const previous = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  replaceContinuityFile(fs, file, previous + JSON.stringify(event) + "\n");
  events.push(event);
  return event;
}

export function renderSnapshot(snapshot: Snapshot): string {
  const { activities, ...metadata } = snapshot;
  const table = activities.map(({ body, ...activity }) => ({ ...activity, body_length: body.length }));
  return `---\n${stringify({ ...metadata, activities: table }).trimEnd()}\n---\n\n# Current project activity\n\n` +
    activities.map(({ id, body }) => `## ${id}\n\n${body}\n\n`).join("");
}

export const emptySnapshot = (): Snapshot => ({ schema_version: 1, last_event: 0, updated_at: null, activities: [] });

export function parseSnapshot(raw: string): Snapshot {
  const front = readFrontmatter(raw);
  const invalid = () => new Error("Invalid docs/NOW.md structure. Use agentctl handoff to maintain it.");
  const meta = front?.metadata;
  if (!front || !meta || meta.schema_version !== 1 || !Number.isSafeInteger(meta.last_event)
    || (meta.last_event as number) < 0 || (meta.updated_at !== null && !timestamp(meta.updated_at))
    || !Array.isArray(meta.activities) || Object.keys(meta).some(key => !["schema_version", "last_event", "updated_at", "activities"].includes(key))) throw invalid();
  const prefix = "\n# Current project activity\n\n";
  if (!front.body.startsWith(prefix)) throw invalid();
  let remaining = front.body.slice(prefix.length);
  const ids = new Set<string>();
  const activities: Activity[] = [];
  for (const entry of meta.activities) {
    if (!mapping(entry) || Object.keys(entry).some(key => ![
      "id", "kind", "title", "story", "status", "updated_at", "handoff_at", "handoff_sequence", "stale", "blockers", "verification_sequence", "verification_passed", "body_length",
    ].includes(key)) || !matches(entry.id, /^(?:ACT-\d{6,}|STORY-\d{4,})$/) || ids.has(entry.id)
      || !activityKinds.includes(entry.kind as ActivityKind) || typeof entry.title !== "string" || !entry.title.trim()
      || (entry.story !== null && (!matches(entry.story, storyPattern) || entry.id !== entry.story))
      || (entry.story === null && !matches(entry.id, activityPattern))
      || typeof entry.status !== "string" || !entry.status.trim()
      || (entry.updated_at !== null && !timestamp(entry.updated_at))
      || (entry.handoff_at !== null && !timestamp(entry.handoff_at))
      || (entry.handoff_sequence !== null && (!Number.isSafeInteger(entry.handoff_sequence) || (entry.handoff_sequence as number) < 1 || (entry.handoff_sequence as number) > (meta.last_event as number)))
      || (entry.handoff_at === null) !== (entry.handoff_sequence === null)
      || typeof entry.stale !== "boolean" || !Array.isArray(entry.blockers) || entry.blockers.some(reason => typeof reason !== "string")
      || (entry.verification_sequence !== null && (!Number.isSafeInteger(entry.verification_sequence) || (entry.verification_sequence as number) < 1 || (entry.verification_sequence as number) > (meta.last_event as number)))
      || (entry.verification_passed !== null && typeof entry.verification_passed !== "boolean")
      || (entry.verification_sequence === null) !== (entry.verification_passed === null)
      || !Number.isSafeInteger(entry.body_length)
      || (entry.body_length as number) < 0 || (entry.body_length as number) > 8000) throw invalid();
    const heading = `## ${entry.id}\n\n`;
    if (!remaining.startsWith(heading)) throw invalid();
    const start = heading.length;
    const end = start + (entry.body_length as number);
    if (remaining.slice(end, end + 2) !== "\n\n") throw invalid();
    const body = remaining.slice(start, end);
    if (entry.handoff_at !== null) validateHandoff({ title: entry.title, kind: entry.kind, body });
    else if (body !== "") throw invalid();
    const { body_length, ...activity } = entry;
    activities.push({ ...activity, body } as Activity);
    ids.add(entry.id);
    remaining = remaining.slice(end + 2);
  }
  if (remaining !== "") throw invalid();
  return { schema_version: 1, last_event: meta.last_event as number, updated_at: meta.updated_at as string | null, activities };
}

export function readSnapshot(fs: FileSystem, root: string): Snapshot | undefined {
  const file = regularPath(fs, root, nowPath);
  return fs.existsSync(file) ? parseSnapshot(fs.readFileSync(file, "utf8")) : undefined;
}

export function writeSnapshot(fs: FileSystem, root: string, snapshot: Snapshot): void {
  replaceContinuityFile(fs, regularPath(fs, root, nowPath), renderSnapshot(snapshot));
}
