import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { disk, type FileSystem, withRecordLock } from "./fs.js";
import { listRecords, type RecordEntry } from "./records.js";
import { taskBlockers } from "./task.js";
import type { VerifyResult } from "./verify.js";
import {
  activityPattern, appendEvent, emptySnapshot, type Activity, type ActivityEvent, type ActivityKind, type TimedEvent,
  type EventInput, readJournal, readSnapshot, renderSnapshot, replaceContinuityFile, storyPattern,
  type Snapshot, validateHandoff, writeSnapshot,
} from "./continuity-store.js";

function applies(event: TimedEvent, id: string): boolean {
  if (event.activity) return event.activity === id;
  if (event.story) return event.story === id;
  // Unscoped knowledge changes and verification events can affect any activity.
  return event.type === "record.created" || event.type.startsWith("verification.");
}

/** Story records supply the live lifecycle; NOW.md supplies independent handoff context. */
function reconcileSnapshot(records: RecordEntry[], saved: Snapshot | undefined): Snapshot {
  const snapshot = saved ?? emptySnapshot();
  const active = new Map(snapshot.activities.filter(activity => activity.story === null).map(activity => [activity.id, activity]));
  const byId = new Map(records.map(record => [record.id, record]));
  for (const story of records.filter(record => record.type === "story" && record.status === "in-progress")) {
    const previous = snapshot.activities.find(activity => activity.id === story.id);
    active.set(story.id, {
      id: story.id, kind: "implementation", story: story.id,
      updated_at: previous?.updated_at ?? null, handoff_at: previous?.handoff_at ?? null,
      stale: previous?.stale ?? false, body: previous?.body ?? "", verification: previous?.verification ?? null,
      title: story.title.replace(/\s+/g, " ").trim().slice(0, 200), status: story.status, blockers: taskBlockers(story, byId),
    });
  }
  return { ...snapshot, activities: [...active.values()].sort((a, b) => a.id.localeCompare(b.id)) };
}

function applyActivity(snapshot: Snapshot, event: TimedEvent): Snapshot {
  const activities = new Map(snapshot.activities.map(activity => [activity.id, activity]));
  let nextActivityId = snapshot.next_activity_id;
  if (event.type === "handoff.saved" && event.handoff && event.activity) {
    const current = activities.get(event.activity);
    if (!current && !event.story) nextActivityId++;
    activities.set(event.activity, {
      id: event.activity, ...event.handoff, story: event.story ?? null,
      title: current?.story ? current.title : event.handoff.title,
      status: current?.status ?? "active", updated_at: event.at,
      handoff_at: event.at, stale: false, blockers: current?.blockers ?? [],
      verification: current?.verification ?? null,
    });
  } else if (event.type === "handoff.closed" && event.activity) {
    activities.delete(event.activity);
  } else {
    for (const activity of activities.values()) {
      if (!applies(event, activity.id)) continue;
      const verification = event.verification ? {
        at: event.at, type: event.type, ...(event.story ? { story: event.story } : {}),
        ...(event.code ? { code: event.code } : {}), verification: event.verification,
      } : event.type === "task.claimed" ? null : activity.verification;
      activities.set(activity.id, { ...activity, updated_at: event.at, stale: activity.handoff_at !== null, verification });
    }
  }
  return { ...snapshot, next_activity_id: nextActivityId,
    activities: [...activities.values()].sort((a, b) => a.id.localeCompare(b.id)) };
}

function readState(fs: FileSystem, root: string) {
  const saved = readSnapshot(fs, root);
  const records = listRecords(fs, root);
  return { saved, records, snapshot: reconcileSnapshot(records, saved) };
}

