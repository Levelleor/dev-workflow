import { describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.js";
import { fixture } from "./fixtures.js";
import { journalPath, nowPath, parseSnapshot } from "../src/continuity-store.js";
import { addRecord, findRecord } from "../src/records.js";

function setup() {
  const { fs, initialize } = fixture();
  initialize();
  const output: string[] = [];
  const errors: string[] = [];
  let exitCode = 0;
  const run = (...args: string[]) => {
    output.length = 0;
    errors.length = 0;
    return runCli([...args, "--json"], {
      fs, cwd: "/repo", output: message => output.push(message), error: message => errors.push(message),
      stdin: () => "## Notes\n\nQuoted `code` and $dollars.\n\n```md\n## ACT-000002\n```",
      runner: () => ({ exitCode, stdout: "PRIVATE_RAW_STDOUT", stderr: "PRIVATE_RAW_STDERR", durationMs: 7 }),
    });
  };
  const query = (...args: string[]) => {
    expect(run(...args)).toBe(0);
    expect(errors).toEqual([]);
    return JSON.parse(output[0]);
  };
  const readNow = () => fs.readFileSync("/repo/" + nowPath, "utf8");
  const readHistory = () => fs.readFileSync("/repo/" + journalPath, "utf8");
  const addStory = () => {
    const prd = query("knowledge", "add", "--type", "prd", "--title", "Product");
    return query("work", "add", "--title", "Feature", "--parent", prd.id).id as string;
  };
  return { fs, run, query, errors, output, readNow, readHistory, addStory, failGates: () => { exitCode = 2; } };
}

describe("portable project continuity", () => {
  it("scaffolds a portable NOW file and journal and reads without writes", () => {
    const { fs, query, readNow } = setup();
    const raw = readNow();
    expect(parseSnapshot(raw).activities).toEqual([]);
    expect(raw.endsWith("\n\n")).toBe(false);
    expect(query("now")).toMatchObject({ activities: [], warnings: [], next_activity_id: 1 });
    expect(fs.existsSync("/repo/" + journalPath)).toBe(false);
    expect(fs.readFileSync("/repo/.gitignore", "utf8")).not.toContain("/docs/NOW.md");
    expect(fs.readFileSync("/repo/.gitignore", "utf8")).toContain(".agentctl/runtime/");
    query("verify");
    expect(readNow()).toBe(raw); // Idle verification belongs only in the local journal.
    expect(fs.readFileSync("/repo/.gitattributes", "utf8")).toContain("/docs/NOW.md text eol=lf");
    fs.unlinkSync("/repo/" + nowPath);
    expect(query("now").warnings).toHaveLength(1);
    expect(fs.existsSync("/repo/" + nowPath)).toBe(false);
  });

  it("preserves handoff content and snapshot structure with Windows Markdown line endings", () => {
    const { query, readNow } = setup();
    query("handoff", "save", "--title", "Windows", "--activity", "research", "--text", "First\r\n\r\nSecond");
    expect(readNow()).not.toContain("\r");
    expect(parseSnapshot(readNow()).activities[0].body).toBe("First\n\nSecond");
    expect(query("now").warnings).toEqual([]);

  });

  it("preserves and updates portable handoffs with no local journal", () => {
    const { fs, query, readNow } = setup();
    const first = query("handoff", "save", "--title", "Shared", "--activity", "planning", "--text", "Transferred context");
    const before = readNow();
    fs.unlinkSync("/repo/" + journalPath);
    expect(query("now")).toMatchObject({ warnings: [], activities: [{ id: first.activity, body: "Transferred context" }], recent_events: [] });
    expect(query("history").events).toEqual([]);
    query("docs", "lint");
    expect(fs.existsSync("/repo/" + journalPath)).toBe(false);
    expect(readNow()).toBe(before);
    query("handoff", "save", first.activity, "--text", "Continued here");
    expect(query("history").events).toMatchObject([{ sequence: 1, handoff: { body: "Continued here" },
      previous_handoff: { body: "Transferred context" } }]);
    const second = query("handoff", "save", "--title", "More", "--activity", "research", "--text", "New work");
    expect(second.activity).not.toBe(first.activity);
    query("handoff", "close", first.activity);
    query("handoff", "close", second.activity);
    expect(parseSnapshot(readNow()).activities).toEqual([]);
    const final = query("history", "--activity", second.activity, "--limit", "1");
    expect(final.events[0]).toMatchObject({ type: "handoff.closed", previous_handoff: { body: "New work" } });
  });

  it("updates specific activities, preserves unrestricted Markdown and retains earlier versions", () => {
    const { query, readNow, readHistory } = setup();
    const first = query("handoff", "save", "--title", "Explore", "--activity", "brainstorming", "--body-file=-");
    const second = query("handoff", "save", "--title", "Research", "--activity", "research", "--text", "Other work");
    expect(first.activity).not.toBe(second.activity);
    query("handoff", "save", first.activity, "--text", "New decision");
    const state = query("now");
    expect(state.activities).toEqual([
      expect.objectContaining({ id: first.activity, body: "New decision", stale: false }),
      expect.objectContaining({ id: second.activity, body: "Other work", stale: false }),
    ]);
    const previousVersions = query("history", "--activity", first.activity, "--type", "handoff");
    expect(previousVersions.events).toHaveLength(2);
    expect(previousVersions.events[0].handoff.body).toContain("## ACT-000002");
    query("handoff", "close", first.activity);
    expect(parseSnapshot(readNow()).activities.map(activity => activity.id)).toEqual([second.activity]);
    expect(query("history", "--activity", first.activity, "--limit", "1")).toMatchObject({ total: 3, hasMore: true, events: [{ type: "handoff.closed" }] });
    const before = readHistory();
    expect(query("history", "--since", "1d").total).toBe(4);
    query("now");
    expect(readHistory()).toBe(before);
  });

  it("records task and verification operations and marks only affected handoffs stale", () => {
    const { fs, query, run, readNow, readHistory, addStory, failGates } = setup();
    const story = addStory();
    query("task", "block", story, "--reason", "Waiting for approval");
    expect(query("now").queue).toEqual([expect.objectContaining({ blockers: ["Waiting for approval"] })]);
    query("task", "unblock", story);
    query("task", "claim", story);
    expect(query("now").activities[0]).toMatchObject({ id: story, body: "", handoff_at: null });
    query("handoff", "save", story, "--text", "Tests to run");
    const exploration = query("handoff", "save", "--title", "Other work", "--activity", "planning", "--text", "Keep doing this");
    query("task", "notes", "add", "Private task note");
    let state = query("now");
    expect(state.activities.find((a: { id: string }) => a.id === story).stale).toBe(true);
    expect(state.activities.find((a: { id: string }) => a.id === exploration.activity).stale).toBe(false);
    query("task", "notes", "remove", "N001");
    query("verify");
    expect(parseSnapshot(readNow()).activities.find(a => a.id === story)).toMatchObject({ verification: { verification: { passed: true } } });
    failGates();
    expect(run("task", "complete", story)).toBe(1);
    state = query("now");
    expect(state.last_verification.verification.passed).toBe(false);
    expect(state.activities.find((a: { id: string }) => a.id === story).verification.verification.checks[0]).toMatchObject({ exitCode: 2, passed: false });
    expect(query("history", "--story", story, "--type", "verification").events).toHaveLength(2);
    expect(readHistory()).not.toContain("PRIVATE_RAW");
    expect(readHistory()).not.toContain("Private task note");
    query("task", "defer", story, "--reason", "Pause");
    expect(query("now").activities.map((a: { id: string }) => a.id)).toEqual([exploration.activity]);
    query("task", "resume", story);
    query("task", "claim", story);
    expect(query("now").activities.find((a: { id: string }) => a.id === story)).toMatchObject({ body: "", handoff_at: null });
    expect(query("history", "--story", story, "--type", "handoff.saved").events[0].handoff.body).toBe("Tests to run");
    expect(findRecord(fs, "/repo", story).status).toBe("in-progress");
    expect(query("history", "--story", "1", "--type", "task").events.map((e: { type: string }) => e.type)).toEqual([
      "task.blocked", "task.unblocked", "task.claimed", "task.note-added", "task.note-removed",
      "task.completion-failed", "task.deferred", "task.resumed", "task.claimed",
    ]);
  });

  it("preserves the old snapshot if an explicit handoff write fails and records successful operations independently", () => {
    const { fs, query, run, readNow, readHistory, addStory, errors } = setup();
    const story = addStory();
    query("task", "claim", story);
    const old = readNow();
    const history = readHistory();
    const rename = fs.renameSync.bind(fs);
    const spy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (to === "/repo/" + nowPath) throw new Error("simulated interruption");
      rename(from, to);
    });
    expect(run("handoff", "save", story, "--text", "Uncommitted handoff")).toBe(1);
    expect(errors[0]).toContain("simulated interruption");
    expect(readNow()).toBe(old);
    expect(readHistory()).toBe(history);
    spy.mockRestore();
    query("handoff", "save", story, "--text", "Saved handoff");
    const saved = readNow();
    const failure = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (to === "/repo/" + nowPath) throw new Error("simulated interruption");
      rename(from, to);
    });
    expect(run("task", "complete", story)).toBe(0);
    expect(errors[0]).toContain("NOW.md could not be updated");
    failure.mockRestore();
    expect(readNow()).toBe(saved);
    expect(query("now")).toMatchObject({ warnings: [expect.any(String)], activities: [], last_story: { id: story, status: "implemented" } });
    expect(query("history", "--story", story, "--type", "task.implemented").events[0])
      .toMatchObject({ previous_handoff: { body: "Saved handoff" } });
    query("verify");
    expect(parseSnapshot(readNow()).activities).toEqual([]);
    expect(query("now").warnings).toEqual([]);
  });

  it("retains active verification evidence on a different machine without any journal", () => {
    const { fs, query, addStory } = setup();
    const story = addStory();
    query("task", "claim", story);
    query("handoff", "save", story, "--text", "Verify before continuing");
    query("verify");
    fs.unlinkSync("/repo/" + journalPath);
    const state = query("now");
    expect(state.activities).toMatchObject([{ id: story, stale: true, body: "Verify before continuing",
      verification: { verification: { passed: true } } }]);
    expect(state.last_verification).toBeNull();
    expect(state.recent_events).toEqual([]);
  });

  it("recovers active stories from records even when no claim event was recorded", () => {
    const { fs, query } = setup();
    const prd = addRecord(fs, "/repo", { type: "prd", title: "Existing" });
    const story = addRecord(fs, "/repo", { type: "story", title: "Existing task", parent: prd.id });
    fs.writeFileSync(story.file, fs.readFileSync(story.file, "utf8").replace("status: pending", "status: in-progress"));
    const other = addRecord(fs, "/repo", { type: "story", title: "Parallel work", parent: prd.id });
    fs.writeFileSync(other.file, fs.readFileSync(other.file, "utf8").replace("status: pending", "status: in-progress"));
    expect(query("now")).toMatchObject({ activities: [{ id: story.id, handoff_at: null }, { id: other.id, handoff_at: null }], warnings: [expect.any(String)] });
    query("handoff", "save", story.id, "--text", "First work");
    query("handoff", "save", other.id, "--text", "Second work");
    expect(query("now").activities).toMatchObject([{ body: "First work" }, { body: "Second work" }]);
  });

  it("rejects bad handoffs and locked writes, while corrupt local history cannot block current handoffs", () => {
    const { fs, run, query, readNow, readHistory } = setup();
    const activity = query("handoff", "save", "--title", "Plan", "--activity", "planning", "--text", "Valid");
    const before = readNow();
    const history = readHistory();
    expect(run("handoff", "save", "ACT-999999", "--text", "Missing")).toBe(1);
    expect(run("handoff", "save", activity.activity, "--text", "```unclosed")).toBe(1);
    expect(run("handoff", "save", "--title", "Plan", "--activity", "invalid", "--text", "No")).toBe(1);
    expect(run("history", "--since", "not a date")).toBe(1);
    expect(run("now", "--bad")).toBe(1);
    fs.mkdirSync("/repo/.agentctl/runtime/task.lock");
    expect(run("handoff", "save", activity.activity, "--text", "Locked")).toBe(1);
    fs.rmdirSync("/repo/.agentctl/runtime/task.lock");
    expect(readNow()).toBe(before);
    expect(readHistory()).toBe(history);
    fs.writeFileSync("/repo/" + journalPath, history + "{broken");
    expect(run("history")).toBe(1);
    expect(run("handoff", "save", activity.activity, "--text", "Still saved")).toBe(0);
    expect(readHistory()).toBe(history + "{broken");
    expect(parseSnapshot(readNow()).activities[0].body).toBe("Still saved");
    expect(query("now")).toMatchObject({ warnings: [expect.stringContaining("history is unreadable")], activities: [{ body: "Still saved" }] });
    query("docs", "lint");
    fs.writeFileSync("/repo/" + nowPath, "Not a managed file");
    expect(run("docs", "lint")).toBe(1);
  });

  it("rotates opt-in diagnostic logs without saving arguments or tool output", () => {
    const { fs, query } = setup();
    const path = "/repo/.agentctl/runtime/logs/agentctl.log";
    const old = process.env.AGENTCTL_DEBUG;
    try {
      delete process.env.AGENTCTL_DEBUG;
      query("now");
      expect(fs.existsSync(path)).toBe(false);
      process.env.AGENTCTL_DEBUG = "1";
      query("handoff", "save", "--title", "Topic", "--activity", "planning", "--text", "PRIVATE_PAYLOAD");
      const log = fs.readFileSync(path, "utf8");
      expect(log).toContain("agentctl handoff save");
      expect(log).not.toContain("PRIVATE_PAYLOAD");
      const previous = "x".repeat(256 * 1024);
      fs.writeFileSync(path, previous);
      query("verify");
      expect(fs.readFileSync(path + ".1", "utf8")).toBe(previous);
      expect(fs.readFileSync(path, "utf8")).not.toContain("PRIVATE_RAW");
      expect(JSON.parse(fs.readFileSync(path, "utf8"))).toMatchObject({ command: "agentctl verify", exit_code: 0 });
    } finally {
      if (old === undefined) delete process.env.AGENTCTL_DEBUG;
      else process.env.AGENTCTL_DEBUG = old;
    }
  });
});
