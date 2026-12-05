import { isAlias, isScalar } from "yaml";
import { withRecordLock, writeFileAtomically, type FileSystem } from "./fs.js";
import { readFrontmatter } from "./frontmatter.js";
import { listRecords, type RecordEntry } from "./records.js";
import { buildTaskContext, type TaskContext } from "./context.js";

const available = new Set(["pending", "ready"]);
const deferrable = new Set(["proposed", "pending", "ready", "in-progress"]);
const done = new Set(["implemented", "accepted", "completed"]);

export type BlockedTask = { id: string; reasons: string[] };
export type TaskSelection =
  | { ok: true; task: RecordEntry }
  | { ok: false; code: string; message: string; blocked: BlockedTask[] };

function identifiers(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`Expected an array of IDs in ${field}.`);
  }
  return value;
}

export function taskDependencyIds(task: RecordEntry): string[] {
  return [...new Set([...identifiers(task.metadata.depends_on, "depends_on"), ...identifiers(task.metadata.blocked_by, "blocked_by")])];
}

export function taskBlockers(task: RecordEntry, all: ReadonlyMap<string, RecordEntry>): string[] {
  const reasons: string[] = [];
  if (task.metadata.blocked === true) {
    const reason = task.metadata.blocked_reason;
    reasons.push(typeof reason === "string" && reason.trim()
      ? reason.trim()
      : "Explicitly blocked (no reason provided)");
  }
  const parent = task.metadata.parent;
  if (typeof parent !== "string" || all.get(parent)?.type !== "prd") {
    reasons.push(`Missing PRD parent: ${String(parent ?? "(none)")}`);
  }
  for (const id of taskDependencyIds(task)) {
    if (id === task.id) { reasons.push("Task depends on itself"); continue; }
    const dependency = all.get(id);
    if (!dependency) reasons.push(`Missing dependency: ${id}`);
    else if (!done.has(dependency.status)) reasons.push(`Waiting for ${id} [${dependency.status}]`);
  }
  return reasons;
}

/** Priority 1 is highest; missing priority is 3. IDs break ties. */
export function taskPriority(task: RecordEntry): number {
  const value = task.metadata.priority;
  if (value === undefined) return 3;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 5) {
    throw new Error(`Invalid priority for ${task.id}; expected an integer from 1 to 5.`);
  }
  return value;
}

export function selectNextTask(fs: FileSystem, root: string): TaskSelection {
  const stories = listRecords(fs, root, "story");
  const ids = new Set<string>();
  for (const task of stories) {
    if (ids.has(task.id)) {
      return {
        ok: false, code: "DUPLICATE_TASK_ID",
        message: `Multiple task records have ID ${task.id}. Resolve the duplicate before claiming.`, blocked: [],
      };
    }
    ids.add(task.id);
  }
  const active = stories.filter((task) => task.status === "in-progress");
  if (active.length) {
    return {
      ok: false, code: "TASK_IN_PROGRESS",
      message: `${active.map((task) => task.id).join(", ")} already in progress. Use 'agentctl task getcontext' or 'agentctl task complete'.`,
      blocked: [],
    };
  }
  const candidates = stories.filter((task) => available.has(task.status));
  if (!candidates.length) {
    const proposed = stories.filter((task) => task.status === "proposed").length;
    const deferred = stories.filter((task) => task.status === "deferred").length;
    return {
      ok: false, code: proposed || deferred ? "NO_READY_TASKS" : "NO_PENDING_TASKS",
      message: [
        proposed || deferred ? "No pending/ready tasks." : "No pending/ready tasks remain.",
        ...(proposed ? [`${proposed} proposed task(s) must be made pending before claiming.`] : []),
        ...(deferred ? [`${deferred} deferred task(s). Use agentctl task resume ID to return a story to the queue.`] : []),
      ].join(" "),
      blocked: [],
    };
  }
  const all = new Map(listRecords(fs, root).map((record) => [record.id, record]));
  const blocked: BlockedTask[] = [];
  const ready: RecordEntry[] = [];
  for (const task of candidates) {
    const reasons = taskBlockers(task, all);
    if (reasons.length) blocked.push({ id: task.id, reasons });
    else ready.push(task);
  }
  if (!ready.length) {
    return { ok: false, code: "ALL_BLOCKED", message: "All pending tasks have unresolved blockers.", blocked };
  }
  ready.sort((a, b) => taskPriority(a) - taskPriority(b) || a.id.localeCompare(b.id));
  return { ok: true, task: ready[0] };
}