/** Keep runtime data and temporary writes out of version control. */
function ensureContinuityGitFiles(fs: FileSystem, root: string): void {
  const path = join(root, ".gitignore");
  if (fs.existsSync(path) && !fs.lstatSync(path).isFile()) throw new Error("Expected a regular .gitignore file.");
  const old = fs.existsSync(path) ? fs.readFileSync(path, "utf8") : "";
  const lines = old.split(/\r?\n/);
  const newline = old.includes("\r\n") ? "\r\n" : "\n";
  const patterns = [".agentctl/runtime/", "*.agentctl.tmp"];
  const missing = patterns.filter(pattern => !lines.includes(pattern));
  let next = old;
  if (missing.length) next += (next && !next.endsWith(newline) ? newline : "") + missing.join(newline) + newline;
  if (next !== old) replaceContinuityFile(fs, path, next);

  // Keep the tracked snapshot stable on Windows checkouts.
  const attributes = join(root, ".gitattributes");
  if (fs.existsSync(attributes) && !fs.lstatSync(attributes).isFile()) throw new Error("Expected a regular .gitattributes file.");
  const original = fs.existsSync(attributes) ? fs.readFileSync(attributes, "utf8") : "";
  const rules = ["/docs/NOW.md text eol=lf"];
  const additions = rules.filter(rule => !original.split(/\r?\n/).includes(rule));
  if (additions.length) replaceContinuityFile(fs, attributes,
    (original && !original.endsWith("\n") ? original + "\n" : original) + additions.join("\n") + "\n");
}

export function initializeContinuity(fs: FileSystem, root: string): void {
  withRecordLock(fs, root, () => {
    const { saved, snapshot } = readState(fs, root);
    ensureContinuityGitFiles(fs, root);
    if (!saved || renderSnapshot(saved) !== renderSnapshot(snapshot)) {
      writeSnapshot(fs, root, snapshot);
    }
  });
}

function withPreviousHandoff(state: ReturnType<typeof readState>, event: TimedEvent): TimedEvent {
  if (!["handoff.saved", "handoff.closed", "task.implemented", "task.deferred"].includes(event.type)) return event;
  const previous = state.saved?.activities.find(activity => activity.id === (event.activity ?? event.story));
  if (!previous?.body) return event;
  return { ...event, previous_handoff: { title: previous.title, kind: previous.kind, body: previous.body } };
}

function recordLocalEvent(fs: FileSystem, root: string, event: TimedEvent, warn: (message: string) => void): TimedEvent | ActivityEvent {
  try {
    return appendEvent(fs, root, event);
  } catch {
    warn("The local activity journal could not be updated. Inspect it with agentctl history. NOW.md is independent of this journal.");
    return event;
  }
}

function updateSnapshot(fs: FileSystem, root: string, state: ReturnType<typeof readState>, event: TimedEvent): void {
  ensureContinuityGitFiles(fs, root);
  const next = applyActivity(state.snapshot, event);
  if (!state.saved || renderSnapshot(state.saved) !== renderSnapshot(next)) {
    writeSnapshot(fs, root, { ...next, updated_at: event.at });
  }
}

function commitHandoff(fs: FileSystem, root: string, state: ReturnType<typeof readState>, input: EventInput, warn: (message: string) => void) {
  const event = withPreviousHandoff(state, { ...input, at: new Date().toISOString() });
  updateSnapshot(fs, root, state, event);
  return recordLocalEvent(fs, root, event, warn);
}

/** The underlying project operation has already finished. Attempt both updates independently. */
export function observeActivity(fs: FileSystem, root: string, input: EventInput, warn: (message: string) => void): void {
  try {
    withRecordLock(fs, root, () => {
      let event: TimedEvent = { ...input, at: new Date().toISOString() };
      try {
        const state = readState(fs, root);
        event = withPreviousHandoff(state, event);
        updateSnapshot(fs, root, state, event);
      } catch {
        warn("Project operation finished, but NOW.md could not be updated. Inspect current records with agentctl now.");
      }
      recordLocalEvent(fs, root, event, warn);
    });
  } catch {
    warn("Project operation finished, but continuity tracking could not acquire the record lock.");
  }
}

