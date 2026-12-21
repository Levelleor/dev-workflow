import { resolve } from "node:path";
import { flag, type Flags } from "./cli-arguments.js";
import type { CommandDefinition } from "./cli-command.js";
import {
  activityKinds, eventTypes, readJournal, type ActivityKind, type TimedEvent, storyPattern, activityPattern,
} from "./continuity-store.js";
import { closeHandoff, projectNow, saveHandoff } from "./continuity.js";
import { expandStoryId } from "./story-id.js";

function options(flags: Flags, allowed: string[]): void {
  for (const [name, value] of Object.entries(flags)) {
    if (name === "json" && value === true) continue;
    if (!allowed.includes(name) || typeof value !== "string" || !value.trim()) {
      throw new Error(`Invalid or unsupported option --${name}.`);
    }
  }
}

function eventLine(event: TimedEvent): string {
  const target = [event.activity ?? event.story, event.record, event.note, event.gate].filter(Boolean).join(" / ");
  const result = event.verification ? ` (${event.verification.passed ? "passed" : "failed"}; ${event.verification.checks.map(check => `${check.name}=${check.passed ? "pass" : "fail"}`).join(", ")})` : "";
  return `${event.at}  ${event.type}${target ? "  " + target : ""}${result}${event.code ? " [" + event.code + "]" : ""}`;
}

function renderNow(state: ReturnType<typeof projectNow>): string {
  const lines = ["# Current project activity", ...state.warnings.map(warning => `Warning: ${warning}`)];
  if (state.workspace) lines.push(`Workspace: ${state.workspace.branch || "(detached or unborn)"} at ${state.workspace.revision ?? "unknown"} (${state.workspace.dirty ? "modified" : "clean"})`);
  if (!state.activities.length) lines.push("No active activities or in-progress stories.");
  for (const activity of state.activities) {
    lines.push("", `## ${activity.id} — ${activity.title} [${activity.status}]`,
      `Handoff: ${activity.handoff_at ?? "missing"}${activity.stale ? " (potentially stale)" : ""}`);
    if (activity.body) lines.push(activity.body);
    if (activity.blockers.length) lines.push("Blockers:", ...activity.blockers.map(reason => `- ${reason}`));
    if (activity.verification) lines.push(`Historical verification: ${eventLine(activity.verification)}`);
  }
  lines.push("", `Queue: ${state.queue.length} pending/ready, ${state.proposed} proposed, ${state.deferred} deferred.`);
  for (const story of state.queue.slice(0, 10)) lines.push(`- ${story.id} ${story.title}${story.blockers.length ? ": " + story.blockers.join("; ") : " (eligible)"}`);
  if (state.queue.length > 10) lines.push("Use agentctl work blockers for the complete queue.");
  if (state.last_story) lines.push("", `Last recorded story: ${state.last_story.id} — ${state.last_story.title} [${state.last_story.status}] (${state.last_story.at})`);
  if (state.last_verification) lines.push("", `Last recorded verification (historical): ${eventLine(state.last_verification)}`);
  if (state.recent_events.length) lines.push("", "Recent activity", ...state.recent_events.map(eventLine));
  return lines.join("\n");
}