/** An explicit claim bypasses queue priority, never eligibility or ownership rules. */
export function selectTaskById(fs: FileSystem, root: string, id: string): TaskSelection {
  if (!/^STORY-\d{4,}$/.test(id)) {
    return { ok: false, code: "INVALID_TASK_ID", message: `Expected a stable task ID such as STORY-0001, got '${id}'.`, blocked: [] };
  }
  const stories = listRecords(fs, root, "story");
  const active = stories.filter((task) => task.status === "in-progress");
  if (active.length) {
    return {
      ok: false, code: "TASK_IN_PROGRESS",
      message: `${active.map((task) => task.id).join(", ")} already in progress. Use 'agentctl task getcontext' or 'agentctl task complete'.`,
      blocked: [],
    };
  }
  const matches = stories.filter((task) => task.id === id);
  if (matches.length > 1) {
    return { ok: false, code: "DUPLICATE_TASK_ID", message: `Multiple task records have ID ${id}. Resolve the duplicate before claiming.`, blocked: [] };
  }
  const task = matches[0];
  if (!task) {
    return { ok: false, code: "UNKNOWN_TASK", message: `No task with ID ${id} exists.`, blocked: [] };
  }
  if (!available.has(task.status)) {
    return {
      ok: false, code: "TASK_NOT_READY",
      message: `${id} has status '${task.status}', not pending or ready.`,
      blocked: [],
    };
  }
  const all = new Map(listRecords(fs, root).map((record) => [record.id, record]));
  const reasons = taskBlockers(task, all);
  if (reasons.length) {
    return { ok: false, code: "TASK_BLOCKED", message: `${id} has unresolved blockers.`, blocked: [{ id, reasons }] };
  }
  return { ok: true, task };
}

function changeStatus(fs: FileSystem, record: RecordEntry, status: "in-progress" | "implemented" | "deferred" | "pending"): void {
  const raw = fs.readFileSync(record.file, "utf8");
  const parsed = readFrontmatter(raw);
  if (!parsed) throw new Error(`Missing frontmatter for ${record.id}.`);
  const field = parsed.document.get("status", true);
  if ((!isScalar(field) && !isAlias(field)) || !field.range) throw new Error(`Missing status field in ${record.id}.`);
  const start = parsed.start + field.range[0];
  const end = parsed.start + field.range[1];
  const newline = /\r?\n$/.exec(raw.slice(start, end))?.[0] ?? "";
  writeFileAtomically(fs, record.file, raw.slice(0, start) + status + newline + raw.slice(end));
}

export type TaskBlockState = { id: string; blocked: boolean; blocked_reason?: string };

/** Change only the explicit claim gate; dependencies and lifecycle remain independent. */
function changeTaskBlock(fs: FileSystem, root: string, id: string, reason?: string): TaskBlockState {
  if (!/^STORY-\d{4,}$/.test(id)) throw new Error("Expected a stable task ID such as STORY-0001.");
  return withRecordLock(fs, root, () => {
    const matches = listRecords(fs, root, "story").filter((task) => task.id === id);
    if (!matches.length) throw new Error(`Unknown task: ${id}`);
    if (matches.length > 1) throw new Error(`Duplicate task ID: ${id}`);
    const task = matches[0];
    if (reason !== undefined && !available.has(task.status) && task.status !== "proposed") {
      throw new Error(`Cannot block ${id} with status '${task.status}'; only proposed, pending or ready tasks may be blocked.`);
    }
    const raw = fs.readFileSync(task.file, "utf8");
    const front = readFrontmatter(raw);
    if (!front) throw new Error(`Missing frontmatter for ${id}.`);
    if (reason === undefined) {
      front.document.delete("blocked");
      front.document.delete("blocked_reason");
    } else {
      front.document.set("blocked", true);
      front.document.set("blocked_reason", reason);
    }
    const newline = raw.slice(0, front.start).endsWith("\r\n") ? "\r\n" : "\n";
    const header = front.document.toString().replace(/\r?\n/g, newline);
    const next = raw.slice(0, front.start) + header + raw.slice(front.end);
    // Reject invalid YAML (for example, aliases to a removed anchor) before writing.
    readFrontmatter(next);
    if (next !== raw) writeFileAtomically(fs, task.file, next);
    return reason === undefined ? { id, blocked: false } : { id, blocked: true, blocked_reason: reason };
  });
}

