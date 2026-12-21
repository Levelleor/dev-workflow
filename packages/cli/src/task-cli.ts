import { activeStoryId, historicalVerification, observeActivity, workspaceInfo } from "./continuity.js";
import { flag, type Flags } from "./cli-arguments.js";
import type { CommandDefinition } from "./cli-command.js";
import { renderTaskPrompt } from "./context.js";
import { formatVerification, renderVerification, verificationVerbose } from "./verification-output.js";
import { expandStoryId } from "./story-id.js";
import { addTaskNote, listTaskNotes, removeTaskNote } from "./task-notes.js";
import { blockTask, claimTask, completeTask, deferTask, getActiveTaskContext, resumeTask, unblockTask } from "./task.js";

function requirePositionalId(flags: Flags): void {
  if (Object.hasOwn(flags, "id")) throw new Error("Use positional task IDs, e.g. 'agentctl task claim STORY-0001'.");
}

const noteTarget = "Omit ID to use the active task, or place a canonical or numeric story ID before notes.";

const notes: CommandDefinition = {
  name: "notes",
  leadingArgument: "ID",
  summary: "Manage notes stored in a story's Markdown.",
  details: [
    noteTarget,
    "Example: agentctl task STORY-0001 notes add \"Review timeout behavior\"",
  ].join("\n"),
  children: [
    {
      name: "add",
      summary: "Add a note to a story.",
      syntax: '"TEXT" [--json]',
      details: noteTarget,
      run({ args, leadingArgs, fs, root, json, emit, usage, warn }) {
        if (args.length !== 1) throw new Error(`Usage: ${usage}`);
        const story = expandStoryId(leadingArgs[0]) ?? activeStoryId(fs, root);
        const note = addTaskNote(fs, root, args[0], expandStoryId(leadingArgs[0]));
        observeActivity(fs, root, { type: "task.note-added", story, note: note.id }, warn);
        emit(json ? note : `Added ${note.id}: ${note.text}`);
        return 0;
      },
    },
    {
      name: "list",
      summary: "List a story's notes and their IDs.",
      syntax: "[--json]",
      details: noteTarget,
      run({ args, leadingArgs, fs, root, json, emit, usage }) {
        if (args.length) throw new Error(`Usage: ${usage}`);
        const result = listTaskNotes(fs, root, expandStoryId(leadingArgs[0]));
        emit(json ? result : result.notes.map((note) => `${note.id}: ${note.text}`).join("\n") || "No notes.");
        return 0;
      },
    },
    {
      name: "remove",
      summary: "Remove a note by its ID, such as N001.",
      syntax: "NOTE-ID [--json]",
      details: noteTarget,
      run({ args, leadingArgs, fs, root, json, emit, usage, warn }) {
        if (args.length !== 1) throw new Error(`Usage: ${usage}`);
        const story = expandStoryId(leadingArgs[0]) ?? activeStoryId(fs, root);
        const note = removeTaskNote(fs, root, args[0], expandStoryId(leadingArgs[0]));
        observeActivity(fs, root, { type: "task.note-removed", story, note: note.id }, warn);
        emit(json ? note : `Removed ${note.id}.`);
        return 0;
      },
    },
  ],
};

