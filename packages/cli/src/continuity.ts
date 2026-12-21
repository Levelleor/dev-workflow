import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { disk, type FileSystem, withRecordLock } from "./fs.js";
import { listRecords, type RecordEntry } from "./records.js";
import { taskBlockers } from "./task.js";
import type { VerifyResult } from "./verify.js";
import {
  activityPattern, appendEvent, emptySnapshot, type Activity, type ActivityEvent, type ActivityKind,
  type EventInput, readJournal, readSnapshot, renderSnapshot, replaceContinuityFile, storyPattern,
  type Snapshot, validateHandoff, writeSnapshot,
} from "./continuity-store.js";

function applies(event: ActivityEvent, id: string): boolean {
  if (event.activity) return event.activity === id;
  if (event.story) return event.story === id;
  // Unscoped knowledge changes and verification events can affect any activity.
  return event.type === "record.created" || event.type.startsWith("verification.");
}

function projectSnapshot(records: RecordEntry[], events: ActivityEvent[]): Snapshot {
  const snapshot = emptySnapshot();
  const latest = events.at(-1);
  snapshot.last_event = latest?.sequence ?? 0;
  snapshot.updated_at = latest?.at ?? null;
  const activities = new Map<string, Activity>();
  const byId = new Map(records.map(record => [record.id, record]));
  // Current records are authoritative even if an operation was interrupted before logging.
  for (const story of records.filter(record => record.type === "story" && record.status === "in-progress")) {
    activities.set(story.id, {
      id: story.id, title: story.title.replace(/\s+/g, " ").trim().slice(0, 200), kind: "implementation", story: story.id,
      status: story.status, updated_at: null, handoff_at: null, handoff_sequence: null, body: "", stale: false,
      blockers: taskBlockers(story, byId), verification_sequence: null, verification_passed: null,
    });
  }
  for (const event of events) {
    if (event.type === "handoff.saved" && event.handoff && event.activity) {
      const existing = activities.get(event.activity);
      if (event.story && !existing) continue;
      activities.set(event.activity, {
        id: event.activity, ...event.handoff, story: event.story ?? null,
        title: existing?.story ? existing.title : event.handoff.title,
        status: existing?.status ?? "active", updated_at: event.at,
        handoff_at: event.at, handoff_sequence: event.sequence, stale: false,
        blockers: existing?.blockers ?? [], verification_sequence: existing?.verification_sequence ?? null,
        verification_passed: existing?.verification_passed ?? null,
      });
    } else if (event.type === "handoff.closed" && event.activity) {
      activities.delete(event.activity);
    } else {
      for (const activity of activities.values()) {
        if (!applies(event, activity.id)) continue;
        activity.updated_at = event.at;
        if (activity.handoff_sequence !== null) activity.stale = true;
        if (event.verification) {
          activity.verification_sequence = event.sequence;
          activity.verification_passed = event.verification.passed;
        }
      }
    }
  }
  snapshot.activities = [...activities.values()].sort((a, b) => a.id.localeCompare(b.id));
  return snapshot;
}

function readState(fs: FileSystem, root: string) {
  // Read the snapshot first, because writers commit the journal before the snapshot.
  const saved = readSnapshot(fs, root);
  const events = readJournal(fs, root);
  if (saved && saved.last_event > events.length) {
    throw new Error("docs/NOW.md refers to missing activity history. Restore the journal before updating.");
  }
  const records = listRecords(fs, root);
  const snapshot = projectSnapshot(records, events);
  return { events, saved, records, snapshot };
}

/** Keep local handoffs and history out of commits, including on older installs. */
export function ensureContinuityIgnore(fs: FileSystem, root: string): void {
  const path = join(root, ".gitignore");
  if (fs.existsSync(path) && !fs.lstatSync(path).isFile()) throw new Error("Expected a regular .gitignore file.");
  const old = fs.existsSync(path) ? fs.readFileSync(path, "utf8") : "";
  const patterns = ["/docs/NOW.md", ".agentctl/runtime/", "*.agentctl.tmp"];
  const missing = patterns.filter(pattern => !old.split(/\r?\n/).includes(pattern));
  if (missing.length) replaceContinuityFile(fs, path, (old && !old.endsWith("\n") ? old + "\n" : old) + missing.join("\n") + "\n");
}

export function initializeContinuity(fs: FileSystem, root: string): void {
  withRecordLock(fs, root, () => {
    ensureContinuityIgnore(fs, root);
    if (!fs.existsSync(join(root, "docs/NOW.md"))) {
      const { snapshot } = readState(fs, root);
      writeSnapshot(fs, root, snapshot);
    }
  });
}