export const continuityCommands: CommandDefinition[] = [
  {
    name: "now",
    summary: "Show current project activity, handoffs, blockers and historical verification.",
    syntax: "[--json]",
    details: "Read-only. Reads portable handoffs from NOW.md and current story records. The optional local journal adds history. Historical verification is advisory and does not prove the current workspace passes.",
    run({ fs, root, args, flags, json, emit, usage }) {
      options(flags, []);
      if (args.length) throw new Error(`Usage: ${usage}`);
      const state = projectNow(fs, root);
      emit(json ? state : renderNow(state));
      return 0;
    },
  },
  {
    name: "handoff",
    summary: "Maintain activities in the single project handoff file, docs/NOW.md.",
    children: [
      {
        name: "save",
        summary: "Start an activity or replace the narrative for one active activity.",
        syntax: "[ID] [--title TEXT --activity KIND] (--text TEXT | --body-file PATH|-) [--json]",
        details: [
          "Omit ID and supply --title and --activity to start a standalone activity.",
          `Kinds: ${activityKinds.join(", ")}.`,
          "Use a STORY ID (or numeric story ID) to update the claimed story, or ACT ID for an existing standalone activity.",
          "Use --body-file=- with stdin for multiline Markdown. Omit title and kind when updating a story.",
          "Record meaningful progress, decisions, open questions and suggested continuation. Keep sensitive content out of the handoff.",
          'Example: agentctl handoff save --title "Explore storage" --activity brainstorming --text "Considering alternatives."',
          "Example: agentctl handoff save STORY-0001 --body-file=-",
        ].join("\n"),
        run({ fs, root, cwd, args, flags, stdin, json, emit, usage, warn }) {
          options(flags, ["title", "activity", "text", "body-file"]);
          const text = flag(flags, "text");
          const file = flag(flags, "body-file");
          if (args.length > 1 || (text === undefined) === (file === undefined)) throw new Error(`Usage: ${usage}`);
          const event = saveHandoff(fs, root, {
            id: expandStoryId(args[0]), title: flag(flags, "title"), kind: flag(flags, "activity") as ActivityKind | undefined,
            body: text ?? (file === "-" ? stdin() : fs.readFileSync(resolve(cwd, file!), "utf8")),
          }, warn);
          emit(json ? event : `Saved handoff ${event.activity}.`);
          return 0;
        },
      },
      {
        name: "close",
        summary: "Close a standalone activity and preserve its handoff in history.",
        syntax: "ACT-ID [--json]",
        run({ fs, root, args, flags, json, emit, usage, warn }) {
          options(flags, []);
          if (args.length !== 1) throw new Error(`Usage: ${usage}`);
          const event = closeHandoff(fs, root, args[0], warn);
          emit(json ? event : `Closed activity ${event.activity}.`);
          return 0;
        },
      },
    ],
  },
  {
    name: "history",
    summary: "Query local chronological project activity and previous handoffs.",
    syntax: "[--since DATE|Nd] [--story ID] [--activity ID] [--type EVENT] [--limit N] [--json]",
    details: "Defaults to the latest 20 matching events, ordered oldest to newest. --since accepts YYYY-MM-DD, an ISO timestamp, or days such as 7d. --type matches an exact event name (such as handoff.saved) or event family (such as verification, which includes completion receipts).",
    run({ fs, root, args, flags, json, emit, usage }) {
      options(flags, ["since", "story", "activity", "type", "limit"]);
      if (args.length) throw new Error(`Usage: ${usage}`);
      const story = expandStoryId(flag(flags, "story"));
      const activity = expandStoryId(flag(flags, "activity"));
      const type = flag(flags, "type");
      const since = flag(flags, "since");
      const rawLimit = flag(flags, "limit") ?? "20";
      const limit = Number(rawLimit);
      if (!/^\d+$/.test(rawLimit) || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error("--limit must be an integer between 1 and 1000.");
      if (story && !storyPattern.test(story)) throw new Error("Invalid story ID.");
      if (activity && !storyPattern.test(activity) && !activityPattern.test(activity)) throw new Error("Invalid activity ID.");
      if (type && !eventTypes.some(event => event === type || event.startsWith(type + "."))) throw new Error("Unknown event type.");
      const after = since ? /^\d+d$/.test(since) ? Date.now() - Number(since.slice(0, -1)) * 86400000 : Date.parse(since) : -Infinity;
      if (since && (!Number.isFinite(after) || !/^(?:\d+d|\d{4}-\d{2}-\d{2}(?:T.+)?)$/.test(since))) throw new Error("Invalid --since date; use ISO date/time or Nd.");
      const matched = readJournal(fs, root).filter(event => Date.parse(event.at) >= after
        && (!story || event.story === story || event.record === story)
        && (!activity || (event.activity ?? event.story) === activity)
        && (!type || event.type === type || event.type.startsWith(type + ".") || (type === "verification" && event.verification !== undefined)));
      const events = matched.slice(-limit);
      emit(json ? { events, total: matched.length, hasMore: matched.length > events.length }
        : events.map(event => eventLine(event)
          + (event.previous_handoff ? `\nPrevious handoff — ${event.previous_handoff.title}\n${event.previous_handoff.body}` : "")
          + (event.handoff ? `\n  ${event.handoff.title}\n${event.handoff.body}` : "")).join("\n\n") +
          (matched.length > events.length ? `\n\nShowing ${events.length} of ${matched.length} events; increase --limit or filter.` : "") || "No recorded activity.");
      return 0;
    },
  },
];