export const taskCommand: CommandDefinition = {
  name: "task",
  summary: "Claim work, get task context, manage blockers or notes, defer or resume work, and mark implementation complete.",
  details: [
    "Use positional task IDs in canonical (STORY-0054) or numeric (54) format.",
    "Task lifecycle: pending or ready → in-progress → implemented (all gates pass). Independent review and acceptance are separate.",
    "Only one task can be in progress per working tree.",
    "Deferred stories are not claimable until resumed to pending.",
  ].join("\n"),
  children: [
    notes,
    {
      name: "defer",
      summary: "Postpone a story and remove it from the implementation queue.",
      syntax: "ID --reason TEXT [--json]",
      details: "A non-empty reason is required. Accepts proposed, pending, ready, or in-progress stories. Deferring in-progress work releases the task slot but does not undo file changes. Stop any active worker before deferring.",
      run({ args, flags, fs, root, json, emit, usage, warn }) {
        requirePositionalId(flags);
        if (args.length !== 1) throw new Error(`Usage: ${usage}`);
        const unknown = Object.keys(flags).find((name) => name !== "json" && name !== "reason");
        if (unknown) throw new Error(`Unknown option: --${unknown}`);
        const reason = flag(flags, "reason");
        if (!reason?.trim()) throw new Error("--reason must contain a non-empty deferral reason.");
        const task = deferTask(fs, root, expandStoryId(args[0]), reason);
        observeActivity(fs, root, { type: "task.deferred", story: task.id }, warn);
        emit(json ? { id: task.id, status: task.status, deferred_reason: task.metadata.deferred_reason } : `${task.id} marked deferred: ${task.metadata.deferred_reason}`);
        return 0;
      },
    },
    {
      name: "resume",
      summary: "Return a deferred story to the pending queue.",
      syntax: "ID [--json]",
      details: "Only deferred stories can be resumed. This does not claim work or bypass dependencies.",
      run({ args, flags, fs, root, json, emit, usage, warn }) {
        requirePositionalId(flags);
        if (args.length !== 1) throw new Error(`Usage: ${usage}`);
        const unknown = Object.keys(flags).find((name) => name !== "json");
        if (unknown) throw new Error(`Unknown option: --${unknown}`);
        const task = resumeTask(fs, root, expandStoryId(args[0]));
        observeActivity(fs, root, { type: "task.resumed", story: task.id }, warn);
        emit(json ? { id: task.id, status: task.status } : `${task.id} marked pending.`);
        return 0;
      },
    },
    {
      name: "block",
      summary: "Explicitly block a story from being claimed.",
      syntax: "ID --reason TEXT [--json]",
      details: "A non-empty reason is required. Blocks proposed, pending or ready stories without changing their status or dependencies. Repeating the command updates the reason.",
      run({ args, flags, fs, root, json, emit, usage, warn }) {
        requirePositionalId(flags);
        if (args.length !== 1) throw new Error(`Usage: ${usage}`);
        const reason = flag(flags, "reason");
        if (!reason?.trim()) throw new Error(`--reason must contain a non-empty blocker reason. Usage: ${usage}`);
        const result = blockTask(fs, root, expandStoryId(args[0]), reason);
        observeActivity(fs, root, { type: "task.blocked", story: result.id }, warn);
        emit(json ? result : `Blocked ${result.id}: ${result.blocked_reason}`);
        return 0;
      },
    },
    {
      name: "unblock",
      summary: "Clear a story's explicit blocker.",
      syntax: "ID [--json]",
      details: "Removes blocked and blocked_reason metadata. Unresolved dependencies still prevent claiming.",
      run({ args, flags, fs, root, json, emit, usage, warn }) {
        requirePositionalId(flags);
        if (args.length !== 1) throw new Error(`Usage: ${usage}`);
        if (Object.hasOwn(flags, "reason")) throw new Error(`Unexpected --reason. Usage: ${usage}`);
        const result = unblockTask(fs, root, expandStoryId(args[0]));
        observeActivity(fs, root, { type: "task.unblocked", story: result.id }, warn);
        emit(json ? result : `Cleared explicit blocker for ${result.id}.`);
        return 0;
      },
    },
    {
      name: "claim",
      summary: "Claim a task and return its ID and status.",
      syntax: "<ID|next> [--json]",
      details: [
        "Use next to select by priority from 1 to 5 (1 is highest, 3 is the default), then by stable ID.",
        "An explicit ID bypasses priority. Dependencies must be implemented, completed, or accepted.",
        "Proposed and deferred tasks cannot be claimed. An unavailable claim exits with status 2 and explains the blockers.",
        "After claiming, use agentctl task getcontext to read the implementation context.",
        "",
        "Example: agentctl task claim next",
      ].join("\n"),
      run({ args, flags, fs, root, json, emit, usage, warn }) {
        requirePositionalId(flags);
        if (args.length !== 1) throw new Error(`Usage: ${usage}`);
        const result = claimTask(fs, root, expandStoryId(args[0]));
        if (!result.ok) {
          emit(json ? result : [result.message, ...result.blocked.map((task) => `${task.id}: ${task.reasons.join("; ")}`)].join("\n"));
          return 2;
        }
        observeActivity(fs, root, { type: "task.claimed", story: result.task.id }, warn);
        emit(json ? result : `Claimed ${result.task.id}: ${result.task.title} (in-progress). Run 'agentctl task getcontext ${result.task.id}' for context.`);
        return 0;
      },
    },
    {
      name: "getcontext",
      summary: "Read the implementation context for an in-progress task.",
      syntax: "[ID] [--json [--structured]]",
      details: [
        "Omit ID to use the active task. Accepts a canonical or numeric story ID.",
        "Default output is the assembled Markdown prompt. --json returns { id, prompt }.",
        "Use --json --structured to return task, project, related and references without the rendered prompt.",
      ].join("\n"),
      run({ args, flags, fs, root, json, emit, usage }) {
        requirePositionalId(flags);
        if (args.length > 1) throw new Error(`Usage: ${usage}`);
        for (const [name, value] of Object.entries(flags)) {
          if (name !== "json" && name !== "structured") throw new Error(`Unknown option: --${name}`);
          if (value !== true) throw new Error(`--${name} does not take a value.`);
        }
        if (flags.structured && !json) throw new Error("--structured requires --json.");
        const context = getActiveTaskContext(fs, root, expandStoryId(args[0]));
        if (flags.structured) {
          emit(context);
        } else {
          const prompt = renderTaskPrompt(context);
          emit(json ? { id: context.task.id, prompt } : prompt);
        }
        return 0;
      },
    },
    {
      name: "complete",
      summary: "Run all verification gates and mark an in-progress task implemented only if they pass.",
      syntax: "[ID] [--verbose] [--json]",
      details: "Omit ID to use the active task. All registered gates must pass; failures leave the task in progress and exit 1. Independent review and acceptance are separate. Use --verbose for full verification receipts.",
      run({ args, flags, fs, root, runner, json, emit, output, usage, warn }) {
        requirePositionalId(flags);
        if (args.length > 1) throw new Error(`Usage: ${usage}`);
        const unknownFlag = Object.keys(flags).find((name) => name !== "json" && name !== "verbose");
        if (unknownFlag) throw new Error(`Unknown option: --${unknownFlag}. Completion always runs all registered gates.`);
        const verbose = verificationVerbose(flags);
        const workspace = workspaceInfo(fs, root);
        const result = completeTask(fs, root, expandStoryId(args[0]), runner);
        observeActivity(fs, root, { type: result.ok ? "task.implemented" : "task.completion-failed", story: result.id,
          ...(!result.ok ? { code: result.code } : {}),
          ...(result.verification ? { verification: historicalVerification(result.verification, workspace) } : {}) }, warn);
        if (json) emit(result.verification
          ? { ...result, verification: formatVerification(result.verification, verbose) }
          : result);
        else {
          if (result.verification) renderVerification(result.verification, output, verbose);
          emit(result.ok
            ? `${result.id} marked implemented. All verification gates passed; independent review and acceptance are separate.`
            : `Completion rejected for ${result.id}: ${result.message}`);
        }
        return result.ok ? 0 : 1;
      },
    },
  ],
};