export function blockTask(fs: FileSystem, root: string, id: string, reason: string): TaskBlockState {
  const text = reason.trim();
  if (!text) throw new Error("--reason must contain a non-empty blocker reason.");
  return changeTaskBlock(fs, root, id, text);
}

export function unblockTask(fs: FileSystem, root: string, id: string): TaskBlockState {
  return changeTaskBlock(fs, root, id);
}

function activeTask(fs: FileSystem, root: string, id?: string): RecordEntry {
  const active = listRecords(fs, root, "story").filter((task) => task.status === "in-progress");
  const selected = id ? active.find((task) => task.id === id) : active.length === 1 ? active[0] : undefined;
  if (!selected) {
    if (!active.length) throw new Error("No task is in progress. Use 'agentctl task claim next'.");
    throw new Error(id ? `Task ${id} is not in progress.` : "Multiple tasks are in progress. Specify a task ID.");
  }
  return selected;
}

export type ClaimResult =
  | { ok: true; task: { id: string; title: string; status: "in-progress" } }
  | Extract<TaskSelection, { ok: false }>;

export function claimTask(fs: FileSystem, root: string, id: string): ClaimResult {
  return withRecordLock(fs, root, () => {
    const choice = id === "next" ? selectNextTask(fs, root) : selectTaskById(fs, root, id);
    if (!choice.ok) return choice;
    // Claiming changes task state only. getcontext assembles the full assignment.
    changeStatus(fs, choice.task, "in-progress");
    return {
      ok: true,
      task: { id: choice.task.id, title: choice.task.title, status: "in-progress" },
    };
  });
}

export function claimNextTask(fs: FileSystem, root: string): ClaimResult {
  return claimTask(fs, root, "next");
}

export function getActiveTaskContext(fs: FileSystem, root: string, id?: string): TaskContext {
  return buildTaskContext(fs, root, activeTask(fs, root, id));
}

export function completeTask(fs: FileSystem, root: string, id?: string): RecordEntry {
  return withRecordLock(fs, root, () => {
    const task = activeTask(fs, root, id);
    changeStatus(fs, task, "implemented");
    return { ...task, status: "implemented", metadata: { ...task.metadata, status: "implemented" } };
  });
}

/** Explicit planning transitions never claim work or change its dependencies. */
function transitionDeferredTask(fs: FileSystem, root: string, id: string, status: "deferred" | "pending"): RecordEntry {
  return withRecordLock(fs, root, () => {
    if (!/^STORY-\d{4,}$/.test(id)) throw new Error(`Expected a stable task ID such as STORY-0001, got '${id}'.`);
    const matches = listRecords(fs, root, "story").filter((task) => task.id === id);
    if (matches.length > 1) throw new Error(`Multiple task records have ID ${id}. Resolve the duplicate before changing status.`);
    const task = matches[0];
    if (!task) throw new Error(`No task with ID ${id} exists.`);
    const allowed = status === "deferred" ? deferrable.has(task.status) : task.status === "deferred";
    if (!allowed) throw new Error(`Cannot ${status === "deferred" ? "defer" : "resume"} ${id} from status '${task.status}'.`);
    changeStatus(fs, task, status);
    return { ...task, status, metadata: { ...task.metadata, status } };
  });
}

export function deferTask(fs: FileSystem, root: string, id: string): RecordEntry {
  return transitionDeferredTask(fs, root, id, "deferred");
}

export function resumeTask(fs: FileSystem, root: string, id: string): RecordEntry {
  return transitionDeferredTask(fs, root, id, "pending");
}