function commitEvent(fs: FileSystem, root: string, state: ReturnType<typeof readState>, input: EventInput): ActivityEvent {
  ensureContinuityIgnore(fs, root);
  const event = appendEvent(fs, root, state.events, input);
  writeSnapshot(fs, root, projectSnapshot(state.records, state.events));
  return event;
}

/** Existing commands keep their receipts and lifecycle semantics if optional tracking fails. */
export function observeActivity(fs: FileSystem, root: string, event: EventInput, warn: (message: string) => void): void {
  try {
    withRecordLock(fs, root, () => {
      const events = readJournal(fs, root);
      const saved = readSnapshot(fs, root);
      if (saved && saved.last_event > events.length) throw new Error("Missing activity history.");
      ensureContinuityIgnore(fs, root);
      appendEvent(fs, root, events, event);
      // Even when current records are malformed (for example, a failed docs gate),
      // the observed verification or mutation stays in history.
      writeSnapshot(fs, root, projectSnapshot(listRecords(fs, root), events));
    });
  } catch {
    warn("Project operation finished, but continuity tracking could not be updated. Inspect docs/NOW.md and the activity journal with agentctl now.");
  }
}

export function saveHandoff(fs: FileSystem, root: string, input: { id?: string; title?: string; kind?: ActivityKind; body: string }) {
  return withRecordLock(fs, root, () => {
    const state = readState(fs, root);
    const id = input.id ?? `ACT-${String(state.events.length + 1).padStart(6, "0")}`;
    const current = state.snapshot.activities.find(activity => activity.id === id);
    if (input.id && !current) throw new Error(`No active activity ${id}. Start a new activity or claim its story first.`);
    if (current?.story && (input.kind !== undefined || input.title !== undefined)) {
      throw new Error("Story activity title and kind are managed by agentctl.");
    }
    const handoff = {
      title: input.title ?? current?.title,
      kind: input.kind ?? current?.kind,
      body: input.body.replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, ""),
    };
    validateHandoff(handoff);
    return commitEvent(fs, root, state, {
      type: "handoff.saved", activity: id, ...(storyPattern.test(id) ? { story: id } : {}), handoff,
    });
  });
}

export function closeHandoff(fs: FileSystem, root: string, id: string) {
  return withRecordLock(fs, root, () => {
    const state = readState(fs, root);
    if (!activityPattern.test(id) || !state.snapshot.activities.some(activity => activity.id === id)) {
      throw new Error(`No active standalone activity ${id}. Use the task lifecycle to close story activity.`);
    }
    return commitEvent(fs, root, state, { type: "handoff.closed", activity: id });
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
  const { events, records, saved, snapshot } = readState(fs, root);
  const byId = new Map(records.map(record => [record.id, record]));
  const stories = records.filter(record => record.type === "story");
  const workspace = workspaceInfo(fs, root);
  const warnings: string[] = [];
  if (!saved || renderSnapshot(saved) !== renderSnapshot(snapshot)) {
    warnings.push("The saved NOW.md is missing or outdated. Showing reconstructed current state; the next recorded activity will refresh it.");
  }
  const activities = snapshot.activities.map(activity => {
    const verification = activity.verification_sequence === null ? null : events[activity.verification_sequence - 1];
    return { ...activity, verification };
  });
  const lastStoryEvent = [...events].reverse().find(event => event.story && [
    "task.claimed", "task.deferred", "task.implemented", "task.completion-failed", "handoff.saved", "task.note-added", "task.note-removed",
  ].includes(event.type));
  const lastStory = lastStoryEvent && byId.get(lastStoryEvent.story!);
  return {
    ...snapshot, activities, warnings, workspace,
    last_story: lastStory && lastStoryEvent ? { id: lastStory.id, title: lastStory.title, status: lastStory.status, event: lastStoryEvent.type, at: lastStoryEvent.at } : null,
    queue: stories.filter(story => ["pending", "ready"].includes(story.status))
      .map(story => ({ id: story.id, title: story.title, status: story.status, blockers: taskBlockers(story, byId) })),
    proposed: stories.filter(story => story.status === "proposed").length,
    deferred: stories.filter(story => story.status === "deferred").length,
    last_verification: [...events].reverse().find(event => event.verification) ?? null,
    recent_events: events.slice(-10).map(({ handoff, ...event }) => event),
  };
}