export function saveHandoff(fs: FileSystem, root: string, input: { id?: string; title?: string; kind?: ActivityKind; body: string }, warn: (message: string) => void) {
  return withRecordLock(fs, root, () => {
    const state = readState(fs, root);
    if (!input.id && state.snapshot.next_activity_id >= Number.MAX_SAFE_INTEGER) throw new Error("Activity IDs exhausted.");
    const id = input.id ?? `ACT-${String(state.snapshot.next_activity_id).padStart(6, "0")}`;
    const current = state.snapshot.activities.find(activity => activity.id === id);
    if (input.id && !current) throw new Error(`No active activity ${id}. Start a new activity or claim its story first.`);
    if (current?.story && (input.kind !== undefined || input.title !== undefined)) {
      throw new Error("Story activity title and kind are managed by agentctl.");
    }
    const handoff = {
      title: input.title ?? current?.title,
      kind: input.kind ?? current?.kind,
      body: input.body.replaceAll("\r\n", "\n").replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, ""),
    };
    validateHandoff(handoff);
    return commitHandoff(fs, root, state, {
      type: "handoff.saved", activity: id, ...(storyPattern.test(id) ? { story: id } : {}), handoff,
    }, warn);
  });
}

export function closeHandoff(fs: FileSystem, root: string, id: string, warn: (message: string) => void) {
  return withRecordLock(fs, root, () => {
    const state = readState(fs, root);
    if (!activityPattern.test(id) || !state.snapshot.activities.some(activity => activity.id === id)) {
      throw new Error(`No active standalone activity ${id}. Use the task lifecycle to close story activity.`);
    }
    return commitHandoff(fs, root, state, { type: "handoff.closed", activity: id }, warn);
  });
}

export function activeStoryId(fs: FileSystem, root: string): string | undefined {
  try {
    const active = listRecords(fs, root, "story").filter(record => record.status === "in-progress");
    return active.length === 1 ? active[0].id : undefined;
  } catch { return undefined; }
}

export function workspaceInfo(fs: FileSystem, root: string) {
  if (fs !== disk) return null;
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8", timeout: 3000, maxBuffer: 1024 * 1024,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
    return result.status === 0 ? result.stdout.trimEnd() : null;
  };
  const revision = git("rev-parse", "HEAD");
  const status = git("status", "--porcelain=v1", "--untracked-files=normal");
  if (status === null) return null;
  return { revision, branch: git("branch", "--show-current"), dirty: status.length > 0 };
}

export function historicalVerification(result: VerifyResult, workspace: ReturnType<typeof workspaceInfo>) {
  return {
    selection: result.selection, passed: result.passed, revision: workspace?.revision ?? null, dirty: workspace?.dirty ?? null,
    checks: result.checks.map(({ name, passed, exitCode, timedOut, durationMs }) => ({
      name, passed, exitCode, timedOut: timedOut ?? false, durationMs,
    })),
  };
}

export function projectNow(fs: FileSystem, root: string) {
  const { records, saved, snapshot } = readState(fs, root);
  const byId = new Map(records.map(record => [record.id, record]));
  const stories = records.filter(record => record.type === "story");
  const workspace = workspaceInfo(fs, root);
  const warnings: string[] = [];
  let events: ActivityEvent[] = [];
  try { events = readJournal(fs, root); } catch {
    warnings.push("Local activity history is unreadable. Current handoffs are available from NOW.md.");
  }
  if (!saved || renderSnapshot(saved) !== renderSnapshot(snapshot)) {
    warnings.push("The saved NOW.md is missing or outdated. Showing reconstructed current state; the next recorded activity will refresh it.");
  }
  const lastStoryEvent = [...events].reverse().find(event => event.story && [
    "task.claimed", "task.deferred", "task.implemented", "task.completion-failed", "handoff.saved", "task.note-added", "task.note-removed",
  ].includes(event.type));
  const lastStory = lastStoryEvent && byId.get(lastStoryEvent.story!);
  return {
    ...snapshot, warnings, workspace,
    last_story: lastStory && lastStoryEvent ? { id: lastStory.id, title: lastStory.title, status: lastStory.status, event: lastStoryEvent.type, at: lastStoryEvent.at } : null,
    queue: stories.filter(story => ["pending", "ready"].includes(story.status))
      .map(story => ({ id: story.id, title: story.title, status: story.status, blockers: taskBlockers(story, byId) })),
    proposed: stories.filter(story => story.status === "proposed").length,
    deferred: stories.filter(story => story.status === "deferred").length,
    last_verification: [...events].reverse().find(event => event.verification) ?? null,
    recent_events: events.slice(-10).map(({ handoff, previous_handoff, ...event }) => event),
  };
}
